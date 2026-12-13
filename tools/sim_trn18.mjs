// Runs training scenario 18 (summary printout + detailed view) headless. Network blocked, Sheets emulated.
// node tools/sim_trn15.mjs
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
  window.currentUserAcc = { Quotations: 1, Approvals: 1, Projects: 1, Settings: 1 };
  window.sheetUsers = [{ email: 'trainee@worldclasslaminate.com.ph', name: 'Trainee', pos: 'Admin', active: true, row: 5, pinHash: 'h', pinSalt: 's' },
    { email: 'cover@worldclasslaminate.com.ph', name: 'Cover Person', pos: 'Manager', active: true, row: 6 },
    { email: 'other@worldclasslaminate.com.ph', name: 'Other Approver', pos: 'Director', active: true, row: 7 }];
  try { document.getElementById('login-overlay').style.display = 'none'; } catch (e) {}
  Object.assign(window.CF, { fabContingency: 10, fabBuffer: 30, mobContingency: 10, mobBuffer: 30, mobMarkup: 30, instContingency: 10, instBuffer: 30, instMarkup: 30, discountBuffer: 30 });
  trnStartScenario('detailprint');
});
await W(2000); await page.evaluate(() => { try { trnDemoEnd(); } catch (e) {} }); await W(400);
console.log('start      ', await steps());
await page.evaluate(() => { const n = document.getElementById('cl-name'); if (n) n.value = 'Practice Client'; saveDraftS1(); }); await W(2500);
console.log('1 saved    ', await steps(), await page.evaluate(() => window.qSerial));
await page.evaluate(() => { localStorage.setItem('mc_trn_requester', '1'); openPrint(); }); await W(800);
console.log('2 preview  ', await steps(), await page.evaluate(() => _printBreakdown));
await page.evaluate(() => setPrintBreakdown('itemized')); await W(500);
await page.evaluate(() => { const r = document.getElementById('sreq-note'); if (r) r.value = 'Client asked for the breakdown'; submitApprovalRequest(); }); await W(6500);
await page.evaluate(() => new Promise(res => gLoadApprovalRequests(() => { (NOTIFS || []).forEach(n => { if (n.type === 'printdetail' && n.status === 'approved' && !n._a) { n._a = 1; _applyApprovedRequest(n); } }); res(); }))); await W(800);
console.log('3 asked    ', await steps(), await page.evaluate(() => 'ok=' + qDetailPrintOk));
await page.evaluate(() => setPrintBreakdown('itemized')); await W(1500);
console.log('4 detailed ', await steps(), await page.evaluate(() => _printBreakdown + ' ' + (document.getElementById('print-body').innerHTML.indexOf('>7<') > -1 ? 'shows 7 boards' : 'no 7')));
console.log('page errors:', errs.length ? errs : 'none');
console.log('writes outside training:', realWrites.length ? realWrites : 'none');
await browser.close();
