// Simulation: slab / solid surface only — the SI goes to Logistics, who receives it and releases (HATID 2026-12-22).
// Supabase is stubbed (empty tables, one signed-in staff row); nothing real is touched.
// Run: node tools/sim_hatid_pk_si_direct.mjs   (PW_EXE=<chrome> if Playwright's own browser isn't installed)
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ME = { id: 'u-annex', email: 'annex@x.com', name: 'Annex Checker', role: 'pickup', company: 'WCLI', companies: ['WCLI'], active: true, schedule_steps: [],
  can_see_costs: false, pickup_role: 'warehouse', pickup_roles: ['warehouse', 'logistics'], pickup_site: 'annex', pk_home: null, guide_lang: 'en', can_approve_undo: false, whats_new_seen: [] };
const STUB = `
window.__me = ${JSON.stringify(ME)};
function chain(t){ let single = false; const res = () => ({ data: t === 'job_staff' ? (single ? window.__me : [window.__me]) : (single ? null : []), error: null, count: 0 });
  const p = new Proxy(function(){}, { get(_, k){
    if (k === 'then') return (a, b) => Promise.resolve(res()).then(a, b);
    if (k === 'maybeSingle' || k === 'single') return () => { single = true; return p; };
    return () => p; } });
  return p; }
const session = { access_token: 'T', user: { id: 'u-annex', email: 'annex@x.com' } };
window.supabase = { createClient(){ return {
  auth: { getSession: () => Promise.resolve({ data: { session } }), getUser: () => Promise.resolve({ data: { user: session.user } }),
    onAuthStateChange(cb){ setTimeout(() => cb('SIGNED_IN', session), 50); return { data: { subscription: { unsubscribe(){} } } }; }, signOut: () => Promise.resolve({}) },
  from: chain, rpc: () => Promise.resolve({ data: null, error: null }),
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
await page.waitForFunction(() => typeof state !== 'undefined' && state.me?.id === 'u-annex', null, { timeout: 15000 });
await page.waitForTimeout(800);

const clickStep = async (sel, what) => { const el = page.locator(sel).first(); try { await el.waitFor({ state: 'visible', timeout: 5000 }); await el.evaluate(b => b.click()); return true; } catch { ok(false, 'could not find ' + what); return false; } };
const V = () => page.evaluate(() => { const v = prPkV('S80061'); return v && JSON.parse(JSON.stringify(v)); });

const shot = n => process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${n}.png` }) : null;
// which SOs go straight to Logistics (same cases as the database rule)
const L = (...d) => [{ lines: d.map((x, i) => ({ i, desc: x, qty: 1, taken: 0, want: true })) }];
const cases = [[true, L('Pearl Gray 12mmx3.05Mx0.76m Regular Solid Slab')], [true, L('Crystal White 18mm Speckles Slab', 'Quartz Adhesive')], [true, L('Solid Surface Adhesive - BAHAMAS')],
  [true, L('Super White Slab', 'Solid Surface Fabrication', 'Solid Surface Installation', 'Solid Surface Delivery Charges', 'Sales Discount')], [true, L('Steintek Service - Polishing')],
  [false, L('Super White Slab', 'Real White 1mmx22mm Matte PVC Premium Edgeband')], [false, L('Black MDF 4x8 2F (18mm, Matte)')], [false, L('Super White Slab', 'MSSI Service')], [false, L('Delivery Charges')],
  [false, L('Cement MDF 4x8 2F (18mm, Stone)')], [false, L('Quartz Grey PB 4x8 2F (18mm)')], [false, []]];
const got = await page.evaluate(cs => cs.map(c => pkDirect(c[1])), cases);
got.forEach((g, i) => ok(g === cases[i][0], (cases[i][0] ? 'Logistics: ' : 'warehouse: ') + (cases[i][1][0]?.lines.map(l => l.desc).join(' + ') || 'nothing going')));
ok(await page.evaluate(() => { const o = [{ lines: [{ i: 0, desc: 'Pearl Slab', qty: 1, taken: 0, want: true }, { i: 1, desc: 'Board', qty: 1, taken: 0, want: false }] }]; return pkDirect(o); }), 'an unticked board does not count');

await page.evaluate(() => { window.prCtx = () => ({ co: 'WCLI', today: localDate(), agent: null }); prStart('p-slabonly'); }); await page.waitForTimeout(1300);
await clickStep('#pkm-body [data-pkm=si]', 'Enter SI'); await page.waitForSelector('.pk-si'); await page.waitForTimeout(500);
ok(/notify Logistics/.test(await page.innerText('#pkv-notify')), 'button says notify Logistics');
await page.fill('.pk-si', 'SI 1'); await clickStep('#pkv-notify', 'Save SI'); await page.waitForTimeout(900);
let v = await V(); ok(v.status === 'notified' && v.si_direct === true, 'SI entered, addressed to Logistics');
const wh = await page.evaluate(async () => { const k = state.me; state.me = { ...k, pickup_role: 'warehouse', pickup_roles: ['warehouse'], role: 'pickup' }; const r = (await sb.rpc('pk_step', { p_visit: prPkV('S80061').id, p_step: 'accept' })).error?.message;
  const old = state.view; state.view = 'pk-wh'; await loadPkRole('pk-wh'); const t = $('pkm-body').innerText, b = !!document.querySelector('#pkm-body [data-pkm=accept]'); state.view = old; state.me = k; return { r, t, b }; });
ok(/Logistics receives/.test(wh.r), 'the warehouse is refused: ' + wh.r); ok(!wh.b && /nothing for you to do/.test(wh.t), 'warehouse screen: no button, shown as with Logistics');
await page.evaluate(() => loadPk(state.view)); await page.waitForTimeout(1500);
ok(await page.evaluate(() => PR.persona) === 'plg', 'now Logistics'); await shot('1-logistics');
await clickStep('#pkm-body [data-pkm=accept]', 'SI received'); await page.waitForSelector('#pkl-go'); await page.waitForTimeout(800);
v = await V(); ok(v.status === 'ready' && v.accepted_at === v.ready_at && v.accepted_at, 'received = ready for loading, no dispatch check');
ok(await page.locator('.pkl-slab').count() === 2, 'slab and adhesive both ask: here / Steintek / not available');
for (const b of await page.locator('.pkl-slab [data-v=slab]').all()) await b.click(); await shot('2-load');
await clickStep('#pkl-go', 'Released'); await page.waitForTimeout(1200);
v = await V(); ok(v.status === 'done', 'released without photos');
ok(await page.evaluate(() => { const o = prPk('S80061'); return o.hold_only && SIM.pk_holds.length === 1 && SIM.pk_holds[0].lines.length === 2 && pkHeldLbl(o) === 'At Steintek'; }), 'SO stays open, both items at Steintek'); await shot('3-after');

// the next slab SO: Logistics prepares the documents, not the warehouse
await page.waitForTimeout(600); const lgT = await page.innerText('#pkm-body');
ok(/Documents to prepare for pick-up/.test(lgT) && /S80062/.test(lgT), 'Logistics screen lists the documents to prepare');
const w2 = await page.evaluate(async () => { const k = state.me; state.me = { ...k, pickup_role: 'warehouse', pickup_roles: ['warehouse'], role: 'pickup' }; const r = (await sb.rpc('pk_set_lines', { p_order: prPk('S80062').id, p_field: 'prep', p_vals: { 0: true } })).error?.message;
  const old = state.view; state.view = 'pk-wh'; await loadPkRole('pk-wh'); const t = $('pkm-body').innerText; state.view = old; state.me = k; return { r, t }; });
ok(/Logistics prepares the documents/.test(w2.r), 'the warehouse is refused: ' + w2.r); ok(!/S80062/.test(w2.t), 'not on the warehouse list');
await page.evaluate(() => loadPk(state.view)); await page.waitForTimeout(1200);
await page.evaluate(() => openPkOrder(prPk('S80062').id, { prep: true })); await page.waitForTimeout(700);
ok(await page.locator('.pk-p').count() === 1 && await page.locator('.pk-pq').count() === 0, 'ticket: one tick per item, no quantity box'); await shot('4-ticket'); await page.evaluate(() => closeOverlay());
await clickStep(`#pkm-body [data-pkm=allprep]`, 'Documents prepared'); await page.waitForTimeout(1200);
ok(await page.evaluate(() => !!prPk('S80062').prepared_at), 'documents prepared saved');
ok(/Documents prepared for pick-up/.test(await page.innerText('#pkm-body')), 'status reads Documents prepared for pick-up'); await shot('5-docs');

// slab at Steintek plus fabrication charges: still no photos; undo goes back to "SI entered"
const x = await page.evaluate(async () => { prStart('p-slabonly'); await new Promise(r => setTimeout(r, 900)); const o = prPk('S80061'), v = prPkV('S80061'); o.lines[1].desc = 'Solid Surface Fabrication';
  SIM.pk_visit_orders[0].si_no = 'SI 9'; state.me = { ...state.me, role: 'admin' };
  await sb.rpc('pk_step', { p_visit: v.id, p_step: 'notify' }); await sb.rpc('pk_step', { p_visit: v.id, p_step: 'accept' });
  const u = (await sb.rpc('ticket_undo_for', { p_kind: 'pickup', p_id: v.id })).data.back_to;
  const r = await sb.rpc('pk_step', { p_visit: v.id, p_step: 'loaded', p_photos: [], p_taken: { [o.id]: { 0: 0, 1: 1 }, _hold: { [o.id]: { 0: { k: 'slab', q: 2 } } } } }); return { u, e: r.error?.message || 'ok' }; });
ok(x.u === 'notified', 'undo goes back to SI entered'); ok(x.e === 'ok', 'fabrication charge does not force photos: ' + x.e);
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
await browser.close();
console.log(fails ? `\n${fails} FAILED` : '\nAll passed'); process.exit(fails ? 1 : 0);
