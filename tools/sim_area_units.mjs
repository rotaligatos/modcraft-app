// "Same design, several units" (2026-12-15): one kitchen x 30 must equal typing every quantity x 30.
// node tools/sim_area_units.mjs [screenshot folder]
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path';
const require = createRequire(import.meta.url); const { chromium } = require('playwright');
const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errs = []; page.on('pageerror', e => errs.push(e.message + ' ' + String(e.stack || '').split('\n')[1]));
await page.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());
await page.goto(pathToFileURL(path.resolve('index.html')).href, { waitUntil: 'load' }); await page.waitForTimeout(1500);
const res = await page.evaluate(async () => {
  const out = [], ok = (k, v, d) => out.push((v ? 'PASS ' : 'FAIL ') + k + (v ? '' : '  ' + JSON.stringify(d))), J = x => JSON.parse(JSON.stringify(x));
  const wait = ms => new Promise(z => setTimeout(z, ms));
  gToken = 't'; gUser = { email: 't@x', name: 'T' }; currentRole = 'Admin'; currentUserAcc = { Quotations: 1, Projects: 1 };
  gSaveQuotation = () => {}; document.getElementById('login-overlay').style.display = 'none';
  Object.assign(CF, { fabContingency: 10, fabBuffer: 30, mobContingency: 10, mobBuffer: 30, mobMarkup: 30, instContingency: 10, instBuffer: 30, instMarkup: 30, discountBuffer: 30 });
  const U = 30; CARCASS_NAMES.forEach(n => { CARCASS_COMPONENTS[n] = 9; });
  const bom = (type, qty, extra) => Object.assign({ type, qty, materials: [{ name: 'White PB 18mm', unit: 'pc', qty: 0.37, price: 1500 }, { name: 'EB White 22x1mm', unit: 'lm', qty: 3.3, price: 12 }],
    hardware: [{ name: 'Hinge', unit: 'pc', qty: 4, price: 60 }], services: [{ name: 'Panel cutting', unit: 'lm', qty: 2.5, price: 35 }],
    outsourceMaterials: [{ name: 'Marine Plywood 18mm (raw)', unit: 'pc', qty: 0.21, price: 2100 }], outsourceHardware: [] }, extra || {});
  const unit = () => ({ name: 'Kitchen', items: [{ type: 'Kitchen Base Cabinet', qty: 10 }, { type: 'Kitchen Tall Cabinet', qty: 1 }], svcItems: [], matItems: [], hwItems: [],
    bomItems: [bom('Kitchen Base Cabinet', 10), bom('Kitchen Hanging Cabinet', 4, { size: { w: 1200 } }), bom('Sink Cabinet', 1)], outsourceMaterials: [{ name: 'Stone top', unit: 'pc', qty: 1, price: 900 }], outsourceHardware: [] });
  const lobby = () => ({ name: 'Lobby', items: [{ type: 'Overhead Cabinet', qty: 3 }], svcItems: [], matItems: [], hwItems: [], bomItems: [bom('Overhead Cabinet', 3)], outsourceMaterials: [], outsourceHardware: [] });
  const byHand = a => { a = J(a); a.items.forEach(i => i.qty *= U); a.bomItems.forEach(b => b.qty *= U); a.outsourceMaterials.forEach(r => r.qty *= U); return a; };
  const ticked = a => { a = J(a); a.unitsOn = true; a.units = U; return a; };
  const setup = (areas, mode, svc, qm) => { initQuotation(); qQtyMk = qm; qFabMode = mode; document.getElementById('cl-service').value = svc; qAreas = J(areas); renderItems(); recalc(); };
  const pick = () => { const c = J(_pCalc); ['at', 'log'].forEach(k => delete c[k]); return c; };
  const nums = (a, b, p) => { const bad = []; const go = (x, y, k) => { if (typeof x === 'number' && typeof y === 'number') { if (Math.abs(x - y) > 0.01) bad.push([k, x, y]); } else if (x && typeof x === 'object') Object.keys(x).forEach(q => { if (!/^(loc|name|generatedAt)$/.test(q)) go(x[q], (y || {})[q], k + '.' + q); }); else if (x !== y) bad.push([k, x, y]); }; go(a, b, p || ''); return bad; };
  const strip = h => h.replace(/<[^>]+>/g, '|');
  for (const mode of ['carcass', 'bom']) for (const svc of ['Fabrication only', 'Fabrication with Installation']) for (const qm of [true, false]) {
    const tag = mode + ' / ' + (svc === 'Fabrication only' ? 'fab' : 'fab+inst') + ' / ' + (qm ? 'new' : 'old') + ' pricing';
    setup([byHand(unit()), lobby()], mode, svc, qm); const A = pick(), Ab = _collectBomData(), As = projectSizeValue(), Au = getTotU(), Am = _fabServiceMarginTotal() + _fabMaterialMarginTotal() + _fabCarcassMargin().margin, Ac = _buildCostReportSnapshot();
    setup([ticked(unit()), lobby()], mode, svc, qm); const B = pick(), Bb = _collectBomData(), Bs = projectSizeValue(), Bu = getTotU(), Bm = _fabServiceMarginTotal() + _fabMaterialMarginTotal() + _fabCarcassMargin().margin, Bc = _buildCostReportSnapshot();
    const d = nums(A, B); ok(tag + ': price and every cost part equal (' + Math.round(B.grand) + ')', B.grand > 0 && !d.length, d.slice(0, 6));
    ok(tag + ': BOM report, project size, cabinet count, margin, cost report equal', !nums(Ab.consMats, Bb.consMats).length && !nums(Ab.consHws, Bb.consHws).length && As === Bs && Au === Bu && Math.abs(Am - Bm) < 0.01 && !nums(Ac, Bc).length, [As, Bs, Au, Bu, Am, Bm, nums(Ab.consMats, Bb.consMats).slice(0, 3), nums(Ac, Bc).slice(0, 4)]);
    ok(tag + ': the form and the saved quotation still hold one unit', qAreas[0].items[0].qty === 10 && qAreas[0].bomItems[0].qty === 10 && !qAreas.__unitsRaw && getFullQuotationState().areas[0].name === 'Kitchen' && getFullQuotationState().areas[0].units === 30 && captureQuotationSnapshot().areas[0].bomItems[0].qty === 10);
    _printBreakdown = 'area'; qDetailPrintOk = true; _printModeFor = _printModeKey(); const pr = strip(_buildPrintBody());
    ok(tag + ': printout says 30 units, per-unit quantity and price', /Kitchen \(30 units\)/.test(pr) && /10× Kitchen Base Cabinet/.test(pr) && /per unit/.test(pr) && pr.indexOf(fmtMoney(B.grand)) > -1, pr.slice(0, 300));
  }
  // unticking goes back to one kitchen
  setup([unit()], 'bom', 'Fabrication only', true); const one = _pCalc.grand;
  qAreas[0].unitsOn = false; onAreaUnits(0, true); _setAreaUnits(qAreas[0], 30); recalc(); const many = _pCalc.grand;
  onAreaUnits(0, false); ok('untick returns to one kitchen', Math.abs(_pCalc.grand - one) < 0.005 && many > one * 20, [one, many, _pCalc.grand]);
  // typing in the box on screen
  onAreaUnits(0, true); let inp = document.querySelector('#items-wrap .area-units-inp'); inp.value = '30'; inp.dispatchEvent(new Event('input')); await wait(250);
  ok('typing 30 in the box: total, row and subtotal follow; box keeps its place', Math.abs(_pCalc.grand - many) < 0.005 && document.body.contains(inp) && document.getElementById('bom-un-0-0').textContent.indexOf('10 per unit × 30 = 300') > -1 && /× 30 =/.test(document.getElementById('bom-sub-0').textContent), [_pCalc.grand, many, document.getElementById('bom-un-0-0').textContent]);
  ok('change log names the units', !!Object.values(_auditLines(qAreas)).find(x => /identical units/.test(x.label) && x.qty === 30));
  // reopen
  const st = J(getFullQuotationState()); st.serial = 'QT-W00009998'; initQuotation(); restoreFullQuotationState(st); await wait(600); recalc();
  ok('reopened quotation keeps units and price', qAreas[0].unitsOn && qAreas[0].units === 30 && Math.abs(_pCalc.grand - many) < 0.005, [_pCalc.grand, many]);
  // partition rows are per unit
  const part = { type: 'Toilet Partition', qty: 4, endWalls: 2, materials: [{ name: '4x8 compact', unit: 'pc', qty: 3, price: 5000 }], hardware: [], services: [], outsourceMaterials: [], outsourceHardware: [] };
  setup([{ name: 'WC', items: [], svcItems: [], matItems: [], hwItems: [], bomItems: [J(part)], outsourceMaterials: [], outsourceHardware: [] }], 'bom', 'Fabrication only', true);
  const p1 = projectSizeValue(), f1 = _pCalc.fabBaseRaw; qAreas[0].unitsOn = true; qAreas[0].units = 5; recalc();
  ok('partition: 5 rooms of 4 = 5 rows, not one row of 20', projectSizeValue() === p1 * 5 && _pCalc.fabBaseRaw >= f1 * 4.5 && _pCalc.fabBaseRaw <= f1 * 5.001, [p1, projectSizeValue(), f1, _pCalc.fabBaseRaw]);
  // Final Quotation has its own count
  setup([ticked(unit())], 'bom', 'Fabrication with Installation', true); const s1 = _pCalc.grand;
  qApproved = true; qLocked = true; goStage(2); await wait(400); recalcFQ(); const s2 = _pCalc.grand;
  ok('Final starts equal to the Initial', Math.abs(s1 - s2) < 0.01, [s1, s2]);
  const fi = document.querySelector('#fq-items-wrap .area-units-inp'); fi.value = '20'; fi.dispatchEvent(new Event('input')); await wait(300);
  ok('Final changed to 20 units: Final moves, Initial stays 30', fqAreas[0].units === 20 && qAreas[0].units === 30 && _pCalc.stage === 2 && _pCalc.grand < s2 * 0.75 && document.getElementById('fq-bom-un-0-0').textContent.indexOf('× 20 = 200') > -1, [_pCalc.grand, s2]);
  ok('Final change list names it', (_fqScopeChanges() || []).some(c => JSON.stringify(c).indexOf('Number of units') > -1), _fqScopeChanges());
  // cutting list mode ignores it
  setup([ticked(unit())], 'services', 'Fabrication only', true); ok('cutting-list mode: not used, and says so', _areaUnits(qAreas[0]) === 1 && /not used in cutting-list/.test(document.getElementById('items-wrap').innerHTML));
  setup([ticked(unit()), lobby()], 'bom', 'Fabrication with Installation', true); navigate('quotation'); try { qGoStep(2); } catch (e) {}
  return out;
});
res.forEach(l => console.log(l)); console.log('page errors:', errs.length ? errs : 'none');
if (process.argv[2]) { await page.evaluate(() => { document.querySelector('#items-wrap .area-units-tick').scrollIntoView({ block: 'center' }); }); await page.waitForTimeout(6000); await page.screenshot({ path: process.argv[2] + '/units.png' });
  await page.evaluate(() => { _printBreakdown = 'area'; openPrint(); setPrintBreakdown('area'); }); await page.waitForTimeout(500); await page.locator('#print-body').screenshot({ path: process.argv[2] + '/print.png' }).catch(e => console.log(e.message.slice(0, 200))); }
await browser.close(); process.exit(res.some(l => l.startsWith('FAIL')) || errs.length ? 1 : 0);
