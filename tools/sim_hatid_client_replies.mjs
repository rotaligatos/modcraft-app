// Simulation: client replies pop up for everyone but drivers; Messages shows the client side apart from internal notices (2026-12-18).
// Supabase is stubbed; nothing real is touched. Run: node tools/sim_hatid_client_replies.mjs   (PW_EXE=<chrome>, SHOT=<folder> for screenshots)
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const base = { email: 'x@x.com', company: 'WCLI', companies: ['WCLI'], active: true, schedule_steps: [], can_see_costs: false, pickup_site: 'plant1', pk_home: null, guide_lang: 'en', whats_new_seen: [] };
const DISP = { ...base, id: 'u1', name: 'Dispatch Person', role: 'dispatcher', pickup_role: null, pickup_roles: null };
const PICK = { ...base, id: 'u1', name: 'Pickup Person', role: 'pickup', pickup_role: 'sales_support', pickup_roles: ['sales_support'] };
const DRV = { ...base, id: 'u1', name: 'Driver Person', role: 'field', pickup_role: null, pickup_roles: null };
const ago = m => new Date(Date.now() - m * 60000).toISOString();
const WAIT = [{ id: 'm1', job_id: 'j1', pk_order_id: null, company: 'WCLI', channel: 'sms', body: 'Pang ilan drop po <b>kami</b>?', at: ago(5), client: 'ACME Builders', so: 'S1' },
  { id: 'm2', job_id: null, pk_order_id: 'p1', company: 'WCLI', channel: 'sms', body: 'Ready na po ba?', at: ago(3), client: 'Cruz Cabinets', so: 'S2' }];
const ob = (id, job_id, kind, channel, to_role, body, m, x = {}) => ({ id, job_id, pk_order_id: null, kind, channel, to_role, recipient_label: 'R', status: 'sent', body, created_at: ago(m), ...x });
const DB = {
  job_outbox: [ob('o1', 'j1', 'sched_client', 'sms', null, 'CLIENT-SCHED', 100), ob('o2', 'j1', 'sched_agent', 'email', null, 'AGENT-SCHED', 100), ob('o3', 'j1', 'photo', 'drive', null, 'PHOTO-LOG', 1), ob('o4', 'j2', 'photo', 'drive', null, 'PHOTO-ONLY', 1),
    ob('o5', 'j3', 'onway_client', 'sms', 'client', 'ONWAY-TXT', 50), ob('o6', 'j3', 'manual', 'sms', 'agent', 'TO-AGENT', 40)],
  job_inbox: [{ id: 'm1', job_id: 'j1', company: 'WCLI', channel: 'sms', sender: '09171234567', sender_label: 'ACME', from_role: 'client', body: WAIT[0].body, received_at: ago(5), read_at: null, replied_at: null },
    { id: 'm3', job_id: 'j3', company: 'WCLI', channel: 'sms', sender: '09171234569', sender_label: 'Bee', from_role: 'client', body: 'Ok', received_at: ago(45), read_at: ago(44), replied_at: ago(43), replied_how: 'reply', replied_by_name: 'Erma' },
    { id: 'm2', job_id: null, pk_order_id: 'p1', company: 'WCLI', channel: 'sms', sender: '09171234568', sender_label: 'Cruz', from_role: 'client', body: WAIT[1].body, received_at: ago(3), read_at: null, replied_at: null },
    { id: 'm9', job_id: null, company: null, channel: 'sms', sender: '222', from_role: 'other', body: 'PROMO', received_at: ago(2), read_at: ago(1) }],
  pk_orders: [{ id: 'p1', so_no: 'S2', company: 'WCLI', client_name: 'Cruz Cabinets', client_phone: '09171234568', pickup_date: '2026-12-18' }],
  jobs: ['1', '2', '3'].map(n => ({ id: 'j' + n, quotation_serial: 'Q' + n, company: 'WCLI', client_name: ['ACME Builders', 'Photo Only Inc', 'Bee Corp'][n - 1], client_phone: '0917123456' + (n === '1' ? 7 : 9), doc_refs: [{ ref: 'S' + n }], status: 'scheduled', scheduled_date: '2026-12-18' })) };
const stub = me => `
window.__me = ${JSON.stringify(me)}; window.__wait = ${JSON.stringify(WAIT)}; window.__db = ${JSON.stringify(DB)}; window.__rpc = []; window.__ch = {};
function chain(t){ let single = false, head = false; const f = [];
  const rows = () => t === 'job_staff' ? [window.__me] : (window.__db[t] || []).filter(r => f.every(x => x(r)));
  const res = () => ({ data: head ? null : single ? rows()[0] || null : rows(), error: null, count: rows().length });
  const p = new Proxy(function(){}, { get(_, k){
    if (k === 'then') return (a, b) => Promise.resolve(res()).then(a, b);
    if (k === 'maybeSingle' || k === 'single') return () => { single = true; return p; };
    if (k === 'select') return (c, o) => { head = !!o?.head; return p; };
    if (k === 'in' && window.__db[t]) return (c, v) => { f.push(r => v.includes(r[c])); return p; };
    if (k === 'not' && window.__db[t]) return c => { f.push(r => r[c] != null); return p; };
    if (k === 'is' && window.__db[t]) return (c, v) => { f.push(r => (r[c] ?? null) === v); return p; };
    return () => p; } });
  return p; }
const session = { access_token: 'T', user: { id: 'u1', email: 'x@x.com' } };
window.supabase = { createClient(){ return {
  auth: { getSession: () => Promise.resolve({ data: { session } }), getUser: () => Promise.resolve({ data: { user: session.user } }),
    onAuthStateChange(cb){ setTimeout(() => cb('SIGNED_IN', session), 50); return { data: { subscription: { unsubscribe(){} } } }; }, signOut: () => Promise.resolve({}) },
  from: chain, rpc: (fn, a) => { window.__rpc.push([fn, a]); 
    if (fn === 'job_client_waiting') return Promise.resolve({ data: window.__wait, error: null });
    if (fn === 'job_client_thread') return Promise.resolve({ data: [{ dir: 'out', at: new Date(0), body: 'OLD-OUT', kind: 'pkready_client' }, { dir: 'in', at: new Date(), body: 'Ready na po ba?', by: 'Cruz' }], error: null });
    return Promise.resolve({ data: null, error: null }); },
  channel(n){ const c = { on: (_, o, cb) => { (window.__ch[n] ||= []).push([o, cb]); return c; }, subscribe: () => c, unsubscribe(){} }; return c; }, removeChannel(){},
  storage: { from: () => ({ upload: () => Promise.resolve({ data: {}, error: null }), createSignedUrl: () => Promise.resolve({ data: { signedUrl: '' } }) }) },
  functions: { invoke: () => Promise.resolve({ data: null, error: null }) } }; } };`;
let fails = 0; const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fails++; };
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});
const errs = [];
async function open(me, vp = { width: 1280, height: 860 }){
  const page = await browser.newPage({ viewport: vp }); page.on('pageerror', e => errs.push(e.message)); page.on('dialog', d => d.accept());
  await page.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: stub(me) }));
  await page.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
  await page.goto(pathToFileURL(path.resolve('hatid.html')).href);
  await page.waitForFunction(() => typeof state !== 'undefined' && state.me?.id === 'u1', null, { timeout: 15000 });
  await page.waitForTimeout(3600); await page.evaluate(() => { try { closeOverlay(); } catch {} document.querySelectorAll('#wn-card,#wn-pop').forEach(x => x.remove()); });
  return page; }
const shot = async (p, n) => { if (process.env.SHOT) await p.screenshot({ path: path.join(process.env.SHOT, n + '.png') }); };
const vis = (p, s) => p.locator(s).first().isVisible();

{ console.log('Dispatch'); const p = await open(DISP);
  ok(await vis(p, '#cr-pop') && await p.locator('#cr-pop .cr-i').count() === 2, 'card shows both clients (delivery + pick-up)');
  ok((await p.textContent('#cr-pop')).includes('<b>kami</b>'), 'the message is shown as plain text, not as HTML');
  await shot(p, '1-dispatch-popup');
  await p.click('[data-crt=j1] [data-cr=reply]'); await p.waitForTimeout(500);
  const body = await p.textContent('#mt-body');
  ok(body.includes('CLIENT-SCHED') && body.includes('Pang ilan') && !body.includes('AGENT-SCHED') && !body.includes('PHOTO-LOG'), 'Reply opens Messages on the Client tab: client messages only');
  ok(await p.locator('#cr-pop .cr-i').count() === 1, 'the conversation on screen is not repeated in the card');
  await shot(p, '2-messages-client');
  const L = await p.locator('#msg-threads li').allTextContents();
  ok(L.length === 4 && !L.some(x => x.includes('Photo Only')) && /Cruz/.test(L[0]) && /Client replied/.test(L[0]), 'list: waiting clients first, photo-only delivery left out');
  await p.click('[data-mt=i]'); const it = await p.textContent('#mt-body');
  ok(it.includes('AGENT-SCHED') && it.includes('Photo saved') && !it.includes('CLIENT-SCHED'), 'Internal tab: agent notices and photos, plain labels');
  await p.click('[data-mf=int]'); ok(/Photo Only/.test(await p.textContent('#msg-threads')), '"Internal only" lists the photo-only delivery');
  await p.click('[data-mf=client]'); await p.click('[data-th=j3]'); ok(/On the way/.test(await p.textContent('#mt-body')) && /Answered — Erma/.test(await p.textContent('#mt-body')) && !/onway_client/.test(await p.textContent('#mt-body')), 'answered reply says who answered');
  await p.click('[data-th=j1]'); await p.fill('#mc-body', 'half a draft'); await p.evaluate(() => loadMsgs(true)); await p.waitForTimeout(400);
  ok(await p.inputValue('#mc-body') === 'half a draft', 'a reply arriving while typing keeps the draft');
  await p.click('[data-th="pk:p1"]'); await p.fill('#mc-body', 'Opo ready na'); await p.click('#mc-send'); await p.waitForTimeout(300);
  ok(await p.evaluate(() => __rpc.some(x => x[0] === 'job_client_reply' && x[1].p_inbox === 'm2' && x[1].p_body === 'Opo ready na')), 'pick-up client can be answered from Messages');
  await p.evaluate(() => { window.__wait = []; __ch['jb-client'].find(x => x[0].event === 'UPDATE')[1]({ new: { replied_at: 'x' } }); }); await p.waitForTimeout(900);
  ok(!(await vis(p, '#cr-pop')), 'once someone answers, the card closes by itself'); await p.close(); }

{ console.log('Pick-up user'); const p = await open(PICK);
  ok(await vis(p, '#cr-pop'), 'card shows on the Pick-up screen'); const v0 = await p.evaluate(() => state.view);
  await p.click('[data-crt="pk:p1"] [data-cr=reply]'); await p.waitForTimeout(300);
  ok((await p.textContent('#crw-b')).includes('Pick-up ready') && await p.evaluate(() => state.view) === v0, 'Reply opens a small window, same screen behind it'); await shot(p, '3-pickup-reply');
  await p.fill('#crw-x', 'Ready na po'); await p.click('#crw-s'); await p.waitForTimeout(300);
  ok(await p.evaluate(() => __rpc.filter(x => x[0] === 'job_client_reply').length) === 1 && !(await p.locator('#cr-win').count()), 'sent once, window closes');
  await p.click('[data-crt=j1] [data-cr=seen]'); await p.waitForTimeout(200);
  ok(await p.evaluate(() => __rpc.some(x => x[0] === 'job_inbox_seen' && x[1].p_ids[0] === 'm1')) && await p.locator('#cr-pop .cr-i').count() === 1, '"Got it" closes it for this person');
  await p.click('#cr-pop [data-cr=none]'); await p.waitForTimeout(200); ok(await p.evaluate(() => __rpc.some(x => x[0] === 'job_inbox_no_reply')), '"No reply needed" is saved for everyone'); await p.close(); }

{ console.log('Driver'); const p = await open(DRV, { width: 390, height: 780 });
  ok(!(await vis(p, '#cr-pop')) && !(await p.evaluate(() => __rpc.some(x => x[0] === 'job_client_waiting')) || await p.evaluate(() => !!__ch['jb-client'])), 'driver: no card, nothing even asked for'); await p.close(); }

{ console.log('Phone'); const p = await open(PICK, { width: 390, height: 780 }); const b = await p.locator('#cr-pop').boundingBox();
  ok(b.x >= 0 && b.x + b.width <= 390 && b.height <= 780 * .47, 'card fits a phone'); await shot(p, '4-phone'); await p.click('#cr-min'); ok((await p.locator('#cr-pop').boundingBox()).height < 60, 'can be made small'); await p.close(); }

{ console.log('Practice'); const p = await open(DISP);
  await p.evaluate(() => { window.prCtx = () => ({ co: 'WCLI', today: localDate(), agent: null, dest: { id: 'd1' }, tA: { id: 't1' }, tB: { id: 't1' }, addr: () => 'Pasig', pool: {}, trucks: [], dests: [] }); prStart('d-client-reply'); }); await p.waitForTimeout(1500);
  ok(await p.locator('#cr-pop .cr-i').count() === 2 && !/ACME/.test(await p.textContent('#cr-pop')), 'practice shows its own two clients, not the real ones'); await shot(p, '5-practice');
  await p.evaluate(() => document.querySelector(`#cr-pop [data-crt="${PR.crA}"] [data-cr=reply]`).click()); await p.waitForTimeout(1300); ok(await p.evaluate(() => PR.i) === 1, 'step 1 → 2');
  await p.evaluate(() => { document.getElementById('mc-body').value = '1st drop po'; document.getElementById('mc-send').click(); }); await p.waitForTimeout(2500); ok(await p.evaluate(() => PR.i) === 2 && await p.locator('#cr-pop .cr-i').count() === 1, 'answered → the warehouse sees only the other client');
  await p.evaluate(() => document.querySelector('#cr-pop [data-cr=none]').click()); await p.waitForTimeout(1500); ok(await p.evaluate(() => PR.i) === 3 && !(await vis(p, '#cr-pop')), 'closed → finished');
  ok(await p.evaluate(() => !__rpc.some(x => /client_reply|send_message|no_reply/.test(x[0]))), 'nothing from practice reached the database'); await p.close(); }
ok(!errs.length, 'no page errors ' + errs.slice(0, 3).join(' | '));
await browser.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
