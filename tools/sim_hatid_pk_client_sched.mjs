// Simulation: client mobile at upload + schedule / reminder texts — HATID Pick-up 2026-12-23.
// Supabase is stubbed; nothing real is touched. The texts themselves are made by the database (supabase_hatid_pk_client_sched.sql).
// Run: node tools/sim_hatid_pk_client_sched.mjs   (PW_EXE=<chrome> if Playwright's own browser isn't installed)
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


const W = ms => page.waitForTimeout(ms);
// bulk upload: three tickets — known client, unknown client, one that already has a number
await page.evaluate(async () => {
  window.loadXlsx = async () => ({ read: () => ({}) }); window.readTicketWorkbook = () => ({ tickets: [1, 2, 3] });
  const mk = (so, client, phone) => ({ so_no: so, ticket_no: '1', client, salesperson: 'A', company: 'WCLI', kind: 'scheduled', pickup_date: addDays(localDate(), 2), ticket_created_at: new Date().toISOString(), created_est: false,
    instructions: null, deliveryType: 'Pickup', fulfillment: 'Full Released', contact: null, phone, email: null, lines: [{ desc: 'Board', qty: 5, unit: 'pc', amount: 1, want: true }] });
  const T3 = [mk('S1', 'Known Co', null), mk('S2', 'New Co', null), mk('S3', 'Has Co', '09173334444')]; window.pkFromRow = n => T3[n - 1]; window.pkAskSite = async (so, co, site) => ({ co, site });
  await openPkUpload(); });
await page.setInputFiles('#pku-file', { name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from('a') }); await W(700);
let t = await page.locator('#pku-nomob').innerText(); ok(/2 tickets have no client mobile/.test(t), 'upload list says 2 tickets have no client mobile');
ok(/0917 111 2222/.test(await page.locator('[data-pku="0"] [data-pku-sug]').innerText()) && /1 other number/.test(await page.locator('[data-pku="0"] [data-pku-sug]').innerText()), 'known client: earlier number offered, other numbers flagged');
ok((await page.locator('[data-pku="0"] [data-pku-mob]').inputValue()) === '', 'the earlier number is not filled in by itself');
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '_bulk.png' });
await page.click('[data-pku="0"] [data-pku-sug] button'); ok((await page.locator('[data-pku="0"] [data-pku-mob]').inputValue()) === '0917 111 2222', 'Use fills it in');
ok(/1 ticket has no client mobile/.test(await page.locator('#pku-nomob').innerText()), 'the count goes down');
await page.fill('[data-pku="1"] [data-pku-mob]', '12345'); await page.click('#pku-go'); await W(200);
ok(await page.evaluate(() => !(window.__rpc || []).some(x => x[0] === 'pk_upload')), 'a wrong number stops the load');
await page.fill('[data-pku="1"] [data-pku-mob]', ''); await page.click('#pku-go'); await W(700);
const up = await page.evaluate(() => window.__rpc.filter(x => x[0] === 'pk_upload').map(x => [x[1].p.so_no, x[1].p.phone]));
ok(JSON.stringify(up) === '[["S1","09171112222"],["S2",null],["S3","09173334444"]]', 'loaded with the numbers; the one without still loads: ' + JSON.stringify(up));

// practice: paste a ticket with no number
await page.evaluate(() => { closeOverlay(); window.prCtx = () => ({ co: 'WCLI', today: localDate(), agent: null, dest: 'Sample', addr: d => d }); prStart('p-mobile'); }); await W(1000);
await page.click('#pkm-paste'); await W(400);
await page.evaluate(() => prPaste('#pkp-txt', prPkTicket(PR.tk))); await W(700);
ok(await page.locator('#pkp-nomob').isVisible(), 'paste: warns that there is no client mobile');
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '_paste.png' });
await page.fill('#pkp-mob', '917 000 0001'); await W(100);
ok(!(await page.locator('#pkp-nomob').isVisible()), 'typing it clears the warning');
await page.evaluate(() => { document.querySelector('#pkp-go').click(); }); await W(900);
const pr = await page.evaluate(() => ({ o: SIM.pk_orders.find(o => o.so_no === 'S80009'), ev: SIM.pk_events.map(e => e.kind) }));
ok(pr.o?.client_phone === '09170000001' && pr.ev.includes('msg_pksched'), 'practice ticket saved with a clean number and the schedule text shown in its history');
await page.evaluate(async () => { await sb.rpc('pk_set_date', { p_order: SIM.pk_orders.find(o => o.so_no === 'S80009').id, p_date: addDays(localDate(), 5) }); });
ok(await page.evaluate(() => SIM.pk_events.some(e => e.kind === 'msg_pkmoved')), 'changing the date tells the client the new one');
// ticket: Add contact
await page.evaluate(() => { const o = SIM.pk_orders.find(o => o.so_no === 'S80009'); o.client_phone = null; openPkOrder(o.id); }); await W(500);
await page.click('#pko-contact'); ok(await page.locator('#pkc-p').isVisible(), 'ticket: Add contact still opens');
ok(!errs.length, 'no page errors ' + errs.join(' | '));
await browser.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
