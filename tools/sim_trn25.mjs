// Runs training scenario 25 (update the cutting layout of a locked quotation) headless, then the refusals.
// node tools/sim_trn25.mjs ; SHOT=file.png for a picture
import { readFileSync } from 'fs';
const src = readFileSync('tools/sim_trn24.mjs', 'utf8').replace(/\r\n/g, '\n');
const head = src.slice(0, src.indexOf("await W(2000); await page.evaluate(() => { try { trnDemoEnd")).replace("trnStartScenario('grooving')", "trnStartScenario('jolayout')");
const body = `
await W(2000); await page.evaluate(() => { try { trnDemoEnd(); } catch (e) {} }); await W(400);
const st = () => page.evaluate(() => JSON.stringify({ locked: qLocked, total: _pCalc && +_pCalc.grand.toFixed(2), jos: _trnJoLoad().map(x => x.jo_number + ':' + x.status + ':' + x.board_count) }));
const msg = () => page.evaluate(() => { const o = document.getElementById('ov-confirm'); return o.classList.contains('show') ? document.getElementById('ov-confirm-msg').textContent : null; });
const ok = () => page.evaluate(() => _confirmOk());
const grainGate = async () => { const m = await page.evaluate(() => { const o = document.getElementById('ov-mcl-grain'); if (o && o.classList.contains('show')) { MCL.loadNow && MCL.loadNow(); return 'grain question'; } return ''; }); if (m) console.log(m); await W(1200); };
console.log('start      ', await steps());
await page.evaluate(() => { const s = MCL.state(); s.panels.forEach(p => { if (+p.L > 0) { p.mat = 'Real White PB 4x8 2F (18mm, Matte)'; p.emat = 'Edgeband Real White 1mmx22mm'; p.th = 18; p.grain = 'L'; } }); MCL.load(); }); await W(1800); await grainGate();
console.log('1 loaded   ', await steps());
await page.evaluate(() => { prodState.summary.services.concat(prodState.summary.materials, prodState.summary.hardware).forEach(r => { if (r.needsReview) r.include = false; }); prodState.result.components.forEach(c => c.needsReview = false); prodReflectToQuotation(); }); await W(1500);
await page.evaluate(() => { navigate('quotation'); try { qGoStep(1); } catch (e) {} document.getElementById('cl-name').value = 'Training Client'; qGoStep(2); recalc(); document.getElementById('lock-btn').click(); }); await W(600);
if (await msg()) await ok(); await W(3500);
console.log('2 locked   ', await steps(), await st());
await page.evaluate(() => { navigate('production'); setProdTab('cutlist'); const s = MCL.state(); const i = s.panels.findIndex(p => +p.L > 0 && +p.L <= 1200 && +p.L !== +p.W); s.panels[i].grain = 'W'; MCL.load(); }); await W(1800); await grainGate();
console.log('3 grain W  ', await steps());
await page.evaluate(() => { navigate('quotation'); document.getElementById('q-jo-top').click(); }); await W(1500);
await page.evaluate(() => document.getElementById('jo-upd-layout').click()); await W(1200);
console.log('ASK        ', await msg());
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
await ok(); await W(2500); console.log('4 updated  ', await steps(), await st());
if (await msg()) await ok();
await page.evaluate(() => document.getElementById('jo-upd-layout').click()); await W(1000); console.log('AGAIN      ', (await msg() || '').slice(0, 70)); await ok();
await page.evaluate(() => { prodState.result.components[0].qty = (+prodState.result.components[0].qty || 1) + 1; _joUpdateLayout(); }); await W(1000); console.log('OTHER LIST ', (await msg() || '').replace(/\\n+/g, ' / ').slice(0, 260)); await ok();
await page.evaluate(() => { const a = _trnJoLoad(); a.find(_joIsLive).status = 'released'; _trnJoSave(a); _joUpdateLayout(); }); await W(1000); console.log('RELEASED   ', (await msg() || '').slice(0, 90)); await ok();
console.log('final      ', await st());
console.log('page errors:', errs.length ? errs : 'none'); console.log('writes outside training:', realWrites.length ? realWrites : 'none');
await browser.close();
`;
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const { createRequire } = await import('module'); const { pathToFileURL } = await import('url'); const path = (await import('path')).default;
const clean = (head + body).replace(/^import .*$/gm, '').replace(/import\.meta\.url/g, '__u');
await new AsyncFunction('createRequire', 'pathToFileURL', 'path', 'process', 'console', '__u', clean)(createRequire, pathToFileURL, path, process, console, import.meta.url);
