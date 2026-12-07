-- 054: dedup de webhooks por hash del payload.
-- Meta reintenta entregas (timeouts, 5xx) y cada reintento creaba una fila
-- nueva en webhook_events → el agente respondía dos veces. El hash
-- sha256(channel + payload) identifica el evento; el upsert con
-- ignoreDuplicates descarta reintentos. El índice debe ser NO parcial:
-- PostgREST no puede inferir índices parciales para ON CONFLICT.
ALTER TABLE smarttalk.webhook_events
  ADD COLUMN IF NOT EXISTS event_hash text;

-- Backfill para filas existentes: hash sintético único (no colisiona con
-- sha256 reales de 64 hex) para poder crear el índice único.
UPDATE smarttalk.webhook_events
SET event_hash = 'legacy:' || id::text
WHERE event_hash IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_webhook_events_hash
  ON smarttalk.webhook_events (event_hash);
