// Full E2E suite: verifies all 21 Community OS routes render without errors in prod.
// Login → visit each module → assert no error boundary + key content present.
// Run: node tests/e2e-manual/os-full-suite.mjs
import { chromium } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'os-suite-shots');
const BASE = process.env.BASE_URL || 'https://www.comunitymanager.io';
const EMAIL = 'leonelzc2005@gmail.com';
const PASSWORD = '123456789';

// 21 modules to test — matches sidebar 5 groups
const MODULES = [
  { group: 'Operate', name: 'Home', path: '/es/os', expect: /consola|home|activity|health|community/i },
  { group: 'Operate', name: 'Comms', path: '/es/os/comms', expect: /comms|whatsapp|slack|instagram|email|messenger/i },
  { group: 'Operate', name: 'Funnel', path: '/es/os/funnel', expect: /funnel|stage|journey|conver/i },
  { group: 'Operate', name: 'Workflows', path: '/es/os/workflows', expect: /workflow|automation|step|trigger/i },
  { group: 'Operate', name: 'Social', path: '/es/os/social', expect: /social|follower|instagram|platform/i },
  { group: 'Operate', name: 'Content', path: '/es/os/content', expect: /content|pillar|draft|composer|schedule/i },
  { group: 'Operate', name: 'Finances', path: '/es/os/finances', expect: /finan|ingres|gast|stripe|wise/i },
  { group: 'Operate', name: 'Goals', path: '/es/os/goals', expect: /goal|objetivo|progress|target/i },
  { group: 'Agents', name: 'Agents', path: '/es/os/agents', expect: /agent|roster|template|bot/i },
  { group: 'Agents', name: 'Tasks', path: '/es/os/tasks', expect: /task|tarea|kanban|todo|done/i },
  { group: 'Agents', name: 'Skills', path: '/es/os/skills', expect: /skill|\d+\s+skills?|spec|build/i },
  { group: 'Agents', name: 'Org Chart', path: '/es/os/org', expect: /org|worker|conductor|pilar/i },
  { group: 'Intelligence', name: 'G-Brain', path: '/es/os/brain', expect: /brain|graph|knowledge|node/i },
  { group: 'Intelligence', name: 'Intelligence', path: '/es/os/intelligence', expect: /intelligence|signal|insight|ai/i },
  { group: 'System', name: 'Connections', path: '/es/os/integrations', expect: /connect|integrat|meta|slack|configured/i },
  { group: 'System', name: 'Roadmap', path: '/es/os/roadmap', expect: /roadmap|quarter|phase|q[1-4]/i },
  { group: 'System', name: 'Analytics', path: '/es/os/analytics', expect: /analytic|metric|dashboard|trend/i },
  { group: 'System', name: 'Reference Model', path: '/es/os/reference', expect: /reference|domain|concept|model/i },
  { group: 'System', name: 'Observability', path: '/es/os/observability', expect: /observab|activity|monitor|log/i },
  { group: 'System', name: 'System', path: '/es/os/system', expect: /system|health|flag|version/i },
  { group: 'Variants', name: 'Personas', path: '/es/os/personas', expect: /persona|template|glamp|cliente/i },
  { group: 'Variants', name: 'Variants', path: '/es/os/variants', expect: /variant|experiment|test|hypoth/i },
];

async function main() {
  if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

  console.log(`[playwright] launching → ${BASE}`);
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const errors = [];
  page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message.slice(0, 200)}`));
  page.on('console', (m) => {
    if (m.type() === 'error') {
      const t = m.text();
      // Skip common third-party noise
      if (!/net::ERR|favicon|analytics|beacon/i.test(t)) {
        errors.push(`[console-err] ${t.slice(0, 200)}`);
      }
    }
  });

  const results = [];

  try {
    // ── 1. Login ────────────────────────────────────────────────────────
    console.log('[login] warm-up + api login + localStorage inject');
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const loginResult = await page.evaluate(async ({ email, password }) => {
      const r = await fetch('/api/auth/local', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'login', email, password }),
      });
      const j = await r.json();
      if (j?.user?.id) localStorage.setItem('cm_user_id', j.user.id);
      return { status: r.status, userId: j?.user?.id ?? null };
    }, { email: EMAIL, password: PASSWORD });
    if (loginResult.status !== 200) throw new Error(`login failed: HTTP ${loginResult.status}`);
    console.log(`[login] ok — userId=${loginResult.userId}\n`);

    // ── 2. Visit each module ────────────────────────────────────────────
    for (const mod of MODULES) {
      errors.length = 0; // reset per-module error buffer
      const slug = mod.path.replace(/[^a-z0-9]/gi, '-').replace(/^-|-$/g, '');
      const shotPath = path.join(OUT, `${slug}.png`);

      const t0 = Date.now();
      let status = 'unknown';
      let http = null;
      let content = null;
      let details = '';

      try {
        const resp = await page.goto(`${BASE}${mod.path}`, {
          waitUntil: 'networkidle',
          timeout: 25000,
        });
        http = resp?.status() ?? 0;

        if (page.url().includes('/login')) {
          status = 'REDIRECTED_LOGIN';
          details = 'auth check pushed to /login';
        } else if (http >= 400) {
          status = `HTTP_${http}`;
        } else {
          // Wait a moment for async SWR fetches to settle
          await page.waitForTimeout(1500);

          const bodyText = await page.evaluate(() => document.body.innerText || '');
          content = bodyText.length;

          if (bodyText.length < 100) {
            status = 'EMPTY';
            details = `body only ${bodyText.length} chars`;
          } else if (/error|Application error|something went wrong/i.test(bodyText.slice(0, 500)) && !/no.error|error.log|error.rate/i.test(bodyText.slice(0, 500))) {
            status = 'ERROR_BOUNDARY';
            details = bodyText.slice(0, 200).replace(/\s+/g, ' ');
          } else if (mod.expect.test(bodyText)) {
            status = 'PASS';
          } else {
            status = 'RENDERED_NO_MATCH';
            details = `body did not match /${mod.expect.source}/`;
          }
        }
      } catch (e) {
        status = 'THROW';
        details = e.message.slice(0, 150);
      }

      await page.screenshot({ path: shotPath }).catch(() => {});
      const ms = Date.now() - t0;
      const err = errors.length ? ` err:${errors.length}` : '';
      const mark = status === 'PASS' ? '✅' : status === 'RENDERED_NO_MATCH' ? '⚠️ ' : '❌';
      console.log(
        `${mark} ${mod.group.padEnd(12)} ${mod.name.padEnd(16)} ${mod.path.padEnd(28)} → HTTP ${http} · ${status.padEnd(20)} ${ms}ms · body ${content ?? '-'}${err}`
      );
      results.push({ ...mod, status, http, content, ms, errors: errors.length, details });
    }

    // ── 3. Summary ──────────────────────────────────────────────────────
    console.log('\n───────────── SUMMARY ─────────────');
    const pass = results.filter((r) => r.status === 'PASS').length;
    const warn = results.filter((r) => r.status === 'RENDERED_NO_MATCH').length;
    const fail = results.filter((r) => !['PASS', 'RENDERED_NO_MATCH'].includes(r.status)).length;
    console.log(`  ✅ PASS:  ${pass}/${MODULES.length}`);
    console.log(`  ⚠️  WARN: ${warn} (rendered but expected keyword not found)`);
    console.log(`  ❌ FAIL: ${fail}`);
    if (warn > 0) {
      console.log('\nWARNINGS:');
      results.filter((r) => r.status === 'RENDERED_NO_MATCH').forEach((r) =>
        console.log(`  - ${r.name} (${r.path}): ${r.details}`)
      );
    }
    if (fail > 0) {
      console.log('\nFAILURES:');
      results.filter((r) => !['PASS', 'RENDERED_NO_MATCH'].includes(r.status)).forEach((r) =>
        console.log(`  - ${r.name} (${r.path}): ${r.status} — ${r.details}`)
      );
    }

    // ── 4. Skills drawer interactivity check ────────────────────────────
    console.log('\n[interactive] verify Skills drawer opens');
    await page.goto(`${BASE}/es/os/skills`, { waitUntil: 'networkidle', timeout: 25000 });
    await page.waitForFunction(() => document.querySelectorAll('main button').length > 20, { timeout: 20000 });
    const buttons = page.locator('main button');
    const btnCount = await buttons.count();
    if (btnCount >= 4) {
      await buttons.nth(3).click({ timeout: 5000 });
      await page.waitForTimeout(800);
      const drawer = await page.evaluate(() => {
        const el = document.querySelector('[role="dialog"]');
        return el ? { visible: el.offsetWidth > 0, textLen: el.innerText.length } : null;
      });
      if (drawer?.visible && drawer.textLen > 500) {
        console.log(`  ✅ Skills drawer opens (text_len=${drawer.textLen})`);
      } else {
        console.log(`  ❌ Skills drawer failed: ${JSON.stringify(drawer)}`);
      }
    }

    // ── 5. Skills API check ─────────────────────────────────────────────
    console.log('\n[api] snapshot count');
    const apiCheck = await page.evaluate(async () => {
      const r = await fetch('/api/os/skills/list', { credentials: 'include' });
      const j = await r.json();
      return { status: r.status, count: j.count, source: j.source };
    });
    console.log(`  /api/os/skills/list → HTTP ${apiCheck.status} · count=${apiCheck.count} · source=${apiCheck.source}`);

    // Write JSON report
    fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ base: BASE, results, when: new Date().toISOString() }, null, 2));
    console.log(`\nReport: ${OUT}/report.json`);
    console.log(`Screenshots: ${OUT}/*.png`);
  } catch (err) {
    console.error(`\n[fatal] ${err.message}`);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
