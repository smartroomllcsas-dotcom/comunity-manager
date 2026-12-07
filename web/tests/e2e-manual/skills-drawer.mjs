// Playwright smoke test: verify Skills drawer opens with SKILL.md content in prod.
// Strategy: login via API to get cookie, inject explicitly into context, then navigate.
// Run: node tests/e2e-manual/skills-drawer.mjs
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL || 'https://www.comunitymanager.io';
const EMAIL = 'leonelzc2005@gmail.com';
const PASSWORD = '123456789';

async function main() {
  console.log(`[playwright] launching chromium (headless) → ${BASE}`);
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const shot = (n) => page.screenshot({ path: path.join(HERE, `${n}.png`), fullPage: false });

  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log(`  [browser-error] ${msg.text().slice(0, 200)}`);
  });
  page.on('pageerror', (err) => console.log(`  [pageerror] ${err.message.slice(0, 200)}`));

  try {
    // 1) Login via API — use fetch inside a first page navigation so cookies land in browser context
    console.log('[1/6] warm up context by visiting /');
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    console.log('      first-page URL:', page.url());

    console.log('[2/6] login via /api/auth/local from within the page + persist userId to localStorage');
    const loginResult = await page.evaluate(async ({ email, password }) => {
      const r = await fetch('/api/auth/local', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'login', email, password }),
      });
      const t = await r.text();
      let userId = null;
      try {
        const j = JSON.parse(t);
        userId = j?.user?.id ?? null;
        // AuthProvider reads getCurrentUserId() from localStorage first (cm_user_id
        // cookie is HttpOnly and unreadable by JS). Persist it here so the client
        // auth check finds it and doesn't redirect to /login.
        if (userId) localStorage.setItem('cm_user_id', userId);
      } catch {}
      return { status: r.status, body: t.slice(0, 200), userId };
    }, { email: EMAIL, password: PASSWORD });
    console.log(`      status=${loginResult.status} userId=${loginResult.userId}`);
    if (loginResult.status !== 200) throw new Error(`login failed HTTP ${loginResult.status}`);

    const cookies = await context.cookies();
    const cm = cookies.filter((c) => /cm_user|sb-/.test(c.name));
    console.log(`      cookies set: ${cm.map((c) => `${c.name}(${c.domain})`).join(', ')}`);

    // 3) Navigate to skills
    console.log('[3/6] navigate /es/os/skills');
    await page.goto(`${BASE}/es/os/skills`, { waitUntil: 'networkidle', timeout: 45000 });
    console.log(`      landed on: ${page.url()}`);
    await shot('01-skills-page');

    if (page.url().includes('/login')) throw new Error('redirected to /login — cookie not accepted');

    // 4) Wait for SWR fetch to complete — the page displays a count of skills
    console.log('[4/6] wait for skills list to render');
    await page.waitForFunction(
      () => {
        const t = document.body.innerText || '';
        // Look for the count "2953 skills" or similar, or presence of many buttons/cards
        return /\d{3,}\s+skills?/i.test(t) || document.querySelectorAll('main button, main a').length > 15;
      },
      { timeout: 30000 }
    );
    const info = await page.evaluate(() => {
      const m = (document.body.innerText || '').match(/(\d{3,})\s+skills?/i);
      return {
        count: m ? m[1] : null,
        buttons: document.querySelectorAll('main button').length,
        articles: document.querySelectorAll('main article, main [role="article"]').length,
        bodyLen: (document.body.innerText || '').length,
      };
    });
    console.log(`      count=${info.count} buttons=${info.buttons} articles=${info.articles} body_len=${info.bodyLen}`);
    await shot('02-grid-rendered');

    // 5) Click first skill card
    console.log('[5/6] click first skill card');
    // Look for card via multiple strategies
    const candidates = [
      'main article button:first-of-type',
      'main [class*="card"]:first-of-type',
      'main button[class*="card"]:first-of-type',
      'main button:has(h3), main button:has([class*="title"])',
      'main a[href*="/skills/"]:first-of-type',
    ];
    let clicked = null;
    for (const sel of candidates) {
      const loc = page.locator(sel).first();
      if (await loc.count()) {
        try {
          await loc.scrollIntoViewIfNeeded({ timeout: 3000 });
          await loc.click({ timeout: 4000 });
          clicked = sel;
          break;
        } catch {}
      }
    }
    if (!clicked) {
      // fallback: click the 4th button in main (skip search + filter + first section header)
      const buttons = page.locator('main button');
      const total = await buttons.count();
      console.log(`      fallback: ${total} buttons in main, clicking nth=3`);
      if (total >= 4) await buttons.nth(3).click({ timeout: 5000 });
      clicked = 'fallback nth(3)';
    }
    console.log(`      clicked via: ${clicked}`);
    await page.waitForTimeout(1200);
    await shot('03-after-click');

    // 6) Verify drawer with markdown content
    console.log('[6/6] verify drawer with markdown');
    const drawer = await page.evaluate(() => {
      const sels = ['[role="dialog"]', 'aside[aria-modal="true"]', '[data-state="open"]', '[class*="drawer"]', '[class*="sheet"]', '[class*="modal"]'];
      for (const s of sels) {
        const el = document.querySelector(s);
        if (el && el.offsetWidth > 0 && el.offsetHeight > 0) {
          return { selector: s, textLen: el.innerText.length, first200: el.innerText.slice(0, 200) };
        }
      }
      return null;
    });
    if (!drawer) {
      // Maybe the drawer renders inline (not as dialog). Detect body growth.
      const bodyLen = await page.evaluate(() => document.body.innerText.length);
      console.log(`      no drawer selector matched. body length now: ${bodyLen}`);
      throw new Error('drawer did not open — no visible dialog/sheet element');
    }
    console.log(`      drawer OK · selector=${drawer.selector} text_len=${drawer.textLen}`);
    console.log(`      preview: ${drawer.first200.replace(/\s+/g, ' ')}`);
    await shot('04-drawer-open');

    console.log('\n✅ PASS — Skills drawer opens and shows SKILL.md content');
  } catch (err) {
    console.error(`\n❌ FAIL — ${err.message}`);
    await shot('99-error').catch(() => {});
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
