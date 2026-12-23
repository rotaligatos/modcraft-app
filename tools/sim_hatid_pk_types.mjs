// Simulation: HATID Pick-up Report split by type (2026-12-01) — scheduled / same-day / walk-in.
// Supabase is stubbed (no real data touched). Run: node tools/sim_hatid_pk_types.mjs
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
    if (k === 'gte') return (c, v) => { f.push(r => !(c in r) || r[c] >= v); return api; };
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

let fails = 0; const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fails++; };
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errs = []; page.on('pageerror', e => errs.push(e.message));
page.on('dialog', d => d.accept());
await page.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
await page.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
await page.goto(pathToFileURL(path.resolve('hatid.html')).href);
await page.waitForFunction(() => typeof state !== 'undefined' && state.me?.id === 'u-hannah', null, { timeout: 15000 });
await page.waitForTimeout(800);

const r = await page.evaluate(async () => {
  const day = localDate(), t = (m) => `${day}T0${m}:00:00+08:00`;
  const V = (id, kind, within, courier) => ({ id, queue_day: day, site: 'plant1', company: 'WCLI', status: 'done', is_test: false, counted: true, is_balance: false, courier: !!courier,
    per_so: within ? 20 : 50, within, so_count: 1, label: id, client_name: 'C ' + id, arrived_at: t(8), notified_at: t(8), accepted_at: t(8), ready_at: t(9), loaded_at: t(9),
    pk_visit_orders: [{ order_id: 'o' + id, sales: 100, counted: true }] });
  window.__db = {
    pk_visits: [V('s1','scheduled',true), V('s2','scheduled',false), V('s3','scheduled',true,true), V('d1','same_day',true), V('d2','same_day',false), V('w1','walkin',true)],
    pk_orders: [...['s1','s2','s3'].map(x => ({ id: 'o' + x, kind: 'scheduled', so_no: 'S' + x, company: 'WCLI' })), ...['d1','d2'].map(x => ({ id: 'o' + x, kind: 'same_day', so_no: 'S' + x, company: 'WCLI' })),
      { id: 'ow1', kind: 'walkin', so_no: 'Sw1', company: 'WCLI' },
      { id: 'n1', kind: 'same_day', status: 'no_show', pickup_date: day, company: 'WCLI' }, { id: 'n2', kind: 'same_day', status: 'no_show', pickup_date: day, company: 'WCLI' },
      { id: 'b1', kind: 'scheduled', status: 'balance', so_no: 'B1', client_name: 'Bal', site: 'plant1', company: 'WCLI', updated_at: t(8) }] };
  state.me = { ...state.me, role: 'admin', companies: null }; state.view = 'pk-report';
  const out = {};
  for (const k of ['', 'scheduled', 'same_day', 'walkin']){
    state.pkrType = k; await loadPkReport(); await new Promise(r => setTimeout(r, 100));
    const R = state.pkRep;
    out[k || 'all'] = { n: R.rows.length, ok: R.rows.filter(x => x.ok).length, kpis: Object.fromEntries(R.kpis.map(x => [x[0], x[1]])), bal: R.balances.length,
      visits: R.visitRows.length, tabs: [...document.querySelectorAll('[data-pkrt]')].map(b => b.textContent.trim()), on: document.querySelector('[data-pkrt].on')?.dataset.pkrt,
      cmp: !!document.querySelector('#pkr-body h3') && document.querySelector('#pkr-body').innerHTML.includes('Scheduled vs same-day'), cmpTable: R.cmpTable };
  }
  document.querySelector('[data-pkrt="same_day"]').click(); await new Promise(r => setTimeout(r, 300));
  out.click = state.pkrType;
  return out;
});
ok(r.all.n === 6 && r.all.cmp && r.all.tabs.length === 4, 'All: every pick-up, comparison table, 4 tabs (walk-in shown because there is one)');
const c = Object.fromEntries(r.all.cmpTable.map(x => [x[0], x.slice(1)]));
ok(c['SOs timed'].join() === '3,2,1' && c['Within target'][0] === '67% (2 of 3)' && c['Within target'][1] === '50% (1 of 2)' && c['No-shows'].join() === '0,2,0'
   && c['Picked up by courier rider'][0] === '33%', 'comparison: scheduled 2/3, same-day 1/2, no-shows by type, courier rider kept under its ticket type');
ok(r.scheduled.n === 3 && r.scheduled.ok === 2 && r.scheduled.kpis['No-shows'] === 0 && r.scheduled.bal === 1 && !r.scheduled.cmp && r.scheduled.on === 'scheduled', 'Scheduled tab: only scheduled (courier one included), its balance, no comparison');
ok(r.same_day.n === 2 && r.same_day.ok === 1 && r.same_day.kpis['No-shows'] === 2 && r.same_day.bal === 0 && r.same_day.visits === 2, 'Same-day tab: only same-day, its 2 no-shows');
ok(r.walkin.n === 1, 'Walk-in tab: the walk-in alone');
ok(r.click === 'same_day', 'clicking a tab switches the report');

const d = await page.evaluate(async () => {
  const day = localDate();
  __db.pk_visits.push({ id: 'q1', queue_day: day, site: 'plant1', company: 'WCLI', status: 'waiting', is_test: false, counted: true, so_count: 1, label: 'q1', client_name: 'Q', arrived_at: new Date(Date.now() - 600000).toISOString(), pk_visit_orders: [{ order_id: 'oq1', counted: true }] });
  __db.pk_orders.push({ id: 'oq1', kind: 'same_day', status: 'in_queue', pickup_date: day, so_no: 'SQ', company: 'WCLI' }, { id: 'e1', kind: 'scheduled', status: 'open', pickup_date: day, so_no: 'SE', company: 'WCLI', lines: [] });
  state.view = 'pk-dash'; await loadPkDash(); await new Promise(r => setTimeout(r, 200));
  const cards = [...document.querySelectorAll('[data-pkdb-type]')].map(e => ({ k: e.dataset.pkdbType, t: e.textContent.replace(/\s+/g, ' ') }));
  const hasType = document.querySelector('#pkdb-body').innerHTML.includes('<th>Type</th>');
  // Released today, by kind of item: 10+2 boards, 1 roll of 200 m + 30 m edgeband, 1,000 screws, services left out
  const relT = pkItemTotals([{ pk_visit_orders: [{ order_id: 'z', taken: [{ i: 0, qty: 10 }, { i: 1, qty: 2 }, { i: 2, qty: 1 }, { i: 3, qty: 30 }, { i: 4, qty: 1000 }, { i: 5, qty: 1 }, { i: 6, qty: 4 }, { i: 7, qty: 3 }, { i: 8, qty: 0 }] }] }],
    { z: { lines: [{ desc: 'Triplestar Plywood 2F Real White 18mm', unit: 'pc' }, { desc: '[SDP] Warm White MDF 4x8 1F (6mm, Stipple)', unit: 'pc' }, { desc: 'Warm White 1mmx22mm Premium Edgeband', unit: 'rolls (200m)' },
      { desc: 'Linear 1mmx22mm Premium Edgeband', unit: 'm' }, { desc: 'Chipboard Screw- Rainbow 4mm x 30mm', unit: 'pc' }, { desc: 'MSSI Service', unit: 'pc' }, { desc: 'Concealed Hinges with Plate and Screw Full', unit: 'pc' },
      { desc: 'Pearl White 12mmx3.05Mx0.76m Regular Solid Slab', unit: 'slabs' }, { desc: 'Classic Cream 4x8 0.7mm HPL', unit: 'pc' }] } });
  const sRpc = sb.rpc; sb.rpc = (n, p) => n === 'pk_items_released' ? Promise.resolve({ data: [{ desc: 'Triplestar Plywood 2F Real White 18mm', unit: 'pc', w: 5, m: 1200, y: 3400 }, { desc: 'MSSI Service', unit: 'pc', w: 1, m: 9, y: 9 }], error: null }) : sRpc(n, p);
  state.view = 'pk-report'; state.pkrType = ''; await loadPkReport(); await new Promise(r => setTimeout(r, 150)); const itemsTxt = document.querySelector('#pkdb-items')?.textContent || ''; sb.rpc = sRpc; state.view = 'pk-dash';
  const relYes = document.querySelector('#pkdb-released')?.textContent || '';
  const csc = canSeeCosts; window.canSeeCosts = () => false; await loadPkDash(); const relCard = document.querySelector('#pkdb-released')?.textContent || ''; window.canSeeCosts = csc;
  document.querySelector('[data-pkdb-type="same_day"]').click(); await new Promise(r => setTimeout(r, 300));
  return { itemsTxt, relT, relCard, relYes, cards, hasType, view: state.view, t: state.pkrType };
});
const C = Object.fromEntries(d.cards.map(x => [x.k, x.t]));
ok(/Boards/.test(d.itemsTxt) && /\(sheets\)\s*51,2003,400/.test(d.itemsTxt) && !/Service/.test(d.itemsTxt.replace('services', '')), 'Pick-up Report: items released this week, month and year');
ok(JSON.stringify(d.relT) === JSON.stringify({ board: 12, eb: 230, screw: 1000, hw: 4, slab: 3 }), 'Released today: items counted by kind, rolls in meters, services left out');
ok(/Released today/.test(d.relCard) && /Boards/.test(d.relCard) && !/₱/.test(d.relCard) && /Pick-up sales/.test(d.relYes), 'Released today card shown; sales left out for someone who may not see costs');
ok(d.cards.length === 4 && d.cards[0].k === '' && /Overall/.test(C['']) && /4 of 6 SOs/.test(C['']) && /1 in queue/.test(C['']) && /2 missed/.test(C['']), 'Dashboard: Overall box first, 4 of 6 SOs, 1 in queue, 2 missed');
ok( /67%/.test(C.scheduled) && /2 of 3 SOs/.test(C.scheduled) && /1 expected/.test(C.scheduled) && /1 by courier/.test(C.scheduled), 'Dashboard: scheduled card 67% (2 of 3), 1 expected, 1 by courier');
ok(/50%/.test(C.same_day) && /1 in queue/.test(C.same_day) && /2 missed/.test(C.same_day), 'Dashboard: same-day card 50%, 1 in queue, 2 missed');
ok(/100%/.test(C.walkin) && d.hasType, 'Dashboard: walk-in card shown; Released today has a Type column');
ok(d.view === 'pk-report' && d.t === 'same_day', 'Dashboard: clicking a card opens that type in the Report');
const m = await page.evaluate(async () => { const day = localDate(), o = (id, x) => ({ id, kind: 'scheduled', company: 'WCLI', site: 'plant1', so_no: id, client_name: id, lines: [], missed_count: 1, on_time: true, ...x });
  __db.pk_orders.push(o('TODAYMISS', { status: 'no_show', pickup_date: day, missed_last: day }), o('OLDMISS', { status: 'no_show', pickup_date: addDays(day, -4), missed_last: addDays(day, -4) }), o('REBOOKED', { status: 'open', pickup_date: day, missed_last: addDays(day, -4) }));
  state.view = 'pk-dash'; await loadPkDash(); const uls = [...document.querySelectorAll('#pkdb-body ul.alerts')].map(u => u.textContent); return uls; });
ok(/TODAYMISS/.test(m[0]) && !/OLDMISS|REBOOKED/.test(m[0]) && /OLDMISS/.test(m[1]) && !/TODAYMISS|REBOOKED/.test(m[1]), 'Dashboard: earlier misses with no new date are a separate list; one rebooked to today is not in it');
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' / ') : ''));
await browser.close(); console.log(fails ? `\n${fails} FAILED` : '\nAll passed'); process.exit(fails ? 1 : 0);
