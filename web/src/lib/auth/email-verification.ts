// A-4: verificación de email para cuentas locales. El token viaja en el link
// y en DB solo se guarda su sha256 (un dump de cm_users no permite verificar).

import { createHash, randomBytes } from "crypto";
import { sendEmail } from "@/lib/notify/email-resend";

export const VERIFICATION_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Gracia para cuentas nuevas sin verificar: cubre el onboarding completo.
export const UNVERIFIED_LOGIN_GRACE_MS = 48 * 60 * 60 * 1000;

export function createVerificationToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("hex");
  return { token, tokenHash: hashVerificationToken(token) };
}

export function hashVerificationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function sendVerificationEmail(params: {
  email: string;
  name: string;
  token: string;
  appUrl: string;
}): Promise<{ ok: boolean; error?: string }> {
  const url = `${params.appUrl}/api/auth/verify-email?email=${encodeURIComponent(params.email)}&token=${params.token}`;
  const result = await sendEmail({
    to: params.email,
    subject: "Confirma tu correo — Community Manager",
    html: `
      <div style="font-family:system-ui,sans-serif;max-width:520px;margin:0 auto;padding:24px">
        <h2 style="color:#111">Hola ${escapeHtml(params.name)},</h2>
        <p>Confirma tu correo para mantener tu cuenta activa:</p>
        <p style="margin:28px 0">
          <a href="${url}" style="background:#2563eb;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:600">Confirmar correo</a>
        </p>
        <p style="color:#666;font-size:13px">El enlace vence en 7 días. Si no creaste esta cuenta, ignora este mensaje.</p>
      </div>`,
    text: `Confirma tu correo: ${url}`,
  });
  return result.ok ? { ok: true } : { ok: false, error: result.error };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}
