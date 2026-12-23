// Pick-up: a ticket served outside HATID is closed with "Already served" (reason required, no queue number, off the missed list).
import { createRequire } from 'module'; import fs from 'fs'; import path from 'path'; import { pathToFileURL } from 'url';
const require = createRequire(import.meta.url); const { chromium } = require(process.env.PW || 'playwright');
const src = fs.readFileSync(new URL('./sim_hatid_pk_excel.mjs', import.meta.url), 'utf8');
const STUB = new Function(src.slice(src.indexOf('const ME ='), src.indexOf('let fails')) + '; return STUB;')();
let fails = 0; const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fails++; };
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});
const page = await browser.newPage({ viewport: { width: 1300, height: 1000 } });
const errs = []; page.on('pageerror', e => errs.push(e.message));
await page.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
await page.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
await page.goto(pathToFileURL(path.resolve('hatid.html')).href);
await page.waitForFunction(() => typeof state !== 'undefined' && state.me?.id === 'u-hannah', null, { timeout: 15000 }); await page.waitForTimeout(800);
const T = (f, a) => page.evaluate(f, a);
await T(() => { window.prCtx = () => ({ co: 'WCLI', today: localDate(), agent: null, g: '18' }); const sc = PR_SC.find(x => x.id === 'p-missed'), st = sc.steps; sc.steps = () => st().slice(0, 1).map(x => ({ ...x, free: true, done: () => false })); prStart('p-missed'); });
await page.waitForSelector('#pkm-body .pkm-row', { timeout: 8000 }); await page.waitForTimeout(800);
await page.addStyleTag({ content: '#pr-card{pointer-events:none;opacity:.15}' });
await page.locator('#pkm-body .pkm-row', { hasText: 'S80005' }).click(); await page.waitForSelector('#pko-served');
await page.click('#pko-served'); await page.click('#pks-ok'); await page.waitForTimeout(300);
ok(await T(() => prPk('S80005').status === 'no_show'), 'a reason is required');
if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/served.png' });
await page.fill('#pks-r', 'picked up, SI 12345'); await page.click('#pks-ok'); await page.waitForTimeout(1200);
const s = await T(() => { const o = prPk('S80005'); return { st: o.status, n: o.served_note, lbl: pkOst(o), visits: SIM.pk_visits.length }; });
ok(s.st === 'done' && s.n === 'picked up, SI 12345' && s.lbl === 'Served outside HATID' && s.visits === 0, 'closed as served, no queue number ' + JSON.stringify(s));
ok(!(await page.innerText('#pkm-body')).includes('S80005'), 'off the missed list');
await T(() => openPkOrder(prPk('S80005').id)); await page.waitForTimeout(500);
ok(await page.locator('#pko-served, #pko-cancel, #pko-date').count() === 0 && (await page.innerText('#overlay')).includes('picked up, SI 12345'), 'closed ticket shows the reason, no more buttons');
// a later date, or Logistics alone: no button
const r = await T(async () => { closeOverlay(); const o = prPk('S80005'); Object.assign(o, { status: 'open', served_note: null, pickup_date: addDays(localDate(), 1) }); await openPkOrder(o.id); const later = !!$('pko-served');
  o.pickup_date = localDate(); const was = state.me; state.me = { ...was, role: 'field', pickup_role: 'logistics', pickup_roles: ['logistics'] }; await openPkOrder(o.id); const lg = !!$('pko-served'); const x = await simPickupRpc('pk_served', { p_order: o.id, p_reason: 'x' }); state.me = was; return { later, lg, err: !!x.error }; });
ok(!r.later && !r.lg && r.err, 'not for a later date, not for Logistics ' + JSON.stringify(r));
// partial ticket (S3778): the left-out item stays as a balance, unless the client has everything
for (const all of [false, true]) {
  await T(() => { closeOverlay(); const o = prPk('S80005'); Object.assign(o, { status: 'open', served_note: null, pickup_date: localDate(), on_time: false }); o.lines.forEach((l, i) => Object.assign(l, { taken: 0, plan: null, want: i !== 1, why: i === 1 ? 'Client will take it later' : null })); return openPkOrder(o.id); });
  await page.click('#pko-served'); if (all) await page.check('[name=pks-w][value=all]'); await page.fill('#pks-r', 'SI 81917');
  if (!all && process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/served_part.png' });
  await page.click('#pks-ok'); await page.waitForTimeout(900);
  const q = await T(() => { const o = prPk('S80005'); return { st: o.status, left: o.lines.filter(l => pkLeft(l) > 0).map(l => l.i), want: o.lines[1].want, tag: pkCutTag(o), list: [...document.querySelectorAll('#pkm-body .pkm-sec')].some(s => /^Balance to pick up/.test(s.querySelector('h3')?.textContent || '') && s.innerText.includes('S80005')) }; });
  ok(all ? q.st === 'done' : q.st === 'balance' && q.left.join() === '1' && q.want && q.list && !/needs OK/.test(q.tag), (all ? 'everything: closed ' : 'partial: rest is a balance, on the Balance list ') + JSON.stringify(q));
}
ok(!errs.length, 'no page errors ' + errs.join(' | ')); await browser.close(); console.log(fails ? fails + ' FAILED' : 'ALL PASSED'); process.exit(fails ? 1 : 0);
