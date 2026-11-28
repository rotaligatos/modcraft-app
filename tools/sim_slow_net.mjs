// Slow-connection notice (2026-11-28). node tools/sim_slow_net.mjs
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path';
const require = createRequire(import.meta.url); const { chromium } = require('playwright');
const browser = await chromium.launch(); const ctx = await browser.newContext(); const page = await ctx.newPage();
const errs = []; page.on('pageerror', e => errs.push(e.message));
await page.route('**/*', async r => {
  const u = r.request().url();
  if (u.startsWith('file:')) return r.continue();
  if (u.includes('slow.supabase.co') || u.includes('sheets.googleapis.com/slow')) { await new Promise(z => setTimeout(z, 7000)); return r.fulfill({ status: 200, body: '{}' }); }
  return r.abort();
});
await page.goto(pathToFileURL(path.resolve('index.html')).href, { waitUntil: 'load' }); await page.waitForTimeout(1200);
const pill = () => page.evaluate(() => { const b = document.getElementById('net-slow-pill'); return b && b.style.display !== 'none' ? b.textContent.trim() : ''; });
const out = (k, v) => console.log((v ? 'PASS ' : 'FAIL ') + k);
out('hidden at rest', (await pill()) === '');
await page.evaluate(() => { fetch('https://slow.supabase.co/rest/v1/quotations', { method: 'POST', body: '{}' }); });
await page.waitForTimeout(2500); out('quick wait: nothing shown', (await pill()) === '');
await page.waitForTimeout(4000); let t = await pill(); out('slow save: "' + t + '"', /Saving/.test(t));
await page.waitForTimeout(2000); out('done: hidden again', (await pill()) === '');
await page.evaluate(() => { fetch('https://sheets.googleapis.com/slow/v4/x'); });
await page.waitForTimeout(6500); t = await pill(); out('slow read: "' + t + '"', /loading/.test(t));
await page.waitForTimeout(1500);
await page.evaluate(() => { fetch('https://slow.supabase.co/functions/v1/modcraft-ai', { method: 'POST' }); });
await page.waitForTimeout(6500); out('AI answer streaming is not "slow"', (await pill()) === '');
await page.waitForTimeout(1500);
await ctx.setOffline(true); await page.waitForTimeout(500); t = await pill(); out('offline: "' + t + '"', /Offline/.test(t));
await ctx.setOffline(false); await page.waitForTimeout(500); out('back online: hidden', (await pill()) === '');
console.log('page errors:', errs.length ? errs : 'none');
await browser.close();
