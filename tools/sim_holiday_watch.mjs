// Holidays found by the weekly search: list, company pre-ticks, Add, Dismiss (2026-11-29).
// node tools/sim_holiday_watch.mjs
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path';
const require = createRequire(import.meta.url); const { chromium } = require('playwright');
const browser = await chromium.launch(); const page = await browser.newPage();
const errs = []; page.on('pageerror', e => errs.push(e.message));
await page.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());
await page.goto(pathToFileURL(path.resolve('index.html')).href, { waitUntil: 'load' }); await page.waitForTimeout(1200);
const res = await page.evaluate(async () => {
  const out = [], ok = (k, v) => out.push((v ? 'PASS ' : 'FAIL ') + k), wait = ms => new Promise(z => setTimeout(z, ms));
  window.gUser = { email: 'a@x', name: 'Admin' }; window.currentRole = 'Admin'; window.gToken = 't';
  window.supaSession = { user: { email: 'a@x' } }; window.supaReady = () => true;
  let rows = [
    { id: 1, hdate: '2026-12-08', name: 'Feast of the Immaculate Conception (moved)', scope: 'Nationwide', source_url: 'https://example.gov.ph/p1', source_note: 'Proclamation No. 1', status: 'pending' },
    { id: 2, hdate: '2026-12-15', name: 'Special non-working day', scope: 'Metro Manila', source_url: '', source_note: '', status: 'pending' },
    { id: 3, hdate: '2026-12-20', name: 'City Charter Day', scope: 'Cebu City', status: 'pending' }];
  const updates = []; let saved = 0;
  window.gSaveAppSettings = () => { saved++; };
  window.logActivity = () => {};
  window.supa = { from(t) { const st = {}; const b = {
    select() { return b; }, order() { return b; },
    eq(c, v) { st[c] = v; return b; },
    maybeSingle() { return Promise.resolve({ data: t === 'settings' ? { value: { at: '2026-11-29T00:00:00Z' } } : null }); },
    update(v) { st.upd = v; return b; },
    then(r, j) { if (st.upd) { const x = rows.find(y => y.id === st.id); if (x) Object.assign(x, st.upd); updates.push(st.upd.status); return Promise.resolve({ error: null }).then(r, j); }
      return Promise.resolve({ data: rows.filter(x => x.status === 'pending'), error: null }).then(r, j); } }; return b; } };
  document.body.insertAdjacentHTML('beforeend', '<div id="sla-company-wrap"></div>');
  renderOrdersSlaSettings(); await wait(200);
  const w = document.getElementById('hol-sugg-wrap');
  ok('list shows 3 found holidays', w && (w.innerHTML.match(/class="btn btn-sm btn-primary"/g) || []).length === 3);
  const pick = id => (_holSuggPick[id] || []).map(c => /cebu/i.test(c) ? 'C' : /module/i.test(c) ? 'M' : 'W').sort().join('');
  ok('pre-ticked: nationwide=all, Metro Manila=WCL+MSSI, Cebu=CWL (' + pick(1) + ',' + pick(2) + ',' + pick(3) + ')', pick(1) === 'CMW' && pick(2) === 'MW' && pick(3) === 'C');
  _holSuggAdd(2); await wait(200);
  const has = co => (ordersSlaSettings.companies[co].localHolidays || []).some(h => h.date === '2026-12-15');
  const W = COMPANIES.find(c => /world/i.test(c)), M = COMPANIES.find(c => /module/i.test(c)), C = COMPANIES.find(c => /cebu/i.test(c));
  ok('Add: Metro Manila day added to WCL and MSSI, not CWL, and saved', has(W) && has(M) && !has(C) && saved === 1 && updates.includes('added'));
  ok('added one leaves the list', (document.getElementById('hol-sugg-wrap').innerHTML.match(/btn-primary/g) || []).length === 2);
  _holSuggPick[3] = []; _holSuggAdd(3); await wait(100);
  ok('Add with no company ticked is refused', rows.find(x => x.id === 3).status === 'pending' && saved === 1);
  _holSuggDismiss(3); await wait(100);
  ok('Dismiss records it and nothing is added', rows.find(x => x.id === 3).status === 'dismissed' && !(ordersSlaSettings.companies[C].localHolidays || []).some(h => h.date === '2026-12-20'));
  window.currentRole = 'Manager'; _holSugg = null; document.getElementById('hol-sugg-wrap').innerHTML = ''; renderOrdersSlaSettings(); await wait(200);
  ok('non-Admin sees the list but no Add/Search buttons', !/btn-primary/.test(document.getElementById('hol-sugg-wrap').innerHTML) && !/Search now/.test(document.getElementById('hol-sugg-wrap').innerHTML));
  return out;
});
res.forEach(l => console.log(l)); console.log('page errors:', errs.length ? errs : 'none');
await browser.close();
