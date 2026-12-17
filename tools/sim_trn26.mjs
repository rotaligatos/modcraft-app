// Runs training scenario 26 (tapering) headless. Network blocked, Sheets emulated.
// node tools/sim_trn26.mjs ; SHOT=file.png for a picture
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
  window.SERVICES = [{ name: "Cutting  MDF/PB/Plywood (4' x 8')", unit: 'lm', price: 15 }, { name: 'Edgebanding EVA', unit: 'lm', price: 20 }, { name: 'Handgrab tapering', unit: '/lm', price: 30 }, { name: 'Manual Edgebanding EVA', unit: 'lm', price: 40 }];
  window.alert = m => console.log('ALERT ' + m);
  trnStartScenario('tapering');
});
await W(2000); await page.evaluate(() => { try { trnDemoEnd(); } catch (e) {} }); await W(400);
const click = s => page.evaluate(q => { const b = [...document.querySelectorAll(q)].pop(); if (!b) return 'MISSING ' + q; b.click(); return 'ok'; }, s);
console.log('start       ', await steps());
const row = () => page.evaluate(() => document.querySelector('#prod-wrap tr[data-i="0"]').querySelector('[id^="mcl-meb-"]').textContent);
const G = 'Handgrab tapering';
const add = (i, v) => page.evaluate(([i, v]) => { const s = document.querySelector('#prod-wrap tr[data-i="' + i + '"] select[onchange^="MCL.addSvc("]'); s.value = v; s.dispatchEvent(new Event('change')); }, [i, v]);
const pick = (i, v) => page.evaluate(([i, v]) => { const s = document.querySelector('#prod-wrap tr[data-i="' + i + '"] select[onchange^="MCL.setGrv("]'); s.value = v; s.dispatchEvent(new Event('change')); }, [i, v]);
await add(0, G); await W(1500); console.log('1 added     ', await steps(), await row());
await pick(0, '1S'); await page.evaluate(() => { MCL.set(0, 'qty', '10'); MCL.setGrvOther(0, 0, 'ang', '30'); }); await W(1500); console.log('2 1S x10 30 ', await steps(), await row(), await page.evaluate(() => MCL.state().panels[0].svcs[0]));
console.log('not banded side', await click('#prod-wrap tr[data-i="0"] a[onclick^="MCL.addReband("]')); await page.evaluate(() => { MCL.set(0, 'ebt', '4S'); MCL.setGroupBy(MCL.state().groupBy); });
console.log('reband      ', await click('#prod-wrap tr[data-i="0"] a[onclick^="MCL.addReband("]'), await page.evaluate(() => JSON.stringify(MCL.state().panels[0].svcs)));
await page.evaluate(() => MCL.set(1, 'remark', 'handgrab tapering 1L 30 deg')); await add(1, G);
console.log('from remark ', await page.evaluate(() => MCL.state().panels[1].svcs[0] + ' | ' + document.querySelector('#mcl-meb-1-0').textContent));
await add(2, G); await page.evaluate(() => { MCL.state().panels[3].qty = 4; MCL.state().panels[3].svcs = ['Handgrab tapering × 0.2 lm']; MCL.setGroupBy(MCL.state().groupBy); document.querySelector('#prod-wrap tr[data-i="1"]').scrollIntoView({ block: 'center' }); }); await W(400);
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
await page.evaluate(() => { MCL.state().panels.forEach(p => { if (+p.L > 0) { p.mat = 'Real White PB 4x8 2F (18mm, Matte)'; p.emat = 'Edgeband Real White 1mmx22mm'; p.th = 18; } }); MCL.load(); }); await W(2000);
console.log('3 loaded    ', await steps(), await page.evaluate(() => JSON.stringify(prodState.summary.services.map(s => s.name + ' x' + s.qty))));
if (process.env.SHOT) { await page.evaluate(() => document.querySelector('[id^="svc-miss-"]').scrollIntoView({ block: 'center' })); await W(300); await page.screenshot({ path: process.env.SHOT.replace('.png', '2.png') }); }
await page.evaluate(() => { const s = document.querySelector('select[id^="svc-miss-"]'); s.value = '1S'; s.parentNode.querySelector('button').click(); }); await W(500);
console.log('after Set   ', await page.evaluate(() => JSON.stringify(prodState.summary.services.map(s => s.name + ' x' + s.qty)) + ' still flagged: ' + prodState.result.components.filter(c => c.needsReview).map(c => c.name + ': ' + c.reviewNote)));
console.log('job order   ', await page.evaluate(() => { const jo = _joBuild(prodState.result, {}); return JSON.stringify((jo.parts || jo.data.parts).map(p => p.name + ' | ' + _joWorkSvcs(p).map(x => _joSvcLabel(x)).join('; ') + ' | ' + (p.route || []).join('>'))); }));
console.log('page errors:', errs.length ? errs : 'none'); console.log('writes outside training:', realWrites.length ? realWrites : 'none');
await browser.close();
