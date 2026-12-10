// Pick-up: clock stops when only a slab (Steintek) or a component being inspected is left; the SO closes when it is really loaded.
import { createRequire } from 'module'; import fs from 'fs'; import path from 'path'; import { pathToFileURL } from 'url';
const require = createRequire(import.meta.url); const { chromium } = require(process.env.PW || 'playwright');
const src = fs.readFileSync(new URL('./sim_hatid_pk_excel.mjs', import.meta.url), 'utf8');   // same stand-in database as the Excel simulation
const STUB = new Function(src.slice(src.indexOf('const ME ='), src.indexOf('let fails')) + '; return STUB;')();
let fails = 0; const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fails++; };
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});
const page = await browser.newPage({ viewport: { width: 1300, height: 1000 } });
const errs = []; page.on('pageerror', e => errs.push(e.message)); let confirms = 0; page.on('dialog', d => { confirms++; d.accept(); });
await page.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
await page.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
await page.goto(pathToFileURL(path.resolve('hatid.html')).href);
await page.waitForFunction(() => typeof state !== 'undefined' && state.me?.id === 'u-hannah', null, { timeout: 15000 });
await page.waitForTimeout(800);
const shot = n => process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${n}.png` }) : null;
const T = (f, a) => page.evaluate(f, a);

await T(() => { window.prCtx = () => ({ co: 'WCLI', today: localDate(), agent: null, g: '18' }); prStart('p-hold'); });
await page.waitForSelector('#pkm-body [data-pkm=load]', { timeout: 8000 });
await page.click('#pkm-body [data-pkm=load]'); await page.waitForSelector('#pkl-go');
ok(await page.locator('.pkl-slab').count() === 1 && await page.locator('.pkl-insp').count() === 1, 'asks about the slab and about the component');
await page.click('#pkl-sample').catch(() => {}); await page.waitForTimeout(600);
await page.click('#pkl-go'); await page.waitForTimeout(300);
ok(await T(() => prPkV('S80041').status === 'ready'), 'cannot release before answering');
await page.click('.pkl-slab [data-v=slab]'); await page.click('#pkl-go'); await page.waitForTimeout(300);
ok(await T(() => prPkV('S80041').status === 'ready'), 'the component question must be answered too');
await page.click('.pkl-insp .seg [data-v=yes]');
ok(await T(() => [...document.querySelectorAll('.pk-q')].map(i => i.value).join()) === '10,0,0', 'held items go to 0 loaded; the boards stay 10');
ok(await T(() => [...document.querySelectorAll('.pkl-ic')].map(c => c.checked).join()) === 'false,true', 'only the service line is ticked for inspection');
ok((await page.innerText('#pkl-hold')).includes('slab at Steintek'), 'says the SO stays open'); await shot('1-load');
// turning it back restores the quantity
await page.click('.pkl-slab [data-v=here]'); ok(await T(() => document.querySelectorAll('.pk-q')[1].value) === '2', 'Loading here puts the slab quantity back'); await page.click('.pkl-slab [data-v=slab]');
confirms = 0; await page.click('#pkl-go'); await page.waitForTimeout(1200);
let s = await T(() => { const o = prPk('S80041'), v = prPkV('S80041'); return { v: v.status, at: !!v.loaded_at, o: o.status, ho: o.hold_only, holds: SIM.pk_holds.map(h => h.kind + ':' + h.status).join(), taken: o.lines.map(l => l.taken).join(), lbl: pkOst(o) }; });
ok(s.v === 'done' && s.at && s.o === 'balance' && s.ho && s.taken === '10,0,0', 'released: clock stopped, SO still open ' + JSON.stringify(s));
ok(s.holds === 'slab:waiting,inspect:waiting' && s.lbl === 'Slab at Steintek · Being inspected', 'both items are waiting');
const body = await page.innerText('#pkm-body'); ok(body.includes('Waiting: slab at Steintek / component inspection') && await page.locator('[data-pkm=holdok]').count() === 2, 'Logistics screen lists both'); await shot('2-waiting');
// not among the expected; no queue number; not cancellable
ok(await T(async () => { const was = state.me; state.me = { ...was, pickup_roles: ['sales_support'], pickup_role: 'sales_support' }; const x = await simPickupRpc('pk_arrive', { p_orders: [prPk('S80041').id] }); state.me = was; return JSON.stringify(x).includes('on hold'); }), 'no new queue number for it');
await page.evaluate(() => openPkOrder(prPk('S80041').id)); await page.waitForTimeout(500);
ok(await page.locator('#pko-cancel, #pko-site, #pko-dlv').count() === 0 && (await page.innerText('#overlay')).includes('Waiting'), 'ticket: no cancel / move while held; shows what is waiting'); await shot('3-ticket');
await T(() => closeOverlay()); await page.waitForTimeout(300);
// slab: one photo is enough; component: three
const close = async kind => { await page.waitForTimeout(1500); await page.evaluate(k => document.querySelector(`[data-pkm=holdok][data-id="${SIM.pk_holds.find(h => h.kind === k).id}"]`).click(), kind); await page.waitForSelector('#pkh-go'); await page.waitForTimeout(1500);
  await page.click('#pkh-go'); await page.waitForTimeout(200); ok(await page.locator('#pkh-go').count() === 1, kind + ': photos are required'); await page.click('#pkh-sample'); await page.waitForTimeout(500); if (kind === 'slab') await shot('4-close'); await page.click('#pkh-go'); await page.waitForTimeout(1200); };
await close('slab'); ok(await T(() => prPk('S80041').status === 'balance' && prPk('S80041').hold_only), 'slab loaded: still open for the component');
await close('inspect'); ok(await T(() => prPk('S80041').status === 'done' && !pkHeld(prPk('S80041'))), 'component loaded: the SO closes');
ok(await T(() => JSON.stringify(SIM.pk_visit_orders[0].taken.map(t => t.qty))) === '[10,2,1]', 'the release now shows everything taken');

// partly loaded, damaged, not available
await T(() => { prStop(); }); await page.waitForTimeout(500);
await T(() => { prStart('p-hold'); }); await page.waitForSelector('#pkm-body [data-pkm=load]'); await page.waitForTimeout(800); await page.click('#pkm-body [data-pkm=load]'); await page.waitForSelector('#pkl-go'); await page.waitForTimeout(400);
await page.addStyleTag({ content: '#pr-card{pointer-events:none;opacity:.25}' });
await page.waitForTimeout(1200); await page.click('#pkl-sample'); await page.waitForTimeout(600);
await page.click('.pkl-slab [data-v=slab]'); await page.click('.pkl-insp .seg [data-v=na]');
ok(await page.locator('.pkl-insp .pkw:visible').count() === 1 && await page.locator('.pkl-slab + .pkw:visible').count() === 0, 'damaged component: asks why; the slab does not');
await page.click('#pkl-go'); await page.waitForTimeout(300); ok(await T(() => prPkV('S80041').status === 'ready'), 'damaged: the reason is required');
await page.selectOption('.pkl-insp .pkw-s', 'other'); await page.click('#pkl-go'); await page.waitForTimeout(300); ok(await T(() => prPkV('S80041').status === 'ready'), 'Other needs details');
await page.selectOption('.pkl-insp .pkw-s', 'Damaged, to be replaced'); await page.fill('.pkl-insp .pkw-n', 'new one on Monday'); await shot('6-damaged');
ok((await page.innerText('#pkl-hold')).includes('Stays on the SO as a balance'), 'says it stays as a balance');
await page.click('#pkl-go'); await page.waitForTimeout(1200);
ok(await T(() => { const o = prPk('S80041'); return o.status === 'balance' && !o.hold_only && SIM.pk_holds.length === 1 && o.lines.some(l => l.why === 'Damaged, to be replaced — new one on Monday'); }), 'released: damaged component is a balance with its reason, the slab waits');
await page.evaluate(() => document.querySelector('[data-pkm=holdok]').click()); await page.waitForSelector('#pkh-go'); await page.waitForTimeout(1500);
ok(await page.locator('#pkh-rest:visible').count() === 0, 'all loaded: nothing asked about the rest');
await page.fill('.pkh-q', '1'); await page.click('#pkh-sample'); await page.waitForTimeout(500); await page.click('#pkh-go'); await page.waitForTimeout(300);
ok(await page.locator('#pkh-rest:visible').count() === 1 && await T(() => SIM.pk_holds[0].lines[0].loaded === 0), 'part loaded: must say what about the rest');
await page.click('#pkh-rest [data-v=wait]'); await page.click('#pkh-rest [data-v=na]'); await page.click('#pkh-go'); await page.waitForTimeout(300); ok(await page.locator('#pkh-go').count() === 1, 'not available: reason required');
await page.selectOption('#pkh-na .pkw-s', 'Slab not available'); await shot('7-rest'); await page.click('#pkh-go'); await page.waitForTimeout(1200);
ok(await T(() => { const o = prPk('S80041'), l = o.lines[1]; return SIM.pk_holds[0].status === 'returned' && l.taken === 1 && !l.hold && l.why === 'Slab not available' && o.status === 'balance' && !o.hold_only; }), 'one slab loaded, the other is a balance');
await page.evaluate(() => openPkOrder(prPk('S80041').id)); await page.waitForTimeout(500); const tk = await page.innerText('#overlay'); ok(tk.includes('Not loaded: Slab not available') && tk.includes('Partly loaded, rest is a balance'), 'the ticket shows why'); await shot('8-ticket'); await T(() => closeOverlay());
await page.setViewportSize({ width: 390, height: 800 }); await T(() => { prStop(); prStart('p-hold'); }); await page.waitForSelector('#pkm-body [data-pkm=load]'); await page.waitForTimeout(800); await page.evaluate(() => document.querySelector('#pkm-body [data-pkm=load]').click()); await page.waitForSelector('#pkl-go'); await page.evaluate(() => { document.querySelector('.pkl-slab [data-v=na]').click(); }); await shot('9-phone');
await T(() => closeOverlay()); await page.setViewportSize({ width: 1300, height: 1000 });

// report with real (stubbed) data
await T(() => prStop()); await page.waitForTimeout(800);
const r = await page.evaluate(async () => { const day = localDate(), t = m => `${day}T${m}:00+08:00`;
  const V = (id, oid, taken) => ({ id, queue_day: day, site: 'plant1', company: 'WCLI', status: 'done', is_test: false, counted: true, is_balance: false, per_so: 10, within: true, so_count: 1, label: id, client_name: 'C ' + id, arrived_at: t('08:00'), loaded_at: t('08:10'), pk_visit_orders: [{ order_id: oid, counted: true, taken }] });
  window.__db = { pk_visits: [V('P1-001', 'o1', [{ i: 0, qty: 5 }]), V('P1-002', 'o2', [{ i: 0, qty: 5 }])],
    pk_orders: [{ id: 'o1', kind: 'scheduled', so_no: 'S1', company: 'WCLI', status: 'balance', hold_only: true, lines: [{ i: 0, desc: 'Board', qty: 5, taken: 5, want: true }, { i: 1, desc: 'Pearl Slab', qty: 2, taken: 0, hold: 2, want: true }] },
      { id: 'o2', kind: 'scheduled', so_no: 'S2', company: 'WCLI', status: 'done', lines: [{ i: 0, desc: 'Board', qty: 5, taken: 5, want: true }] }],
    pk_holds: [{ id: 'h1', visit_id: 'P1-001', order_id: 'o1', kind: 'slab', site: 'plant1', status: 'waiting', held_at: t('08:10'), lines: [{ i: 1, desc: 'Pearl Slab', qty: 2, loaded: 0 }], photo_urls: [] }] };
  state.me = { ...state.me, role: 'admin', companies: null }; switchView('pk-report'); await new Promise(x => setTimeout(x, 600)); state.pkrType = ''; await loadPkReport(); await new Promise(x => setTimeout(x, 300));
  return { text: $('pkm-body') && document.querySelector('#screen-pk-report, #pkr-body')?.innerText || document.body.innerText, has: state.pkRep.visitRows.map(v => v.nums + ':' + v.slabs).join(), n: state.pkRep.holdRows.length }; });
ok(r.n === 1 && r.has === 'P1-001:2,P1-002:0' && /Waiting: slab at Steintek \/ component inspection/i.test(r.text), 'Report: waiting shown apart, the held slab still tagged on its pick-up ' + r.has); await shot('5-report');
const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.click('#pkr-xls')]); const out = path.join((await import('os')).tmpdir(), 'hatid-pk-holds.xlsx'); await dl.saveAs(out);
const X = require('../vendor/xlsx-0.18.5.full.min.js'), hs = X.read(fs.readFileSync(out)).Sheets['Slab, component inspection'], hr = hs ? X.utils.sheet_to_json(hs, { header: 1, range: 3 })[1] : [];
ok(hr[0] === 'S1' && hr.includes('Slab at Steintek') && hr.includes('Waiting'), 'Excel has the Slab and inspection sheet');
// a plain SO is not asked anything
await T(() => prStart('p-lg')); await page.waitForSelector('#pkm-body [data-pkm=load]'); await page.click('#pkm-body [data-pkm=load]'); await page.waitForSelector('#pkl-go');
ok(await page.locator('.pkl-slab, .pkl-insp').count() === 0, 'an SO without slab or service: nothing new'); 
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' / ') : ''));
await browser.close(); console.log(fails ? `\n${fails} FAILED` : '\nAll passed'); process.exit(fails ? 1 : 0);
