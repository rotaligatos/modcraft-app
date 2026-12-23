// Simulation: Client not proceeding today — HATID Pick-up 2026-12-23.
// Supabase is stubbed; nothing real is touched. The database side is supabase_hatid_pk_not_today.sql.
// Run: node tools/sim_hatid_pk_not_today.mjs   (PW_EXE=<chrome> if Playwright's own browser isn't installed)
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ME = { id: 'u-ss', email: 'annex@x.com', name: 'Sales Support', role: 'pickup', company: 'WCLI', companies: ['WCLI'], active: true, schedule_steps: [],
  can_see_costs: false, pickup_role: 'sales_support', pickup_roles: ['sales_support'], pickup_site: 'plant1', pk_home: null, guide_lang: 'en', can_approve_undo: false, whats_new_seen: [] };
const STUB = `
window.__me = ${JSON.stringify(ME)};
function chain(t){ let single = false; const res = () => ({ data: t === 'job_staff' ? (single ? window.__me : [window.__me]) : (single ? null : []), error: null, count: 0 });
  const p = new Proxy(function(){}, { get(_, k){
    if (k === 'then') return (a, b) => Promise.resolve(res()).then(a, b);
    if (k === 'maybeSingle' || k === 'single') return () => { single = true; return p; };
    return () => p; } });
  return p; }
const session = { access_token: 'T', user: { id: 'u-ss', email: 'annex@x.com' } };
window.supabase = { createClient(){ return {
  auth: { getSession: () => Promise.resolve({ data: { session } }), getUser: () => Promise.resolve({ data: { user: session.user } }),
    onAuthStateChange(cb){ setTimeout(() => cb('SIGNED_IN', session), 50); return { data: { subscription: { unsubscribe(){} } } }; }, signOut: () => Promise.resolve({}) },
  from: chain, rpc: (fn, a) => { (window.__rpc ||= []).push([fn, a]); return Promise.resolve({ data: fn === 'pk_phone_suggest' ? a.p_clients.filter(c => /Known/.test(c)).map(c => ({ client: c, phone: '09171112222', contact: 'Ms. K', src: 'delivery', last_on: '2026-12-01', others: 1 })) : fn === 'pk_upload' ? 'id1' : null, error: null }); },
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
page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
await page.waitForFunction(() => typeof state !== 'undefined' && state.me?.id === 'u-ss', null, { timeout: 15000 });
await page.waitForTimeout(800);


const W = ms => page.waitForTimeout(ms), O = () => page.evaluate(() => ({ ...SIM.pk_orders.find(o => o.so_no === 'S80010') }));
await page.evaluate(() => { window.prCtx = () => ({ co: 'WCLI', today: localDate(), agent: null, dest: 'Sample', addr: d => d }); prStart('p-nottoday'); }); await W(1000);
await page.evaluate(() => { const b = prPkOrder({ so: 'S80011', client: 'Sample: Balance Co', date: addDays(localDate(), -42), x: { status: 'balance' } }); b.lines[0].taken = 3; SIM.pk_orders.unshift(b, prPkOrder({ so: 'S80013', client: 'Sample: Rider Co', date: addDays(localDate(), -1), x: { status: 'balance', rider_cancelled: { rider: 'Grab' } } })); return loadPk(state.view); }); await W(600);
const secT = i => page.evaluate(i => [...document.querySelectorAll('#pkm-body .pkm-sec')].find(s => s.querySelector('h3')?.textContent.startsWith(i))?.innerText || '', i);
let ex = await secT('Expected today'), ba = await secT('Balance to pick up');
ok(/S80010/.test(ex) && /S80013/.test(ex) && !/S80011/.test(ex), 'Expected today: only today (and a cancelled rider)'); ok(/S80011/.test(ba) && /42 days ago/.test(ba) && !/Not proceeding/.test(ba), 'balance in its own list, no Not proceeding button');
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '_split.png' });
await page.fill('#pkm-find', 'balance'); await W(200); ok(await page.evaluate(() => [...document.querySelectorAll('#pkm-body .pkm-row[data-find]:not(.hidden)')].filter(r => r.querySelector('.pk-sel')).length) === 1, 'search finds the client in the balance list');
await page.fill('#pkm-find', '');
ok(await page.locator('[data-pkm=nottoday]').count() === 1, 'Not proceeding is on the row of today only');
await W(1500); await page.evaluate(() => { document.querySelector('[data-pkm=nottoday]').click(); }); await W(1500); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '_form.png' }); ok(await page.locator('#pkt-why').isVisible(), 'it opens the reason form straight away');
await page.evaluate(() => { SIM.pk_orders = SIM.pk_orders.filter(o => o.so_no === 'S80010'); });
const open = async () => { await page.evaluate(() => openPkOrder(SIM.pk_orders.find(o => o.so_no === 'S80010').id)); await W(1500); };
await page.evaluate(() => document.querySelector('#pkt-ok').click()); await W(200); ok((await O()).status === 'open', 'no reason picked: nothing saved');
await page.selectOption('#pkt-why', 'Other'); await page.evaluate(() => document.querySelector('#pkt-ok').click()); await W(200); ok((await O()).status === 'open', 'Other needs details');
await page.selectOption('#pkt-why', 'Payment not ready'); await page.fill('#pkt-note', 'tomorrow');
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '_form.png' });
await page.evaluate(() => document.querySelector('#pkt-ok').click()); await W(1000);
let o = await O(); ok(o.status === 'no_show' && o.missed_count === 1 && o.not_today.reason === 'Payment not ready', 'marked not picked up today, with the reason');
let row = page.locator('#pkm-body .pkm-row', { hasText: 'S80010' }); ok(await row.count() === 1, 'left the expected list, only in Missed');
ok(/Payment not ready - tomorrow/.test(await row.innerText()) && /not rebooked/.test(await row.innerText()) && /today/.test(await row.innerText()), 'Missed list shows the reason');
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '_list.png' });
await open(); ok(!(await page.locator('#pko-nt').count()) && await page.locator('#pko-date').isVisible() && /Payment not ready/.test(await page.locator('#overlay .modal').innerText()), 'ticket still open to a new date, reason shown, button gone');
await page.evaluate(async () => { await sb.rpc('pk_set_date', { p_order: SIM.pk_orders[0].id, p_date: localDate() }); }); o = await O(); ok(o.status === 'open' && !o.missed_count && !o.not_today, 'client came after all: saving today brings it back as if never marked');
await page.evaluate(async () => { const id = SIM.pk_orders[0].id; await sb.rpc('pk_not_today', { p_order: id, p_reason: 'No vehicle' }); await sb.rpc('pk_set_date', { p_order: id, p_date: addDays(localDate(), 2) }); });
o = await O(); ok(o.status === 'open' && o.missed_count === 1, 'new date: active again, the miss is kept');
await open(); ok(!(await page.locator('#pko-nt').count()), 'no button on a later date');
ok(!errs.length, 'no page errors ' + errs.join(' | '));
await browser.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
