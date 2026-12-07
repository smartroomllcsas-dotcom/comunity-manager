-- A-4: verificación de email para cuentas locales (public.cm_users).
-- Los usuarios existentes quedan verificados (backfill) — solo aplica a nuevos.
-- ROLLBACK: basta con no exigirla en código; las columnas pueden quedarse.

ALTER TABLE public.cm_users
  ADD COLUMN IF NOT EXISTS email_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS verification_token_hash text,
  ADD COLUMN IF NOT EXISTS verification_sent_at timestamptz;

UPDATE public.cm_users SET email_verified_at = now() WHERE email_verified_at IS NULL;
