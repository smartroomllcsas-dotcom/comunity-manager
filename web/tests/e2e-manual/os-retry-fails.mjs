// Retry the 5 timed-out modules with waitUntil='domcontentloaded' — networkidle
// times out when SWR/presence polls keep the network hot.
import { chromium } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'os-suite-shots');
const BASE = 'https://www.comunitymanager.io';

const RETRY = [
  { name: 'Workflows', path: '/es/os/workflows', expect: /workflow|automation|step|trigger|nuevo|new/i },
  { name: 'Tasks', path: '/es/os/tasks', expect: /task|tarea|kanban|todo|done|empty|agent/i },
  { name: 'G-Brain', path: '/es/os/brain', expect: /brain|graph|knowledge|node|neural/i },
  { name: 'Intelligence', path: '/es/os/intelligence', expect: /intelligence|signal|insight|ai|brain/i },
  { name: 'Variants', path: '/es/os/variants', expect: /variant|experiment|test|hypoth|empty/i },
];

async function main() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  try {
    console.log('[login]');
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const login = await page.evaluate(async () => {
      const r = await fetch('/api/auth/local', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'login', email: 'leonelzc2005@gmail.com', password: '123456789' }),
      });
      const j = await r.json();
      if (j?.user?.id) localStorage.setItem('cm_user_id', j.user.id);
      return { status: r.status };
    });
    if (login.status !== 200) throw new Error(`login HTTP ${login.status}`);
    console.log('  ok\n');

    for (const mod of RETRY) {
      const t0 = Date.now();
      let status, http, bodyLen, mark;
      try {
        const resp = await page.goto(`${BASE}${mod.path}`, {
          waitUntil: 'domcontentloaded', // don't wait for networkidle
          timeout: 15000,
        });
        http = resp?.status() ?? 0;
        // Give the app 3s to hydrate + first fetch
        await page.waitForTimeout(3000);
        const body = await page.evaluate(() => document.body.innerText || '');
        bodyLen = body.length;

        if (page.url().includes('/login')) status = 'REDIRECTED';
        else if (http >= 400) status = `HTTP_${http}`;
        else if (bodyLen < 50) status = 'EMPTY';
        else if (mod.expect.test(body)) status = 'PASS';
        else status = 'RENDERED';

        await page.screenshot({ path: path.join(OUT, `retry-${mod.name.toLowerCase()}.png`) }).catch(() => {});
      } catch (e) {
        status = `THROW: ${e.message.slice(0, 80)}`;
      }
      mark = status === 'PASS' ? '✅' : status === 'RENDERED' ? '⚠️ ' : '❌';
      const ms = Date.now() - t0;
      console.log(`${mark} ${mod.name.padEnd(14)} ${mod.path.padEnd(28)} HTTP ${http} · ${status.padEnd(22)} ${ms}ms · body ${bodyLen ?? '-'}`);
    }
  } finally {
    await browser.close();
  }
}

main();
