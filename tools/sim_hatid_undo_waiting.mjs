// Simulation: undo requests waiting for the approver show on every tab (chip beside the bell + strip under the header) — 2026-12-17.
// Supabase is stubbed (no real data touched). Run: node tools/sim_hatid_undo_waiting.mjs
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const base = { email: 'x@x.com', active: true, schedule_steps: [], can_see_costs: false, pickup_site: 'plant1', pk_home: null, guide_lang: 'en', whats_new_seen: ['*'], company: 'WCLI', companies: ['WCLI', 'MSSI'] };
const MICKO = { ...base, id: 'u-micko', name: 'Micko Ortiz', role: 'field', pickup_role: 'wh_manager', pickup_roles: ['wh_manager'], can_approve_undo: true, positions: [{ p: 'wh_manager', co: ['WCLI', 'MSSI'] }] };
const ALICE = { ...base, id: 'u-alice', name: 'Alice', role: 'field', pickup_role: 'warehouse', pickup_roles: ['warehouse'], can_approve_undo: false, positions: [{ p: 'pk_warehouse', co: ['WCLI'] }] };
const ago = m => new Date(Date.now() - m * 60000).toISOString();
const REQ = (id, can, label, mins) => ({ id, kind: 'pickup', status: 'pending', label, from_status: 'done', back_to: 'ready', reason: 'Tapped by mistake', requested_name: 'Gilbert', requested_by: 'u-g', created_at: ago(mins), can_decide: can, can_forward: can, visit_id: 'v-' + id });
const STUB = me => `
window.__me = ${JSON.stringify(me)}; window.__rpc = []; window.__undo = [];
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
  from: chain, rpc: (n, a) => { window.__rpc.push({ n, a });
    return Promise.resolve({ data: n === 'ticket_undo_mine' ? window.__undo : n === 'ticket_undo_delegate_info' ? { approver: !!window.__me.can_approve_undo, people: [] } : null, error: null }); },
  channel(){ const c = { on: () => c, subscribe: () => c, unsubscribe(){} }; return c; }, removeChannel(){},
  storage: { from: () => ({ upload: () => Promise.resolve({ data: {}, error: null }), createSignedUrl: () => Promise.resolve({ data: { signedUrl: '' } }) }) },
  functions: { invoke: () => Promise.resolve({ data: null, error: null }) } }; } };`;

let fails = 0; const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fails++; };
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});
async function open(me, vp = { width: 1280, height: 900 }){
  const page = await browser.newPage({ viewport: vp });
  page.errs = []; page.on('pageerror', e => page.errs.push(e.message));
  page.on('dialog', d => d.accept());
  await page.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: STUB(me) }));
  await page.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
  await page.goto(pathToFileURL(path.resolve('hatid.html')).href);
  await page.waitForFunction(id => typeof state !== 'undefined' && state.me?.id === id, me.id, { timeout: 15000 });
  await page.waitForTimeout(900);
  return page;
}
const vis = (page, sel) => page.evaluate(s => { const e = document.querySelector(s); return !!e && !e.classList.contains('hidden') && e.offsetParent !== null; }, sel);

// ---- Warehouse manager with two requests waiting ----
let page = await open(MICKO);
ok(!(await vis(page, '#undo-chip')) && !(await vis(page, '#undo-bar')), 'nothing waiting → no chip, no strip');
await page.evaluate(r => { window.__undo = r; refreshUndoWaiting(true); }, [REQ('a', true, 'P1-007 · S81116', 90), REQ('b', true, 'P1-011 · S81200', 20)]);
await page.waitForTimeout(400);
ok(await vis(page, '#undo-chip'), 'chip beside the bell');
ok((await page.locator('#undo-chip-n').innerText()) === '2', 'chip counts 2');
ok(await vis(page, '#undo-bar') && /2 undo requests/.test(await page.locator('#undo-bar').innerText()), 'strip says 2 undo requests waiting');
for (const v of ['pk-wh', 'pk-tickets', 'pk-queue']){ await page.evaluate(v => switchView(v), v); await page.waitForTimeout(300);
  ok(await vis(page, '#undo-bar'), 'strip still shows on ' + v); }
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/strip.png' });
await page.click('#undo-bar [data-undo-list]'); await page.waitForTimeout(500);
ok(/Undo requests/.test(await page.locator('#overlay').innerText()) && await page.locator('#overlay [data-undo-ok]').count() === 2, 'strip opens the list with Approve buttons');
await page.evaluate(() => closeOverlay());
// one left after the other is decided
await page.evaluate(r => { window.__undo = r; refreshUndoWaiting(true); }, [REQ('a', true, 'P1-007 · S81116', 90), { ...REQ('b', true, 'P1-011', 20), status: 'approved' }]);
await page.waitForTimeout(400);
ok((await page.locator('#undo-chip-n').innerText()) === '1' && /P1-007 · S81116 — Gilbert asks to undo/.test(await page.locator('#undo-bar').innerText()), 'one left → strip names the ticket and who asked');
await page.click('#undo-chip'); await page.waitForTimeout(500);
ok(/Undo requests/.test(await page.locator('#overlay').innerText()), 'chip opens the list');
await page.evaluate(() => closeOverlay());
await page.evaluate(() => { window.__undo = []; refreshUndoWaiting(true); }); await page.waitForTimeout(400);
ok(!(await vis(page, '#undo-chip')) && !(await vis(page, '#undo-bar')), 'all decided → both gone');
ok(page.errs.length === 0, 'no page errors ' + page.errs.join(' | '));
await page.close();

// ---- phone width: chip still there (number only) ----
page = await open(MICKO, { width: 390, height: 800 });
await page.evaluate(r => { window.__undo = r; refreshUndoWaiting(true); }, [REQ('a', true, 'P1-007', 30)]);
await page.waitForTimeout(400);
ok(await vis(page, '#undo-chip') && await vis(page, '#undo-bar'), 'phone: chip and strip show');
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/phone.png' });
await page.close();

// ---- someone who only asked (can't approve) ----
page = await open(ALICE);
await page.evaluate(r => { window.__undo = r; refreshUndoWaiting(true); }, [{ ...REQ('a', false, 'P1-007', 30), requested_by: 'u-alice', mine: true }]);
await page.waitForTimeout(400);
ok(!(await vis(page, '#undo-chip')) && !(await vis(page, '#undo-bar')), 'own pending request, not an approver → nothing shown');
ok(page.errs.length === 0, 'no page errors ' + page.errs.join(' | '));
await page.close();

// ---- Practice: Logistics asks, then the Warehouse Manager sees the strip ----
page = await open(MICKO);
await page.evaluate(() => { closeOverlay(); const T = [{ id: 't-a', label: 'Truck A', status: 'active', fleet_type: 'company_owned', pool_id: 'p1', max_weight_kg: 3000, trips_per_day: 3 }];
  state.ref.trucks = T; state.ref.poolById = { p1: { id: 'p1', name: 'Pool', companies: ['WCLI'] } };
  prCtx = () => ({ today: localDate(), tA: T[0], tB: T[0], pool: state.ref.poolById.p1, dest: { id: 'd1' }, dest2: { id: 'd2' }, co: 'WCLI', addr: () => 'Sample address', agent: null });
  prStart('p-undo'); }); await page.waitForTimeout(1500);
ok(await page.evaluate(() => PR.persona === 'plg'), 'practice: starts as Logistics');
ok(!(await vis(page, '#undo-bar')), 'practice: Logistics sees no strip');
await page.evaluate(() => sb.rpc('ticket_undo_request', { p_kind: 'pickup', p_id: PR.undoV, p_reason: 'Tapped by mistake' }));
await page.evaluate(() => prAs('pwm')); await page.waitForTimeout(800);
ok(await vis(page, '#undo-bar') && await vis(page, '#undo-chip'), 'practice: Warehouse Manager sees the strip and chip');
await page.click('#undo-bar [data-undo-list]'); await page.waitForTimeout(600);
ok(await page.locator('#overlay [data-undo-ok]').count() === 1, 'practice: Approve undo is right there');
await page.click('#overlay [data-undo-ok]'); await page.waitForTimeout(800);
const okBtn = page.locator('#overlay button', { hasText: /^OK$/ }); if (await okBtn.count()) { await okBtn.first().click(); await page.waitForTimeout(1200); }
ok(await page.evaluate(() => (SIM.ticket_undo_requests || []).every(r => r.status !== 'pending')), 'practice: approved');
ok(!(await vis(page, '#undo-bar')), 'practice: strip gone after approving');
ok(page.errs.length === 0, 'no page errors (practice) ' + page.errs.join(' | '));
await browser.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
