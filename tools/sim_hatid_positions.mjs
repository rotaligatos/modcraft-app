// Simulation: positions, the Load Checker screen and My delegations in HATID (2026-12-02).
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
  page.errs = []; page.on('pageerror', e => page.errs.push(e.message));
  page.on('dialog', d => d.accept());
  await page.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: STUB(me, deleg) }));
  await page.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
  await page.goto(pathToFileURL(path.resolve('hatid.html')).href);
  await page.waitForFunction(id => typeof state !== 'undefined' && state.me?.id === id, me.id, { timeout: 15000 });
  await page.waitForTimeout(900);
  return page;
}
const visibleTabs = page => page.evaluate(() => [...document.querySelectorAll('.tab')].filter(t => !t.classList.contains('hidden')).map(t => t.dataset.view));

// ---- Roy: Load Checker only ----
const INFO = { is_admin: false, positions: [{ p: 'load_checker', co: ['MSSI', 'WCLI'], label: 'Load Checker', delegable: true }, { p: 'pk_logistics', co: ['MSSI', 'WCLI'], label: 'Pick-up Logistics', delegable: true }],
  out: [], in: [], all: null, history: [], people: [{ id: 'u-gil', name: 'Gilbert Malaga', title: 'Scheduler' }, { id: 'u-erma', name: 'Erma Bernabe', title: 'Supervisor' }] };
let page = await open(ROY, INFO);
ok(await page.evaluate(() => state.view) === 'load', 'Roy opens on 📦 Load check');
ok(JSON.stringify(await visibleTabs(page)) === '["load"]', 'Roy sees only the Load check tab in Delivery mode');
ok(/Load Checker/.test(await page.locator('#who').innerText()) && /Pick-up Logistics/.test(await page.locator('#who').innerText()), 'header shows his positions');
await page.evaluate(() => switchView('dash')); await page.waitForTimeout(200);
ok(await page.evaluate(() => state.view) === 'load', 'asking for the Dashboard keeps him on Load check');
ok(/No trucks are scheduled/.test(await page.locator('#lc-body').innerText()), 'Load check lists the day’s trucks (none in the stub)');
ok(await page.evaluate(() => !document.querySelector('#btn-mode').classList.contains('hidden')), 'he can still switch to Pick-up for his Pick-up Logistics job');
// My delegations
await page.click('#btn-me'); await page.waitForTimeout(150);
ok(await page.locator('#me-deleg').count() === 1, '👤 has 🤝 My delegations');
await page.click('#me-deleg'); await page.waitForSelector('#dg-go');
ok(await page.locator('#dg-pos option').count() === 2, 'he can hand over either of his two positions');
ok(await page.locator('.dg-co').count() === 2, 'company ticks for MSSI and WCLI');
await page.selectOption('#dg-to', 'u-gil');
await page.locator('.dg-co[value=MSSI]').uncheck();
await page.check('[name=dg-u][value=at]');
await page.fill('#dg-until', '2099-01-05T17:00');
await page.fill('#dg-note', 'leave');
await page.click('#dg-go'); await page.waitForTimeout(300);
let set = (await page.evaluate(() => __rpc)).filter(x => x.n === 'job_deleg_set').pop();
ok(set && set.a.p_position === 'load_checker' && set.a.p_to === 'u-gil' && JSON.stringify(set.a.p_companies) === '["WCLI"]' && /^2099-01-05/.test(set.a.p_until) && set.a.p_note === 'leave',
  'Hand over sends the job, person, WCLI only, end date and note');
ok(page.errs.length === 0, 'no page errors (Roy) ' + page.errs.join(' | '));

// ---- practice: “Hand over your job while away” (sample world; prCtx stubbed — the stub has no trucks) ----
await page.evaluate(() => { closeOverlay(); prCtx = () => ({ today: localDate() }); prStart('d-deleg'); });
await page.waitForTimeout(900);
ok(await page.evaluate(() => PR.persona === 'wh' && /Warehouse/.test($('who').innerText)), 'practice: playing the Warehouse');
await page.click('#btn-me'); await page.waitForTimeout(1300);
await page.click('#me-deleg'); await page.waitForSelector('#dg-go'); await page.waitForTimeout(1300);
ok(await page.locator('#dg-pos').inputValue() === 'warehouse', 'practice: Warehouse (outbound) offered to hand over');
await page.selectOption('#dg-to', 'practice-chk'); await page.click('#dg-go'); await page.waitForTimeout(1800);
ok(await page.evaluate(() => (SIM.deleg || []).some(x => x.active && x.from === 'practice-wh' && x.to === 'practice-chk')), 'practice: handed over to the Load Checker');
await page.waitForFunction(() => PR.persona === 'chk' && /You are covering/.test($('overlay').innerText), null, { timeout: 6000 }).catch(() => {});
ok(await page.evaluate(() => PR.persona === 'chk' && /You are covering/.test($('overlay').innerText) && /Warehouse/.test($('overlay').innerText)), 'practice: as the Load Checker, “You are covering Warehouse”');
ok(await page.evaluate(() => state.view) === 'load', 'practice: the Load Checker persona lands on Load check');
ok(page.errs.length === 0, 'no page errors (practice) ' + page.errs.join(' | '));
await page.close();

// ---- a scheduler (Gilbert) covering for Roy: normal office tabs, label says covering ----
page = await open({ ...ROY, id: 'u-gil', email: 'gil@x.com', name: 'Gilbert Malaga', positions: [{ p: 'scheduler', co: ['MSSI', 'WCLI'] }, { p: 'pk_logistics', co: ['MSSI', 'WCLI'] }] },
  { ...INFO, positions: [], in: [{ id: 'd1', position: 'load_checker', label: 'Load Checker (WCLI)', from_name: 'Roy Napagao', until: '2099-01-05T09:00:00Z', since: '2026-12-02T01:00:00Z' }] });
ok(await page.evaluate(() => state.view) === 'dash', 'Gilbert (Scheduler) still opens on the Dashboard');
const gt = await visibleTabs(page);
ok(gt.includes('load') && gt.includes('board') && gt.includes('sched'), 'Gilbert sees Load check next to his normal tabs');
ok(/covering Load Checker for Roy/.test(await page.locator('#who').innerText()), 'header says he is covering Load Checker for Roy');
await page.click('#btn-me'); await page.waitForTimeout(150);
ok(/You are covering/.test(await page.locator('#overlay').innerText()), '👤 shows what he is covering');
await page.click('#me-deleg'); await page.waitForSelector('[data-dg-end]');
ok(/Stop covering/.test(await page.locator('#overlay').innerText()), 'My delegations: Stop covering');
await page.click('[data-dg-end]'); await page.waitForTimeout(300);
ok((await page.evaluate(() => __rpc)).some(x => x.n === 'job_deleg_end' && x.a.p_id === 'd1'), 'Stop covering ends that delegation');
ok(page.errs.length === 0, 'no page errors (Gilbert) ' + page.errs.join(' | '));
await page.close();

// ---- temporary person with no position yet ----
page = await open({ ...ROY, id: 'u-temp', email: 'temp@x.com', name: 'Temp', role: 'pickup', pickup_role: null, pickup_roles: null, positions: [] }, { ...INFO, positions: [] });
ok(await page.locator('#screen-noaccess').isVisible() && /No job handed to you yet/.test(await page.locator('#screen-noaccess').innerText()), 'no position and nothing handed over → “No job handed to you yet”');
await page.close();

// ---- older single-role account: unchanged ----
const { positions, ...old } = ROY;
page = await open({ ...old, id: 'u-old', name: 'Old Dispatcher' }, null);
ok(await page.evaluate(() => state.view) === 'dash' && /Dispatcher/.test(await page.locator('#who').innerText()), 'older account (no positions) behaves as before');
ok(page.errs.length === 0, 'no page errors (older) ' + page.errs.join(' | '));
await page.close();

await browser.close();
console.log(fails ? `\n${fails} FAILED` : '\nAll passed');
process.exit(fails ? 1 : 0);
