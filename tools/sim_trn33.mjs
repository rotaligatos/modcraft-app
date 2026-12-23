// CWLI orders endorsed to WCLI: training scenario 33 through the real buttons, plus the rules around it. Network blocked.
// node tools/sim_trn33.mjs [screenshot.png]
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 1400, height: 620 }, timezoneId: 'Asia/Manila' });
page.setDefaultTimeout(6000);
const errs = [], writes = []; let bad = 0;
const chk = (l, ok, got) => { if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + l + (ok ? '' : ' — got ' + JSON.stringify(got))); };
page.on('pageerror', e => errs.push(e.message));
await page.route('**/*', r => { const u = r.request().url(), m = r.request().method(); if (u.startsWith('file:')) return r.continue(); if (m !== 'GET') writes.push(m + ' ' + u.split('?')[0]); return r.abort(); });
await page.addInitScript(() => { localStorage.setItem('mc_training', '1'); window.alert = () => {}; });
await page.goto(pathToFileURL(path.resolve('index.html')).href, { waitUntil: 'load' }); await page.waitForTimeout(1000);
await page.evaluate(() => {
  window.gToken = 'tok'; window.gTokenExpiry = Date.now() + 36e5; window.gUser = { email: 'trainee@worldclasslaminate.com.ph', name: 'Trainee' };
  currentRole = 'Manager'; currentUserCompany = 'World Class Laminate, Inc.'; currentUserAcc = { Quotations: 1, Projects: 1 };
  sheetUsers = [{ email: 'trainee@worldclasslaminate.com.ph', name: 'Trainee', pos: 'Manager', active: true, company: 'World Class Laminate, Inc.' }, { email: 'ppic@x.example', name: 'Sample PPIC', pos: 'Staff', canAssignOrders: true, active: true, company: 'Module System and Services, Inc.' }, { email: 'est@x.example', name: 'Sample Estimator', pos: 'Staff', active: true, company: 'Module System and Services, Inc.' }];
  document.getElementById('login-overlay').style.display = 'none'; window._toasts = []; const t = showToast; showToast = m => { _toasts.push(m); t(m); };
  trnStartScenario('cwliendorse'); try { trnDemoEnd(); } catch (e) {}
});
await page.waitForTimeout(900);
await page.evaluate(() => { try { trnDemoEnd(); } catch (e) {} navigate('orders'); setOrdersTab('new'); renderOrders(); });
await page.waitForTimeout(500);
const demoOff = () => page.evaluate(() => { try { trnDemoEnd(); } catch (e) {} const b = document.getElementById('trn-block'); return b ? getComputedStyle(b).display : 'gone'; });
const card = () => page.evaluate(() => { const c = [...document.querySelectorAll('#orders-wrap .card')].find(x => /#C-P1/.test(x.innerText)); return c ? c.innerText : ''; });
const steps = () => page.evaluate(() => { const c = document.getElementById('trn-card'); return c ? [...c.querySelectorAll('.trn-step')].map(x => x.classList.contains('ok') ? '✓' : '·').join('') : 'none'; });
let c = await card();
chk('new CWLI order: for endorsement, clock not started, no Assign / Export / Pause', /For CWLI endorsement/.test(c) && /Not started/.test(c) && /Endorse\b/.test(c) && !/Assign|Export|Pause|Not picked up/.test(c), c);
const blocked = await page.evaluate(() => { _toasts.length = 0; exportOrderToQuotation('C-P1'); openOrderAssign('C-P1'); openOrderPauseRequest('C-P1'); return [_toasts.filter(t => /waiting for the CWLI manager/.test(t)).length, qSourceOrderId]; });
chk('export, assign and pause are refused before endorsement', blocked[0] === 3 && !blocked[1], blocked);
if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
await demoOff(); await page.click('#page-orders button:has-text("Endorse")'); await page.waitForTimeout(300);
chk('choices: WCLI and MSSI', (await page.evaluate(() => document.getElementById('oe-cos').innerText.replace(/\s+/g, ' ').trim())) === 'WCLI MSSI', 0);
if (process.argv[2]) await page.screenshot({ path: process.argv[2].replace('.png', '3.png') });
await page.click('#oe-go'); chk('a company must be chosen', !/Endorsed to/.test(await card()) && await page.evaluate(() => _toasts.some(t => /Choose WCLI or MSSI/.test(t))), 0); await page.click('input[name="oe-co"][value="mssi"]'); await page.fill('#oe-note', 'Rush client'); await page.click('#oe-go'); await page.waitForTimeout(1800);
c = await card();
chk('endorsed: person, note, clock running, Assign and Export back', /Endorsed to MSSI/.test(c) && /Rush client/.test(c) && /Since endorsed/.test(c) && /Assign/.test(c) && /Export to Quotation/.test(c) && /Change/.test(c), c);
if (process.argv[2]) await page.screenshot({ path: process.argv[2].replace('.png', '2.png') });
await demoOff(); await page.click('#page-orders button:has-text("Assign")'); await page.selectOption('#oa-person', 'est@x.example'); await page.click('#oa-foot .btn-primary'); await page.waitForTimeout(1800);
c = await card(); chk('assigned to the estimator; endorsement can no longer be changed', /Sample Estimator/.test(c) && !/Change/.test(c), c);
const sp = await steps(); chk('all 3 steps ticked', sp === '✓✓✓', sp);
chk('nothing written outside training', !writes.some(w => !/TRN/.test(decodeURIComponent(w)) && /supabase|sheets/.test(w)), writes);
chk('no page errors', !errs.length, errs);
console.log(bad ? 'RESULT: FAIL ' + bad : 'RESULT: PASS'); await browser.close(); process.exit(bad ? 1 : 0);
