// Simulation: External truckers tab (office) and trucker.html (owner / driver). Supabase is stubbed; made-up names. The limits themselves
// are tested in the database by test_hatid_truckers.sql and test_hatid_truckers_owner.sql. Run: node tools/sim_hatid_truckers.mjs
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path'; import fs from 'fs';
const { chromium } = createRequire(import.meta.url)('playwright');
const src = fs.readFileSync('tools/sim_hatid_fleet_drivers.mjs', 'utf8');
const stub = role => { const ME = { id: 'u-1', email: 'a@x.com', name: 'Boss', role, companies: ['MSSI', 'WCLI'], active: true, schedule_steps: [], pickup_roles: [], guide_lang: 'en', whats_new_seen: [], positions: null };
  return eval('`' + src.split('const STUB = `')[1].split('`;')[0] + '`').replace("{ id:'t-ceb'", "{ id:'t-tk', label:'TAKEN', plate_no:'DDD 444', status:'active', fleet_type:'3pl', pool_id:'p1', max_weight_kg:3000 },\n  { id:'t-ceb'").replace("if (n === 'job_field_staff') data = STAFF;", `if (n === 'job_field_staff') data = STAFF;
    if (n === 'tk_admin_list') data = window.TK; if (n === 'tk_admin_reset') data = '112358';
    if (n === 'tk_admin_decide'){ window.DEC = a; window.TK[0].requests = []; } if (n === 'tk_admin_preview'){ window.PV = a; data = { ok: true, name: 'Mang <b>Ben</b>', kind: 'owner', trucker: 'Old Trucker', today: localDate(), drivers: [], drops: [], trucks: [{ id: 't-tk', label: 'TAKEN', shop: false, offs: [], pos: null, days: [0,1,2,3,4,5,6,7].map(i => ({ day: addDays(localDate(), i), driver: 'Real Driver', locked: false })), drops: [] }] }; }
    if (n === 'tk_admin_save'){ const t = window.TK.find(x => x.id === a.p_id) || { id: 'k' + window.TK.length, users: [], requests: [] }; Object.assign(t, { name: a.p_name, pool_id: a.p_pool, trucks: a.p_trucks, active: a.p_active }); if (!window.TK.includes(t)) window.TK.push(t); data = t.id; }
    if (n === 'tk_admin_user'){ window.TK.find(x => x.id === a.p_trucker).users.push({ id: 'n1', kind: a.p_kind, name: a.p_name, phone: '639220000000', active: true, must_change: true }); data = { id: 'n1', passcode: '004217' }; }`)
    + `window.TK = [{ id:'k0', pool_id:'p1', name:'Old Trucker', active:true, trucks:['t-tk'], requests:[{ id:'r1', truck_id:'t-tk', day:'2026-12-11', driver:'New <i>Man', phone:'09180000000', by:'Mang Ben' }], users:[{ id:'o1', kind:'owner', name:'Mang <b>Ben</b>', email:'ben@x.ph', active:true, must_change:false, last_login:'2026-12-10T01:00:00Z' }] }];`; };
let fails = 0; const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fails++; };
const b = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {}), errs = [];
const openOffice = async role => { const p = await b.newPage({ viewport: { width: 1200, height: 900 } }); p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
  await p.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: stub(role) })); await p.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
  await p.goto(pathToFileURL(path.resolve('hatid.html')).href); await p.waitForFunction(() => typeof state !== 'undefined' && state.me?.id === 'u-1' && state.ref?.trucks?.length, null, { timeout: 15000 }); await p.waitForTimeout(800);
  await p.evaluate(() => { closeOverlay(); setHeader(); switchView('trk'); }); await p.waitForSelector('#tk-frame'); return p; };
const frame = p => p.frameLocator('#tk-frame');
let p = await openOffice('dispatcher'); ok(await p.locator('.tab[data-view=trk]').isVisible() && !await p.locator('[data-trk=set]').isVisible(), 'dispatcher has the tab, without Settings'); await p.close();
p = await openOffice('viewer').catch(() => null); if (p) await p.close(); ok(!p, 'office viewer can not open it');
p = await openOffice('manager'); ok(!await p.locator('[data-sub=truckers]').count(), 'Truckers is gone from Fleet');
ok(/Driver changes to approve \(1\)/.test(await p.innerText('#trk-body')) && /New <i>Man/.test(await p.innerText('#trk-body')), 'request listed, name as plain text');
await frame(p).locator('text=TAKEN').first().waitFor(); ok(await p.evaluate(() => window.PV.p_user === 'o1') && /Mang <b>Ben/.test(await frame(p).locator('header').innerText()), 'his real screen opens in the phone');
await p.click('[data-see="sample|owner"]'); await frame(p).locator('text=SMP 202').first().waitFor(); let ft = await frame(p).locator('#list').innerText();
ok(/On the road/.test(ft) && /Under maintenance/.test(ft) && /Has deliveries|Available/.test(ft) && /No location yet/.test(ft) && !/Sample Client|S0000/.test(ft), 'sample owner: status, location, no client'); if (process.env.SHOT){ await p.waitForTimeout(400); await p.screenshot({ path: process.env.SHOT + '/tk0.png' }); }
await frame(p).locator('[data-drv=s1]').click(); ok(/goes to the office for approval/.test(await frame(p).locator('#lk').innerText()), 'loaded truck: told it needs approval');
await frame(p).locator('#df [name=n]').fill('Pedro Sample'); await frame(p).locator('#df [name=n]').press('Tab'); ok(await frame(p).locator('#df [name=p]').inputValue() === '09170000002', 'known driver fills his number'); if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '/tk0b.png' });
await p.evaluate(() => document.getElementById('tk-frame').scrollIntoView({ block: 'end' })); await frame(p).locator('#df .go').click(); ok(/only a preview/.test(await frame(p).locator('#say').innerText()) && await p.evaluate(() => !localStorage.getItem('hatid_trucker')), 'preview saves and stores nothing');
await p.click('[data-see="sample|driver"]'); await frame(p).locator('text=Sample Client B').waitFor(); ok(true, 'sample driver'); if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '/tk0c.png' });
await p.click('[data-rq-ok=r1]'); await p.waitForFunction(() => window.DEC && !/to approve/.test(document.getElementById('trk-body').innerText)); ok(await p.evaluate(() => window.DEC.p_id === 'r1' && window.DEC.p_approve === true), 'approve sends the decision and clears the card');
await p.click('[data-trk=set]'); await p.waitForSelector('[data-tk-edit]');
ok(await p.locator('#trk-body').innerText().then(t => /Old Trucker/.test(t) && /ben@x\.ph/.test(t) && /Mang <b>Ben/.test(t)), 'manager sees the trucker and his sign-in, names shown as plain text');
await p.click('#tk-add'); ok(!await p.locator('[data-tt="t-co"]').count(), 'company trucks are not listed'); ok(await p.locator('[data-tt="t-tk"]').isDisabled() && await p.locator('[data-tt="t-3p"]').isEnabled() && !await p.locator('[data-tt="t-ceb"]').count(), 'a truck already taken is blocked; other pools left out');
await p.fill('#tkf [name=name]', 'New Trucker'); await p.check('[data-tt="t-3p"]'); if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '/tk1.png' }); await p.click('#tkf [type=submit]'); await p.waitForSelector('[data-tk-user="k1"]');
await p.click('[data-tk-user="k1"]'); ok(await p.inputValue('#tuf [name=kind]') === 'owner', 'first sign-in defaults to the owner');
await p.selectOption('#tuf [name=kind]', 'driver'); await p.fill('#tuf [name=name]', 'Pedro Fleet'); await p.press('#tuf [name=name]', 'Tab');
ok(await p.inputValue('#tuf [name=phone]') === '0922', 'picking the Fleet driver fills his number');
await p.click('#tuf [type=submit]'); await p.waitForSelector('#tk-pass'); ok(await p.innerText('#tk-pass') === '004217', 'temporary passcode shown once, leading zeros kept');
await p.click('#overlay .btn.primary'); if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '/tk2.png' });
await p.click('[data-tk-drv="t-3p"]'); ok(await p.inputValue('#tdf [name=d]') === 'Pedro Fleet', 'driver form shows the usual driver'); await p.click('#overlay .btn[data-close]');
await p.click('[data-tk-truck="k1"]'); ok(await p.inputValue('#tf [name=fleet_type]') === '3pl' && await p.inputValue('#tf [name=operator_name]') === 'New Trucker' && await p.inputValue('#tf [name=pool_id]') === 'p1', 'new truck starts as this trucker\u2019s hired truck'); await p.click('#overlay .btn[data-close]');
await p.click('[data-tk-reset="n1"]'); await p.waitForSelector('#tk-pass'); ok(await p.innerText('#tk-pass') === '112358', 'new passcode'); await p.close();

// Outside page
ok(fs.readFileSync('trucker.html', 'utf8').includes("KEY = '" + fs.readFileSync('hatid.html', 'utf8').match(/SUPABASE_ANON_KEY = '([^']+)'/)[1] + "'"), 'the page uses HATID’s public key');
const D = n => new Date(Date.parse('2026-12-10') + n * 864e5).toISOString().slice(0, 10), calls = []; let asked = null, offs = [];
let must = true, kind = 'owner';
const drop = { day: '2026-12-10', trip: 1, dest: 'Taguig', status: 'dispatched' }, api = async r => { const fn = r.request().url().split('/rpc/')[1], a = r.request().postDataJSON(); let d = null;
  if (fn === 'tk_login') d = a.p_pass === '004217' ? { ok: true, token: 'T1', must_change: must } : { ok: false, error: 'Wrong mobile number, email or passcode.' };
  if (fn === 'tk_set_pass'){ must = false; d = { ok: true }; }
  if (fn === 'tk_home') d = a.p_token !== 'T1' ? { ok: false, signed_out: true } : must ? { ok: true, must_change: true, name: 'Ben' } : { ok: true, name: 'Ben', kind, trucker: 'New Trucker', today: '2026-12-10', drivers: [{ name: 'Lito', phone: '09171112222' }],
    trucks: kind === 'owner' ? [{ id: 'a', label: 'BBB 222', shop: false, offs, pos: { lat: 14.5, lon: 121, at: new Date().toISOString(), kmh: 30 }, days: [0,1,2].map(i => ({ day: D(i), driver: 'Pedro', locked: i === 0, asked: i === 0 ? asked : null })), drops: [drop] }, { id: 'b', label: 'CCC 333', shop: true, offs: [], pos: null, days: [{ day: D(0) }, { day: D(1) }], drops: [] }] : [], drops: kind === 'owner' ? [] : [{ ...drop, truck: 'BBB 222', client: 'Aling <i>Nena', address: '1 Rizal St', phone: '0917 111 2222', so: 'S1' }] };
  if (/^tk_(set_off|clear_off|set_driver|cancel_request)$/.test(fn)){ calls.push([fn, a]); d = { ok: true }; if (fn === 'tk_set_off'){ offs = [{ id: 'o9', from: a.p_from, to: a.p_to, reason: a.p_reason, mine: true }]; d.deliveries = 1; } if (fn === 'tk_clear_off') offs = []; if (fn === 'tk_set_driver'){ asked = { id: 'q1', driver: a.p_driver }; d.asked = true; } if (fn === 'tk_cancel_request') asked = null; }
  await r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, apikey, content-type' }, body: JSON.stringify(d) }); };
p = await b.newPage({ viewport: { width: 390, height: 800 } }); p.on('pageerror', e => errs.push(e.message)); await p.route(/^https:/, r => r.request().method() === 'OPTIONS' ? r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, apikey, content-type' } }) : /supabase/.test(r.request().url()) ? api(r) : r.abort()); p.on('dialog', d => d.accept());
await p.goto(pathToFileURL(path.resolve('trucker.html')).href);
const inp = async (u, x) => { await p.fill('[name=u]', u); await p.fill('[name=p]', x); await p.click('.go'); };
await inp('0917', '111111'); await p.waitForFunction(() => /Wrong/.test(document.getElementById('e')?.textContent)); ok(true, 'wrong passcode says so');
await inp('0917', '004217'); await p.waitForSelector('[name=n2]'); ok(true, 'temporary passcode → must choose his own');
await p.fill('[name=o]', '004217'); await p.fill('[name=n]', '739105'); await p.fill('[name=n2]', '739106'); await p.click('.go'); ok(/not the same/.test(await p.innerText('#e')), 'mismatch caught');
await p.fill('[name=n2]', '739105'); await p.click('.go'); await p.waitForSelector('#cp'); let t = await p.innerText('main');
ok(/Your trucks/.test(t) && /Taguig/.test(t) && /On the way/.test(t) && /Under maintenance/.test(t), 'owner sees trucks, destination, status'); if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '/tk3.png' });
await p.click('[data-off=a]'); await p.selectOption('#df [name=r]', 'breakdown'); await p.click('#df .go'); await p.waitForSelector('[data-on=o9]'); ok(calls[0][1].p_reason === 'breakdown' && /office was told: 1 delivery/.test(await p.innerText('#say')), 'not available: saved, told the office knows');
if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '/tk3b.png', fullPage: true });
await p.click('[data-on=o9]'); await p.waitForSelector('[data-on]', { state: 'detached' }); ok(calls[1][0] === 'tk_clear_off', 'available again');
await p.click('[data-drv=a]'); await p.fill('#df [name=n]', 'lito'); await p.press('#df [name=n]', 'Tab'); await p.click('#df .go'); await p.waitForSelector('[data-cx=q1]'); ok(calls[2][1].p_phone === '09171112222' && calls[2][1].p_token === 'T1' && /Waiting for the office: lito/.test(await p.innerText('main')), 'locked load: change waits for the office');
await p.click('[data-cx=q1]'); await p.waitForSelector('[data-cx]', { state: 'detached' }); ok(calls[3][0] === 'tk_cancel_request', 'request can be cancelled');
kind = 'driver'; await p.reload(); await p.waitForSelector('a[href^="tel:"]'); t = await p.innerText('main'); ok(/Your deliveries/.test(t) && /Aling <i>Nena/.test(t) && /1 Rizal St/.test(t), 'stays signed in after reload; driver sees client, address, number'); if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT + '/tk4.png' });
ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'fits a phone');
await p.click('#out'); await p.waitForSelector('[name=u]'); ok(await p.evaluate(() => !localStorage.getItem('hatid_trucker')), 'sign out clears the phone');
ok(!errs.length, 'no page errors ' + errs.join(' | ')); await b.close(); console.log(fails ? fails + ' failed' : 'all passed'); process.exit(fails ? 1 : 0);
