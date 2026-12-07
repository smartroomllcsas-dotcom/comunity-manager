// A-4: confirma el correo de una cuenta local. El link llega por email con un
// token aleatorio; aquí se compara su sha256 contra cm_users.verification_token_hash.
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { hashVerificationToken, VERIFICATION_TOKEN_TTL_MS } from "@/lib/auth/email-verification";

export async function GET(request: NextRequest) {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin;
  const email = (request.nextUrl.searchParams.get("email") || "").toLowerCase().trim();
  const token = (request.nextUrl.searchParams.get("token") || "").trim();
  const fail = () => NextResponse.redirect(`${appUrl}/login?verified=0`);

  if (!email || !/^[0-9a-f]{64}$/.test(token)) return fail();

  const admin = createAdminClient("public");
  const { data: user } = await admin
    .from("cm_users")
    .select("id, email_verified_at, verification_token_hash, verification_sent_at")
    .eq("email", email)
    .maybeSingle();

  if (!user) return fail();
  if (user.email_verified_at) return NextResponse.redirect(`${appUrl}/login?verified=1`);
  if (!user.verification_token_hash || user.verification_token_hash !== hashVerificationToken(token)) return fail();

  const sentAt = user.verification_sent_at ? new Date(user.verification_sent_at).getTime() : 0;
  if (!sentAt || Date.now() - sentAt > VERIFICATION_TOKEN_TTL_MS) return fail();

  const { error } = await admin
    .from("cm_users")
    .update({ email_verified_at: new Date().toISOString(), verification_token_hash: null })
    .eq("id", user.id);
  if (error) return fail();

  return NextResponse.redirect(`${appUrl}/login?verified=1`);
}
