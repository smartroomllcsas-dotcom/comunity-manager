// A-6: Cloudflare Turnstile en login/registro. Gated por env: sin
// TURNSTILE_SECRET_KEY el check se omite (fail-open deliberado para no
// bloquear prod si se retira la key). Con key presente, token inválido = 403.

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export function turnstileEnabled(): boolean {
  return Boolean(process.env.TURNSTILE_SECRET_KEY);
}

export async function verifyTurnstileToken(
  token: string | undefined | null,
  remoteIp?: string | null
): Promise<{ ok: boolean; error?: string }> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return { ok: true };
  if (!token || typeof token !== "string" || token.length > 2048) {
    return { ok: false, error: "Completa la verificación de seguridad." };
  }

  try {
    const body = new URLSearchParams({ secret, response: token });
    if (remoteIp) body.set("remoteip", remoteIp);
    const res = await fetch(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(7000),
    });
    const data = (await res.json()) as { success?: boolean; "error-codes"?: string[] };
    if (data.success) return { ok: true };
    return { ok: false, error: "Verificación de seguridad fallida. Recarga la página e intenta de nuevo." };
  } catch {
    // Si Cloudflare no responde, no dejamos a los usuarios fuera del login.
    return { ok: true };
  }
}
