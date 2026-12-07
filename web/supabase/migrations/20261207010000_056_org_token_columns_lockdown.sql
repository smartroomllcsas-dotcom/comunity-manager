-- A-3: access_token y access_token_ciphertext de smarttalk.organizations eran
-- legibles por cualquier miembro de la org vía PostgREST (select=*). Pasamos de
-- grant de tabla a grant por columna: todo menos los tokens de WhatsApp.
-- webhook_verify_token queda legible: la UI de settings lo muestra para
-- configurar el webhook en Meta (es un secreto compartido de bajo riesgo).
-- service_role no se toca (lo usan los crons y el server).
--
-- ROLLBACK: GRANT SELECT ON smarttalk.organizations TO authenticated, anon;

REVOKE SELECT ON smarttalk.organizations FROM authenticated;
REVOKE SELECT ON smarttalk.organizations FROM anon;

GRANT SELECT (
  id, name, whatsapp_phone_number_id, whatsapp_business_account_id,
  webhook_verify_token, business_hours, created_at, plan_id, trial_ends_at,
  is_active, cm_client_id, billing_enforcement_mode, preferred_payment_gateway,
  renewal_mode, billing_email, billing_phone, billing_country_code,
  onboarding_plan_id, onboarding_status
) ON smarttalk.organizations TO authenticated;
