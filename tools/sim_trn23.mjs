// Runs training scenario 23 (handgrab installation) headless. Network blocked, Sheets emulated.
// node tools/sim_trn23.mjs ; SHOT=file.png for a picture
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path';
const require = createRequire(import.meta.url); const { chromium } = require('playwright');
const FILE = pathToFileURL(path.resolve('index.html')).href;
const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [], realWrites = [];
page.on('pageerror', e => errs.push(e.message + ' @ ' + String(e.stack||'').split(String.fromCharCode(10)).slice(1,4).join(' | ')));
const SH = {};
await page.route('**/*', async route => {
  const u = route.request().url(); const meth = route.request().method();
  if (u.startsWith('file:')) return route.continue();
  if (u.includes('supabase.co')) { realWrites.push(meth + ' ' + u.split('?')[0]); return route.abort(); }
  if (u.includes('sheets.googleapis.com')) {
    if (meth !== 'GET' && !/TRN/.test(decodeURIComponent(u))) realWrites.push(meth + ' ' + decodeURIComponent(u).split('?')[0]);
    const body = u.includes('batchGet') ? { valueRanges: [] } : (meth === 'GET' ? { values: [] } : { updates: { updatedRange: 'TRN Quotations!A2' } });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  }
  if (u.includes('googleapis.com')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"files":[]}' });
  return route.abort();
});
await page.addInitScript(() => { localStorage.setItem('mc_training', '1'); });
await page.goto(FILE, { waitUntil: 'load', timeout: 30000 }); await page.waitForTimeout(1500);
const W = ms => page.waitForTimeout(ms);
const steps = () => page.evaluate(() => { const c = document.getElementById('trn-card'); return c ? [...c.querySelectorAll('.trn-step')].map(x => (x.classList.contains('ok') ? '✓' : '·')).join('') : 'no card'; });
await page.evaluate(() => {
  window.gToken = 'tok'; window.gTokenExpiry = Date.now() + 36e5;
  window.gUser = { email: 'trainee@worldclasslaminate.com.ph', name: 'Trainee' };
  window.currentRole = 'Admin'; window.currentUserCompany = 'World Class Laminate, Inc.';
  window.currentUserAcc = { Quotations: 1, Approvals: 1, Projects: 1, Settings: 1, 'Designers Support': 1 };
  window.sheetUsers = [{ email: 'trainee@worldclasslaminate.com.ph', name: 'Trainee', pos: 'Admin', active: true, row: 5, pinHash: 'h', pinSalt: 's' },
    { email: 'cover@worldclasslaminate.com.ph', name: 'Cover Person', pos: 'Manager', active: true, row: 6 },
    { email: 'other@worldclasslaminate.com.ph', name: 'Other Approver', pos: 'Director', active: true, row: 7 }];
  try { document.getElementById('login-overlay').style.display = 'none'; } catch (e) {}
  Object.assign(window.CF, { fabContingency: 10, fabBuffer: 30, mobContingency: 10, mobBuffer: 30, mobMarkup: 30, instContingency: 10, instBuffer: 30, instMarkup: 30, discountBuffer: 30 });
  window.dbMaterials = [{ name: 'Real White PB 4x8 2F (18mm, Matte)', unit: 'pc', price: 1500 }, { name: 'Edgeband Real White 1mmx22mm', unit: 'lm', price: 20 }];
  window.SERVICES = [{ name: "Cutting  MDF/PB/Plywood (4' x 8')", unit: 'lm', price: 15 }, { name: 'Edgebanding EVA', unit: 'lm', price: 20 }, { name: 'Handgrab Intallation', unit: 'piece', price: 50 }, { name: 'Lipping', unit: 'lm', price: 50 }, { name: 'Flush Handle Groove', unit: '/pc', price: 50 }];
  window.alert = m => console.log('ALERT ' + m);
  trnStartScenario('handgrab');
});
await W(2000); await page.evaluate(() => { try { trnDemoEnd(); } catch (e) {} }); await W(400);
const click = s => page.evaluate(q => { const b = [...document.querySelectorAll(q)].pop(); if (!b) return 'MISSING ' + q; b.click(); return 'ok'; }, s);
console.log('start       ', await steps());
const row = () => page.evaluate(() => (document.querySelector('#prod-wrap tr[data-i="0"] [id^="mcl-meb-"]') || {}).textContent);
const add = (i, v) => page.evaluate(([i, v]) => { const s = document.querySelector('#prod-wrap tr[data-i="' + i + '"] select[onchange^="MCL.addSvc("]'); s.value = v; s.dispatchEvent(new Event('change')); }, [i, v]);
await add(0, 'Handgrab Intallation'); await W(1500);
console.log('1 added     ', await steps(), await row(), '|', await page.evaluate(() => document.querySelector('.svc-rule-tip').title));
await page.evaluate(() => { MCL.set(0, 'L', '1500'); const s = document.querySelector('#prod-wrap tr[data-i="0"] select[onchange^="MCL.setEdge("]'); s.value = '1L'; s.dispatchEvent(new Event('change')); }); await W(1500);
console.log('2 1L 1500   ', await steps(), await row());
await add(1, 'Lipping'); await add(1, 'Flush Handle Groove'); await W(300);
if (process.env.SHOT) { await page.evaluate(() => document.querySelector('#prod-wrap tr[data-i="0"]').scrollIntoView({ block: 'center' })); await W(300); await page.screenshot({ path: process.env.SHOT }); }
await page.evaluate(() => { MCL.state().panels.forEach(p => { if (+p.L > 0) { p.mat = 'Real White PB 4x8 2F (18mm, Matte)'; p.emat = 'Edgeband Real White 1mmx22mm'; p.th = 18; } }); MCL.load(); }); await W(2000);
console.log('3 loaded    ', await steps(), await page.evaluate(() => JSON.stringify(prodState.summary.services.map(s => s.name + ' x' + s.qty))));
console.log('lipping asks', await page.evaluate(() => { const i = document.querySelector('[id^="svc-miss-"]'); const p = i.closest('tr'); return p.textContent.replace(/\s+/g, ' ').trim() + ' | confirm button: ' + /Confirm correct/.test(p.textContent); }));
if (process.env.SHOT) { await page.evaluate(() => document.querySelector('[id^="svc-miss-"]').scrollIntoView({ block: 'center' })); await W(300); await page.screenshot({ path: process.env.SHOT.replace('.png', '2.png') }); }
await page.evaluate(() => { const i = document.querySelector('[id^="svc-miss-"]'); i.value = '2.5'; i.parentNode.querySelector('button').click(); }); await W(500);
console.log('after Set   ', await page.evaluate(() => JSON.stringify(prodState.summary.services.map(s => s.name + ' x' + s.qty)) + ' still flagged: ' + prodState.result.components.filter(c => c.needsReview).length));
console.log('page errors:', errs.length ? errs : 'none'); console.log('writes outside training:', realWrites.length ? realWrites : 'none');
await browser.close();
