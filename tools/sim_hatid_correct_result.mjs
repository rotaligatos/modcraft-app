// Simulation: correct a completed delivery result with approval (2026-12-17, S81015 case).
// Supabase is stubbed (no real data touched). Runs the practice scenario d-correct end to end. Run: node tools/sim_hatid_correct_result.mjs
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
    prCtx = () => ({ today: localDate(), tA: T[0], tB: T[1], pool: state.ref.poolById.p1, dest: { id: 'd1' }, dest2: { id: 'd2' }, co: 'WCLI', addr: () => 'Sample address', agent: null }); prStart('d-correct'); }, TRUCKS);
  await page.waitForTimeout(1200);
}

let page = await open(ROY, null);
await practice(page);
ok(await page.evaluate(() => PR.persona === 'sup'), 'practice: starts as the Logistics Supervisor');
await page.waitForSelector('#overlay [data-correct-ask]', { timeout: 5000 }).catch(() => {});
ok(await page.locator('#overlay [data-correct-ask]').count() === 1, 'delivered job shows “Wrong delivery result? Ask to correct it”');
ok(await page.locator('#overlay [data-undo-ask]').count() === 0, 'the old “Ask to undo” is shown only to people who may ask for an undo');
await page.click('#overlay [data-correct-ask]');
await page.waitForSelector('#cr-go', { timeout: 5000 });
ok(/Delivered — all received/.test(await page.locator('#overlay .modal').innerText()), 'form shows the current result');
const k = await page.evaluate(() => outcomeLines(SIM.jobs.find(j => j.id === PR.corrJ)).find(x => x.g != null || /MDF|board/i.test(x.label)).k);
const q = await page.evaluate(k => { const x = outcomeLines(SIM.jobs.find(j => j.id === PR.corrJ)).find(y => y.k === k); return x.qty; }, k);
await page.fill(`[data-cr-q="${k}"]`, String(q - 1));
await page.click('#cr-go'); await page.waitForTimeout(300);
ok(!(await page.evaluate(() => (SIM.ticket_undo_requests || []).length)), 'no reason picked → nothing asked');
await page.selectOption(`[data-cr-r="${k}"]`, 'damaged');
ok(/Will become: Partial — some returned · coming back: 1 ×/.test(await page.locator('#cr-sum').innerText()), 'preview says Partial, 1 coming back');
await page.click('#cr-go'); await page.waitForTimeout(300);
ok(!(await page.evaluate(() => (SIM.ticket_undo_requests || []).length)), 'no “why correcting” → nothing asked');
await page.fill('#cr-why', '1 pc rejected by the client — blister');
if (process.env.SHOT){ await page.screenshot({ path: process.env.SHOT + '/form.png' }); }
await page.click('#cr-go'); await page.waitForTimeout(800);
const req = await page.evaluate(() => SIM.ticket_undo_requests[0]);
ok(req && req.status === 'pending' && req.lines?.outcome === 'partial' && /was: Delivered — all received/.test(req.lines_text), 'request saved with new + old result');
ok(await page.evaluate(() => SIM.jobs.find(j => j.id === PR.corrJ).delivery_outcome === 'full'), 'nothing changes before approval');
await page.waitForTimeout(1500);
ok(await page.evaluate(() => PR.persona === 'mgr'), 'practice moves on to the Logistics Manager');
await page.waitForSelector('#overlay [data-undo-ok]', { timeout: 5000 }).catch(() => {});
ok(/Approve correction/.test(await page.locator('#overlay [data-undo-ok]').first().innerText()), 'approver sees “Approve correction”');
ok(/Correct the delivery result/.test(await page.locator('#overlay').innerText()), 'list says what is being corrected');
if (process.env.SHOT){ await page.screenshot({ path: process.env.SHOT + '/approve.png' }); }
await page.click('#overlay [data-undo-ok]'); await page.waitForTimeout(800);
const j = await page.evaluate(() => SIM.jobs.find(j => j.id === PR.corrJ));
ok(j.delivery_outcome === 'partial' && j.status === 'completed', 'after approval: Partial, still Delivered');
ok(j.received.reasons[k] === 'damaged' && (j.received.items.includes(q - 1) || Object.values(j.received.boards).includes(q - 1)), 'received quantities + reason saved');
ok(await page.evaluate(() => SIM.job_events.some(e => e.job_id === PR.corrJ && /Delivery result corrected/.test(e.notes || ''))), 'history note written');
ok(await page.evaluate(() => !SIM.job_events.some(e => e.job_id === PR.corrJ && e.event_type === 'undo')), 'no undo event (trip not reopened)');
// a second request on the same delivery is refused while one is pending — and a same-result ask is refused
const r2 = await page.evaluate(() => simRpc('ticket_undo_request_result', { p_id: PR.corrJ, p_reason: 'x', p_received: SIM.jobs.find(j => j.id === PR.corrJ).received }));
ok(!!(await r2)?.error || !!r2?.error, 'same result again is refused');
ok(page.errs.length === 0, 'no page errors' + (page.errs.length ? ': ' + page.errs.join(' | ') : ''));
await browser.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS'); process.exit(fails ? 1 : 0);
