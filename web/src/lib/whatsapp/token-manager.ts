import { createAdminClient } from "@/lib/supabase/admin";
import { encryptToken, resolveToken } from "@/lib/auth/token-crypto";

const WA_API_VERSION = process.env.WHATSAPP_API_VERSION || "v21.0";
const GRAPH_URL = `https://graph.facebook.com/${WA_API_VERSION}`;

/**
 * Exchange a short-lived token for a long-lived token (60 days)
 * Called right after Embedded Signup OAuth flow
 */
export async function exchangeForLongLivedToken(shortLivedToken: string): Promise<{
  access_token: string;
  token_type: string;
  expires_in: number; // seconds
}> {
  const appId = process.env.NEXT_PUBLIC_FACEBOOK_APP_ID;
  const appSecret = process.env.FACEBOOK_APP_SECRET;

  if (!appId || !appSecret) {
    throw new Error("Facebook App credentials not configured");
  }

  // POST con body: el secret y el token no deben viajar en la URL (logs de proxies).
  const response = await fetch(`${GRAPH_URL}/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "fb_exchange_token",
      client_id: appId,
      client_secret: appSecret,
      fb_exchange_token: shortLivedToken,
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    const error = await response.json();
    throw new Error(`Token exchange failed: ${JSON.stringify(error)}`);
  }

  return response.json();
}

/**
 * Subscribe a WABA to the app to receive webhooks
 * Must be called after connecting a new WhatsApp channel
 */
export async function subscribeWABAToApp(wabaId: string, accessToken: string): Promise<void> {
  const response = await fetch(
    `${GRAPH_URL}/${wabaId}/subscribed_apps`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (!response.ok) {
    const error = await response.json();
    throw new Error(`WABA subscription failed: ${JSON.stringify(error)}`);
  }
}

/**
 * Register a phone number for WhatsApp messaging
 * Required before a phone number can send/receive messages
 */
export async function registerPhoneNumber(phoneNumberId: string, accessToken: string): Promise<void> {
  const response = await fetch(
    `${GRAPH_URL}/${phoneNumberId}/register`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        pin: "000000" // 6-digit PIN for two-step verification
      }),
    }
  );

  if (!response.ok) {
    const error = await response.json();
    // Don't throw if already registered
    if (!JSON.stringify(error).includes("already registered")) {
      throw new Error(`Phone registration failed: ${JSON.stringify(error)}`);
    }
  }
}

/**
 * Get phone numbers for a WABA
 */
export async function getWABAPhoneNumbers(wabaId: string, accessToken: string): Promise<Array<{
  id: string;
  display_phone_number: string;
  verified_name: string;
  quality_rating: string;
}>> {
  const response = await fetch(
    `${GRAPH_URL}/${wabaId}/phone_numbers`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );

  if (!response.ok) {
    throw new Error("Failed to get phone numbers");
  }

  const data = await response.json();
  return data.data || [];
}

type RefreshableChannel = {
  id: string;
  access_token: string | null;
  access_token_ciphertext: string | null;
  organization_id: string;
  name: string | null;
  type: string;
  status: string;
  meta_business_id: string | null;
};

type MetaPage = {
  id: string;
  access_token?: string;
  instagram_business_account?: { id: string } | null;
};

/**
 * Recuperación para canales Meta (messenger/instagram) cuyo token ya venció y
 * no puede renovarse con fb_exchange_token: deriva un page token fresco usando
 * el token de system user (no expira) de un canal whatsapp_business_api activo
 * de la misma organización. Incidente 2026-12-06: canales caían a `error` sin
 * salida porque el cron solo miraba canales `active` con token vigente.
 */
async function recoverPageTokenViaSystemUser(
  admin: ReturnType<typeof createAdminClient>,
  channel: RefreshableChannel
): Promise<string | null> {
  if (!channel.meta_business_id) return null;
  if (channel.type !== "facebook_messenger" && channel.type !== "instagram") return null;

  const { data: siblings } = await admin
    .from("channels")
    .select("id, access_token, access_token_ciphertext")
    .eq("organization_id", channel.organization_id)
    .eq("type", "whatsapp_business_api")
    .eq("status", "active")
    .is("token_expires_at", null);

  for (const sibling of siblings ?? []) {
    const systemToken = resolveToken(sibling.access_token_ciphertext, sibling.access_token);
    if (!systemToken) continue;

    const response = await fetch(
      `${GRAPH_URL}/me/accounts?fields=id,access_token,instagram_business_account%7Bid%7D&limit=100`,
      {
        headers: { Authorization: `Bearer ${systemToken}` },
        signal: AbortSignal.timeout(15_000),
      }
    );
    if (!response.ok) continue;

    const pages: MetaPage[] = (await response.json())?.data ?? [];
    const match = pages.find((page) =>
      channel.type === "facebook_messenger"
        ? page.id === channel.meta_business_id
        : page.instagram_business_account?.id === channel.meta_business_id
    );
    if (match?.access_token) return match.access_token;
  }

  return null;
}

/**
 * Refresh tokens for all channels expiring within 7 days, plus recovery for
 * channels already in `error` (expired tokens). Called by the cron job endpoint.
 */
export async function refreshExpiringTokens(): Promise<{
  refreshed: number;
  recovered: number;
  failed: number;
  errors: string[];
}> {
  const admin = createAdminClient();
  const sevenDaysFromNow = new Date();
  sevenDaysFromNow.setDate(sevenDaysFromNow.getDate() + 7);

  const SELECT_COLS =
    "id, access_token, access_token_ciphertext, organization_id, name, type, status, meta_business_id";

  // Canales activos con token por vencer (<7 días). OR() cubre cifrado y legacy plano.
  const { data: expiring } = await admin
    .from("channels")
    .select(SELECT_COLS)
    .eq("status", "active")
    .or("access_token.not.is.null,access_token_ciphertext.not.is.null")
    .not("token_expires_at", "is", null)
    .lt("token_expires_at", sevenDaysFromNow.toISOString());

  // Canales caídos por token: se reintentan en cada corrida (antes quedaban
  // excluidos para siempre al salir de status=active).
  const { data: errored } = await admin
    .from("channels")
    .select(SELECT_COLS)
    .eq("status", "error")
    .in("type", ["facebook_messenger", "instagram", "whatsapp_cloud_api"]);

  const channels: RefreshableChannel[] = [...(expiring ?? []), ...(errored ?? [])];

  if (channels.length === 0) {
    return { refreshed: 0, recovered: 0, failed: 0, errors: [] };
  }

  let refreshed = 0;
  let recovered = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const channel of channels) {
    try {
      const currentToken = resolveToken(channel.access_token_ciphertext, channel.access_token);

      let newToken: string | null = null;
      let expiresAtIso: string | null = null;

      if (currentToken) {
        try {
          const result = await exchangeForLongLivedToken(currentToken);
          newToken = result.access_token;
          const expiresAt = new Date();
          expiresAt.setSeconds(expiresAt.getSeconds() + result.expires_in);
          expiresAtIso = expiresAt.toISOString();
        } catch {
          // Token ya vencido/ inválido: fb_exchange_token no sirve; intentar recovery.
        }
      }

      if (!newToken) {
        // Page token derivado de system user: no expira → token_expires_at null
        // (el cron deja de vigilarlo, que es lo correcto para tokens no expirables).
        newToken = await recoverPageTokenViaSystemUser(admin, channel);
        if (newToken) recovered++;
      }

      if (!newToken) {
        throw new Error("token no renovable (exchange falló y sin recovery disponible)");
      }

      await admin
        .from("channels")
        .update({
          access_token: null,
          access_token_ciphertext: encryptToken(newToken),
          token_expires_at: expiresAtIso,
          status: "active" as const,
        })
        .eq("id", channel.id);

      if (expiresAtIso) refreshed++;
    } catch (error) {
      failed++;
      errors.push(`Channel ${channel.id} (${channel.name}): ${error instanceof Error ? error.message : "Unknown error"}`);

      // Marcar error solo si estaba active; los que ya están en error se
      // reintentan en la próxima corrida sin cambiar de estado.
      if (channel.status === "active") {
        await admin
          .from("channels")
          .update({ status: "error" as const })
          .eq("id", channel.id);
      }
    }
  }

  return { refreshed, recovered, failed, errors };
}
