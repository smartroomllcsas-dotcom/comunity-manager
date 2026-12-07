import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { createServerClient } from '@supabase/ssr'
import type { CMUser } from '@/types/database'
import { mysqlQuery, quoteId } from '@/lib/mysql'
import { createAdminClient } from '@/lib/supabase/admin'
import { hashPassword, verifyPassword } from '@/lib/auth/password'
import { validatePassword } from '@/lib/auth/password-policy'
import {
  createVerificationToken,
  sendVerificationEmail,
  UNVERIFIED_LOGIN_GRACE_MS,
} from '@/lib/auth/email-verification'
import { clientIp, rateLimitWithWhitelist } from '@/lib/rate-limit'
import { verifyTurnstileToken } from '@/lib/auth/turnstile'
import { isGlobalAdminEmail } from '@/lib/platform-admin'

const SESSION_KEY = 'cm_user_id'
const LOGIN_RATE_LIMIT = 5
const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000
const REGISTER_RATE_LIMIT = 3
const REGISTER_RATE_WINDOW_MS = 60 * 60 * 1000

interface RegistrationContext {
  organizationName: string
  billingPhone: string
  billingCountryCode: string
  selectedPlanId?: string
}

async function checkLoginRateLimit(request: NextRequest, email: string) {
  const ip = clientIp(request.headers)
  const key = `login:${ip}:${email.toLowerCase()}`
  return rateLimitWithWhitelist(ip, key, LOGIN_RATE_LIMIT, LOGIN_RATE_WINDOW_MS)
}

async function checkRegisterRateLimit(request: NextRequest) {
  const ip = clientIp(request.headers)
  return rateLimitWithWhitelist(
    ip,
    `register:${ip}`,
    REGISTER_RATE_LIMIT,
    REGISTER_RATE_WINDOW_MS
  )
}

function tooManyAttempts(retryAfterSeconds: number) {
  return NextResponse.json(
    { user: null, error: 'Demasiados intentos. Intenta más tarde.' },
    {
      status: 429,
      headers: { 'Retry-After': String(retryAfterSeconds) },
    }
  )
}

function getDbProvider() {
  return (process.env.NEXT_PUBLIC_DB_PROVIDER || process.env.DB_PROVIDER || 'supabase').toLowerCase()
}

function isMysqlMode() {
  return process.env.NODE_ENV !== 'production' && getDbProvider() === 'mysql'
}

function getSupabaseConfig() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Missing Supabase admin credentials')
  }

  return { supabaseUrl, serviceRoleKey }
}

function isSchemaCacheError(message: string) {
  return /schema cache|could not query the database/i.test(message)
}

function waitForRetry(attempt: number) {
  return new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)))
}

async function supabaseRest<T>(
  path: string,
  {
    method = 'GET',
    body,
    prefer = 'return=representation',
  }: {
    method?: string
    body?: unknown
    prefer?: string
  } = {}
): Promise<{ data: T | null; error: { message: string } | null; status: number }> {
  const { supabaseUrl, serviceRoleKey } = getSupabaseConfig()
  let lastFailure = { message: 'Supabase request failed', status: 500 }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const res = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
      method,
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
        Prefer: prefer,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })

    const text = await res.text()
    let parsed: unknown = null

    if (text) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = text
      }
    }

    if (res.ok) {
      return { data: parsed as T, error: null, status: res.status }
    }

    const message =
      typeof parsed === 'string'
        ? parsed
        : Array.isArray(parsed)
          ? 'Supabase request failed'
          : (parsed as { message?: string; error?: string } | null)?.message ||
            (parsed as { message?: string; error?: string } | null)?.error ||
            `Supabase request failed (${res.status})`
    lastFailure = { message, status: res.status }

    if (attempt < 2 && isSchemaCacheError(message)) {
      await waitForRetry(attempt)
      continue
    }

    break
  }

  return { data: null, error: { message: lastFailure.message }, status: lastFailure.status }
}

async function readPayload(request: NextRequest) {
  const contentType = request.headers.get('content-type') || ''

  if (contentType.includes('application/json')) {
    return request.json()
  }

  if (
    contentType.includes('application/x-www-form-urlencoded') ||
    contentType.includes('multipart/form-data')
  ) {
    const form = await request.formData()
    return Object.fromEntries(form.entries())
  }

  return request.json()
}

function buildSessionCookie(userId: string) {
  const parts = [
    `${SESSION_KEY}=${encodeURIComponent(userId)}`,
    'Path=/',
    `Max-Age=${60 * 60 * 24 * 30}`,
    'SameSite=Lax',
    'HttpOnly',
  ]
  if (process.env.NODE_ENV === 'production') parts.push('Secure')
  return parts.join('; ')
}

function nowSql() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ')
}

function sanitizeUser(user: CMUser | null) {
  if (!user) return null
  const {
    password_hash: _passwordHash,
    verification_token_hash: _verificationTokenHash,
    ...safeUser
  } = user as CMUser & { verification_token_hash?: string | null }
  return safeUser
}

async function bridgeSmarttalkSession(
  request: NextRequest,
  response: NextResponse,
  cmUser: CMUser,
  email: string,
  password: string,
  registration?: RegistrationContext
) {
  const publicAdmin = createAdminClient('public')
  const smarttalkAdmin = createAdminClient('smarttalk')

  // Paginate through auth.users — default listUsers() returns only 50 rows.
  // If the user lives beyond page 1, bridge would silently treat them as absent
  // then duplicate-create and fail login. Fetch a bigger page.
  const { data: authUsers, error: listErr } = await publicAdmin.auth.admin.listUsers({
    page: 1,
    perPage: 1000,
  })
  if (listErr) {
    return `No pude consultar usuarios de autenticación: ${listErr.message}`
  }

  const emailLower = email.trim().toLowerCase()
  const existingAuthUser = authUsers.users.find(
    (authUser) => authUser.email?.toLowerCase() === emailLower
  )

  if (existingAuthUser) {
    const { error: updateErr } = await publicAdmin.auth.admin.updateUserById(existingAuthUser.id, {
      password,
      email_confirm: true,
    })
    if (updateErr) {
      return `No pude sincronizar la contraseña con Supabase Auth: ${updateErr.message}`
    }
  } else {
    const { data: created, error: createErr } = await publicAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        name: cmUser.name,
        source: 'cm_bridge',
      },
    })
    if (createErr || !created?.user) {
      return `No pude crear el usuario de autenticación: ${createErr?.message || 'error desconocido'}`
    }
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      db: { schema: 'smarttalk' },
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => {
            // C-4: @supabase/ssr por defecto emite Max-Age de 400 días y sin
            // Secure. No puede ser HttpOnly: createBrowserClient lee esta
            // cookie por JS (getUser/onAuthStateChange). Sí: Secure en prod,
            // SameSite=Lax y vida acotada a 30 días.
            const maxAge = Math.min(options?.maxAge ?? 60 * 60 * 24 * 30, 60 * 60 * 24 * 30)
            response.cookies.set(name, value, {
              ...options,
              sameSite: 'lax',
              secure: process.env.NODE_ENV === 'production',
              maxAge,
            })
          })
        },
      },
    }
  )

  let signInResult = await supabase.auth.signInWithPassword({ email, password })
  for (let attempt = 0; signInResult.error && attempt < 2; attempt += 1) {
    if (!isSchemaCacheError(signInResult.error.message)) break
    await waitForRetry(attempt)
    signInResult = await supabase.auth.signInWithPassword({ email, password })
  }

  const { data: signInData, error: signInErr } = signInResult

  if (signInErr || !signInData?.user) {
    return `No pude iniciar sesión en Supabase Auth: ${signInErr?.message || 'error desconocido'}`
  }

  response.headers.set('Cache-Control', 'no-store')

  const authUserId = signInData.user.id

  const { data: agent } = await smarttalkAdmin
    .from('agents')
    .select('id, organization_id')
    .eq('id', authUserId)
    .maybeSingle()

  if (!agent) {
    const { data: firstClient } = await publicAdmin
      .from('cm_clients')
      .select('id, smarttalk_organization_id')
      .eq('user_id', cmUser.id)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()
    let organizationId = firstClient?.smarttalk_organization_id ?? null

    if (!organizationId) {
      const orgName =
        registration?.organizationName ||
        (cmUser.name ? `${cmUser.name} Workspace` : `${email} Workspace`)
      const { data: freePlan } = await smarttalkAdmin
        .from('plans')
        .select('id')
        .eq('name', 'free')
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle()
      const { data: org, error: orgErr } = await smarttalkAdmin
        .from('organizations')
        .insert({
          name: orgName,
          cm_client_id: firstClient?.id ?? null,
          plan_id: freePlan?.id || null,
          ...(registration
            ? {
                billing_email: email,
                billing_phone: registration.billingPhone,
                billing_country_code: registration.billingCountryCode,
                ...(registration.selectedPlanId
                  ? {
                      onboarding_plan_id: registration.selectedPlanId,
                      onboarding_status: 'pending_payment',
                    }
                  : { onboarding_status: 'active' }),
              }
            : {}),
        })
        .select('id')
        .single()

      if (orgErr || !org) {
        return `No pude crear la organización de SmartTalk: ${orgErr?.message || 'error desconocido'}`
      }

      organizationId = org.id
    }

    await publicAdmin
      .from('cm_clients')
      .update({ smarttalk_organization_id: organizationId })
      .eq('user_id', cmUser.id)
      .is('smarttalk_organization_id', null)

    const role = registration || cmUser.role === 'admin' ? 'admin' : 'agent'
    const { error: agentErr } = await smarttalkAdmin.from('agents').insert({
      id: authUserId,
      organization_id: organizationId,
      email,
      name: cmUser.name ?? email,
      role,
      status: 'online',
    })

    if (agentErr) {
      return `No pude crear el agente de SmartTalk: ${agentErr.message}`
    }
  }

  response.cookies.set(SESSION_KEY, cmUser.id, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  })

  return null
}

async function mysqlGetUserByEmail(email: string): Promise<CMUser | null> {
  const rows = await mysqlQuery<CMUser[]>(
    `SELECT * FROM ${quoteId('cm_users')} WHERE ${quoteId('email')} = ? LIMIT 1`,
    [email]
  )
  return rows[0] ?? null
}

async function mysqlGetUserById(userId: string): Promise<CMUser | null> {
  const rows = await mysqlQuery<CMUser[]>(
    `SELECT * FROM ${quoteId('cm_users')} WHERE ${quoteId('id')} = ? LIMIT 1`,
    [userId]
  )
  return rows[0] ?? null
}

async function handleMysqlAuth(request: NextRequest, body: any) {
  const action = body?.action
  const wantsHtmlRedirect =
    !request.headers.get('content-type')?.includes('application/json') &&
    request.headers.get('accept')?.includes('text/html')

  if (action === 'login') {
    const email = String(body?.email || '').toLowerCase().trim()
    const password = String(body?.password || '')

    const gate = await checkLoginRateLimit(request, email)
    if (!gate.ok) return tooManyAttempts(gate.retryAfterSeconds)

    const user = await mysqlGetUserByEmail(email)
    const verdict = await verifyPassword(password, user?.password_hash)

    if (!user || !verdict.ok) {
      return NextResponse.json({ user: null, error: 'Invalid email or password' }, { status: 401 })
    }

    if (verdict.legacy) {
      const rehashed = await hashPassword(password)
      await mysqlQuery(
        `UPDATE ${quoteId('cm_users')} SET ${quoteId('password_hash')} = ?, ${quoteId('updated_at')} = ? WHERE ${quoteId('id')} = ?`,
        [rehashed, nowSql(), user.id]
      )
    }

    if (wantsHtmlRedirect) {
      const response = NextResponse.redirect(new URL('/app', request.url), { status: 303 })
      response.headers.set('Set-Cookie', buildSessionCookie(user.id))
      return response
    }

    return NextResponse.json({ user: sanitizeUser(user), error: null })
  }

  if (action === 'register') {
    const email = String(body?.email || '').toLowerCase().trim()
    const password = String(body?.password || '')
    const name = String(body?.name || '').trim()

    const existing = await mysqlGetUserByEmail(email)
    if (existing) {
      return NextResponse.json({ user: null, error: 'Email already registered' }, { status: 409 })
    }

    const mysqlPasswordPolicy = validatePassword(password, email)
    if (!mysqlPasswordPolicy.ok) {
      return NextResponse.json({ user: null, error: mysqlPasswordPolicy.error }, { status: 400 })
    }

    const userId = randomUUID()
    const timestamp = nowSql()
    const passwordHash = await hashPassword(password)

    await mysqlQuery(
      `INSERT INTO ${quoteId('cm_users')} (
        ${quoteId('id')},
        ${quoteId('email')},
        ${quoteId('password_hash')},
        ${quoteId('name')},
        ${quoteId('role')},
        ${quoteId('plan')},
        ${quoteId('avatar_url')},
        ${quoteId('created_at')},
        ${quoteId('updated_at')}
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId, email, passwordHash, name, 'user', 'free', null, timestamp, timestamp]
    )

    const user = await mysqlGetUserById(userId)

    if (!user) {
      return NextResponse.json({ user: null, error: 'Unable to create user' }, { status: 500 })
    }

    if (wantsHtmlRedirect) {
      const response = NextResponse.redirect(new URL('/app', request.url), { status: 303 })
      response.headers.set('Set-Cookie', buildSessionCookie(user.id))
      return response
    }

    return NextResponse.json({ user: sanitizeUser(user), error: null })
  }

  if (action === 'getCurrentUser') {
    // A-5: mismo criterio que el modo supabase — la identidad sale de la
    // cookie de sesión, no del body.
    const userId = request.cookies.get(SESSION_KEY)?.value?.trim() || ''
    if (!userId) {
      return NextResponse.json({ user: null, error: null }, { status: 401 })
    }

    const user = await mysqlGetUserById(userId)
    return NextResponse.json({ user: sanitizeUser(user), error: null })
  }

  return NextResponse.json({ user: null, error: 'Unsupported action' }, { status: 400 })
}

export async function POST(request: NextRequest) {
  try {
    const body = await readPayload(request)

    // A-6: Turnstile gated por env — sin TURNSTILE_SECRET_KEY no exige nada.
    if (body?.action === 'login' || body?.action === 'register') {
      const captcha = await verifyTurnstileToken(body?.turnstileToken, clientIp(request.headers))
      if (!captcha.ok) {
        return NextResponse.json({ user: null, error: captcha.error }, { status: 403 })
      }
    }

    if (isMysqlMode()) {
      return await handleMysqlAuth(request, body)
    }

    const action = body?.action
    const wantsHtmlRedirect =
      !request.headers.get('content-type')?.includes('application/json') &&
      request.headers.get('accept')?.includes('text/html')

    if (action === 'login') {
      const email = String(body?.email || '').toLowerCase().trim()
      const password = String(body?.password || '')

      const gate = await checkLoginRateLimit(request, email)
      if (!gate.ok) return tooManyAttempts(gate.retryAfterSeconds)

      const { data, error } = await supabaseRest<CMUser[]>(
        `cm_users?select=*&email=eq.${encodeURIComponent(email)}`
      )

      if (error) {
        return NextResponse.json({ user: null, error: error.message || 'Error consultando usuarios' }, { status: 500 })
      }

      const user = Array.isArray(data) ? data[0] : null
      const verdict = await verifyPassword(password, user?.password_hash)

      if (!user || !verdict.ok) {
        return NextResponse.json({ user: null, error: 'Invalid email or password' }, { status: 401 })
      }

      // A-4: cuentas nuevas sin verificar tienen 48h de gracia (cubre el
      // onboarding); después el login exige confirmar el correo.
      const verified = (user as CMUser & { email_verified_at?: string | null }).email_verified_at
      const createdAtMs = user.created_at ? new Date(user.created_at).getTime() : 0
      if (!verified && createdAtMs && Date.now() - createdAtMs > UNVERIFIED_LOGIN_GRACE_MS) {
        return NextResponse.json(
          {
            user: null,
            error: 'Debes confirmar tu correo para iniciar sesión. Revisa tu bandeja o solicita un nuevo enlace.',
            needsVerification: true,
          },
          { status: 403 }
        )
      }

      if (verdict.legacy) {
        const rehashed = await hashPassword(password)
        await supabaseRest(`cm_users?id=eq.${encodeURIComponent(user.id)}`, {
          method: 'PATCH',
          body: { password_hash: rehashed },
          prefer: 'return=minimal',
        })
        user.password_hash = rehashed
      }

      const response = wantsHtmlRedirect
        ? NextResponse.redirect(new URL('/app', request.url), { status: 303 })
        : NextResponse.json({ user: sanitizeUser(user), error: null })

      const bridgeError = await bridgeSmarttalkSession(request, response, user, email, password)
      if (bridgeError) {
        return NextResponse.json({ user: null, error: bridgeError }, { status: 500 })
      }

      return response
    }

    if (action === 'register') {
      const registrationGate = await checkRegisterRateLimit(request)
      if (!registrationGate.ok) {
        return tooManyAttempts(registrationGate.retryAfterSeconds)
      }

      const email = String(body?.email || '').toLowerCase().trim()
      const password = String(body?.password || '')
      const name = String(body?.name || '').trim()
      const organizationName = String(body?.organizationName || '').trim()
      const billingPhone = String(body?.billingPhone || '').trim()
      const billingCountryCode = String(body?.billingCountryCode || 'CO').trim().toUpperCase()
      const selectedPlanCode = String(body?.selectedPlanCode || '').trim()
      const isGlobalAdmin = isGlobalAdminEmail(email)

      if (
        !email ||
        !email.includes('@') ||
        password.length < 8 ||
        name.length < 2 ||
        !organizationName ||
        organizationName.length > 120 ||
        billingPhone.length < 7 ||
        billingPhone.length > 30 ||
        !/^[A-Z]{2}$/.test(billingCountryCode) ||
        !isGlobalAdmin && !selectedPlanCode
      ) {
        return NextResponse.json(
          { user: null, error: 'Datos de registro incompletos o inválidos' },
          { status: 400 }
        )
      }

      const passwordPolicy = validatePassword(password, email)
      if (!passwordPolicy.ok) {
        return NextResponse.json({ user: null, error: passwordPolicy.error }, { status: 400 })
      }

      const smarttalkAdmin = createAdminClient('smarttalk')
      let selectedPlanId: string | undefined

      if (!isGlobalAdmin) {
        const { data: selectedPlan, error: selectedPlanError } = await smarttalkAdmin
          .from('plans')
          .select('id')
          .eq('code', selectedPlanCode)
          .eq('status', 'active')
          .eq('is_public', true)
          .maybeSingle()

        if (selectedPlanError || !selectedPlan) {
          return NextResponse.json(
            { user: null, error: 'El plan seleccionado no está disponible' },
            { status: 409 }
          )
        }
        selectedPlanId = selectedPlan.id

        const { data: gatewayRows } = await smarttalkAdmin
          .from('payment_gateway_settings')
          .select('gateway')
          .eq('is_enabled', true)
          .eq('checkout_enabled', true)
        const enabledGateways = (gatewayRows || []).map((row) => row.gateway)

        const { data: activePrice } = await smarttalkAdmin
          .from('plan_prices')
          .select('id')
          .eq('plan_id', selectedPlan.id)
          .eq('currency', 'COP')
          .eq('billing_interval', 'month')
          .eq('is_active', true)
          .in('provider', enabledGateways)
          .lte('active_from', new Date().toISOString())
          .is('active_to', null)
          .limit(1)
          .maybeSingle()

        if (!activePrice) {
          return NextResponse.json(
            { user: null, error: 'El plan no tiene un precio activo' },
            { status: 409 }
          )
        }
      }

      const { data: existingRows, error: existingError } = await supabaseRest<Pick<CMUser, 'id'>[]>(
        `cm_users?select=id&email=eq.${encodeURIComponent(email)}`
      )

      if (existingError) {
        return NextResponse.json(
          { user: null, error: existingError.message || 'Unable to check existing users' },
          { status: 500 }
        )
      }

      if (Array.isArray(existingRows) && existingRows.length > 0) {
        return NextResponse.json({ user: null, error: 'Email already registered' }, { status: 409 })
      }

      const publicAdmin = createAdminClient('public')
      const { data: authUsers, error: authUsersError } =
        await publicAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 })
      if (authUsersError) {
        return NextResponse.json(
          { user: null, error: 'No se pudo validar la cuenta de autenticación' },
          { status: 500 }
        )
      }
      if (
        authUsers.users.some(
          (authUser) => authUser.email?.toLowerCase() === email
        )
      ) {
        return NextResponse.json(
          { user: null, error: 'Este correo ya tiene una cuenta. Inicia sesión.' },
          { status: 409 }
        )
      }

      const passwordHash = await hashPassword(password)
      const verification = createVerificationToken()
      const { data, error } = await supabaseRest<CMUser[]>(
        'cm_users',
        {
          method: 'POST',
          body: {
            email,
            password_hash: passwordHash,
            name,
            role: 'user',
            plan: 'free',
            verification_token_hash: verification.tokenHash,
            verification_sent_at: nowSql(),
          },
        }
      )

      if (error) {
        return NextResponse.json({ user: null, error: error.message }, { status: 500 })
      }

      const user = Array.isArray(data) ? data[0] : null

      if (!user) {
        return NextResponse.json({ user: null, error: 'Unable to create user' }, { status: 500 })
      }

      // A-4: email de verificación. Si falla el envío no bloqueamos el registro
      // (fail-open); el usuario puede pedir reenvío desde el login.
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin
      const sent = await sendVerificationEmail({ email, name, token: verification.token, appUrl })
      if (!sent.ok) {
        console.error('[auth/local] fallo envío email verificación:', sent.error, email)
      }

      const response = wantsHtmlRedirect
        ? NextResponse.redirect(new URL('/app', request.url), { status: 303 })
        : NextResponse.json({ user: sanitizeUser(user), error: null })

      const bridgeError = await bridgeSmarttalkSession(
        request,
        response,
        user,
        email,
        password,
        {
          organizationName,
          billingPhone,
          billingCountryCode,
          selectedPlanId,
        }
      )
      if (bridgeError) {
        return NextResponse.json({ user: null, error: bridgeError }, { status: 500 })
      }

      return response
    }

    if (action === 'getCurrentUser') {
      // A-5: el userId NUNCA viene del body — cualquiera podía pedir el perfil
      // de cualquier usuario. Se usa la cookie de sesión HttpOnly que setea
      // este mismo endpoint en login/register.
      const userId = request.cookies.get(SESSION_KEY)?.value?.trim() || ''
      if (!userId) {
        return NextResponse.json({ user: null, error: null }, { status: 401 })
      }

      const { data, error } = await supabaseRest<CMUser[]>(
        `cm_users?select=*&id=eq.${encodeURIComponent(userId)}`
      )

      if (error) {
        return NextResponse.json({ user: null, error: error.message }, { status: 500 })
      }

      return NextResponse.json({
        user: sanitizeUser(Array.isArray(data) ? data[0] ?? null : null),
        error: null,
      })
    }

    if (action === 'resendVerification') {
      const email = String(body?.email || '').toLowerCase().trim()
      if (!email || !email.includes('@')) {
        return NextResponse.json({ ok: false, error: 'Email inválido' }, { status: 400 })
      }
      const gate = await checkLoginRateLimit(request, email)
      if (!gate.ok) return tooManyAttempts(gate.retryAfterSeconds)

      const { data } = await supabaseRest<(CMUser & { email_verified_at?: string | null })[]>(
        `cm_users?select=id,name,email,email_verified_at&email=eq.${encodeURIComponent(email)}`
      )
      const user = Array.isArray(data) ? data[0] : null
      // Respuesta genérica siempre: no revelamos si el correo existe o ya está verificado.
      if (user && !user.email_verified_at) {
        const verification = createVerificationToken()
        await supabaseRest(`cm_users?id=eq.${encodeURIComponent(user.id)}`, {
          method: 'PATCH',
          body: { verification_token_hash: verification.tokenHash, verification_sent_at: nowSql() },
          prefer: 'return=minimal',
        })
        const appUrl = process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin
        const sent = await sendVerificationEmail({ email, name: user.name || '', token: verification.token, appUrl })
        if (!sent.ok) console.error('[auth/local] fallo reenvío verificación:', sent.error, email)
      }
      return NextResponse.json({ ok: true, error: null })
    }

    return NextResponse.json({ user: null, error: 'Unsupported action' }, { status: 400 })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected auth error'
    return NextResponse.json({ user: null, error: message }, { status: 500 })
  }
}
