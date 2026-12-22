// Runs training scenario 31 (HPL and lipping on a glued board) headless. Network blocked, Sheets emulated.
// node tools/sim_trn31.mjs ; SHOT=file.png for a picture
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path';
const require = createRequire(import.meta.url); const { chromium } = require('playwright');
const FILE = pathToFileURL(path.resolve('index.html')).href;
const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [], realWrites = [];
page.on('pageerror', e => errs.push(e.message + ' @ ' + String(e.stack||'').split(String.fromCharCode(10)).slice(1,4).join(' | ')));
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
  try { document.getElementById('login-overlay').style.display = 'none'; } catch (e) {}
  window.dbMaterials = [{ name: 'Real White PB 4x8 1F (18mm, Matte)', unit: 'pc', price: 1200 }, { name: 'Real White PB 4x8 1F (25mm, Matte)', unit: 'pc', price: 1700 }, { name: 'Pure White HPL 4x8 0.7mm', unit: 'pc', price: 900 }, { name: 'Edgeband Real White 1mmx45mm', unit: 'lm', price: 35 }];
  window.SERVICES = [{ name: "Cutting  MDF/PB/Plywood (4' x 8')", unit: 'lm', price: 15 }, { name: 'Edgebanding EVA', unit: 'lm', price: 20 },
    { name: 'Edgebanding (thk.38mm to 50mm) EVA', unit: 'lm', price: 50 }, { name: 'Board Assembly', unit: 'lm', price: 150 }, { name: 'Cutting (acrylic,HPL,6x8)', unit: 'lm', price: 20 }, { name: 'Lipping', unit: 'lm', price: 50 }, { name: 'HPL Lamination (MDF/PB, 1 Face)', unit: 'piece', price: 525 }];
  window.alert = m => console.log('ALERT ' + m);
  trnStartScenario('asmhpl');
});
await W(2000); await page.evaluate(() => { try { trnDemoEnd(); } catch (e) {} }); await W(400);
console.log('start       ', await steps());
await page.evaluate(() => { document.querySelector('button[onclick="MCL.addAsm()"]').click(); }); await W(600);
await page.evaluate(() => { const a = document.querySelector('input[list="mcl-asm1-0"]'); a.value = 'Real White PB 4x8 1F (18mm, Matte)'; a.dispatchEvent(new Event('change'));
  const b = document.querySelector('input[list="mcl-asm2-0"]'); b.value = 'Real White PB 4x8 1F (25mm, Matte)'; b.dispatchEvent(new Event('change')); }); await W(1500);
console.log('1 build     ', await steps(), await page.evaluate(() => _asmBuildLabel(MCL.state().asm[0])));
await page.evaluate(() => { document.querySelector('button[onclick="MCL.addHpl()"]').click(); }); await W(400);
console.log('substrate list', await page.evaluate(() => { const i=document.querySelector('input[list="mcl-hsub-0"]'); return document.getElementById('mcl-hsub-0').querySelector('option').value; }));
await page.evaluate(() => { const a = document.querySelector('input[list="mcl-hsub-0"]'); a.value = _asmBuildLabel(MCL.state().asm[0]); a.dispatchEvent(new Event('change'));
  const b = document.querySelector('input[list="mcl-hfin-0"]'); b.value = 'Pure White HPL 4x8 0.7mm'; b.dispatchEvent(new Event('change')); MCL.setHpl(0,'faces','1F'); }); await W(1200);
console.log('2 hpl       ', await steps(), await page.evaluate(() => _hplBuildNames(MCL.state().hpl)[0]));
await page.evaluate(() => { const lab = _hplBuildNames(MCL.state().hpl)[0]; const m = document.querySelector('#prod-wrap tr[data-i="0"] input[list="mcl-mat-dl-0"]'); m.value = lab; m.dispatchEvent(new Event('input'));
  MCL.set(0, 'L', '490'); MCL.set(0, 'W', '390'); MCL.set(0, 'qty', '2'); MCL.set(0, 'ebt', '4S'); MCL.setEdgeWith(0, 'lip'); }); await W(1500);
console.log('3 row       ', await steps(), await page.evaluate(() => 'th=' + MCL.state().panels[0].th));
// Changing a layer renames the assembly, the HPL build and the row together.
console.log('rename      ', await page.evaluate(() => { const k=JSON.stringify(MCL.state().asm[0]); MCL.setAsm(0,'mode','whole'); const a=[MCL.state().hpl[0].sub===_asmBuildLabel(MCL.state().asm[0]), MCL.state().panels[0].mat===_hplBuildNames(MCL.state().hpl)[0]].join(); MCL.setAsm(0,'mode','comp'); return a+' '+(MCL.state().panels[0].mat===_hplBuildNames(MCL.state().hpl)[0]); }));
if (process.env.SHOT) { await page.evaluate(() => { const c=[...document.querySelectorAll('#prod-wrap .card')].find(x=>/HPL builds/.test(x.textContent)); c.scrollIntoView(); }); await W(300); await page.screenshot({ path: process.env.SHOT }); }
await page.evaluate(() => { MCL.state().panels.forEach((p, i) => { if (i > 0 && +p.L > 0) { p.mat = 'Real White PB 4x8 1F (18mm, Matte)'; p.th = 18; p.emat = 'Edgeband Real White 1mmx45mm'; } }); MCL.load(); }); await W(2000); await page.evaluate(() => { if(!prodState.result && typeof MCL.loadNow==='function'){ try{ closeModal('ov-mcl-grain'); }catch(e){} MCL.loadNow(); } }); await W(1500);
console.log('4 loaded    ', await steps(), await page.evaluate(() => JSON.stringify((prodState.result._services.extraServicesByName||[]).concat([{service:"cutNet",qty:prodState.result._services.cuttingLMNet}]))));
console.log('job order   ', await page.evaluate(() => { const jo = _joBuild(prodState.result, {}); return JSON.stringify(jo.parts.filter(p => p.asm).map(p => p.name + ' | ' + p.L + 'x' + p.W + ' cut ' + p.cutL + 'x' + p.cutW + ' | ' + p.route.join('>'))); }));
console.log('page errors:', errs.length ? errs : 'none'); console.log('writes outside training:', realWrites.length ? realWrites : 'none');
await browser.close();
