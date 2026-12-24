// KEYSTONE date filters, by keyboard as a person types: Release queue, Reports, Pick-ups, Deliveries day. Nothing real is read or written.
// node tools/sim_keystone_dates.mjs [path to index.html]
import { createRequire } from 'module'; import path from 'path'; import fs from 'fs';
const { chromium } = createRequire(import.meta.url)('playwright');
const file = path.resolve(process.argv[2] || '../Admin App/index.html');
let bad = 0; const ok = (m, c, got) => { if (!c) bad++; console.log((c ? 'ok   ' : 'FAIL ') + m + (c ? '' : ' — got ' + JSON.stringify(got))); };
const STUB = `function chain(){ const res = { data: [], error: null, count: 0 }; let one = false; const p = new Proxy(function(){}, { get(_, k){ if (k === 'then') return (a, b) => Promise.resolve(one ? { data: null, error: null } : res).then(a, b); if (k === 'maybeSingle' || k === 'single') return () => { one = true; return p; }; return () => p; } }); return p; }
window.supabase = { createClient: () => ({ auth: { onAuthStateChange(){ return { data: { subscription: {} } }; }, getSession: () => Promise.resolve({ data: { session: null } }), getUser: () => Promise.resolve({ data: { user: null } }) }, from: chain, rpc: chain, channel(){ const c = { on: () => c, subscribe: () => c }; return c; }, functions: { invoke: () => Promise.resolve({ data: null, error: null }) }, storage: { from: () => ({}) } }) };`;
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, timezoneId: 'Asia/Manila', locale: 'en-US' }); page.setDefaultTimeout(6000);
const errs = []; page.on('pageerror', e => errs.push(e.message));
await page.route('**/*', r => { const u = r.request().url();
  if (u === 'https://keystone.test/') return r.fulfill({ contentType: 'text/html', body: fs.readFileSync(file, 'utf8') });
  return /jsdelivr.*supabase/.test(u) ? r.fulfill({ contentType: 'text/javascript', body: STUB }) : r.abort(); });
await page.goto('https://keystone.test/'); await page.waitForTimeout(500);
await page.evaluate(() => {
  ME.email = 'a@x.example'; render = Object.assign(function (){ render._seq++; if (TAB === 'lg_live') viewLgLive(); }, { _seq: 1 });
  window.rows = []; for (const m of ['10', '11', '12']) for (let d = 1; d <= 20; d++) rows.push({ serial: 'QT-W' + m + d, company: 'World Class Laminate, Inc.', client_name: 'C' + d, fq_client_approved: true, gate_status: 'pending_payment', client_approved_at: `2026-${m}-${String(d).padStart(2, '0')}T05:00:00Z`, total: 100 });
  rows.push({ ...rows[0], serial: 'QT-EARLY', client_approved_at: '2026-10-31T22:00:00Z' });        // 1 November, 6 AM
  TAB = 'queue'; drawQueuePage(rows);
});
const idOf = async (a, b) => page.evaluate(([a, b]) => { const d = [...document.querySelectorAll('#view input[type=date]')]; if (d[0] && !d[0].id) { d[0].id = a; d[1].id = b; } }, [a, b]);
const val = (a, b) => page.evaluate(([a, b]) => { const d = [...document.querySelectorAll('#view input[type=date]')]; return d.map(x => x.value).join(); }, [a, b]);
const type = async (id, t) => { await idOf('qfFrom', 'qfTo'); await page.focus('#' + id); for (const k of t) { await page.keyboard.type(k); await page.waitForTimeout(15); } };
const count = () => page.evaluate(() => +document.querySelector('#view button.on .tabcount').textContent);
await type('qfFrom', '10012026'); await type('qfTo', '10312026'); await page.waitForTimeout(1200);
ok('Release queue: typed From, then To at once: both kept', await val() === '2026-10-01,2026-10-31', await val());
ok('Release queue: October only (approved 1 Nov, 6 AM is not in it)', await count() === 20, await count());
await type('qfFrom', '11012026'); await type('qfTo', '11302026'); await page.waitForTimeout(1200);
ok('Release queue: then November, with the 6 AM one', await val() === '2026-11-01,2026-11-30' && await count() === 21, [await val(), await count()]);
await type('qfFrom', '12052026'); await page.evaluate(() => document.activeElement.blur()); await page.waitForTimeout(1300);
ok('Release queue: start after the end refused, red, November stays', await val() === '2026-12-05,2026-11-30' && await count() === 21 && await page.evaluate(() => !!document.querySelector('#view input[type=date]').style.boxShadow), [await val(), await count()]);
await page.evaluate(() => { const b = document.querySelector('#view input[type=date]'); b.focus(); b.dispatchEvent(new Event('pointerdown')); b.value = '2026-11-10'; b.dispatchEvent(new Event('change', { bubbles: true })); }); await page.waitForTimeout(150);
ok('Release queue: picked in the calendar applies at once', await count() === 11, await count());

await page.evaluate(() => { TAB = 'rpt_sales'; window.draws = []; rptSalesModel = f => { draws.push(f.from + ',' + f.to); return { title: 'Sales', note: '', kpis: [], charts: [], tables: [] }; }; RPT.data.sales = []; rptDraw('sales', render._seq); draws = []; });
await type('rFrom', '10012026'); await type('rTo', '10312026'); await page.waitForTimeout(1200);
let r = await page.evaluate(() => draws); ok('Reports: both dates, drawn once with whole dates', r.join('|') === '2026-10-01,2026-10-31' && await val() === '2026-10-01,2026-10-31', [r, await val()]);
ok('Reports: a time before 8 AM counts on its own day', await page.evaluate(() => rptD('2026-10-31T22:00:00Z') + rptD('2026-10-31')) === '2026-11-012026-10-31', await page.evaluate(() => rptD('2026-10-31T22:00:00Z')));

await page.evaluate(() => { TAB = 'lg_pickup'; window.calls = []; lgLive = () => {}; pkPoll = async () => {}; pkDraw = () => {}; pkBanner = () => {};
  lgCall = async (w, a) => { calls.push(w + ':' + (a.from || a.date || '') + ',' + (a.to || '')); await new Promise(z => setTimeout(z, a.from === '2026-10-01' ? 500 : 50)); return w === 'pickup' ? { from: a.from || '2026-12-01', to: a.to || '2026-12-24' } : { date: a.date || '2026-12-24', today: '2026-12-24', jobs: [], schedules: [], pools: [] }; };
  LG.me = { companies: ['WCLI'] }; return viewLgPickup(); });
await page.evaluate(() => { calls = []; }); await type('pkFrom', '10012026'); await type('pkTo', '10312026'); await page.waitForTimeout(1900);
r = await page.evaluate(() => calls); ok('Pick-ups: HATID asked once, with whole dates', r.join('|') === 'pickup:2026-10-01,2026-10-31' && await val() === '2026-10-01,2026-10-31', [r, await val()]);
r = await page.evaluate(async () => { LG.pkArgs = { from: '2026-10-01', to: '2026-10-31' }; const a = viewLgPickup(); LG.pkArgs = { from: '2026-11-01', to: '2026-11-30' }; const b = viewLgPickup(); await Promise.all([a, b]); return LG.pk.from; });
ok('Pick-ups: a slow older load does not replace the newer dates', r === '2026-11-01', r);
await page.evaluate(() => { TAB = 'lg_live'; lgDrawLive = () => {}; LG.ov = null; LG.date = null; return viewLgLive(); });
await type('lgDate', '11302026'); await page.waitForTimeout(1400); ok('Deliveries: day typed', await val() === '2026-11-30' && await page.evaluate(() => LG.ov.date) === '2026-11-30', [await val(), await page.evaluate(() => LG.ov.date)]);
r = await page.evaluate(async () => { const a = lgLoad(true, '2026-12-01'), b = lgLoad(true, '2026-12-02'); await a; return (await b).date; }); ok('Deliveries: a new day while another is loading is not skipped', r === '2026-12-02', r);
await page.evaluate(() => { const b = document.createElement('div'); b.id = 'vbox'; b.style.cssText = 'position:fixed;inset:0;background:#fff;z-index:99999'; b.innerHTML = vouchFieldsHtml(); document.body.appendChild(b); el('vN').value = 'A'; el('vR').value = 'B'; window._t = []; toast = m => _t.push(m); });
await page.setInputFiles('#vP', { name: 'p.png', mimeType: 'image/png', buffer: Buffer.from('x') });
const vouchAt = async d => { await page.fill('#vE', d); return page.evaluate(() => { const v = readVouchFields(); return v ? v.exp : _t.pop(); }); };
r = await vouchAt('2099-12-31'); ok('Vouch: lasts to the end of the chosen day here', r === '2099-12-31T15:59:59.000Z', r);
r = await page.evaluate(() => { const d = ksDay(new Date()); el('vE').value = d; const v = readVouchFields(); return v && new Date(v.exp) > new Date(); }); ok('Vouch: expiring today still covers today', r === true, r);
r = await vouchAt(''); ok('Vouch: empty means no expiry', r === null, r);
r = await vouchAt('2020-01-01'); ok('Vouch: a past date is refused', /already passed/.test(r), r);
await page.fill('#vE', '2099-12-31'); await page.focus('#vE'); await page.keyboard.press('Backspace'); r = await page.evaluate(() => { const v = readVouchFields(); return v ? 'saved ' + v.exp : _t.pop(); }); ok('Vouch: a half-typed date is refused, not saved as no expiry', /not complete/.test(r), r);
ok('no page errors', !errs.length, errs);
console.log(bad ? 'RESULT: FAIL ' + bad : 'RESULT: PASS'); await browser.close(); process.exit(bad ? 1 : 0);
