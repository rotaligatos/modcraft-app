// Runs training scenario 15 (delegate + re-assign) headless. Network blocked, Sheets emulated.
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
  window.sheetUsers = [{ email: 'trainee@worldclasslaminate.com.ph', name: 'Trainee', pos: 'Admin', active: true, row: 5 },
    { email: 'cover@worldclasslaminate.com.ph', name: 'Cover Person', pos: 'Manager', active: true, row: 6 },
    { email: 'other@worldclasslaminate.com.ph', name: 'Other Approver', pos: 'Director', active: true, row: 7 }];
  try { document.getElementById('login-overlay').style.display = 'none'; } catch (e) {}
  trnStartScenario('away');
});
await W(2000); await page.evaluate(() => { try { trnDemoEnd(); } catch (e) {} }); await W(400);
console.log('start      ', await steps());
await page.evaluate(() => openMyDelegationModal()); await W(800);
console.log('1 opened   ', await steps());
await page.evaluate(() => {
  document.getElementById('md-to').value = 'cover@worldclasslaminate.com.ph'; document.getElementById('md-on').checked = true;
  document.getElementById('md-from').value = '2026-12-01'; document.getElementById('md-until').value = '2026-12-07';
  saveMyDelegation();
}); await W(800);
const deleg = await page.evaluate(() => JSON.stringify(window._trnDelegation));
console.log('2 saved    ', await steps(), deleg);
const req = await page.evaluate(() => (window.NOTIFS || []).filter(n => n.reqId === 'trn-away-1').map(n => n.status + ' → ' + n.approverEmail).join('; '));
console.log('seeded     ', req);
await page.evaluate(() => navigate('approvals')); await W(800);
const btn = await page.evaluate(() => { const b = document.querySelector('#page-approvals button[onclick^="openReassignRequest("]'); if (!b) return false; b.click(); return true; });
await W(500);
await page.evaluate(() => { document.getElementById('ra-to').value = 'other@worldclasslaminate.com.ph'; document.getElementById('ra-reason').value = 'Approver on leave'; confirmReassignRequest(); });
await W(1500);
const after = await page.evaluate(() => (window.NOTIFS || []).filter(n => n.reqId === 'trn-away-1').map(n => n.status + ' → ' + n.approverEmail).join('; '));
console.log('3 re-assign', await steps(), 'button:', btn, after);
console.log('page errors:', errs.length ? errs : 'none');
console.log('writes outside training:', realWrites.length ? realWrites : 'none');
await browser.close();
