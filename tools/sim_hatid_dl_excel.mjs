// Simulation: HATID delivery report — formatted Excel (2026-12-10).
// Supabase is stubbed (no real data touched). Run: node tools/sim_hatid_dl_excel.mjs
import fs from 'fs';
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ME = { id: 'u-hannah', email: 'hannah@x.com', name: 'Hannah (CWLI)', role: 'dispatcher', company: 'CWLI', companies: ['CWLI'], active: true, schedule_steps: ['prepare'],
  can_see_costs: false, pickup_role: 'sales_support', pickup_roles: ['sales_support', 'logistics'], pickup_site: null, pk_home: null, guide_lang: 'en', can_approve_undo: false, whats_new_seen: [] };
const STUB = `
window.__me = ${JSON.stringify(ME)};
function chain(t){ let single = false; const res = () => ({ data: t === 'job_staff' ? (single ? window.__me : [window.__me]) : (single ? null : []), error: null, count: 0 });
  const p = new Proxy(function(){}, { get(_, k){
    if (k === 'then') return (a, b) => Promise.resolve(res()).then(a, b);
    if (k === 'maybeSingle' || k === 'single') return () => { single = true; return p; };
    return () => p; } });
  return p; }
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

const N = Number(process.env.N || 0);   // extra rows, to time a big period
const run = async cost => {
  const info = await page.evaluate(async ({ cost, N }) => {
    state.me = { ...state.me, role: cost ? 'admin' : 'viewer', companies: null, can_see_costs: cost };
    const rec = o => ({ src: 'hatid', date: '2026-12-02', company: 'WCLI', tripKey: 'h|t1|2026-12-02|1', trip: 1, so: 'S1', customer: 'Client A', kg: 1200.5, truck: 'T1', truckName: 'Elf 1', cat: 'company', province: 'NCR', muni: 'Pasig', region: 'NCR',
      tc: 1500.25, cap: 3000, ctype: 'regular', sp: 'Ana', bkt: 0, lapse: -5, reason: null, outAt: '2026-12-02T08:55:00+08:00', outSrc: 'gps', target: '09:00', ticket: '77', docs: 'DR 1', cbm: 1.234, err: {}, sales: 25000, ...o });
    state.lr = { from: '2026-12-01', to: '2026-12-03', cmp: null, co: '', monthly: [], recs: [ rec({}),
      rec({ date: '2026-12-01', tripKey: 'x|1', src: 'excel', so: 'S2', bkt: 7, lapse: 75, reason: 'ld_weather', outAt: null, outSrc: null, target: null, cbm: undefined, err: { late: true, inc: true }, sales: null }),
      rec({ so: 'S4', company: 'CWLI', items: [{ desc: 'Cutting Services', qty: 1, unit: 'LM' }, { desc: 'Solid White 12mmx3.05Mx0.76m Solid White Basic Slab', qty: 2 }], trip: 0, bkt: null, sales: 0 }),
      rec({ so: 'S5', items: [{ desc: 'Steintek Service', qty: 1 }, { desc: 'MDF 4x8', qty: 9 }], trip: 0, bkt: null, sales: 0 }),
      rec({ so: 'S6', items: [{ desc: 'MSSI Service', qty: 1 }], trip: 0, bkt: null, sales: 0 }),
      rec({ so: 'S3', trip: 0, bkt: null, lapse: null, cap: null, tc: 0, outAt: null, target: null }), ...Array.from({ length: N }, (_, i) => rec({ so: 'B' + i, tripKey: 'b' + i })) ] };
    return { canSee: canSeeCosts() }; }, { cost, N });
  const t0 = Date.now();
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.evaluate(() => { exportDlExcel(); })]);
  const out = path.join(process.env.OUTDIR || (await import('os')).tmpdir(), `hatid-dl-excel-${cost ? 'cost' : 'nocost'}.xlsx`); await dl.saveAs(out);
  console.log('  file:', out, (Date.now() - t0) + ' ms', 'costs visible:', info.canSee);
  return require('../vendor/xlsx-0.18.5.full.min.js').read(fs.readFileSync(out), { cellNF: true, cellStyles: true });
};
const X = require('../vendor/xlsx-0.18.5.full.min.js');
const wb = await run(true), D = X.utils.sheet_to_json(wb.Sheets.Deliveries, { header: 1, range: 3, raw: true }), H = D[0].map(h => h.replace(/\n/g, ' ')), at = (so, h) => D.find(x => x[H.indexOf('SO / reference')] === so)[H.indexOf(h)];
const S = Object.fromEntries(X.utils.sheet_to_json(wb.Sheets.Scorecard, { header: 1, range: 4, raw: true }));
ok(wb.SheetNames.join() === 'Scorecard,Deliveries' && wb.Sheets.Deliveries['!autofilter'] && wb.Sheets.Deliveries.A2.v.includes('Company: All'), 'two titled sheets, filter buttons, dates and company on top');
ok(D[1][H.indexOf('SO / reference')] === 'S2' && Number.isInteger(at('S1', 'Delivery date')), 'sorted by date; real dates');
ok(Math.abs(at('S1', 'Departed') % 1 - 535 / 1440) < 1e-6 && Math.abs(at('S1', 'Target departure') % 1 - 540 / 1440) < 1e-6 && at('S2', 'Departed') == null, 'departed and target are times on the Manila clock');
ok(at('S1', 'Order value') === 25000 && at('S1', 'Transport cost') === 1500.25 && at('S1', 'CBM') === 1.234 && at('S1', 'Minutes vs target') === -5, 'amounts are numbers');
ok(at('S2', 'Dispatch') === 'Over 1 hr' && /Incomplete/.test(at('S2', 'Errors')) && at('S2', 'Late reason') === 'Weather', 'late dispatch, reason and errors in words');
ok(N || S.Trips === 2 && S['Orders delivered'] === 6 && Math.abs(S['On-time dispatch (OTS)'] - .5) < 1e-9 && Math.abs(S.OTIF - .833) < 1e-9, 'scorecard figures, percentages as percentages');
ok(at('S4', 'Slab / service') === 'Slab + CWLI service' && at('S4', 'Slab qty') === 2 && /^2 × Solid White.*; Cutting Services$/.test(at('S4', 'Slab / service items')) && at('S6', 'Slab / service') === 'MSSI service' && at('S5', 'Slab / service') == null && at('S2', 'Slab / service') === 'Not recorded', 'slab / service tags per order; Steintek blank; no item list says so');
const w2 = await run(false), H2 = X.utils.sheet_to_json(w2.Sheets.Deliveries, { header: 1, range: 3 })[0].map(h => h.replace(/\n/g, ' '));
const off = await page.evaluate(() => canSeeCosts());
ok(!off && !H2.includes('Transport cost') && !H2.includes('Order value') && !JSON.stringify(w2.Sheets.Scorecard).includes('TC per trip'), 'no cost columns for people who may not see costs');
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' / ') : ''));
await browser.close(); console.log(fails ? `\n${fails} FAILED` : '\nAll passed'); process.exit(fails ? 1 : 0);
