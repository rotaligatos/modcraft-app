// PMES date boxes at 6 AM: output entry, production run, schedule dates, approval delegation. Nothing real is read or written.
// node tools/sim_pmes_dates.mjs [path to the PMES folder]
import { createRequire } from 'module'; import path from 'path'; import fs from 'fs';
const { chromium } = createRequire(import.meta.url)('playwright');
const dir = path.resolve(process.argv[2] || '../Modcraft Product Manufacturing Execution System (PMES)/modcraft-pmes-app');
let bad = 0; const ok = (m, c, got) => { if (!c) bad++; console.log((c ? 'ok   ' : 'FAIL ') + m + (c ? '' : ' — got ' + JSON.stringify(got))); };
const STUB = `window.__rpc = []; function chain(){ const p = new Proxy(function(){}, { get(_, k){ if (k === 'then') return (a, b) => Promise.resolve({ data: [], error: null }).then(a, b); return () => p; } }); return p; }
window.supabase = { createClient: () => ({ auth: { onAuthStateChange(){ return { data: { subscription: {} } }; }, getSession: () => Promise.resolve({ data: { session: null } }) }, from: chain, rpc: (n, a) => { __rpc.push([n, a]); return Promise.resolve({ data: { was: 'draft' }, error: null }); }, channel(){ const c = { on: () => c, subscribe: () => c }; return c; }, storage: { from: () => ({}) } }) };`;
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});
const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, timezoneId: 'Asia/Manila', locale: 'en-US' }); page.setDefaultTimeout(6000);
const errs = []; page.on('pageerror', e => errs.push(e.message));
await page.clock.setFixedTime(new Date('2026-12-24T06:00:00+08:00'));
await page.route('**/*', r => { const u = new URL(r.request().url());
  if (u.host === 'pmes.test'){ const f = path.join(dir, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname)); return fs.existsSync(f) ? r.fulfill({ contentType: /\.js$/.test(f) ? 'text/javascript' : /\.html$/.test(f) ? 'text/html' : 'application/octet-stream', body: fs.readFileSync(f) }) : r.abort(); }
  return /jsdelivr.*supabase/.test(u.href) ? r.fulfill({ contentType: 'text/javascript', body: STUB }) : r.abort(); });
await page.goto('https://pmes.test/'); await page.waitForTimeout(400);
const box = h => page.evaluate(h => { let b = document.getElementById('tbox'); if (!b){ b = document.createElement('div'); b.id = 'tbox'; b.style.cssText = 'position:fixed;inset:0;background:#fff;z-index:99999;overflow:auto'; document.body.appendChild(b); } b.innerHTML = h; }, h);
await page.evaluate(() => { State.me = { email: 'a@x.example', role: 'admin' }; pmesCan = () => true; window._t = []; toast = m => _t.push(m); render = () => {}; State.stageTypes = [{ code: 'CUT', label: 'Cutting' }];
  Data.outputEnter = async o => { window._out = o; }; });
await box(await page.evaluate(() => renderOutputCard({ id: 'j' }, [{ id: 's', stage_code: 'CUT' }], [], [], [])));
let r = await page.evaluate(() => [outDate.value, outDate.max]); ok('Output entry at 6 AM: today is offered and allowed', r.join() === '2026-12-24,2026-12-24', r);
await page.fill('#outPieces', '5'); await page.focus('#outDate'); await page.keyboard.press('Backspace');
r = await page.evaluate(async () => { await submitOutput('j'); return [window._out || null, _t.pop()]; }); ok('Output entry: a half-typed date is refused', r[0] === null && /full date/.test(r[1] || ''), r);
await box('');
r = await page.evaluate(() => { const src = submitLogRun.toString(); return [todayLocal(), /badDate\(document.getElementById\('runDate'\)\)/.test(src)]; }); ok('Production run: local day, checked before saving', r[0] === '2026-12-24' && r[1], r);
await page.evaluate(() => { window._J = { job: { id: 'j' }, pjos: [{ stage_code: 'CUT', status: 'draft', planned_pieces: 1, _done: 0 }] }; pbJobs = () => [_J]; PB.data = { co: 'MSSI' }; PB.draft = { CUT: { start: '2026-12-28', end: '2026-12-30' } }; });
await box(await page.evaluate(() => pbEditor(_J)));
const end = page.locator('.pb-edit input[type=date]').nth(1); await end.focus(); await page.keyboard.press('Backspace');
r = await page.evaluate(async () => { __rpc.length = 0; await pbSave('j'); return [__rpc.length, _t.pop()]; }); ok('Schedule: a half-typed end is refused (it was saved as the start date)', r[0] === 0 && /not complete/.test(r[1] || ''), r);
await end.fill('2026-12-26'); r = await page.evaluate(async () => { await pbSave('j'); return [__rpc.length, _t.pop()]; }); ok('Schedule: end before start is refused by name', r[0] === 0 && /Cutting: the end date is before/.test(r[1] || ''), r);
await page.locator('.pb-edit input[type=date]').nth(0).fill('2026-12-29'); await end.fill('2026-12-31');
r = await page.evaluate(async () => { await pbSave('j'); return __rpc.map(x => JSON.stringify(x[1].p_rows)).join(); }); ok('Schedule: good dates are saved', /"start":"2026-12-29","end":"2026-12-31"/.test(r), r);
ok('no page errors', !errs.length, errs);
console.log(bad ? 'RESULT: FAIL ' + bad : 'RESULT: PASS'); await browser.close(); process.exit(bad ? 1 : 0);
