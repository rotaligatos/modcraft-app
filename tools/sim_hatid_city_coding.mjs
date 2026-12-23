// Simulation: number coding by city, and coding advisories popping up (2026-12-23). Supabase is stubbed; nothing real is touched.
// Run: node tools/sim_hatid_city_coding.mjs   (PW_EXE=<chrome>, SHOT=<folder>)
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
import fs from 'fs';
const { chromium } = createRequire(import.meta.url)('playwright');
const base = { id: 'u1', email: 'x@x.com', company: 'WCLI', companies: ['MSSI', 'WCLI'], active: true, schedule_steps: [], can_see_costs: false, pickup_site: 'plant1', pk_home: null, guide_lang: 'en', whats_new_seen: [...fs.readFileSync('hatid.html', 'utf8').matchAll(/\{ id: '(2026-\d\d-\d\d-[^']+)', date/g)].map(m => m[1]), pickup_role: null, pickup_roles: null };
const P = (name, role, positions, x = {}) => ({ ...base, name, role, positions: positions.map(p => ({ p, co: null })), ...x });
const SCHED = P('Scheduler', 'dispatcher', ['scheduler']), MGR = P('Manager', 'manager', ['log_manager']), CHK = P('Checker', 'dispatcher', ['load_checker']), WH = P('Supervisor WH', 'dispatcher', ['wh_supervisor']),
  CEBU = P('Cebu', 'dispatcher', ['scheduler'], { company: 'CWLI', companies: ['CWLI'] }), DRV = P('Driver', 'field', ['driver']), LSUP = P('Log Sup', 'dispatcher', ['supervisor']);
const D = { '1': '12', '2': '34', '3': '56', '4': '78', '5': '90' };
const truck = (id, plate, pool = 'p1', x = {}) => ({ id, label: id, plate_no: plate, pool_id: pool, status: 'active', powertrain: 'diesel', truck_class: 'elf', max_weight_kg: 5000, fleet_type: 'company_owned', ...x });
const now = new Date().toISOString();
const N = (id, title, area, effect, dates, x = {}) => ({ id, source: 'GMA News', title, url: 'https://n/' + id, summary: 'Sum ' + id, area, place: null, effect, detected_dates: dates, status: 'new', published_at: now, ...x });
const F = d => { const x = new Date(); x.setDate(x.getDate() + d); while ([0, 6].includes(x.getDay())) x.setDate(x.getDate() + 1); return new Date(x - x.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const f1 = F(40), f2 = F(45);
const DB = {
  coding_areas: [{ id: 'mm', name: 'Metro Manila (MMDA)', match: [], digits: D, windows: [['07:00', '10:00'], ['17:00', '20:00']], holidays: 'off', active: true },
    { id: 'makati', name: 'Makati City', match: ['makati'], digits: D, windows: [['07:00', '19:00']], holidays: 'confirm', active: true },
    { id: 'baguio', name: 'Baguio City', match: ['baguio'], digits: D, windows: [['07:00', '19:00']], holidays: 'on', active: true }],
  logistics_pools: [{ id: 'p1', name: 'MSSI-WCLI', companies: ['MSSI', 'WCLI'], coding_enabled: true, dispatch_target: '09:00', coding_dispatch_target: '10:00' }, { id: 'p2', name: 'CWLI', companies: ['CWLI'], coding_enabled: false }],
  delivery_groups: [{ id: 'g1', pool_id: 'p1', name: 'G', schedule_days: [1, 2, 3, 4, 5] }, { id: 'g2', pool_id: 'p2', name: 'G2', schedule_days: [1, 2, 3, 4, 5] }],
  delivery_zones: [{ id: 'z1', pool_id: 'p1', group_id: 'g1', name: 'Z' }, { id: 'z2', pool_id: 'p2', group_id: 'g2', name: 'Z2' }],
  delivery_destinations: [['dm', 'Makati City', 'z1'], ['db', 'Baguio City', 'z1'], ['dp', 'Pasig City', 'z1'], ['dd', 'Dagupan/ Mangaldan', 'z1'], ['dc', 'Cebu City', 'z2']].map(([id, name, zone_id]) => ({ id, name, zone_id, active: true, province: '' })),
  trucks: [truck('T7', 'ABC 1237'), truck('T8E', 'ABC 1238', 'p1', { powertrain: 'electric' }), truck('T1', 'ABC 1231'), truck('T3', 'ABC 1233')],
  job_calendar: [{ id: 'c1', day: '2026-12-24', kind: 'holiday', name: 'Christmas Eve', coding_suspended: true, suspension_scope: 'all', pool_id: null, area: null, source: 'x' },
    { id: 'c2', day: '2026-12-24', kind: 'coding_suspension', name: 'MMDA', coding_suspended: true, suspension_scope: 'all', pool_id: null, area: 'mm', source: 'x' },
    { id: 'c3', day: '2027-01-14', kind: 'coding_suspension', name: 'Makati', coding_suspended: true, suspension_scope: 'all', pool_id: null, area: 'makati', source: 'x' },
    { id: 'c4', day: '2027-01-21', kind: 'coding_suspension', name: 'MMDA', coding_suspended: true, suspension_scope: 'all', pool_id: null, area: 'mm', source: 'x' },
    { id: 'c5', day: '2027-01-28', kind: 'coding_suspension', name: 'MMDA am', coding_suspended: true, suspension_scope: 'am', pool_id: null, area: 'mm', source: 'x' }],
  job_coding_notices: [N('n1', 'Makati suspends coding', 'makati', 'suspended', [f1]), N('n2', 'MMDA suspends', 'mm', 'suspended', []), N('n3', 'No suspension in Baguio City over holidays', 'baguio', 'continues', []),
    N('n4', 'Quezon coding', null, 'suspended', [f1], { place: 'Naga City' }), N('n5', 'Old', 'mm', 'suspended', ['2026-01-05']), N('n6', 'Dagupan City suspends', null, 'suspended', [f2], { place: 'Dagupan City' })],
};
const stub = me => `
window.__me = ${JSON.stringify(me)}; window.__db = ${JSON.stringify(DB)}; window.__rpc = []; window.__w = [];
function chain(t){ let single = false; const f = []; let op = null, patch;
  const rows = () => t === 'job_staff' ? [window.__me] : (window.__db[t] || []).filter(r => f.every(x => x(r)));
  const run = () => { if (op === 'insert'){ const l = [].concat(patch); (window.__db[t] ||= []).push(...l.map(x => ({ id: 'new' + Math.random(), ...x }))); __w.push([t, op, l]); } if (op === 'update'){ rows().forEach(r => Object.assign(r, patch)); __w.push([t, op, patch]); } op = null;
    return { data: single ? rows()[0] || null : JSON.parse(JSON.stringify(rows())), error: null }; };
  const p = new Proxy(function(){}, { get(_, k){
    if (k === 'then') return (a, b) => Promise.resolve(run()).then(a, b);
    if (k === 'maybeSingle' || k === 'single') return () => { single = true; return p; };
    if (k === 'insert' || k === 'update') return v => { op = k; patch = v; return p; };
    if (k === 'eq' && window.__db[t]) return (c, v) => { f.push(r => r[c] === v); return p; };
    if (k === 'gte' && t === 'job_calendar') return (c, v) => { f.push(r => r[c] >= v); return p; };
    return () => p; } });
  return p; }
const session = { access_token: 'T', user: { id: 'u1', email: 'x@x.com' } };
window.supabase = { createClient(){ return {
  auth: { getSession: () => Promise.resolve({ data: { session } }), getUser: () => Promise.resolve({ data: { user: session.user } }),
    onAuthStateChange(cb){ setTimeout(() => cb('SIGNED_IN', session), 50); return { data: { subscription: { unsubscribe(){} } } }; }, signOut: () => Promise.resolve({}) },
  from: chain, rpc: (fn, a) => { window.__rpc.push([fn, a]);
    if (fn === 'coding_notice_handle'){ const n = __db.job_coding_notices.find(x => x.id === a.p_notice);
      if (n.status !== 'new') return Promise.resolve({ data: { ok: false, already: true, status: n.status, by: 'Erma' }, error: null });
      n.status = a.p_action === 'dismiss' ? 'dismissed' : 'applied';
      if (a.p_action === 'apply') a.p_days.forEach(d => __db.job_calendar.push({ id: 'c' + d + a.p_area, day: d, kind: 'coding_suspension', name: a.p_name, area: a.p_area, coding_suspended: a.p_scope !== 'none', suspension_scope: 'all', pool_id: null, source: 'n' }));
      return Promise.resolve({ data: { ok: true }, error: null }); }
    return Promise.resolve({ data: null, error: null }); },
  channel(){ const c = { on: () => c, subscribe: () => c, unsubscribe(){} }; return c; }, removeChannel(){},
  storage: { from: () => ({ upload: () => Promise.resolve({ data: {}, error: null }), createSignedUrl: () => Promise.resolve({ data: { signedUrl: '' } }) }) },
  functions: { invoke: () => Promise.resolve({ data: null, error: null }) } }; } };`;
let fails = 0; const ok = (c, m, x) => { console.log((c ? '  PASS ' : '  FAIL ') + m + (c || x === undefined ? '' : ' → ' + JSON.stringify(x))); if (!c) fails++; };
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {}); const errs = [];
async function open(me, vp = { width: 1280, height: 860 }){
  const page = await browser.newPage({ viewport: vp }); page.on('pageerror', e => errs.push(e.message)); page.on('dialog', d => d.accept());
  await page.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: stub(me) }));
  await page.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
  await page.goto(pathToFileURL(path.resolve('hatid.html')).href);
  await page.waitForFunction(() => typeof state !== 'undefined' && state.me?.id === 'u1' && state.ref?.trucks, null, { timeout: 15000 }); await page.waitForTimeout(3800);
  await page.evaluate(() => { document.querySelectorAll('#wn-card,#wn-pop').forEach(x => x.remove()); }); return page; }
const shot = async (p, n) => { if (process.env.SHOT) await p.screenshot({ path: path.join(process.env.SHOT, n + '.png') }); };
const up = p => p.locator('#cod-gate').isVisible();

const p = await open(SCHED);
{ console.log('Warnings by destination');
  const w = (t, d, x) => p.evaluate(([t, d, x]) => codingWarning(state.ref.truckById[t], d, x), [t, d, x]);
  let r = await w('T7', '2026-12-24', 'db'); ok(/coding in Baguio City on Thu, 7:00 AM–7:00 PM, even on this holiday/.test(r || ''), 'Baguio, holiday, plate 7 on Thursday: warned', r);
  r = await w('T7', '2026-12-24', 'dm'); ok(/MMDA suspended coding that day, but Makati City has not announced a suspension\. Please confirm/.test(r || ''), 'Makati while only MMDA suspended: asked to confirm', r);
  ok(await w('T7', '2026-12-24', 'dp') === null, 'Pasig that day: nothing');
  ok(await w('T1', '2026-12-24', 'db') === null, 'plate 1 on Thursday to Baguio: nothing');
  ok(await w('T8E', '2026-12-24', 'db') === null, 'electric truck: exempt');
  r = await w('T7', '2027-01-14', 'dm'); ok(/off the road in Metro Manila 7:00 AM–10:00 AM and 5:00 PM–8:00 PM/.test(r || '') && !/Makati/.test(r), 'Makati-only suspension: Metro Manila coding still counts, Makati does not', r);
  r = await w('T7', '2027-01-07', 'dm'); ok(/Metro Manila/.test(r || '') && /coding in Makati City on Thu, 7:00 AM–7:00 PM/.test(r), 'ordinary Thursday to Makati: both', r);
  r = await w('T7', '2027-01-21', 'dm'); ok(/please confirm/i.test(r || '') && !/off the road/.test(r), 'ordinary day, MMDA suspended, Makati silent: confirm', r);
  r = await w('T7', '2027-01-28', 'dp'); ok(/Metro Manila 5:00 PM–8:00 PM$/.test(r || ''), 'morning suspended: only the afternoon hours', r);
  ok(await w('T7', '2027-01-09', 'db') === null, 'Saturday: nothing');
  const t = await p.evaluate(() => [dispatchTarget(state.ref.truckById.T7, '2027-01-14').hm, dispatchTarget(state.ref.truckById.T7, '2027-01-21').hm]); ok(t[0] === '10:00' && t[1] === '09:00', 'leave-by time follows Metro Manila only', t);
  const h = await p.evaluate(() => dayStatusHtml('2026-12-24', 'Tomorrow', state.ref.pools[0])); ok(/still coded in Baguio City/.test(h) && /confirm Makati City/.test(h), 'top bar on a holiday names Baguio and Makati', h); }
{ console.log('Pop-up');
  ok(await up(p), 'shows by itself'); ok(/1 of 3/.test(await p.textContent('#cod-gate')), 'three need a decision (Baguio-on-holidays, other place and past date left out)', await p.textContent('#cod-gate .ann-h')); await shot(p, '1-popup');
  await p.click('#cod-g-ok'); await p.waitForTimeout(400);
  const a = await p.evaluate(() => __rpc.filter(x => x[0] === 'coding_notice_handle').pop()[1]); ok(a.p_area === 'makati' && a.p_scope === 'all' && a.p_days.length === 1, 'Apply sends Makati and the date', a);
  ok(/MMDA suspends/.test(await p.textContent('#cod-gate')) && await p.locator('#cod-g-ok').count() === 0, 'next advisory: no date in the news, so no one-tap Apply'); await shot(p, '2-popup-no-date');
  await p.click('#cod-g-edit'); await p.waitForTimeout(200); ok(!(await up(p)) && await p.inputValue('#cf [name=area]') === 'mm' && /Metro Manila/.test(await p.inputValue('#cf [name=name]')), 'form opens with the city filled in'); await shot(p, '3-form');
  await p.selectOption('#cf [name=area]', 'baguio'); ok(/Baguio City: number coding suspended/.test(await p.inputValue('#cf [name=name]')) && /only deliveries to Baguio/.test(await p.textContent('#cf-note')), 'changing the city changes the name and the note');
  await p.selectOption('#cf [name=area]', 'mm'); await p.fill('#cf [name=pick]', f2); await p.dispatchEvent('#cf [name=pick]', 'change'); ok(await p.inputValue('#cf [name=days]') === f2, 'date picker fills the dates');
  await p.click('#cf [type=submit]'); await p.waitForTimeout(700);
  ok(await up(p) && /Dagupan/.test(await p.textContent('#cod-gate')) && /no coding rule in HATID yet/.test(await p.textContent('#cod-gate')), 'after saving, the next one: Dagupan has no rule yet');
  await p.click('#cod-g-later'); ok(!(await up(p)), 'Later (1 hour) closes it'); await p.evaluate(() => codCheck()); await p.waitForTimeout(200); ok(!(await up(p)), 'and it stays closed');
  await p.evaluate(() => { localStorage.clear(); __db.job_coding_notices.find(x => x.id === 'n6').status = 'applied'; COD.shownId = null; codGate(); }); ok(await up(p), 'comes back after the hour');
  await p.click('#cod-g-no'); await p.waitForTimeout(300); ok(!(await up(p)) && /Erma already applied this/.test(await p.textContent('#toast')), 'someone else handled it first: says who'); }
{ console.log('Page'); await p.evaluate(() => { state.fleetSub = 'calendar'; switchView('fleet'); }); await p.waitForTimeout(900); const t = await p.textContent('#fleet-body');
  ok(/already warns for Baguio City on holidays/.test(t) && await p.locator('[data-note=n3]').count() === 1, 'the Baguio advisory: nothing to do, OK noted'); ok(/Other places \(1\)/.test(t) && /Naga City/.test(t), 'cities HATID doesn’t deliver to are apart');
  ok(/Coding rules by city/.test(t) && await p.locator('[data-cod-rule]').count() === 0, 'scheduler sees the rules, cannot change them'); await shot(p, '4-page'); await p.close(); }
{ console.log('Who sees it'); for (const [m, e] of [[MGR, true], [LSUP, true], [CHK, false], [WH, false], [CEBU, false], [DRV, false]]){ const q = await open(m); ok(await up(q) === e, `${m.name}: ${e ? 'yes' : 'no'}`);
    if (m === MGR){ await q.evaluate(() => { __db.job_coding_notices = []; state.ref.notices = []; codGate(); state.fleetSub = 'calendar'; switchView('fleet'); }); await q.waitForTimeout(900);
      await q.click('[data-cod-rule=""]'); await q.fill('#crf [name=name]', 'Dagupan City'); await q.fill('#crf [name=match]', 'dagupan'); ok(/Dagupan\/ Mangaldan/.test(await q.textContent('#crf-m')), 'manager adds a city: shows which destinations it covers'); await shot(q, '5-rule');
      await q.click('#crf [type=submit]'); await q.waitForTimeout(900); ok(/Dagupan City/.test(await q.textContent('#fleet-body')) && await q.evaluate(() => /coding in Dagupan/.test(codingWarning(state.ref.truckById.T7, '2027-01-07', 'dd'))), 'and it warns right away');
      await q.evaluate(() => prStart('d-coding')); await q.waitForTimeout(1500); ok(await up(q) && /PRACTICE/.test(await q.textContent('#cod-gate')), 'practice: sample advisory pops up'); await shot(q, '6-practice');
      const n0 = await q.evaluate(() => __rpc.length + __w.length); await q.click('#cod-g-ok'); await q.waitForTimeout(1300); ok(/Applied for everyone/.test(await q.textContent('#pr-card')) && !(await q.evaluate(() => __rpc.some(x => x[0] === 'coding_notice_handle'))), 'practice finishes, nothing real saved'); }
    await q.close(); }
  const m = await open(SCHED, { width: 390, height: 780 }); await shot(m, '7-phone'); ok(await m.evaluate(() => document.querySelector('#cod-gate .ann-c').getBoundingClientRect().right <= innerWidth), 'fits a phone'); await m.close(); }
ok(!errs.length, 'no page errors', errs); await browser.close(); console.log(fails ? `${fails} FAILED` : 'All passed'); process.exit(fails ? 1 : 0);
