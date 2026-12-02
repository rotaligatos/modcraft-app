// Simulation: undoing a locked load — unlock / move to another truck with approval (2026-12-02).
// Supabase is stubbed (no real data touched). Run: node tools/sim_hatid_positions.mjs
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROY = { id: 'u-roy', email: 'roy@x.com', name: 'Roy Napagao', role: 'dispatcher', company: 'MSSI', companies: ['MSSI', 'WCLI'], active: true, schedule_steps: [],
  can_see_costs: false, pickup_role: 'logistics', pickup_roles: ['logistics'], pickup_site: null, pk_home: 'pk-tickets', guide_lang: 'en', can_approve_undo: false, whats_new_seen: [],
  positions: [{ p: 'load_checker', co: ['MSSI', 'WCLI'] }, { p: 'pk_logistics', co: ['MSSI', 'WCLI'] }] };
const STUB = (me, deleg) => `
window.__me = ${JSON.stringify(me)}; window.__rpc = [];
window.__deleg = ${JSON.stringify(deleg)};
function chain(t){ let single = false; const res = () => ({ data: t === 'job_staff' ? (single ? window.__me : [window.__me]) : (single ? null : []), error: null, count: 0 });
  const p = new Proxy(function(){}, { get(_, k){
    if (k === 'then') return (a, b) => Promise.resolve(res()).then(a, b);
    if (k === 'maybeSingle' || k === 'single') return () => { single = true; return p; };
    return () => p; } });
  return p; }
const session = { access_token: 'T', user: { id: window.__me.id, email: window.__me.email } };
window.supabase = { createClient(){ return {
  auth: { getSession: () => Promise.resolve({ data: { session } }), getUser: () => Promise.resolve({ data: { user: session.user } }),
    onAuthStateChange(cb){ setTimeout(() => cb('SIGNED_IN', session), 50); return { data: { subscription: { unsubscribe(){} } } }; }, signOut: () => Promise.resolve({}) },
  from: chain, rpc: (n, a) => { window.__rpc.push({ n, a }); return Promise.resolve({ data: n === 'job_deleg_info' ? window.__deleg : n === 'job_deleg_set' ? 'new-id' : null, error: null }); },
  channel(){ const c = { on: () => c, subscribe: () => c, unsubscribe(){} }; return c; }, removeChannel(){},
  storage: { from: () => ({ upload: () => Promise.resolve({ data: {}, error: null }), createSignedUrl: () => Promise.resolve({ data: { signedUrl: '' } }) }) },
  functions: { invoke: () => Promise.resolve({ data: null, error: null }) } }; } };`;

let fails = 0; const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fails++; };
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});
async function open(me, deleg){
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.errs = []; page.on('pageerror', e => page.errs.push(e.message)); page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text()); });
  page.on('dialog', d => d.accept());
  await page.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: STUB(me, deleg) }));
  await page.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
  await page.goto(pathToFileURL(path.resolve('hatid.html')).href);
  await page.waitForFunction(id => typeof state !== 'undefined' && state.me?.id === id, me.id, { timeout: 15000 });
  await page.waitForTimeout(900);
  return page;
}
const visibleTabs = page => page.evaluate(() => [...document.querySelectorAll('.tab')].filter(t => !t.classList.contains('hidden')).map(t => t.dataset.view));


const TRUCKS = [{ id: 't-a', label: 'Truck A', status: 'active', fleet_type: 'company_owned', pool_id: 'p1', max_weight_kg: 3000, trips_per_day: 3 },
  { id: 't-b', label: 'Truck B', status: 'active', fleet_type: 'company_owned', pool_id: 'p1', max_weight_kg: 3000, trips_per_day: 3 }];
async function practice(page){
  await page.evaluate(T => { closeOverlay(); state.ref.trucks = T; state.ref.poolById = { p1: { id: 'p1', name: 'Pool', companies: ['WCLI'] } };
    prCtx = () => ({ today: localDate(), tA: T[0], tB: T[1], pool: state.ref.poolById.p1, dest: { id: 'd1' }, dest2: { id: 'd2' }, co: 'WCLI', addr: () => 'Sample address', agent: null }); prStart('d-load-move'); }, TRUCKS);
  await page.waitForTimeout(1200);
}
// ---- Load Checker asks; manager approves ----
let page = await open(ROY, null);
await practice(page);
ok(await page.evaluate(() => PR.persona === 'chk' && state.view === 'load'), 'practice: Load Checker on Load check');
ok(await page.locator('[data-lrq-mv]').count() === 1 && /Ask to move/.test(await page.locator('[data-lrq-mv]').innerText()), 'locked load shows “Ask to move to another truck” (not an approver)');
ok(await page.locator('[data-lrq-unl]').count() === 1 && /Ask to unlock/.test(await page.locator('[data-lrq-unl]').innerText()), 'and “Ask to unlock”');
await page.click('[data-lrq-mv]'); await page.waitForSelector('#lm-go'); await page.waitForTimeout(1500);
ok(/Truck B · Trip 1/.test(await page.locator('#lm-to').innerText()), 'move window offers Truck B');
await page.click('#lm-go'); await page.waitForTimeout(200);
ok(await page.evaluate(() => !(SIM.job_load_requests || []).length), 'no reason → nothing sent');
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/move.png' });
await page.click('#lm-bd'); await page.fill('#lm-r', 'Truck broke down — engine won’t start');
await page.click('#lm-go'); await page.waitForTimeout(1500);
ok(await page.evaluate(() => (SIM.job_load_requests || []).some(x => x.status === 'pending' && x.kind === 'move' && x.to_truck === 't-b')), 'request sent, pending');
ok(await page.evaluate(() => SIM.jobs.filter(j => j.truck_id === 't-a').length === 2), 'nothing moved yet');
await page.waitForFunction(() => PR.persona === 'mgr', null, { timeout: 8000 }).catch(() => {});
await page.waitForTimeout(1200);
ok(await page.evaluate(() => PR.persona === 'mgr'), 'practice moves on to the Manager');
ok(/asks to move the load/.test(await page.locator('#lc-body').innerText()), 'manager sees the request on the truck card');
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/req.png' });
await page.click('[data-lrq-ok]'); await page.waitForTimeout(1500);
ok(await page.evaluate(() => (SIM.job_load_requests || [])[0].status === 'approved'), 'approved');
ok(await page.evaluate(() => SIM.jobs.filter(j => j.truck_id === 't-b' && j.trip_no === 1 && !j.load_check).length === 2), 'both drops moved to Truck B, load check cleared');
ok(await page.evaluate(() => { const r = SIM.job_trips.find(x => x.truck_id === 't-a'); return r && !r.load_locked_at; }), 'old trip unlocked');
ok(await page.evaluate(() => SIM.job_events.some(e => e.event_type === 'load_moved')), 'history records the move');
ok(page.errs.length === 0, 'no page errors (move) ' + page.errs.join(' | '));
// ---- re-check on Truck B: 3 photos needed before locking ----
await page.evaluate(() => { prGo(3); }); await page.waitForTimeout(1000);
await page.evaluate(() => { SIM.job_truck_drivers.push({ id: 'd-b', day: localDate(), staff_id: 'practice-drv', truck_id: 't-b' }); openLoadSheet(localDate(), 't-b|1'); });
await page.waitForSelector('#ld-lock'); await page.waitForTimeout(400);
await page.evaluate(() => { const b = document.getElementById('ld-allall'); b && b.click(); }); await page.waitForTimeout(800);
ok(await page.locator('#ld-lock').isDisabled() && /at least 3 photos/.test(await page.locator('#ld-why').innerText()), 'lock stays off until 3 photos');
const fail0 = await page.evaluate(() => simRpc('job_trip_update', { p_date: localDate(), p_truck: 't-b', p_trip: 1, p_patch: { lock: true } }).then(r => r.error?.message));
ok(/3 photos/.test(fail0 || ''), 'locking without photos is refused');
await page.click('#ld-sample'); await page.waitForTimeout(500);
ok(await page.locator('#ld-th img').count() === 3 && !(await page.locator('#ld-lock').isDisabled()), '3 photos → lock enabled');
if (process.env.SHOT) { await page.locator('#ld-lock').scrollIntoViewIfNeeded(); await page.screenshot({ path: process.env.SHOT + '/photos.png' }); }
await page.click('#ld-lock'); await page.waitForTimeout(1500);
ok(await page.evaluate(() => { const r = SIM.job_trips.find(x => x.truck_id === 't-b' && x.trip_no === 1); return !!r?.load_locked_at && r.load_photos?.length === 3 && r.load_photos.every(p => p.startsWith('loads/t-b/')); }), 'locked with the 3 photos stored on the trip');
ok(await page.locator('#ld-locked-th img').count() === 3, 'locked sheet shows the photos');
ok(page.errs.length === 0, 'no page errors (photos) ' + page.errs.join(' | '));
// ---- decline + an approver unlocking at once ----
await practice(page);
await page.evaluate(() => prGo(3)); await page.waitForTimeout(1200);
page.once('dialog', d => d.accept('x'));
await page.click('[data-lrq-unl]'); await page.waitForSelector('#overlay .ask-wrap textarea, #overlay .ask-wrap input');
await page.locator('#overlay .ask-wrap textarea, #overlay .ask-wrap input').first().fill('Recount — 2 boards short');
await page.locator('#overlay .ask-wrap .btn.primary').click(); await page.waitForTimeout(1200);
ok(await page.evaluate(() => (SIM.job_load_requests || []).some(x => x.kind === 'unlock' && x.status === 'pending')), 'unlock request pending');
await page.evaluate(() => prAs('mgr', 'load')); await page.waitForTimeout(1000);
await page.click('[data-lrq-no]'); await page.waitForSelector('#overlay .ask-wrap .btn.primary');
await page.locator('#overlay .ask-wrap textarea, #overlay .ask-wrap input').first().fill('Count again first');
await page.locator('#overlay .ask-wrap .btn.primary').click(); await page.waitForTimeout(1200);
ok(await page.evaluate(() => (SIM.job_load_requests || []).some(x => x.kind === 'unlock' && x.status === 'declined')), 'declined');
ok(await page.evaluate(() => !!SIM.job_trips.find(x => x.truck_id === 't-a').load_locked_at), 'still locked after decline');
ok(/did not approve unlocking/.test(await page.locator('#lc-body').innerText()), 'card shows it was declined and why');
ok(/^🔓 Unlock$/.test((await page.locator('[data-lrq-unl]').innerText()).trim()), 'manager sees a direct “Unlock”');
await page.click('[data-lrq-unl]'); await page.waitForSelector('#overlay .ask-wrap .btn.primary');
await page.locator('#overlay .ask-wrap textarea, #overlay .ask-wrap input').first().fill('Wrong board loaded');
await page.locator('#overlay .ask-wrap .btn.primary').click(); await page.waitForTimeout(1200);
ok(await page.evaluate(() => !SIM.job_trips.find(x => x.truck_id === 't-a').load_locked_at && (SIM.job_load_requests || []).some(x => x.kind === 'unlock' && x.status === 'approved' && x.decided_by === 'practice-mgr')), 'manager’s own request is approved at once and unlocks');
ok(page.errs.length === 0, 'no page errors (unlock) ' + page.errs.join(' | '));
await browser.close();
console.log(fails ? `\n${fails} FAILED` : '\nAll passed');
process.exit(fails ? 1 : 0);
