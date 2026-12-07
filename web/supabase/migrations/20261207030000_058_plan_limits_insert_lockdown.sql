-- A-8: los límites de plan se validan en las rutas API (checkBillingFeature /
-- reserveBillingCapacity), pero las policies FOR ALL + grants de INSERT
-- permitían crear recursos directo vía PostgREST saltándose esos checks.
-- Fix: la creación de recursos limitables queda solo para service_role
-- (todas las inserciones legítimas ya son server-side con createAdminClient).
-- broadcasts conserva INSERT: la UI crea borradores directo y el límite se
-- aplica en /api/broadcasts/send.
-- ROLLBACK: GRANT INSERT ON <tabla> TO authenticated; + NOTIFY pgrst.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'smarttalk.contacts',
    'smarttalk.channels',
    'smarttalk.invitations',
    'smarttalk.agents',
    'smarttalk.ai_agents',
    'smarttalk.chatbot_flows',
    'public.contacts',
    'public.channels',
    'public.agents'
  ] LOOP
    EXECUTE format('REVOKE INSERT, TRUNCATE, REFERENCES, TRIGGER ON %s FROM authenticated, anon', t);
  END LOOP;

  -- TRUNCATE/REFERENCES/TRIGGER nunca deben estar en manos del cliente.
  EXECUTE 'REVOKE TRUNCATE, REFERENCES, TRIGGER ON smarttalk.broadcasts FROM authenticated, anon';
END $$;

NOTIFY pgrst, 'reload schema';
