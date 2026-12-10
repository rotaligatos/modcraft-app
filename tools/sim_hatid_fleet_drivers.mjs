// Simulation: the loading screen offers the drivers set up in Fleet, with phones (2026-12-10). Supabase is stubbed; made-up names.
// Run: node tools/sim_hatid_fleet_drivers.mjs
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path';
const { chromium } = createRequire(import.meta.url)('playwright');
const ME = { id: 'u-1', email: 'a@x.com', name: 'Load Checker', role: 'dispatcher', companies: ['MSSI', 'WCLI'], active: true, schedule_steps: [], pickup_roles: [], guide_lang: 'en', whats_new_seen: [], positions: [{ p: 'load_checker', co: null }] };
const STUB = `
window.DB = { job_staff: [${JSON.stringify(ME)}], truck_crews: [], job_truck_drivers: [], job_trips: [], trucks: [
  { id:'t-co', label:'AAA 111 · Company', plate_no:'AAA 111', status:'active', fleet_type:'company_owned', pool_id:'p1', default_driver:'Juan App', default_helper:'Help One', contact_no:'0911', max_weight_kg:3000, trips_per_day:3 },
  { id:'t-3p', label:'BBB 222 · Trucker', plate_no:'BBB 222', status:'active', fleet_type:'3pl', pool_id:'p1', default_driver:'Pedro Fleet', default_helper:'Help Two', contact_no:'0922', max_weight_kg:3000, trips_per_day:3 },
  { id:'t-old', label:'OLD', plate_no:'OLD 1', status:'retired', fleet_type:'3pl', pool_id:'p1', default_driver:'Retired Guy', max_weight_kg:3000 },
  { id:'t-ceb', label:'CEB', plate_no:'CEB 1', status:'active', fleet_type:'3pl', pool_id:'p2', default_driver:'Cebu Guy', max_weight_kg:3000 }],
  logistics_pools: [{ id:'p1', name:'MSSI-WCLI', companies:['MSSI','WCLI'] }, { id:'p2', name:'CWLI', companies:['CWLI'] }], jobs: [] };
const mk = (id, truck) => ({ id, truck_id: truck, trip_no: 1, status: 'scheduled', company: 'WCLI', client_name: 'Client ' + id, quotation_serial: 'S' + id, prepared_at: '2026-01-01', items: [{ desc: 'Slab', unit: 'pc', qty: 2 }], trucks: {} });
window.__rpc = [];
function chain(t){ const f = []; let single = false, up = null;
  const run = () => { const rows = window.DB[t] || (window.DB[t] = []);
    if (up){ const i = rows.findIndex(r => r.truck_id === up.truck_id && r.work_date === up.work_date); if (i >= 0) Object.assign(rows[i], up); else rows.push({ ...up }); return { data: null, error: null }; }
    const out = rows.filter(r => f.every(([k, v]) => r[k] === undefined || r[k] === v)).map(r => ({ ...r })); return { data: single ? out[0] || null : out, error: null, count: out.length }; };
  const p = new Proxy(function(){}, { get(_, k){ if (k === 'then') return (a, b) => Promise.resolve(run()).then(a, b);
    if (k === 'eq') return (c, v) => { f.push([c, v]); return p; }; if (k === 'upsert') return r => { up = r; return p; };
    if (k === 'maybeSingle' || k === 'single') return () => { single = true; return p; }; return () => p; } }); return p; }
const STAFF = [{ id:'s-1', name:'Juan App' }, { id:'s-2', name:'Maria App' }];
const session = { access_token:'T', user:{ id:'u-1', email:'a@x.com' } };
window.supabase = { createClient(){ return { auth: { getSession: () => Promise.resolve({ data:{ session } }), getUser: () => Promise.resolve({ data:{ user: session.user } }), onAuthStateChange(cb){ setTimeout(() => cb('SIGNED_IN', session), 50); return { data:{ subscription:{ unsubscribe(){} } } }; }, signOut: () => Promise.resolve({}) },
  from: chain, rpc: (n, a) => { window.__rpc.push({ n, a }); let data = null; const D = window.DB;
    if (n === 'job_field_staff') data = STAFF;
    if (n === 'job_truck_driver_set'){ const nm = STAFF.find(s => s.id === a.p_staff)?.name; D.job_truck_drivers = D.job_truck_drivers.filter(x => x.staff_id !== a.p_staff);
      if (a.p_truck){ D.job_truck_drivers.push({ day:a.p_day, staff_id:a.p_staff, truck_id:a.p_truck }); const c = D.truck_crews.find(x => x.truck_id === a.p_truck && x.work_date === a.p_day); if (c) c.driver = nm; else D.truck_crews.push({ truck_id:a.p_truck, work_date:a.p_day, driver:nm }); }
      else D.truck_crews.forEach(c => { if (c.driver === nm) c.driver = null; }); }
    return Promise.resolve({ data, error: null }); },
  channel(){ const c = { on: () => c, subscribe: () => c, unsubscribe(){} }; return c; }, removeChannel(){}, storage: { from: () => ({ createSignedUrl: () => Promise.resolve({ data:{ signedUrl:'' } }) }) }, functions: { invoke: () => Promise.resolve({ data:null, error:null }) } }; } };
window.DB.jobs = [mk('1', 't-co'), mk('2', 't-3p')];`;
let fails = 0; const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fails++; };
const b = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});
const p = await b.newPage({ viewport: { width: 1280, height: 900 } }); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
await p.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
await p.goto(pathToFileURL(path.resolve('hatid.html')).href);
await p.waitForFunction(() => typeof state !== 'undefined' && state.me?.id === 'u-1' && state.ref?.trucks?.length, null, { timeout: 15000 }); await p.waitForTimeout(800);
await p.evaluate(() => { state.ref.trucks = DB.trucks.map(x => ({ ...x })); state.ref.truckById = Object.fromEntries(state.ref.trucks.map(t => [t.id, t])); });
const open = async k => { await p.evaluate(k => openLoadSheet(localDate(), k), k); await p.waitForSelector('#ld-drv'); };
const opts = () => p.locator('#ld-drv').innerText(), crew = t => p.evaluate(t => DB.truck_crews.find(c => c.truck_id === t), t);
const settle = () => p.waitForTimeout(500);
await open('t-co|1'); let o = await opts();
ok(/Juan App · 0911 — usual driver/.test(o) && /Maria App/.test(o), 'accounts listed; phone comes from Fleet');
ok(/Pedro Fleet · 0922 — BBB 222/.test(o), 'company truck also offers the Fleet driver with his number');
ok(o.split('Juan App').length === 2, 'a person with an account is listed once');
ok(!/Retired Guy|Cebu Guy/.test(o), 'retired trucks and the other pool are left out');
ok(/Choose the driver first/.test(await p.locator('#ld-why').innerText()), 'no driver yet → asks for one');
if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '/ld1.png' });
await p.click('#ld-usual'); await settle(); let c = await crew('t-co');
ok(c.driver === 'Juan App' && c.helper === 'Help One' && c.contact_no === '0911' && await p.evaluate(() => DB.job_truck_drivers.length === 1), 'usual crew in one tap: account assigned, helper and phone filled');
await p.selectOption('#ld-drv', 'f:t-3p'); await settle(); c = await crew('t-co');
ok(c.driver === 'Pedro Fleet' && c.contact_no === '0922' && await p.evaluate(() => DB.job_truck_drivers.length === 0), 'switch to a Fleet driver: saved with his number, old account released');
ok(await p.inputValue('#ld-drv') === 'f:t-3p' && !/Choose the driver/.test(await p.locator('#ld-why').innerText()), 'he stays selected and the driver step is satisfied');
ok(/no HATID account/.test(await p.locator('#overlay .sheet').innerText()), 'says he has no account');
if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '/ld2.png' });
await p.selectOption('#ld-drv', 'x'); ok(await p.locator('#ld-drvt').isVisible(), 'Someone else shows a name box');
await p.fill('#ld-drvt', 'New Person'); await p.press('#ld-drvt', 'Tab'); await settle(); c = await crew('t-co');
ok(c.driver === 'New Person' && !c.contact_no && await p.inputValue('#ld-drvt') === 'New Person', 'typed name saved; previous driver’s number not kept');
await p.selectOption('#ld-drv', 's-2'); await settle(); c = await crew('t-co');
ok(c.driver === 'Maria App' && await p.evaluate(() => DB.job_truck_drivers[0]?.staff_id === 's-2'), 'back to an account');
await p.selectOption('#ld-drv', ''); await settle(); c = await crew('t-co'); ok(!c.driver && await p.evaluate(() => !DB.job_truck_drivers.length), 'cleared');
await open('t-3p|1'); await p.click('#ld-usual'); await settle(); c = await crew('t-3p');
ok(c.driver === 'Pedro Fleet' && c.helper === 'Help Two', 'outside truck: usual crew without an account');
await p.evaluate(() => { closeOverlay(); openTripSheet(localDate(), ''); }); await p.waitForSelector('[data-drv="t-3p"]');
ok(await p.inputValue('[data-drv="t-3p"]') === 'f:t-3p', 'Trip sheet shows the same driver');
await p.selectOption('[data-drv="t-co"]', 'f:t-3p'); await settle(); ok((await crew('t-co')).driver === 'Pedro Fleet', 'Trip sheet can set a Fleet driver');
ok(!errs.length, 'no page errors ' + errs.join(' | '));
await b.close(); console.log(fails ? fails + ' failed' : 'all passed'); process.exit(fails ? 1 : 0);
