// Runs training scenario 20 (boring added in the summary) headless. Network blocked, Sheets emulated.
// node tools/sim_trn20.mjs ; SHOT=file.png for a picture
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
  window.SERVICES = [{ name: "Cutting  MDF/PB/Plywood (4' x 8')", unit: 'lm', price: 15 }, { name: 'Edgebanding EVA', unit: 'lm', price: 20 }, { name: 'Boring 35mm (Hinges)', unit: 'hole', price: 10 }];
  window.alert = m => console.log('ALERT ' + m);
  trnStartScenario('svcparts');
});
await W(2000); await page.evaluate(() => { try { trnDemoEnd(); } catch (e) {} }); await W(400);
const click = s => page.evaluate(q => { const b = [...document.querySelectorAll(q)].pop(); if (!b) return 'MISSING ' + q; b.click(); return 'ok'; }, s);
console.log('start       ', await steps());
await page.evaluate(() => { MCL.state().panels.forEach(p => { if (+p.L > 0) { p.mat = 'Real White PB 4x8 2F (18mm, Matte)'; p.emat = 'Edgeband Real White 1mmx22mm'; p.th = 18; } }); MCL.load(); }); await W(1800);
console.log('1 loaded    ', await steps());
console.log(await click('button[onclick="prodAddSummaryRow(\'services\')"]'));
await page.evaluate(() => { const s = [...document.querySelectorAll('select[onchange^="_prodServiceRowCorrected("]')].pop(); s.value = '2'; s.dispatchEvent(new Event('change')); }); await W(1500);
console.log('2 boring    ', await steps());
console.log(await click('button[onclick^="_svcPartsOpen("]')); await W(400);
await page.evaluate(() => { const n = document.querySelector('.svcp-n'); n.value = '4'; n.dispatchEvent(new Event('input', { bubbles: true })); });
console.log('   total    ', await page.evaluate(() => document.getElementById('svcp-total').textContent));
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
console.log(await click('#ov-svc-parts .btn-primary')); await W(1500);
console.log('3 parts     ', await steps());
if (process.env.SHOT) { await page.evaluate(() => document.querySelector('button[onclick^="_svcPartsOpen("]').scrollIntoView({ block: 'center' })); await W(300); await page.screenshot({ path: process.env.SHOT.replace('.png', '2.png') }); }
await page.evaluate(() => prodReflectToQuotation()); await W(1200);
await page.evaluate(() => { const o = document.getElementById('ov-reflect-target'); if (o && o.classList.contains('show')) { const b = document.getElementById('reflect-to-current-btn'); b.click(); } }); await W(2500);
console.log('4 reflected ', await steps(), await page.evaluate(() => JSON.stringify(qAreas.map(a => (a.svcItems || []).map(s => SERVICES[s.svcIdx].name + ' x' + s.qty)))));
console.log('job order   ', await page.evaluate(() => { const j = _joBuild(qDrawingAnalysis.result, { joNumber: 'JO-1' }); return j.parts.map(p => p.name + ': ' + p.route.join('>')).join(' | ') + ' · holes ' + j.holes.map(h => h.component + ' ' + h.qty).join(); }));
const again = async which => { await page.evaluate(() => { _showPage('production'); prodReflectToQuotation(); }); await W(900);
  await page.evaluate(() => document.getElementById('reflect-to-current-btn').click()); await W(900);
  await page.evaluate(w => document.getElementById('ov-reflect-ra-' + w).click(), which); await W(2200);
  console.log('again/' + which, await page.evaluate(() => JSON.stringify(qAreas.map(a => (a.svcItems || []).filter(s => /Boring/.test(SERVICES[s.svcIdx].name)).map(s => s.qty))) + ' · Job Order holes ' + _joBuild(qDrawingAnalysis.result, { joNumber: 'J' }).holes.reduce((n, h) => n + h.qty, 0))); };
await again('rep'); await again('rep'); await again('add');
console.log('page errors:', errs.length ? errs : 'none');
console.log('writes outside training:', realWrites.length ? realWrites : 'none');
await browser.close();
