# Seguridad — Rondas 1 y 2 (2026-12-07)

Fixes de las auditorías **Codex** + **DarkAgent (black-box)** sobre www.comunitymanager.io.
Backups de originales y rollback detallado: `backups/sec-20261207/` (gitignored, solo local).

## Estado

| Ronda | Commit | Deploy | Contenido |
|---|---|---|---|
| 1 | `dfd14f3` | ✅ prod | Todos los P0 + A-1, A-5, M-1, M-2, M-3, C-4 |
| 2 | `cdda30b` | ✅ prod (Ready, auto-promote) | A-3, A-4, A-6, A-7, A-8 + limpieza cuentas |

Migraciones aplicadas en prod (standby-smartmedia-db): **056, 057, 058**.

## Ronda 2 — detalle

### A-3 — Secretos en `select *`
Columnas sensibles fuera de selects amplios; mig 056. Residual corregido:
`settings/whatsapp/page.tsx` usaba `maskToken` borrado → `MASKED_TOKEN_PLACEHOLDER`.

### A-4 — Verificación de email + password policy
- `lib/auth/password-policy.ts`: mínimo 10 caracteres (server-side en auth/local).
- `lib/auth/email-verification.ts` + `/api/auth/verify-email`: verificación obligatoria,
  reenvío desde login ("Reenviar correo de verificación", respuesta siempre genérica).
- Mig 057: backfill de 14 usuarios existentes como verificados.
- Formularios: login y registro actualizados (min 10 en registro).
- NO tocado: cambio de contraseña en `settings/security` (usa GoTrue `updateUser`, otro sistema).

### A-6 — Captcha Turnstile (DORMANTE)
- `lib/auth/turnstile.ts` (server, fail-open sin secret o timeout CF 7s) +
  `components/TurnstileWidget.tsx` (render explícito, no se muestra sin site key).
- Integrado en login + registro → `/api/auth/local` valida token en `login`/`register`.
- CSP Report-Only: `challenges.cloudflare.com` agregado a script-src y frame-src.
- **Inactivo hasta poner env vars** (ver Pendientes).

### A-7 — SRI para Facebook SDK
**No viable**: Meta actualiza `sdk.js` in-place sin versionar; un hash fijo rompería el SDK
en cada release. Mitigación aplicada y documentada en `FacebookSDK.tsx`: CSP script-src
limitado a connect.facebook.net + `crossOrigin="anonymous"`.

### A-8 — Límites de plan bypasseables vía PostgREST
Gap real: policies `FOR ALL` + grants INSERT permitían crear recursos directo vía REST,
saltando `checkBillingFeature`/`reserveBillingCapacity`. Fix mig 058:
`REVOKE INSERT, TRUNCATE, REFERENCES, TRIGGER` a authenticated/anon en
contacts, channels, invitations, agents, ai_agents, chatbot_flows (smarttalk + public).
`broadcasts` conserva INSERT (la UI crea borradores; el límite se aplica en
`/api/broadcasts/send`). Toda inserción legítima ya era server-side (createAdminClient).
Rollback: `GRANT INSERT ON <tabla> TO authenticated;` + `NOTIFY pgrst, 'reload schema';`

### Limpieza de cuentas de auditoría (IRREVERSIBLE)
- 1ª pasada: 5 auth.users (`audit.ca1f26711f@` + 4 `test-audit-*@example.com`) + org AuditOrg.
- 2ª pasada: `qa2test@gmail.com` + org "Agencia test 2" (98bd0b2c-…), que contenía
  **10.001 contacts** creados por las pruebas de límites, 1 agent, 1 checkout_session,
  templates/broadcasts/subscription_events. Borrado transaccional con DO block
  multi-pasada sobre las FKs de `smarttalk.organizations`.

## ⚠️ PENDIENTES

1. **Activar Turnstile** — requiere cuenta Cloudflare de Leonel (no existe API token en
   PC/vault/VPS; el widget de CG Moda no admite este dominio):
   1. dash.cloudflare.com → Turnstile → Add widget → `comunitymanager.io` (+ www), modo Managed.
   2. Desde `web/`:
      `npx vercel env add NEXT_PUBLIC_TURNSTILE_SITE_KEY production --scope cg-moda`
      `npx vercel env add TURNSTILE_SECRET_KEY production --scope cg-moda`
   3. `npx vercel --prod --scope cg-moda`
   - Mientras tanto: captcha dormido, cero impacto. Rollback = quitar env vars + redeploy.
2. **CSP a enforced** — hoy es `Content-Security-Policy-Report-Only`. Observar violaciones
   en consola unas semanas y luego pasar a enforced (idealmente con nonces, quitando
   unsafe-inline/eval).
3. **Plugin Codex roto** en esta máquina (SetTokenInformation 1344) — la segunda opinión
   de la ronda 2 se hizo directo; reparar si se quiere review externo.

## Rollback general
- Punto de retorno ronda 2: `git revert`/checkout a `dfd14f3`.
- Originales + instrucciones por hallazgo: `backups/sec-20261207/ROLLBACK.md`.
- Mig 058 reversible con GRANTs (arriba). Migs 056/057 y la limpieza de cuentas: ver ROLLBACK.md
  (limpieza es irreversible).
