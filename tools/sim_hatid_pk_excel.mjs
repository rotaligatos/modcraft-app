// Simulation: HATID pick-up report — formatted Excel + slab / MSSI tags (2026-12-10).
// Supabase is stubbed (no real data touched). Run: node tools/sim_hatid_pk_excel.mjs
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
import fs from 'fs';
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
const page = await browser.newPage({ viewport: { width: 1840, height: 900 } });
const errs = []; page.on('pageerror', e => errs.push(e.message));
page.on('dialog', d => d.accept());
await page.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
await page.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
await page.goto(pathToFileURL(path.resolve('hatid.html')).href);
await page.waitForFunction(() => typeof state !== 'undefined' && state.me?.id === 'u-hannah', null, { timeout: 15000 });
await page.waitForTimeout(800);

const REAL = process.env.PK_DATA ? JSON.parse(fs.readFileSync(process.env.PK_DATA, 'utf8')) : null;   // optional: a data file to look at, never committed
const r = await page.evaluate(async (REAL) => {
  const day = localDate(), t = m => `${day}T${m}:00+08:00`;
  const L = (...d) => d.map(([desc, qty, want], i) => ({ i, desc, qty, want: want !== false }));
  const V = (id, o) => ({ id, queue_day: day, site: 'plant1', company: 'WCLI', status: 'done', is_test: false, counted: true, is_balance: false, courier: false, per_so: 12.5, within: true, so_count: 1, label: id,
    client_name: 'Client ' + id, arrived_at: t('08:05'), notified_at: t('08:06'), accepted_at: t('08:07'), ready_at: t('08:10'), loaded_at: t('13:17'), arrived_name: 'A', ready_name: 'B', loaded_name: 'C', ...o });
  window.__db = REAL || {
    pk_visits: [
      V('P1-001', { pk_visit_orders: [{ order_id: 'o1', counted: true, taken: [{ i: 0, qty: 3 }, { i: 1, qty: 1 }] }] }),                                     // slab
      V('P1-002', { within: false, per_so: 44, over_reason: 'other', over_note: 'x'.repeat(120), pk_visit_orders: [{ order_id: 'o2', counted: true, taken: [{ i: 0, qty: 1 }] }] }),   // MSSI
      V('P1-003', { pk_visit_orders: [{ order_id: 'o3', counted: true, taken: [{ i: 1, qty: 5 }] }] }),                                                      // ticket has a slab, client did not take it
      V('P1-004', { pk_visit_orders: [{ order_id: 'o4', counted: true, taken: [] }] }),                                                                      // nothing recorded → ticket lines
      V('P1-005', { courier: true, pk_visit_orders: [{ order_id: 'o5', counted: true, taken: [{ i: 0, qty: 1 }] }] }) ],                                                    // adhesive only
    pk_orders: [
      { id: 'o1', kind: 'scheduled', so_no: 'S1', ticket_no: '29195', company: 'WCLI', lines: L(['Pearl Gray 12mmx3.05Mx0.76m Regular Solid Slab', 4], ['Solid Surface Adhesive', 1]) },
      { id: 'o2', kind: 'same_day', so_no: 'S2', company: 'WCLI', lines: L(['MSSI Service QT-W00000340', 1]) },
      { id: 'o3', kind: 'scheduled', so_no: 'S3', company: 'WCLI', lines: L(['Arctic 12mmx3.05Mx0.76m White Basic Slab', 2], ['Raw Boards 4x8 18mm PB', 5]) },
      { id: 'o4', kind: 'walkin', so_no: 'S4', company: 'WCLI', lines: L(['Crystal White18mmx3.00Mx0.800M Speckles Slab', 2], ['MSSI Service', 1, false]) },
      { id: 'o5', kind: 'scheduled', so_no: 'S5', company: 'WCLI', lines: L(['Solid Surface Adhesive - BAHAMAS', 1]) }] };
  state.me = { ...state.me, role: 'admin', companies: null }; switchView('pk-report'); await new Promise(r => setTimeout(r, 600));
  if (REAL){ $('pkr-from').value = REAL.pk_visits.map(v => v.queue_day).sort()[0]; $('pkr-to').value = day; }
  state.pkrType = ''; await loadPkReport(); await new Promise(r => setTimeout(r, 300));
  const tag = (company, desc) => pkHasLbl(pkContents({ company, lines: [{ i: 0, desc, qty: 1 }] }, [{ i: 0, qty: 1 }]));
  const tags = [tag('WCLI', 'Cutting Services'), tag('MSSI', 'Lamination Service'), tag('CWLI', 'Cutting Services'), tag('CWLI', 'Gluing Services'), tag('WCLI', 'Steintek Service - Polishing'), tag('WCLI', 'Solid Surface Fabrication')].join();
  const V2 = Object.fromEntries(state.pkRep.visitRows.map(v => [v.nums, [v.slab, v.slabs, v.mssi]]));
  const pick = h => { const e = $('pkr-d-has'); e.value = h; e.dispatchEvent(new Event('change')); return document.querySelectorAll('#pkr-d-tbl tbody tr').length; };
  const n = { slab: pick('slab'), mssi: pick('mssi'), none: pick('none'), all: pick('') };
  return { tags, V2, n, first: document.querySelector('#pkr-d-tbl tbody tr').innerText.split('\t') };
}, REAL);
const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.click('#pkr-xls')]);
const out = process.env.OUT || path.join((await import('os')).tmpdir(), 'hatid-pk-excel.xlsx'); await dl.saveAs(out);
const X = require('../vendor/xlsx-0.18.5.full.min.js'), wb = X.read(fs.readFileSync(out), { cellDates: false, cellNF: true, cellStyles: true });
console.log('  file:', out, '\n  sheets:', wb.SheetNames.join(' | '));
ok(['Summary', 'Scheduled vs same-day', 'Slab and services', 'SOs', 'Pick-ups in detail', 'By day', 'Balances'].join() === wb.SheetNames.join(), 'every sheet is there');
ok(wb.SheetNames.every(n => wb.Sheets[n].A1?.v && wb.Sheets[n].A4?.v && (wb.Sheets[n]['!cols'] || []).every(c => !c || c.width > 5)), 'every sheet: title, heading row at 4, column widths set');
ok(r.tags === 'MSSI service,MSSI service,CWLI service,CWLI service,,', 'the service follows the ticket company; Steintek and fabrication are not tagged');
if (!REAL){
  ok(JSON.stringify(r.V2) === JSON.stringify({ 'P1-001': [true, 3, false], 'P1-002': [false, 0, true], 'P1-003': [false, 0, false], 'P1-004': [true, 2, false], 'P1-005': [false, 0, false] }), 'tags follow what was taken; adhesive is not a slab; unticked lines ignored');
  ok(r.n.slab === 2 && r.n.mssi === 1 && r.n.none === 2 && r.n.all === 5, 'screen filter: 2 slab, 1 MSSI, 2 neither, 5 all');
  const D = wb.Sheets['Pick-ups in detail'], rows = X.utils.sheet_to_json(D, { header: 1, range: 3, raw: true }), H = rows[0].map(h => h.replace(/\n/g, ' ')), at = (q, h) => rows.find(x => x[H.indexOf('Queue no.')] === q)[H.indexOf(h)];
  ok(at('P1-001', 'Slab / service') === 'Slab' && at('P1-001', 'Slab qty') === 3 && at('P1-002', 'Slab / service') === 'MSSI service' && at('P1-003', 'Slab / service') == null, 'Excel has the same tags');
  ok(at('P1-001', 'Slab / service items') === '3 × Pearl Gray 12mmx3.05Mx0.76m Regular Solid Slab' && at('P1-002', 'Slab / service items') === 'MSSI Service QT-W00000340', 'and names the items');
  ok(Math.abs(at('P1-001', 'Arrived') % 1 - (8 * 60 + 5) / 1440) < 1e-6 && Math.abs(at('P1-001', 'Released') % 1 - (13 * 60 + 17) / 1440) < 1e-6 && Number.isInteger(at('P1-001', 'Date')), 'real Excel dates, times on the Manila clock');
  ok(at('P1-001', 'Odoo ticket') === 29195 && at('P1-002', 'Min per SO') === 44 && D['!autofilter'], 'numbers are numbers; filter buttons on');
  ok(at('P1-001', 'Type') === 'Scheduled' && at('P1-002', 'Type') === 'Same-day' && at('P1-004', 'Type') === 'Walk-in' && at('P1-005', 'Type') === 'Scheduled' && at('P1-005', 'Courier rider') === 'Yes', 'Type: scheduled / same-day / walk-in; a courier keeps the ticket type');
  const S = X.utils.sheet_to_json(wb.Sheets.SOs, { header: 1, range: 3, raw: true }), ti = S[0].indexOf('Type'), tg = S[0].indexOf('Slab / service');
  ok(S.slice(1).map(x => x[ti]).join() === 'Scheduled,Same-day,Scheduled,Walk-in,Scheduled', 'SOs sheet: same types');
  ok(S.slice(1).map(x => x[tg] || '').join() === 'Slab,MSSI service,,Slab,', 'SOs sheet: slab / MSSI per SO');
  const G = X.utils.sheet_to_json(wb.Sheets['Slab and services'], { header: 1, range: 4, raw: true });
  ok(G[0].slice(1, 7).join() === '2,5,2,2,0,1' && G[1].slice(1, 7).join() === '1,0,1,0,1,0' && G[2][1] === 0 && G[4][1] === 5, 'Slab and services sheet adds up');
} else console.log(r.n, r.first);
if (process.env.SHOT){ await page.evaluate(() => document.getElementById('pkr-detail').scrollIntoView()); await page.screenshot({ path: process.env.SHOT }); }
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' / ') : ''));
await browser.close(); console.log(fails ? `\n${fails} FAILED` : '\nAll passed'); process.exit(fails ? 1 : 0);
