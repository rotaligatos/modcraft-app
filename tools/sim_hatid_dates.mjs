// HATID date boxes, by keyboard as a person types: pick-up Report, delivery Report, Daily summary and the lists.
// Supabase is stubbed (no real data touched). node tools/sim_hatid_dates.mjs [path to hatid.html]
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ME = { id: 'u-hannah', email: 'hannah@x.com', name: 'Hannah (CWLI)', role: 'dispatcher', company: 'CWLI', companies: ['CWLI'], active: true, schedule_steps: ['prepare'],
  can_see_costs: false, pickup_role: 'sales_support', pickup_roles: ['sales_support', 'logistics'], pickup_site: null, pk_home: null, guide_lang: 'en', can_approve_undo: false, whats_new_seen: [] };
const STUB = `
window.__me = ${JSON.stringify(ME)};
window.__db = {};
function chain(t){ let single = false; const f = [];
  const res = () => { if (t === 'job_staff') return { data: single ? window.__me : [window.__me], error: null };
    let rows = (window.__db[t] || []).filter(r => f.every(fn => fn(r))); return { data: single ? (rows[0] || null) : rows, error: null, count: rows.length }; };
  const api = new Proxy(function(){}, { get(_, k){
    if (k === 'then') return (a, b) => Promise.resolve(res()).then(a, b);
    if (k === 'maybeSingle' || k === 'single') return () => { single = true; return api; };
    if (k === 'eq') return (c, v) => { f.push(r => r[c] === v || (v === false && r[c] == null)); return api; };
    if (k === 'neq') return (c, v) => { f.push(r => r[c] !== v); return api; };
    if (k === 'in') return (c, v) => { f.push(r => v.includes(r[c])); return api; };
    if (k === 'gte' || k === 'lte') { const g = k; return (c, v) => { (window.__q ||= []).push([t, c, g, v]); f.push(r => !(c in r) || (g === 'gte' ? r[c] >= v : r[c] <= v)); return api; }; }
    if (k === 'xgte') return (c, v) => { f.push(r => !(c in r) || r[c] >= v); return api; };
    if (k === 'lte') return (c, v) => { f.push(r => !(c in r) || r[c] <= v); return api; };
    return () => api; } });
  return api; }
const session = { access_token: 'T', user: { id: 'u-hannah', email: 'hannah@x.com' } };
window.supabase = { createClient(){ return {
  auth: { getSession: () => Promise.resolve({ data: { session } }), getUser: () => Promise.resolve({ data: { user: session.user } }),
    onAuthStateChange(cb){ setTimeout(() => cb('SIGNED_IN', session), 50); return { data: { subscription: { unsubscribe(){} } } }; }, signOut: () => Promise.resolve({}) },
  from: chain, rpc: () => Promise.resolve({ data: null, error: null }),
  channel(){ const c = { on: () => c, subscribe: () => c, unsubscribe(){} }; return c; }, removeChannel(){},
  storage: { from: () => ({ upload: () => Promise.resolve({ data: {}, error: null }), createSignedUrl: () => Promise.resolve({ data: { signedUrl: '' } }) }) },
  functions: { invoke: () => Promise.resolve({ data: null, error: null }) } }; } };`;

let bad = 0; const ok = (m, c, got) => { if (!c) bad++; console.log((c ? 'ok   ' : 'FAIL ') + m + (c ? '' : ' — got ' + JSON.stringify(got))); };
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, timezoneId: 'Asia/Manila', locale: 'en-US' });
page.setDefaultTimeout(6000);
const errs = []; page.on('pageerror', e => errs.push(e.message)); page.on('dialog', d => d.accept());
await page.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
await page.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
await page.goto(pathToFileURL(path.resolve(process.argv[2] || 'hatid.html')).href);
await page.waitForFunction(() => typeof state !== 'undefined' && state.me?.id === 'u-hannah', null, { timeout: 15000 });
await page.waitForTimeout(500);
await page.evaluate(() => { document.querySelectorAll('.scrim, #overlay').forEach(x => x.classList.add('hidden'));
  state.me = { ...state.me, role: 'admin', companies: null, can_see_costs: true };
  const V = d => ({ id: 'v' + d, queue_day: d, site: 'plant1', company: 'WCLI', status: 'done', is_test: false, counted: true, is_balance: false, courier: false, per_so: 20, within: true, so_count: 1, label: d, client_name: 'C', arrived_at: d + 'T08:00:00+08:00', notified_at: d + 'T08:05:00+08:00', accepted_at: d + 'T08:06:00+08:00', ready_at: d + 'T08:10:00+08:00', loaded_at: d + 'T08:20:00+08:00', pk_visit_orders: [{ order_id: 'o' + d, sales: 100, counted: true }] });
  const days = []; for (const m of ['10', '11', '12']) for (let i = 1; i <= 20; i++) days.push(`2026-${m}-${String(i).padStart(2, '0')}`);
  window.__db = { pk_visits: days.map(V), pk_orders: [...days.map(d => ({ id: 'o' + d, kind: 'scheduled', so_no: 'S' + d, company: 'WCLI', status: 'done', lines: [] })),
    { id: 'b1', kind: 'scheduled', status: 'balance', hold_only: false, so_no: 'B1', client_name: 'Bal', site: 'plant1', company: 'WCLI', updated_at: '2026-10-04T22:00:00Z' }] };
  switchView = (o => function (v){ return o(v); })(switchView); });
const show = v => page.evaluate(async v => { document.querySelectorAll('main').forEach(m => m.parentElement.classList.add('hidden')); state.view = v; $(({ 'pk-report': 'screen-pk-report', reports: 'screen-reports', 'pk-tickets': 'screen-pk-tickets', board: 'screen-board', dtix: 'screen-dtix' })[v]).classList.remove('hidden'); }, v);
const val = (a, b) => page.evaluate(([a, b]) => $(a).value + ',' + $(b).value, [a, b]);
const type = async (id, t) => { await page.focus('#' + id); await page.keyboard.type(t, { delay: 15 }); await page.waitForTimeout(650); };
const away = async id => { await page.focus('#' + id); await page.waitForTimeout(250); };

await show('pk-report'); await page.evaluate(() => loadPkReport());
await type('pkr-from', '10012026'); await type('pkr-to', '10312026'); await page.waitForTimeout(200);
const pk = () => page.evaluate(() => ({ from: state.pkRep?.from, to: state.pkRep?.to, n: state.pkRep?.rows.length, red: !!$('pkr-from').style.boxShadow }));
let r = await pk(); ok('Pick-up Report: both dates stay as typed', await val('pkr-from', 'pkr-to') === '2026-10-01,2026-10-31', await val('pkr-from', 'pkr-to'));
ok('Pick-up Report: October only', r.n === 20 && r.from === '2026-10-01' && r.to === '2026-10-31', r);
ok('a balance left on 5 October, 6 AM says 5 October', /Oct 5/.test(await page.evaluate(() => [...document.querySelectorAll('#pkr-body tr')].find(x => /^B1\b/.test(x.innerText)).innerText)), await page.evaluate(() => [...document.querySelectorAll('#pkr-body tr')].find(x => /^B1\b/.test(x.innerText)).innerText));
await type('pkr-from', '11012026'); await type('pkr-to', '11102026'); r = await pk(); ok('then 1 to 10 November', r.n === 10 && r.from === '2026-11-01' && r.to === '2026-11-10', r);
await type('pkr-from', '12052026'); await away('pkr-co'); r = await pk(); ok('start after the end: refused, red, November stays', r.n === 10 && r.from === '2026-11-01' && r.red && await val('pkr-from', 'pkr-to') === '2026-12-05,2026-11-10', r);
await type('pkr-to', '12102026'); await away('pkr-co'); r = await pk(); ok('corrected: used, red gone', r.n === 6 && !r.red, r);
await page.focus('#pkr-from'); await page.keyboard.press('Backspace'); await away('pkr-co'); r = await pk(); ok('a half date left behind: the last date comes back, the other is kept', await val('pkr-from', 'pkr-to') === '2026-12-05,2026-12-10', await val('pkr-from', 'pkr-to'));
r = await page.evaluate(async () => { const f = fetchAll; let slow = true; fetchAll = async (l, q) => { const x = await f(l, q); if (slow && l === 'Loading pick-ups'){ slow = false; await new Promise(z => setTimeout(z, 400)); } return x; };
  $('pkr-from').value = '2026-10-01'; $('pkr-to').value = '2026-10-31'; const a = loadPkReport(); $('pkr-from').value = '2026-11-01'; $('pkr-to').value = '2026-11-10'; const b = loadPkReport(); await Promise.all([a, b]); fetchAll = f; return state.pkRep.from; });
ok('a slow older load does not replace the newer dates', r === '2026-11-01', r);

await show('reports'); await page.evaluate(() => { $('rp-preset').value = 'mtd'; applyPreset(); window.__loads = []; loadHistory = async () => []; const l = loadJobRowsRange; loadJobRowsRange = (a, b) => { __loads.push(a + ',' + b); return l(a, b); }; return loadReports(); });
await page.evaluate(() => { __loads = []; });
await type('rp-from', '10012026'); await type('rp-to', '10312026'); await page.waitForTimeout(300);
r = await page.evaluate(() => ({ loads: __loads.filter((x, i) => i % 2 === 0 || 1), lr: state.lr && state.lr.from + ',' + state.lr.to, preset: $('rp-preset').value }));
ok('Delivery Report: dates as typed, loaded for October', await val('rp-from', 'rp-to') === '2026-10-01,2026-10-31' && r.lr === '2026-10-01,2026-10-31' && r.preset === 'custom', r);
ok('Delivery Report: never asked for an incomplete date', !r.loads.some(x => !/^20\d\d-\d\d-\d\d,20\d\d-\d\d-\d\d$/.test(x)), r.loads);
await page.evaluate(() => { $('rp-preset').value = '30'; $('rp-preset').dispatchEvent(new Event('change')); }); await page.waitForTimeout(300);
r = await page.evaluate(() => [state.lr.from, addDays(localDate(), -29)]); ok('Delivery Report: Last 30 days still works', r[0] === r[1], r);

await show('pk-tickets'); await page.evaluate(() => loadPkTickets()); await type('pkt-from', '10012026'); await type('pkt-to', '10312026'); ok('Pick-up tickets: both typed', await val('pkt-from', 'pkt-to') === '2026-10-01,2026-10-31', await val('pkt-from', 'pkt-to'));
await show('dtix'); await page.evaluate(() => loadPkDtix()); await type('pkd-from', '10012026'); await type('pkd-to', '10312026'); ok('Delivery tickets: both typed', await val('pkd-from', 'pkd-to') === '2026-10-01,2026-10-31', await val('pkd-from', 'pkd-to'));
await page.evaluate(() => { document.querySelectorAll('.scrim').forEach(x => x.remove()); return openDailySummary('2026-10-31'); }); await page.waitForTimeout(200); await page.evaluate(() => $('overlay')?.classList.remove('hidden'));
await type('ds-date', '11302026'); ok('Daily summary: 10/31 typed over with 11/30', await page.evaluate(() => $('ds-date').value) === '2026-11-30', await page.evaluate(() => $('ds-date').value));
ok('no page errors', !errs.length, errs);
console.log(bad ? 'RESULT: FAIL ' + bad : 'RESULT: PASS'); await browser.close(); process.exit(bad ? 1 : 0);
