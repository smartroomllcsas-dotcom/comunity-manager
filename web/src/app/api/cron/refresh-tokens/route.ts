import { NextRequest } from "next/server";
import { refreshExpiringTokens } from "@/lib/whatsapp/token-manager";
import { refreshExpiringAdsTokens } from "@/lib/meta/ads-connection";
import { createAdminClient } from "@/lib/supabase/admin";
import { alertErroredChannelsIfAny } from "@/lib/smarttalk/channel-error-alert";
import { alertExpiringTokensIfAny } from "@/lib/smarttalk/token-expiry-alert";

// Vercel Cron or external cron calls this endpoint daily
export async function GET(request: NextRequest) {
  // Verify cron secret to prevent unauthorized access
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;

  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await refreshExpiringTokens();
    const adsResult = await refreshExpiringAdsTokens();

    // Retention: los states de OAuth caducan a la hora (los callbacks ya no los
    // aceptan); borrar los >24h evita que se acumulen (la auditoría encontró 67).
    const { count: oauthStatesDeleted } = await createAdminClient("public")
      .from("cm_oauth_states")
      .delete({ count: "exact" })
      .lt("created_at", new Date(Date.now() - 24 * 3600 * 1000).toISOString());
    // Tras el refresh, alerta si algún canal quedó en status=error (token no refreshable, credenciales inválidas, etc).
    const alert = await alertErroredChannelsIfAny();
    const expiryAlert = await alertExpiringTokensIfAny();
    return Response.json({
      success: true,
      ...result,
      ...adsResult,
      oauthStatesDeleted: oauthStatesDeleted ?? 0,
      channelErrorAlert: alert,
      tokenExpiryAlert: expiryAlert,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Token refresh failed" },
      { status: 500 }
    );
  }
}
