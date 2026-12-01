// Simulation: per-trucker rate cards in HATID (2026-12-01) — CWLI has Pinay and FM Global, each with its own rates.
// Supabase is stubbed (no real data touched). Run: node tools/sim_hatid_rate_cards.mjs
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


const r = await page.evaluate(() => {
  const R = state.ref, out = {};
  R.poolById = { pc: { id: 'pc', name: 'CWLI', companies: ['CWLI'], second_drop_fee: 500, third_drop_fee: 300, succeeding_drop_fee: 200, backload_fee: 0 } };
  R.zoneById = { z: { id: 'z', pool_id: 'pc' } }; R.dests = [{ id: 'd1', name: 'Cebu City', zone_id: 'z', active: true }, { id: 'd2', name: 'Moalboal', zone_id: 'z', active: true }];
  R.providers = [{ id: 'pin', pool_id: 'pc', name: 'Pinay Transport Services', active: true }, { id: 'fm', pool_id: 'pc', name: 'FM Global Trucking', active: true, second_drop_fee: 800 }];
  R.providerById = Object.fromEntries(R.providers.map(p => [p.id, p])); R.provOk = true;
  R.rates = [
    { destination_id: 'd1', truck_class: 'bongo', rate: 2900, effective_from: '2026-03-18', provider_id: 'pin' },
    { destination_id: 'd1', truck_class: 'bongo', rate: 3100, effective_from: '2026-01-01', provider_id: 'fm' },
    { destination_id: 'd2', truck_class: 'bongo', rate: 5000, effective_from: '2026-01-01', provider_id: 'fm' }];
  R.trucks = [{ id: 't1', pool_id: 'pc', truck_class: 'bongo', provider_id: 'pin', uses_trip_rates: true }, { id: 't2', pool_id: 'pc', truck_class: 'bongo', provider_id: 'fm', uses_trip_rates: true }];
  R.truckById = Object.fromEntries(R.trucks.map(t => [t.id, t]));
  out.pin = truckRate('d1', R.truckById.t1, '2026-12-01')?.rate; out.fm = truckRate('d1', R.truckById.t2, '2026-12-01')?.rate;
  out.pinNone = truckRate('d2', R.truckById.t1, '2026-12-01');      // Pinay has no Moalboal rate: never borrows FM's
  out.cards = poolCards('pc').map(c => c.name);
  out.feeFm = feesFor('pc', 'fm').second_drop_fee; out.feePin = feesFor('pc', 'pin').second_drop_fee; out.feeFm3 = feesFor('pc', 'fm').third_drop_fee;
  out.costPin = tripCost(R.truckById.t1, ['d1'], '2026-12-01', 2); out.costFm = tripCost(R.truckById.t2, ['d1'], '2026-12-01', 2);
  out.warn = ruleWarnings ? 1 : 0;
  // FM Global's two layouts
  const longF = parseRateTable([['TRUCK TYPE', 'DESTINATION', 'TRUCKING RATE'], ['Bonggo', 'Cebu City', 3100], ['ELF', 'Cebu City', '3,600'], ['Forward', 'Cebu City', 4500], ['Bonggo', 'Naga', 3700]]);
  out.long = longF.rows.map(x => x.destination + ':' + Object.entries(x.rates).map(([k, v]) => k + '=' + v).join(',')).join(' | '); out.longCls = longF.classes.join(); out.longErr = longF.errors.length;
  const wide = parseRateTable([['Location', 'Bonggo', 'ELF', 'Forward'], ['Cebu City', 3100, 3600, 4500]]);
  out.wide = Object.entries(wide.rows[0].rates).map(([k, v]) => k + '=' + v).join(','); out.wideErr = wide.errors.length;
  // shared card only (MSSI-WCLI style) still works with no trucker
  R.poolById.pm = { id: 'pm', second_drop_fee: 300 }; R.zoneById.zm = { id: 'zm', pool_id: 'pm' }; R.dests.push({ id: 'd3', zone_id: 'zm', active: true });
  R.rates.push({ destination_id: 'd3', truck_class: 'standard', rate: 1800, effective_from: '2026-01-01', provider_id: null });
  out.shared = truckRate('d3', { pool_id: 'pm', truck_class: 'standard', provider_id: null }, '2026-12-01')?.rate; out.sharedCards = poolCards('pm').map(c => c.name).join();
  return out; });
ok(r.pin === 2900 && r.fm === 3100, 'each truck is costed from its own trucker’s rate (Pinay 2,900 / FM Global 3,100)');
ok(r.pinNone === null, 'no rate on a trucker’s card → no price (never borrows another trucker’s)');
ok(r.cards.join() === 'Pinay Transport Services,FM Global Trucking', 'CWLI shows one rate card per trucker');
ok(r.feeFm === 800 && r.feePin === 500 && r.feeFm3 === 300, 'trucker’s own drop fee when set, else the pool’s');
ok(r.costPin === 3400 && r.costFm === 3900, 'trip cost with 2 drops uses each trucker’s rate and fee (3,400 vs 3,900 → Pinay cheaper)');
ok(r.long === 'Cebu City:bongo=3100,elf=3600,forward=4500 | Naga:bongo=3700' && r.longCls === 'bongo,elf,forward' && !r.longErr, 'reads FM Global’s one-row-per-truck layout (“Bonggo” = Bongo)');
ok(r.wide === 'bongo=3100,elf=3600,forward=4500' && !r.wideErr, 'reads the consolidated layout with a “Location” column');
ok(r.shared === 1800 && r.sharedCards === 'Rate card', 'a pool with no truckers keeps its one shared card');

// Settings page and Areas page render with two cards
const v = await page.evaluate(async () => {
  state.me = { ...state.me, role: 'admin', companies: null }; state.ref.pools = [state.ref.poolById.pc]; state.pools = [state.ref.poolById.pc];
  state.ref.groups = [{ id: 'g', pool_id: 'pc', name: 'Metro Cebu', schedule_days: [1,2,3,4,5] }]; state.ref.groupById = { g: state.ref.groups[0] };
  state.ref.zones = [{ id: 'z', pool_id: 'pc', group_id: 'g', name: 'Metro Cebu' }]; state.ref.zoneById.z = state.ref.zones[0];
  state.ref.destById = Object.fromEntries(state.ref.dests.map(d => [d.id, d])); state.ref.brackets = [];
  let set = '', areas = '', cmp = '';
  try { if (!$('set-body')){ const d = document.createElement('div'); d.id = 'set-body'; document.body.append(d); } renderRateSettings(); set = $('set-body').innerText; } catch (e){ set = 'ERR ' + e.message; }
  try { if (!$('fleet-body')){ const d = document.createElement('div'); d.id = 'fleet-body'; document.body.append(d); } renderAreas(); areas = $('fleet-body').innerText;
    state.areasCard.pc = '*'; renderAreas(); cmp = $('fleet-body').innerHTML; } catch (e){ areas = 'ERR ' + e.message; }
  return { set, areas, cmp }; });
ok(/Pinay Transport Services/.test(v.set) && /FM Global Trucking/.test(v.set) && /Add trucker/.test(v.set), 'Settings › Trucking rates lists both truckers with Add trucker');
ok(/Rate card:/.test(v.areas) && /Compare/.test(v.areas), 'Areas & rates offers a card picker and Compare');
ok(/font-weight:700[^>]*>Pinay Transport Services ₱2,900/.test(v.cmp), 'Compare marks the cheapest rate (Pinay 2,900) in bold');
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' / ') : ''));
await browser.close();
console.log(fails ? `\n${fails} FAILED` : '\nAll passed'); process.exit(fails ? 1 : 0);
