-- 055: contención P0 de auditoría black-box DarkAgent 2026-12-06.
-- C-1: esquema public legacy legible anónimamente (cm_users con hashes bcrypt,
--      cm_clients, cm_scheduled_posts, cm_agents, cm_oauth_states, sars_*).
-- C-2: fuga cross-tenant en smarttalk.ai_agents (USING true) y
--      smarttalk.invitations (read_by_id exponía todas las pendientes).
-- C-3: organizations.plan_id escribible por el cliente (auto-escalada a
--      enterprise verificada en prod).
-- Todo el acceso a cm_*/ac_*/sars_* en el código es server-side con service
-- role (verificado por grep): revocar anon/authenticated no rompe el front.

-- ===== C-1: cerrar public legacy =====

-- Políticas permisivas USING(true) TO public detectadas en prod
DROP POLICY IF EXISTS cm_users_own ON public.cm_users;
DROP POLICY IF EXISTS cm_clients_own ON public.cm_clients;
DROP POLICY IF EXISTS cm_posts_own ON public.cm_scheduled_posts;
DROP POLICY IF EXISTS cm_agents_read ON public.cm_agents;
DROP POLICY IF EXISTS cm_oauth_own ON public.cm_oauth_states;
DROP POLICY IF EXISTS cm_activity_own ON public.cm_activity_log;
DROP POLICY IF EXISTS cm_chat_own ON public.cm_chat_history;
DROP POLICY IF EXISTS cm_pillars_own ON public.cm_content_pillars;
DROP POLICY IF EXISTS cm_lead_agent_settings_all ON public.cm_lead_agent_settings;
DROP POLICY IF EXISTS cm_social_own ON public.cm_social_accounts;
DROP POLICY IF EXISTS cm_wa_template_sends_all ON public.cm_wa_template_sends;
DROP POLICY IF EXISTS cm_wa_templates_all ON public.cm_wa_templates;
DROP POLICY IF EXISTS cm_wa_webhook_events_all ON public.cm_wa_webhook_events;

-- Revocar grants de PostgREST a roles de cliente en todas las tablas legacy
DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    -- r = tablas, v = vistas (las sars_v_* son vistas y también estaban abiertas)
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'm')
      AND c.relname ~ '^(cm_|ac_|sars_)'
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated', t);
  END LOOP;
  FOR t IN
    SELECT c.relname FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
      AND c.relname ~ '^(cm_|ac_|sars_)'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- ===== C-2: tenant isolation en smarttalk =====

-- ai_agents: USING(true) dejaba leer prompts de otros tenants
DROP POLICY IF EXISTS ai_agents_all ON smarttalk.ai_agents;
DROP POLICY IF EXISTS ai_agents_tenant ON smarttalk.ai_agents;
DROP POLICY IF EXISTS ai_agents_service ON smarttalk.ai_agents;
CREATE POLICY ai_agents_tenant ON smarttalk.ai_agents
  FOR ALL TO authenticated
  USING (organization_id = smarttalk.get_agent_org_id())
  WITH CHECK (organization_id = smarttalk.get_agent_org_id());
CREATE POLICY ai_agents_service ON smarttalk.ai_agents
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- invitations: read_by_id exponía email+rol de TODAS las invitaciones
-- pendientes a cualquier usuario. El flujo de aceptar invitación va por
-- server action con service role (invite/[token]/actions.ts): no se necesita.
DROP POLICY IF EXISTS invitations_read_by_id ON smarttalk.invitations;

-- ===== C-3: plan_id (y campos de billing/estado) fuera del alcance del cliente =====
-- El front solo escribe: nombre/horario (settings/organization), ids de
-- WhatsApp + access_token pegado por el usuario (settings/whatsapp) y
-- contacto de billing. plan_id/is_active/billing_enforcement_mode/
-- onboarding_status solo se mueven server-side (service role / webhook pago).
REVOKE UPDATE ON smarttalk.organizations FROM anon, authenticated;
GRANT UPDATE (
  name,
  business_hours,
  whatsapp_phone_number_id,
  whatsapp_business_account_id,
  access_token,
  billing_email,
  billing_phone,
  billing_country_code
) ON smarttalk.organizations TO authenticated;
