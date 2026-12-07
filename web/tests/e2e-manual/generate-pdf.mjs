// Generate a comprehensive setup PDF for Community OS.
// Output: C:\Users\Leonel\Desktop\Community-OS-Setup-Completo.pdf
import { chromium } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_PDF = path.join(os.homedir(), 'Desktop', 'Community-OS-Setup-Completo.pdf');
const OUT_HTML = path.join(HERE, 'setup-doc.html');

// Env vars currently set in Vercel prod (from vercel env ls production)
const VERCEL_SET = new Set([
  'ANTHROPIC_API_KEY', 'APPROVAL_HMAC_SECRET', 'BILLING_ATOMIC_QUOTA_MODE', 'BILLING_ENFORCEMENT_MODE',
  'BILLING_GRACE_DAYS', 'BRAIN_INGEST_ORG_IDS', 'CRON_SECRET', 'EPAYCO_CUSTOMER_ID', 'EPAYCO_P_KEY',
  'EPAYCO_PRIVATE_KEY', 'EPAYCO_TEST', 'FACEBOOK_APP_SECRET', 'INNGEST_EVENT_KEY', 'INNGEST_SIGNING_KEY',
  'INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET', 'LEONEL_ORG_IDS', 'META_APP_ID', 'META_APP_SECRET',
  'META_FACEBOOK_CONFIG_ID', 'META_GRAPH_VERSION', 'META_IG_APP_ID', 'META_IG_APP_SECRET',
  'META_WEBHOOK_VERIFY_TOKEN', 'NEXT_PUBLIC_APP_URL', 'NEXT_PUBLIC_DB_PROVIDER',
  'NEXT_PUBLIC_EPAYCO_PUBLIC_KEY', 'NEXT_PUBLIC_FACEBOOK_APP_ID', 'NEXT_PUBLIC_FACEBOOK_CONFIG_ID',
  'NEXT_PUBLIC_INSTAGRAM_LOGIN_URL', 'NEXT_PUBLIC_META_APP_ID', 'NEXT_PUBLIC_META_CONFIG_ID',
  'NEXT_PUBLIC_META_GRAPH_VERSION', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_WHATSAPP_CONFIG_ID', 'PAYMENT_AUTO_RENEWAL_APPROVED', 'PAYMENT_ENVIRONMENT',
  'PAYMENT_GATEWAY_DEFAULT', 'PAYMENT_RENEWAL_MODE', 'RESEND_API_KEY', 'RESEND_FROM_EMAIL',
  'RESPOND_IO_API_BASE', 'SKILLS_MODE', 'SKILLS_SOURCE', 'SUPABASE_ANON_KEY', 'SUPABASE_JWT_SECRET',
  'SUPABASE_SERVICE_ROLE_KEY', 'TOKEN_ENCRYPTION_KEY', 'WAHA_API_KEY', 'WAHA_BASE_URL',
  'WAHA_WEBHOOK_HMAC_SECRET', 'WHATSAPP_API_VERSION', 'WHATSAPP_APP_SECRET', 'WHATSAPP_WEBHOOK_VERIFY_TOKEN',
]);

const check = (v) => VERCEL_SET.has(v);
const badge = (envs) => {
  if (!envs || envs.length === 0) return '<span class="badge live">LIVE — sin claves</span>';
  const missing = envs.filter((e) => !check(e));
  if (missing.length === 0) return '<span class="badge live">LIVE — todo configurado</span>';
  if (missing.length === envs.length) return `<span class="badge pending">Pendiente — falta ${missing.length}</span>`;
  return `<span class="badge partial">Parcial — falta ${missing.length}/${envs.length}</span>`;
};
const envList = (envs) => envs && envs.length
  ? `<ul class="envs">${envs.map((e) => `<li><code>${e}</code> ${check(e) ? '✅' : '❌'}</li>`).join('')}</ul>`
  : '<em class="muted">Sin claves requeridas</em>';

const MODULES = [
  // OPERATE
  { group: 'Operate', name: 'Home', path: '/es/os', purpose: 'Dashboard raíz: pulso del OS, salud, actividad reciente, quick actions.', how: 'ConnectorBars (SVG status por conector), HealthMeter (score 0-100 ponderado connectors/agents/goals), HomeSocialGraph, ActivityFeed, PulseCards.', envs: [], data: 'Fetch real: agents, activity (últimas 20), connectors, goals. Todo desde Supabase.', ready: true },
  { group: 'Operate', name: 'Comms', path: '/es/os/comms', purpose: 'Bandeja unificada de mensajes de todos los canales.', how: 'CommsTabs con 7 lanes (WhatsApp/Messenger/Instagram/Email/Slack/Phone/Todo), unread count real, threading collapsible, priority badge. Polling SWR cada 30s.', envs: [], data: 'Query `smarttalk.channels` + `conversations` + `messages` filtrado por brand_id. Los canales meta ya están conectados (Smart Sends, Moda Style, etc).', ready: true },
  { group: 'Operate', name: 'Funnel', path: '/es/os/funnel', purpose: 'Visualización del embudo de conversión con radial graph.', how: 'FunnelRadial + FunnelNodeCard + FunnelSpace. 3 stages configurables.', envs: ['ATTIO_API_KEY', 'GHL_API_KEY', 'TRAKYO_API_KEY', 'META_ADS_ACCESS_TOKEN'], data: 'Sin claves usa seed. Con claves suma journeys de Attio + touchpoints de Trakyo + campañas de Meta Ads.', ready: false },
  { group: 'Operate', name: 'Workflows', path: '/es/os/workflows', purpose: 'Mapa visual de automatizaciones (Zapier/Make/n8n/custom).', how: 'WorkflowMap con selector, per-kind legend, edges y stat bar. ToolBrandLogo con paleta de 17 tools.', envs: [], data: 'Tabla `os_workflows` (ya existe). Rutas hijas: `/workflows/new`, `/workflows/[id]/edit`.', ready: true },
  { group: 'Operate', name: 'Social', path: '/es/os/social', purpose: 'Dashboard social: seguidores, share, DM inbox de Instagram.', how: 'SocialStatStrip + AudiencePie + InstagramDmInbox. Follower tracking histórico.', envs: ['ZERNIO_API_KEY', 'BEEHIIV_API_KEY'], data: 'Sin claves usa fixture. Con Zernio jala accounts+posts reales.', ready: false },
  { group: 'Operate', name: 'Content', path: '/es/os/content', purpose: '⭐ STACK COMPLETO DE CREACIÓN — editor multi-plataforma + AI writer + calendar + pillars + drafts.', how: 'EditorialPipeline (kanban Drafts/Scheduled/Published) + PostComposerPro (7 platforms live preview) + AiWriterPanel (SSE Claude) + ContentCalendar (mes/semana drag-drop) + PillarsManager (CRUD) + DraftManager (search).', envs: ['ANTHROPIC_API_KEY', 'ZERNIO_API_KEY'], data: 'Drafts en `smarttalk.os_content_drafts` (creada). Pillars en `cm_content_pillars`. Scheduled posts en `cm_scheduled_posts`. AI writer live con ANTHROPIC_API_KEY ya seteado. Publishing real necesita OAuth de cada plataforma o Zernio.', ready: true, hasCreator: true },
  { group: 'Operate', name: 'Finances', path: '/es/os/finances', purpose: '⭐ CONECTORES BANCARIOS + KPIs — Stripe/Wise/FanBasis/Ledger.', how: 'IncomeCard + SharePie + ExpenseChart (SVG puro) + StatementUploader (CSV drag-drop parser). KPIs MTD: Ingresos/Gastos/Neto.', envs: ['STRIPE_SECRET_KEY', 'WISE_API_TOKEN', 'FANBASIS_LC_KEY', 'FANBASIS_VANTAGE_KEY'], data: 'Sin claves: solo funciona el upload CSV manual (ledger local en `smarttalk.finance_transactions`). Con claves: pulls automáticos.', ready: false, hasFinance: true },
  { group: 'Operate', name: 'Goals', path: '/es/os/goals', purpose: 'Objetivos OKR con métricas y progreso.', how: 'GoalsGrid con métricas + % progreso.', envs: [], data: 'Tabla `os_goals` en Supabase.', ready: true },
  // AGENTS
  { group: 'Agents', name: 'Agents', path: '/es/os/agents', purpose: 'Roster de agentes IA (auto-responder, lead-qualifier, content-writer, etc).', how: 'AgentRoster + AgentDetailPanel + 8 templates (LIVE + IDLE + TEMPLATE).', envs: ['ANTHROPIC_API_KEY'], data: 'Tabla `os_agents`. Templates hardcoded en `os_agent_templates`.', ready: true },
  { group: 'Agents', name: 'Tasks', path: '/es/os/tasks', purpose: 'Kanban de tareas alimentadas por agentes.', how: 'TaskBoard 3 columnas (To Do/In Progress/Done) con drag-drop optimista, filtro por agente, polling 6s.', envs: [], data: 'Tabla `smarttalk.os_tasks` (creada) con RLS + trigger updated_at.', ready: true },
  { group: 'Agents', name: 'Skills', path: '/es/os/skills', purpose: '⭐ CATÁLOGO DE 2953 SKILLS — cards clickeables con SKILL.md renderizado.', how: 'Grid virtualizado @tanstack/react-virtual (5 cols responsive), search + filter categoría, Drawer con react-markdown + remark-gfm. Chips destacados Spec/Build/Review.', envs: ['SKILLS_SOURCE'], data: 'Prod: modo snapshot lee `public/skills-index.json` (2953 entries) + `public/skills-md/{name}.md` (2580 files, 30 MB). Local dev: modo local lee `~/.claude/skills/`.', ready: true, hasSkills: true },
  { group: 'Agents', name: 'Org Chart', path: '/es/os/org', purpose: 'Jerarquía organizacional: operator → conductor → pilares → workers.', how: 'HierarchyTree + AgentPill + VentureDots.', envs: [], data: 'Config estática de la estructura del OS.', ready: true },
  // INTELLIGENCE
  { group: 'Intelligence', name: 'G-Brain', path: '/es/os/brain', purpose: 'Grafo de conocimiento visualizado (nodes/edges).', how: 'BrainGraphView + BrainCore + Neural graph con SVG.', envs: ['OPENAI_API_KEY', 'OBSIDIAN_VAULT_PATH'], data: 'Tablas `os_knowledge_nodes` + `os_knowledge_edges`. Con Obsidian env local, indexa notas del vault.', ready: false },
  { group: 'Intelligence', name: 'Intelligence', path: '/es/os/intelligence', purpose: 'Dashboard AI signals: tokens usados, costos, insights recientes.', how: '3 columnas: AI Signals | BrainCore+NeuralGraph | Recent insights. Métricas de `os_agent_runs`.', envs: ['ANTHROPIC_API_KEY'], data: 'Ya funciona (ANTHROPIC_API_KEY seteada).', ready: true },
  // SYSTEM
  { group: 'System', name: 'Connections', path: '/es/os/integrations', purpose: '20 conectores con status honesto (live/configured/not_configured).', how: 'ConnectionCard por conector agrupados en 6 categorías. ApiKeys section (masked reveal/rotate stub). probeAll() ejecuta 20 probes paralelos.', envs: [], data: 'Cada conector es su propio adapter. Ver sección "Connectors inventario" abajo.', ready: true },
  { group: 'System', name: 'Roadmap', path: '/es/os/roadmap', purpose: 'Roadmap Kanban por quarters (Q3-2026/Q4/Q1-2027).', how: 'PhaseCard + QuarterColumn.', envs: [], data: 'Tabla `phases` (estática por ahora).', ready: true },
  { group: 'System', name: 'Analytics', path: '/es/os/analytics', purpose: 'Dashboard analytics: trending, top posts, cohorts, real-time metrics.', how: 'SocialDashboard + MetricTiles + AreaChart + filtros avanzados.', envs: ['BEEHIIV_API_KEY', 'ZERNIO_API_KEY'], data: 'Sin claves usa fixture. Con claves suma métricas reales.', ready: false },
  { group: 'System', name: 'Reference', path: '/es/os/reference', purpose: 'Modelo de referencia: dominios y conceptos del OS.', how: 'DomainCard + ItemList — 4 concept cards con ejemplos.', envs: [], data: 'Contenido estático.', ready: true },
  { group: 'System', name: 'Observability', path: '/es/os/observability', purpose: 'Streams de actividad: qué hace el sistema en tiempo real.', how: 'Activity streams monitoring UI.', envs: [], data: 'Tabla `os_activity`.', ready: true },
  { group: 'System', name: 'System', path: '/es/os/system', purpose: 'System health + Feature flags + Danger zone.', how: 'System Health cards (Next version, Supabase URL, container status). Feature Flags read-only toggles. Danger Zone (Purge cache, Rebuild index — stubs).', envs: [], data: 'Health endpoint verifica el server Tailscale.', ready: true },
  // VARIANTS
  { group: 'Variants', name: 'Personas', path: '/es/os/personas', purpose: 'Templates de personas (Glamping activo, e-commerce, agency, coach).', how: 'PersonasViewer + PersonaTemplate.', envs: [], data: '4 templates hardcoded.', ready: true },
  { group: 'Variants', name: 'Variants', path: '/es/os/variants', purpose: 'A/B testing / experiments list.', how: 'Cards con nombre variant, hipótesis, sample size, status (draft/running/won/lost).', envs: [], data: 'Mock por ahora, tabla `os_experiments` no existe aún.', ready: true },
];

const CONNECTORS = [
  // CM channels (5)
  { id: 'meta', label: 'Meta / Facebook', kind: 'webhook', envs: ['META_APP_ID', 'META_APP_SECRET', 'META_WEBHOOK_VERIFY_TOKEN'], note: 'Facebook Messenger channels. Lee `smarttalk.channels` type=facebook_messenger. 4 canales activos (Smart Sends Express, Moda Style Cg, etc).' },
  { id: 'instagram', label: 'Instagram', kind: 'oauth', envs: ['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET'], note: 'Instagram Business messages. 4 canales activos.' },
  { id: 'waha', label: 'WhatsApp (WAHA)', kind: 'webhook', envs: ['WAHA_BASE_URL', 'WAHA_API_KEY', 'WAHA_WEBHOOK_HMAC_SECRET'], note: 'WhatsApp Business API vía WAHA. 1 canal activo (Smart Sends).' },
  { id: 'webhooks', label: 'Meta Webhooks', kind: 'webhook', envs: ['META_WEBHOOK_VERIFY_TOKEN'], note: 'Endpoint receptor de eventos de Meta. Cuenta 9 endpoints activos.' },
  { id: 'cron', label: 'Vercel Cron', kind: 'cron', envs: ['CRON_SECRET'], note: 'Sentinel de todas las rutas de cron. Ya LIVE.' },
  // FounderOS-stubs (5)
  { id: 'slack', label: 'Slack', kind: 'oauth', envs: ['SLACK_BOT_TOKEN', 'SLACK_CLIENT_SECRET'], note: 'OAuth Slack workspace. Endpoint `/api/os/connectors/slack/authorize`.' },
  { id: 'notion', label: 'Notion', kind: 'oauth', envs: ['NOTION_CLIENT_ID', 'NOTION_CLIENT_SECRET'], note: 'OAuth workspace de Notion. Endpoint `/api/os/connectors/notion/authorize`.' },
  { id: 'stripe', label: 'Stripe', kind: 'apikey', envs: ['STRIPE_SECRET_KEY'], note: 'Pagos + balance MTD. Guarda en `os_connectors.config.api_key`.' },
  { id: 'gmail-imap', label: 'Gmail (IMAP)', kind: 'imap', envs: ['GMAIL_IMAP_USER', 'GMAIL_IMAP_PASS'], note: 'Lectura de bandeja de entrada via IMAP.' },
  { id: 'google-calendar', label: 'Google Calendar', kind: 'oauth', envs: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'], note: 'OAuth Google Calendar para leer eventos.' },
  // Fusion 2026-08-17 (10)
  { id: 'zernio', label: 'Zernio (Social Posts)', kind: 'apikey', envs: ['ZERNIO_API_KEY'], note: '⭐ CRÍTICO para Content/Social — posts publicados cross-platform. Feed real de publicaciones.' },
  { id: 'beehiiv', label: 'Beehiiv (Newsletter)', kind: 'apikey', envs: ['BEEHIIV_API_KEY', 'BEEHIIV_PUBLICATION_ID'], note: 'Subscriber count + posts recientes. Alimenta Analytics.' },
  { id: 'manychat', label: 'ManyChat (Chatbot)', kind: 'webhook', envs: ['MANYCHAT_API_KEY', 'MANYCHAT_WEBHOOK_SECRET'], note: 'Chatbot broadcasts + webhook con HMAC timing-safe en `/api/webhooks/manychat`.' },
  { id: 'attio', label: 'Attio (CRM)', kind: 'oauth', envs: ['ATTIO_API_KEY'], note: 'People/companies/journeys para el Funnel.' },
  { id: 'trakyo', label: 'Trakyo (Touchpoints)', kind: 'apikey', envs: ['TRAKYO_API_KEY'], note: 'Enriquece Funnel con puntos de contacto de contactos.' },
  { id: 'ghl', label: 'GoHighLevel', kind: 'apikey', envs: ['GHL_API_KEY', 'GHL_LOCATION_ID'], note: 'Alt CRM para Funnel journeys.' },
  { id: 'webinarjam', label: 'WebinarJam', kind: 'apikey', envs: ['WEBINARJAM_API_KEY'], note: 'Registrants + attendance de webinars.' },
  { id: 'meta-ads', label: 'Meta Ads Manager', kind: 'apikey', envs: ['META_ADS_ACCESS_TOKEN', 'META_ADS_ACCOUNT_ID'], note: 'Campañas de Facebook/Instagram Ads con spend/impressions/clicks. NO confundir con meta (Messenger).' },
  { id: 'obsidian', label: 'Obsidian Vault', kind: 'apikey', envs: ['OBSIDIAN_VAULT_PATH', 'OBSIDIAN_SOURCE'], note: '3 modos: local (dev, lee ~/vault) / snapshot (prod, lee JSON) / disabled. Alimenta Brain graph.' },
  { id: 'llm', label: 'LLM Router', kind: 'apikey', envs: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'], note: 'Router multi-provider. Con ANTHROPIC_API_KEY ya LIVE. Añadir OPENAI_API_KEY para tener 2 providers.' },
];

const CONTENT_FLOW = [
  { step: 1, action: 'Escribir borrador', how: 'Sidebar → OS · Operate → Content → sección DraftManager. Botón "New draft" abre el <b>PostComposerPro</b>.' },
  { step: 2, action: 'Elegir plataformas', how: 'Toggle chips de 7 plataformas: X/Twitter, LinkedIn, Instagram, TikTok, YouTube, Facebook, Threads. Preview live con char limits por plataforma.' },
  { step: 3, action: 'Usar AI Writer (opcional)', how: 'Side panel derecho: 4 botones — <code>Generate Hook</code>, <code>Generate CTAs</code>, <code>Rewrite in Brand Voice</code>, <code>Expand</code>. Streaming SSE desde Claude Sonnet 4.5. Botón Insert/Replace para meter output.' },
  { step: 4, action: 'Asignar pilar', how: 'PillarsManager (mismo screen) — 4 pilares editables (nombre + color + target %). Cada draft se etiqueta con un pilar.' },
  { step: 5, action: 'Guardar draft', how: 'Autosave cada 3 segundos. O botón manual <b>Save Draft</b>. Se persiste en `smarttalk.os_content_drafts`.' },
  { step: 6, action: 'Programar publicación', how: 'Botón <b>Schedule</b> — abre date-time picker. Se agrega a `cm_scheduled_posts` y aparece en ContentCalendar (view mes/semana con drag-drop).' },
  { step: 7, action: 'Publicar', how: 'Opción A — <b>Publish Now</b> en el composer. Opción B — automático cuando llega la hora programada (via cron). Para que ejecute el post real necesita <b>Zernio</b> (posting cross-platform) o OAuth por plataforma (Instagram/LinkedIn/etc).' },
  { step: 8, action: 'Ver publicados', how: 'EditorialPipeline columna <b>Published</b> muestra los posts ya publicados. Con Zernio conectado se enriquece con métricas (likes/shares/comments).' },
];

const generatedAt = new Date().toISOString().slice(0, 19).replace('T', ' ');

const html = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8" />
<title>Community OS · Setup Completo</title>
<style>
  @page { size: A4; margin: 15mm 12mm 15mm 12mm; }
  * { box-sizing: border-box; }
  body { font: 10pt/1.35 -apple-system,'Segoe UI',Helvetica,Arial,sans-serif; color:#111827; margin:0; padding:0; }
  h1 { font-size:22pt; margin: 0 0 6pt; letter-spacing:-.5pt; }
  h2 { font-size:15pt; margin: 20pt 0 6pt; padding-bottom:4pt; border-bottom:1.5pt solid #6366f1; color:#4338ca; }
  h3 { font-size:12pt; margin: 12pt 0 4pt; color:#111827; }
  h4 { font-size:11pt; margin: 8pt 0 3pt; color:#374151; }
  p, li { font-size:10pt; }
  code { font: 9pt Consolas, 'Courier New', monospace; background:#f3f4f6; padding:0 4px; border-radius:3px; color:#4338ca; }
  ul { margin: 4pt 0 6pt 16pt; padding: 0; }
  ul.envs { margin: 3pt 0 3pt 0; list-style: none; padding:0; }
  ul.envs li { font-size:8.5pt; margin: 1pt 0; }
  .cover { padding: 40mm 0 0; text-align:center; }
  .cover .sub { color:#6b7280; font-size:11pt; margin:4pt 0 20pt; }
  .cover .meta { color:#6b7280; font-size:9pt; margin-top: 40mm; }
  .cover .url { display:inline-block; padding:6pt 12pt; background:#eef2ff; color:#4338ca; border-radius:6pt; font: 10pt Consolas, monospace; margin: 3pt 0; }
  .badge { display: inline-block; font-size: 8pt; font-weight: 600; padding: 2px 8px; border-radius: 999px; margin-left:6pt; vertical-align: middle; }
  .badge.live { background:#dcfce7; color:#166534; }
  .badge.partial { background:#fef3c7; color:#92400e; }
  .badge.pending { background:#fee2e2; color:#991b1b; }
  .module { break-inside: avoid; padding: 8pt 10pt; margin: 6pt 0; border-left: 3pt solid #6366f1; background: #fafbff; border-radius: 3pt; }
  .module.pending { border-left-color: #f59e0b; background:#fffbeb; }
  .module .path { font: 9pt Consolas, monospace; color:#4338ca; }
  .muted { color: #9ca3af; }
  .cols2 { display: grid; grid-template-columns: 1fr 1fr; gap: 6pt 12pt; }
  table { width: 100%; border-collapse: collapse; margin: 6pt 0 8pt; font-size:9pt; }
  th, td { text-align:left; padding: 4pt 6pt; border-bottom: 0.5pt solid #e5e7eb; vertical-align: top; }
  th { background: #f3f4f6; font-weight: 600; color: #374151; }
  .tick { color:#16a34a; font-weight:700; }
  .cross { color:#dc2626; font-weight:700; }
  .callout { padding: 8pt 10pt; margin: 8pt 0; border-radius: 4pt; background:#eef2ff; border-left: 3pt solid #4338ca; font-size:9.5pt; }
  .callout.warn { background:#fef3c7; border-left-color:#f59e0b; }
  .callout.success { background:#dcfce7; border-left-color:#16a34a; }
  ol.flow { padding-left: 22pt; }
  ol.flow li { margin-bottom: 5pt; }
  ol.flow li b { color:#4338ca; }
  .toc { columns: 2; column-gap: 16pt; font-size: 9.5pt; }
  .toc a { color:#4338ca; text-decoration:none; }
  .page-break { break-before: page; }
</style>
</head>
<body>

<div class="cover">
  <h1>Community OS</h1>
  <div class="sub">Setup completo · Todos los módulos · Content · Finances · Skills · Conectores</div>
  <div class="url">https://www.comunitymanager.io</div>
  <div class="meta">
    22 módulos · 20 conectores · 4 tablas DB<br />
    Generado ${generatedAt}
  </div>
</div>

<div class="page-break"></div>

<h2>1. Resumen ejecutivo</h2>

<p>Community OS es la plataforma fusionada de <b>Community Manager</b> + <b>FounderOS-DEMO</b>, desplegada en Vercel bajo <code>comunitymanager.io</code>. Estructura:</p>

<ul>
  <li><b>22 rutas OS</b> organizadas en 5 grupos de sidebar (Operate/Agents/Intelligence/System/Variants)</li>
  <li><b>20 conectores</b> con probes en paralelo (5 CM channels + 5 FounderOS stubs + 10 nuevos)</li>
  <li><b>4 tablas nuevas</b> en Supabase self-hosted: <code>finance_transactions</code>, <code>finance_uploaded_statements</code>, <code>os_tasks</code>, <code>os_content_drafts</code></li>
  <li><b>2953 skills</b> del filesystem servidas via snapshot JSON en <code>public/skills-md/</code></li>
</ul>

<div class="callout success">
  <b>Estado global:</b> 22/22 módulos renderizan correctamente en producción (verificado con Playwright E2E). AI Writer LIVE (ANTHROPIC_API_KEY presente). Meta/Instagram/WhatsApp channels LIVE con canales reales conectados.
</div>

<div class="callout warn">
  <b>Para activar features avanzadas</b> necesitas cargar las API keys de los 10 conectores nuevos (Zernio, Attio, Stripe, etc). Los adapters devuelven <code>not_configured</code> gracefully sin las keys — la app sigue funcionando.
</div>

<h3>Tabla de contenidos</h3>
<div class="toc">
  <div>1. Resumen ejecutivo</div>
  <div>2. Cómo entrar (login)</div>
  <div>3. Mapa del sidebar (5 grupos)</div>
  <div>4. Módulos — Operate (8)</div>
  <div>5. Módulos — Agents (4)</div>
  <div>6. Módulos — Intelligence (2)</div>
  <div>7. Módulos — System (6)</div>
  <div>8. Módulos — Variants (2)</div>
  <div>9. Workflow: Crear contenido end-to-end</div>
  <div>10. Workflow: Finanzas (KPIs + upload)</div>
  <div>11. Workflow: Skills library</div>
  <div>12. Conectores (20) — inventario</div>
  <div>13. Env vars: qué falta cargar</div>
  <div>14. Checklist de setup por prioridad</div>
  <div>15. Comandos útiles</div>
</div>

<div class="page-break"></div>

<h2>2. Cómo entrar</h2>

<p><b>URL:</b> <a href="https://www.comunitymanager.io/es/login">https://www.comunitymanager.io/es/login</a></p>
<p><b>Credenciales:</b> <code>leonelzc2005@gmail.com</code> / <code>123456789</code></p>

<p>Al loguear, el sistema setea 2 cookies:</p>
<ul>
  <li><code>cm_user_id</code> — HttpOnly · Secure · SameSite=Lax · 30 días (legacy CM auth)</li>
  <li><code>sb-smartmedia-api-auth-token</code> — SameSite=Lax · 400 días (Supabase Auth mirror)</li>
</ul>

<p>Si tienes problemas de login (rate limit 5 intentos/15min), ejecutar:</p>
<pre><code>ssh server "docker exec -i standby-smartmedia-db psql -U supabase_admin -d postgres -c \\
  \\"DELETE FROM smarttalk.rate_limit_hits WHERE key LIKE 'login:%leonelzc2005%';\\""</code></pre>

<h2>3. Mapa del sidebar (5 grupos)</h2>

<div class="cols2">
  <div>
    <h4>OS · Operate (8)</h4>
    <ul>
      <li>Home · Comms · Funnel · Workflows</li>
      <li>Social · Content · Finances · Goals</li>
    </ul>
    <h4>OS · Agents (4)</h4>
    <ul><li>Agents · Tasks · Skills · Org Chart</li></ul>
    <h4>OS · Intelligence (2)</h4>
    <ul><li>G-Brain · Intelligence</li></ul>
  </div>
  <div>
    <h4>OS · System (6)</h4>
    <ul>
      <li>Connections · Roadmap · Analytics</li>
      <li>Reference Model · Observability · System</li>
    </ul>
    <h4>OS · Variants (2)</h4>
    <ul><li>Personas · Variants</li></ul>
  </div>
</div>

${['Operate', 'Agents', 'Intelligence', 'System', 'Variants']
  .map((group, gi) => {
    const mods = MODULES.filter((m) => m.group === group);
    const sectionNum = 4 + gi;
    return `
<div class="page-break"></div>
<h2>${sectionNum}. Módulos — ${group}${group === 'Operate' ? ' (8)' : ''}${group === 'Agents' ? ' (4)' : ''}${group === 'Intelligence' ? ' (2)' : ''}${group === 'System' ? ' (6)' : ''}${group === 'Variants' ? ' (2)' : ''}</h2>
${mods.map((m) => `
<div class="module ${m.ready ? '' : 'pending'}">
  <h3>${m.name} ${badge(m.envs)}</h3>
  <div class="path">${m.path}</div>
  <p><b>Propósito:</b> ${m.purpose}</p>
  <p><b>Cómo funciona:</b> ${m.how}</p>
  <p><b>Data:</b> ${m.data}</p>
  <p><b>Env vars requeridas:</b></p>
  ${envList(m.envs)}
</div>
`).join('')}
`;
  }).join('')}

<div class="page-break"></div>

<h2>9. Workflow: Crear contenido end-to-end ⭐</h2>

<p>El módulo <b>Content</b> (<code>/es/os/content</code>) tiene el stack completo para crear, editar, programar y publicar contenido multi-plataforma. Flujo típico:</p>

<ol class="flow">
${CONTENT_FLOW.map((s) => `<li><b>${s.action}.</b> ${s.how}</li>`).join('')}
</ol>

<div class="callout">
  <b>Para publicar de verdad</b> necesitas <b>ZERNIO_API_KEY</b> (posting cross-platform en 1 sola integración) o los OAuth tokens por plataforma en la tabla <code>cm_social_accounts</code> (Instagram Business, LinkedIn, TikTok Business, etc.). Los OAuth por plataforma ya tienen endpoints en <code>/api/auth/instagram/*</code> y <code>/api/social/oauth/{platform}/*</code>.
</div>

<h2>10. Workflow: Finanzas (KPIs + upload) ⭐</h2>

<p>El módulo <b>Finances</b> (<code>/es/os/finances</code>) consolida income + expenses. Tres formas de meter data:</p>

<ol class="flow">
  <li><b>Automático via Stripe.</b> Setear <code>STRIPE_SECRET_KEY</code> → adapter fetches balance + charges + MTD income cada vez que se abre la página. Cache 5min.</li>
  <li><b>Automático via Wise.</b> Setear <code>WISE_API_TOKEN</code> → adapter jala transfers recientes desde <code>api.wise.com/v1/transfers</code>.</li>
  <li><b>Automático via FanBasis.</b> Setear <code>FANBASIS_LC_KEY</code> y/o <code>FANBASIS_VANTAGE_KEY</code> → jala MTD customer spend (soporta 2 cuentas simultáneas).</li>
  <li><b>Manual via CSV.</b> Sección <b>StatementUploader</b> — drag-drop de extracto bancario CSV. Parsea columnas Date/Description/Amount (o Debit/Credit), categoriza automáticamente por keywords (14 reglas: AI, Dev Tools, Infra, Ads, etc), guarda en <code>smarttalk.finance_transactions</code> con dedup por hash.</li>
</ol>

<p><b>KPIs mostrados:</b></p>
<ul>
  <li>Ingresos MTD (Stripe + FanBasis + transacciones positivas del ledger)</li>
  <li>Gastos MTD (transacciones negativas + categorización)</li>
  <li>Neto MTD (Ingresos − Gastos)</li>
  <li>SharePie de ingresos por fuente</li>
  <li>ExpenseChart barras horizontales por categoría</li>
</ul>

<h2>11. Workflow: Skills library ⭐</h2>

<p>El módulo <b>Skills</b> (<code>/es/os/skills</code>) muestra las <b>2953 SKILL.md</b> de <code>~/.claude/skills</code> como catálogo navegable en producción.</p>

<ol class="flow">
  <li><b>Actualizar snapshot local.</b> Cuando agregas/editas skills en <code>~/.claude/skills/</code>, correr:
    <br /><code>cd web && node tools/skills-snapshot.mjs</code>
    <br />Genera <code>public/skills-index.json</code> (~1 MB) y <code>public/skills-md/*.md</code> (30 MB · 2580 archivos).</li>
  <li><b>Deploy.</b> <code>vercel --prod</code> incluye el snapshot en el bundle.</li>
  <li><b>Uso en la app.</b> Abre <code>/es/os/skills</code> → grid con 2953 cards agrupadas por categoría (General, Cloud, SEO, Marketing, AI/Engineering, Meta, etc), search + filtro dropdown, chips destacados "Spec · Build · Review".</li>
  <li><b>Ver una skill.</b> Click en cualquier card → se abre un Drawer lateral con el SKILL.md completo renderizado (react-markdown + remark-gfm: code blocks, tables, listas, etc).</li>
</ol>

<div class="callout success">
  <b>Ya funciona en prod.</b> Verificado con Playwright: click en card abre drawer con markdown de 11 KB.
</div>

<div class="page-break"></div>

<h2>12. Conectores (20) — inventario</h2>

<table>
  <thead><tr><th>ID</th><th>Label</th><th>Kind</th><th>Estado</th><th>Notas</th></tr></thead>
  <tbody>
    ${CONNECTORS.map((c) => `<tr>
      <td><code>${c.id}</code></td>
      <td>${c.label}</td>
      <td>${c.kind}</td>
      <td>${badge(c.envs)}</td>
      <td>${c.note}</td>
    </tr>`).join('')}
  </tbody>
</table>

<h2>13. Env vars: qué falta cargar</h2>

<p>De las variables que los 20 conectores esperan, el estado en Vercel Production es:</p>

<h4>✅ Ya seteadas (no acción)</h4>
<ul class="envs">
  ${[...VERCEL_SET].sort().filter(v => /^(ANTHROPIC|META|WHATSAPP|INSTAGRAM|FACEBOOK|WAHA|CRON|SUPABASE|NEXT_PUBLIC|SKILLS|RESEND|EPAYCO|INNGEST)/.test(v)).slice(0, 25).map((v) => `<li><code>${v}</code> ✅</li>`).join('')}
</ul>

<h4>❌ Faltan por cargar</h4>
<p>Estos activan los nuevos conectores (Content/Social/CRM/Ads). Sin ellos, cada adapter devuelve <code>not_configured</code> sin romper nada:</p>
<ul class="envs">
  ${['ZERNIO_API_KEY','BEEHIIV_API_KEY','BEEHIIV_PUBLICATION_ID','MANYCHAT_API_KEY','MANYCHAT_WEBHOOK_SECRET','ATTIO_API_KEY','TRAKYO_API_KEY','GHL_API_KEY','GHL_LOCATION_ID','WEBINARJAM_API_KEY','META_ADS_ACCESS_TOKEN','META_ADS_ACCOUNT_ID','STRIPE_SECRET_KEY','WISE_API_TOKEN','FANBASIS_LC_KEY','FANBASIS_VANTAGE_KEY','OPENAI_API_KEY','SLACK_BOT_TOKEN','NOTION_CLIENT_SECRET','GMAIL_IMAP_USER','GMAIL_IMAP_PASS','GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET'].map((v) => `<li><code>${v}</code> ❌</li>`).join('')}
</ul>

<h2>14. Checklist de setup por prioridad</h2>

<h4>🔥 P0 — Impacto inmediato (bloquean features cotidianas)</h4>
<ol>
  <li><b>ZERNIO_API_KEY</b> → activa Content (posts publicados feed), Social (accounts reales), Analytics (engagement)</li>
  <li><b>STRIPE_SECRET_KEY</b> → activa Finances (income MTD real, balance, charges recientes)</li>
  <li><b>OPENAI_API_KEY</b> (opcional, ya hay Anthropic) → añade un segundo provider al LLM router para redundancia</li>
</ol>

<h4>⚡ P1 — Escalado</h4>
<ol>
  <li><b>ATTIO_API_KEY</b> o <b>GHL_API_KEY</b> — activa Funnel con journeys reales</li>
  <li><b>BEEHIIV_API_KEY</b> + <b>BEEHIIV_PUBLICATION_ID</b> — activa Analytics con métricas de newsletter</li>
  <li><b>WISE_API_TOKEN</b>, <b>FANBASIS_*</b> — completa Finances con transfers y customer spend</li>
</ol>

<h4>🧪 P2 — Casos específicos</h4>
<ol>
  <li><b>MANYCHAT_*</b> — solo si usas ManyChat para bots</li>
  <li><b>META_ADS_ACCESS_TOKEN</b> — solo si corres Meta Ads</li>
  <li><b>SLACK_BOT_TOKEN</b>, <b>NOTION_CLIENT_SECRET</b>, <b>GMAIL_*</b>, <b>GOOGLE_CLIENT_*</b> — según herramientas que uses</li>
  <li><b>TRAKYO_API_KEY</b>, <b>WEBINARJAM_API_KEY</b> — nichos</li>
</ol>

<h2>15. Comandos útiles</h2>

<h4>Cargar env var en Vercel prod</h4>
<pre><code>cd "F:/comunity manager/community-manager-platform/web"
echo -n "sk-xxxxxx" | vercel env add VAR_NAME production</code></pre>

<h4>Ver todas las env vars</h4>
<pre><code>vercel env ls production</code></pre>

<h4>Deploy a producción</h4>
<pre><code>cd "F:/comunity manager/community-manager-platform/web"
vercel --prod --yes</code></pre>

<h4>Actualizar snapshot de Skills</h4>
<pre><code>cd "F:/comunity manager/community-manager-platform/web"
node tools/skills-snapshot.mjs
git add public/skills-index.json public/skills-md/
git commit -m "chore(skills): refresh snapshot"
vercel --prod</code></pre>

<h4>Aplicar migration nueva a Supabase</h4>
<pre><code>ssh server 'docker exec -i standby-smartmedia-db psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1' \\
  &lt; web/migrations/tu-migration.sql</code></pre>

<h4>Limpiar rate limit de login (si te bloquea)</h4>
<pre><code>ssh server "docker exec -i standby-smartmedia-db psql -U supabase_admin -d postgres -c \\
  \\"DELETE FROM smarttalk.rate_limit_hits WHERE key LIKE 'login:%TU_EMAIL%';\\""</code></pre>

<h4>Ver logs del deploy</h4>
<pre><code>vercel logs comunityagent --prod</code></pre>

<div class="callout">
  <b>Fin del documento.</b> Este PDF se regenera con: <code>node web/tests/e2e-manual/generate-pdf.mjs</code>
</div>

</body>
</html>`;

fs.writeFileSync(OUT_HTML, html, 'utf8');
console.log(`HTML written: ${OUT_HTML}`);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto('file://' + OUT_HTML.replace(/\\/g, '/'), { waitUntil: 'networkidle' });
await page.pdf({
  path: OUT_PDF,
  format: 'A4',
  printBackground: true,
  margin: { top: '15mm', right: '12mm', bottom: '15mm', left: '12mm' },
});
await browser.close();

const stat = fs.statSync(OUT_PDF);
console.log(`\n✅ PDF generado: ${OUT_PDF}`);
console.log(`   Tamaño: ${(stat.size / 1024).toFixed(1)} KB`);
