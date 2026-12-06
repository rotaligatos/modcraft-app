// Simulation: HATID Stock transfer (2026-12-05) — Order Form → SO → Stock Transfer Slip → warehouse.
// Supabase and the hatid-transfer bridge are stubbed (no real data touched). Run: node tools/sim_hatid_xfer.mjs
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ME = { id: 'u-ss', email: 'ss@x.com', name: 'Sales Support', role: 'pickup', company: 'MSSI', companies: ['MSSI', 'WCLI'], active: true, schedule_steps: [],
  can_see_costs: false, pickup_role: 'sales_support', pickup_roles: ['sales_support'], pickup_site: 'plant1', pk_home: null, guide_lang: 'en', can_approve_undo: false, whats_new_seen: [] };
const STUB = `
window.__me = ${JSON.stringify(ME)};
function chain(t){ let single = false; const res = () => ({ data: t === 'job_staff' ? (single ? window.__me : [window.__me]) : (single ? null : []), error: null, count: 0 });
  const p = new Proxy(function(){}, { get(_, k){
    if (k === 'then') return (a, b) => Promise.resolve(res()).then(a, b);
    if (k === 'maybeSingle' || k === 'single') return () => { single = true; return p; };
    return () => p; } });
  return p; }
const session = { access_token: 'T', user: { id: 'u-ss', email: 'ss@x.com' } };
window.supabase = { createClient(){ return {
  auth: { getSession: () => Promise.resolve({ data: { session } }), getUser: () => Promise.resolve({ data: { user: session.user } }),
    onAuthStateChange(cb){ setTimeout(() => cb('SIGNED_IN', session), 50); return { data: { subscription: { unsubscribe(){} } } }; }, signOut: () => Promise.resolve({}) },
  from: chain, rpc: () => Promise.resolve({ data: null, error: null }),
  channel(){ const c = { on: () => c, subscribe: () => c, unsubscribe(){} }; return c; }, removeChannel(){},
  storage: { from: () => ({ upload: () => Promise.resolve({ data: {}, error: null }), createSignedUrl: () => Promise.resolve({ data: { signedUrl: '' } }) }) },
  functions: { invoke: () => Promise.resolve({ data: null, error: null }) } }; } };`;

// Fake bridge: one Order Form waiting for the SO.
const DB = [{ id: 'm1', order_form_no: 'OF-00001', status: 'awaiting_so', serial: 'QT-M00000500', company: 'Module System and Services, Inc.', client: 'Test Client', project: 'Kitchen',
  lines: [{ id: 'l1', no: 1, item: 'White PB 4x8', unit: 'pc', qty: 6, issued: 0, received: 0 }, { id: 'l2', no: 2, item: 'Edge band', unit: 'lm', qty: 101, issued: 0, received: 0 }] },
  { id: 'w1', flow: 'odoo_ticket', gate_so: 'S80777', status: 'awaiting_so', serial: 'QT-W00000700', company: 'World Class Laminate, Inc.', client: 'WCLI Client', project: 'Office',
    lines: [{ id: 'q1', no: 1, item: 'Quotation line', unit: 'pc', qty: 1, issued: 0, received: 0 }] }];
let ROLE = { ss: true, wh: false }; const calls = [];

let fails = 0; const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fails++; };
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errs = []; page.on('pageerror', e => errs.push(e.message));
page.on('dialog', d => d.accept());
await page.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
await page.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
await page.route('https://nkpekroogqsmfilypowd.supabase.co/functions/v1/hatid-transfer', async r => {
  const b = JSON.parse(r.request().postData() || '{}'); calls.push({ ...b, auth: r.request().headers().authorization });
  const m = DB.find(x => x.id === b.args?.mr);
  if (b.what === 'set_so'){ m.so_number = b.args.so; m.sts_no = 'STS-TMP-0001'; m.status = 'authorized'; return r.fulfill({ json: { me: ROLE, data: { sts_no: m.sts_no } } }); }
  if (b.what === 'load_ticket'){ m.lines = b.args.lines.map((l, i) => ({ id: 't' + i, no: i + 1, item: l.item, unit: l.unit, qty: l.qty, issued: 0, received: 0 })); m.so_number = b.args.so; m.si_number = b.args.si; m.sts_no = 'STS-TMP-0002'; m.status = 'authorized'; return r.fulfill({ json: { me: ROLE, data: { sts_no: m.sts_no, lines: m.lines.length } } }); }
  if (b.what === 'transferred'){ b.args.lines.forEach(a => { m.lines.find(l => l.id === a.id).issued = a.qty; }); m.status = 'partially_issued'; return r.fulfill({ json: { me: ROLE, data: { status: m.status } } }); }
  return r.fulfill({ json: { me: ROLE, data: DB } });
});
await page.goto(pathToFileURL(path.resolve('hatid.html')).href);
await page.waitForFunction(() => typeof state !== 'undefined' && state.me?.id === 'u-ss', null, { timeout: 15000 });
await page.waitForTimeout(800);

const tab = await page.evaluate(() => { state.mode = 'delivery'; setHeader(); return !document.querySelector('.tab[data-view=xfer]').classList.contains('hidden'); });
ok(tab, 'Sales Support sees the Stock transfer tab (Delivery mode, next to Delivery tickets)');
await page.evaluate(() => switchView('xfer')); await page.waitForSelector('[data-xf-save]');
ok(await page.locator('#screen-xfer').isVisible(), 'Stock transfer screen opens');
await page.click('[data-xf-save]'); await page.waitForTimeout(200);
ok(!calls.some(c => c.what === 'set_so'), 'Saving with no SO number is refused before calling the server');
await page.fill('[data-xf-so="m1"]', 's80123'); await page.click('[data-xf-save]');
await page.waitForFunction(() => document.body.innerText.includes('STS-TMP-0001'));
const so = calls.find(c => c.what === 'set_so');
ok(so && so.args.mr === 'm1' && so.args.so === 's80123' && so.auth === 'Bearer T', 'SO sent to the bridge with the HATID sign-in');
ok(await page.locator('[data-xf-tr]').count() === 0, 'Sales Support cannot record warehouse transfers');

// WCLI: load the exported Odoo ticket (pasted)
await page.click('[data-xf-tk="w1"]');
const NL = String.fromCharCode(10), TAB = String.fromCharCode(9);
const T = (so, si, rows) => [`${so} (#123)`, 'Ref. Sales Order', so, 'SI Reference:', si, 'Order Line'].join(NL) + NL
  + rows.map(([d, q, u]) => [so, '1', d, 'x', q, 'x', '0', 'x', 'x', u, 'x', '100'].join(TAB)).join(NL);
await page.fill('#xt-paste', T('S80999', 'SI-1', [['Wrong item', 1, 'pc']])); await page.dispatchEvent('#xt-paste', 'input');
ok(await page.locator('#xt-save').isDisabled() && (await page.textContent('#xt-prev')).includes('not S80777'), 'A ticket for another SO is refused');
await page.fill('#xt-paste', T('S80777', 'SI-555', [['Warm White PB 4x8', 10, 'Units'], ['Edgeband WW', 50, 'm']])); await page.dispatchEvent('#xt-paste', 'input');
ok(!(await page.locator('#xt-save').isDisabled()) && (await page.inputValue('#xt-si')) === 'SI-555', 'Ticket read: items shown, SI filled in from the ticket');
await page.click('#xt-save'); await page.waitForFunction(() => document.body.innerText.includes('STS-TMP-0002'));
const lt = calls.find(c => c.what === 'load_ticket');
ok(lt && lt.args.so === 'S80777' && lt.args.si === 'SI-555' && lt.args.lines.length === 2 && lt.args.lines[0].item === 'Warm White PB 4x8' && lt.args.lines[0].qty === 10, 'Ticket items, SO and SI sent to the bridge');

ROLE = { ss: false, wh: true };
await page.evaluate(() => loadXfer()); await page.waitForSelector('[data-xf-tr]');
await page.click('[data-xf-tr="m1"]');
await page.fill('[data-xf-l="l1"]', '6'); await page.click('#xf-tr-save');
await page.waitForFunction(() => document.body.innerText.includes('Partly transferred'));
const tr = calls.find(c => c.what === 'transferred');
ok(tr && tr.args.lines.find(l => l.id === 'l1').qty === 6 && tr.args.lines.find(l => l.id === 'l2').qty === 0, 'Warehouse records a partial transfer');

if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
const pop = page.waitForEvent('popup'); await page.click('[data-xf-psts="m1"]'); const w = await pop; await w.waitForLoadState();
const t = await w.content();
ok(t.includes('STOCK TRANSFER SLIP') && t.includes('STS-TMP-0001') && t.includes('s80123') && t.includes('QT-M00000500') && t.includes('White PB 4x8'), 'Stock Transfer Slip prints with number, SO, quotation and items');
const pop2 = page.waitForEvent('popup'); await page.click('[data-xf-pof="m1"]'); const w2 = await pop2; await w2.waitForLoadState();
ok((await w2.content()).includes('BOARD/EBT REQUISITION') && (await w2.content()).includes('OF-00001'), 'Order Form prints');
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' / ') : ''));
await browser.close(); console.log(fails ? `\n${fails} FAILED` : '\nAll passed'); process.exit(fails ? 1 : 0);
