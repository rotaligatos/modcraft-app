// Assembled boards with HPL, and HPL lipping (2026-12-22): every flow, from the cutting list to the quotation lines
// and the Job Order. Figures are compared with ones worked out by hand. Network blocked. node tools/sim_asm_hpl.mjs
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path';
const require = createRequire(import.meta.url); const { chromium } = require('playwright');
const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
const errs = []; page.on('pageerror', e => errs.push(e.message));
await page.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());
await page.goto(pathToFileURL(path.resolve('index.html')).href, { waitUntil: 'load' }); await page.waitForTimeout(800);
const out = await page.evaluate(() => {
  const RAW = 'Raw Boards 4x8 18mm MDF', RAWP = 'Raw Boards 4x8 18mm PB', PLY = 'Marine Plywood 4x8 18mm', MEL = 'Real White PB 4x8 1F (18mm, Matte)', H1 = 'Pure White HPL 4x8 0.7mm', H2 = 'Walnut HPL 4x8 0.7mm', T = 'Edgeband Real White 1mmx45mm';
  dbMaterials = [RAW, RAWP, PLY, MEL, H1, H2].map((n, i) => ({ name: n, unit: 'pc', price: 1000 + i })).concat([{ name: T, unit: 'lm', price: 35 }]); dbHardware = [];
  SERVICES = [["Cutting  MDF/PB/Plywood (4' x 8')", 15], ['Cutting (acrylic,HPL,6x8)', 20], ['Edgebanding EVA', 20], ['Edgebanding (thk.38mm to 50mm) EVA', 50], ['Board Assembly', 150], ['Lipping', 50],
    ['HPL Lamination (MDF/PB, 1 Face)', 525], ['HPL Lamination (MDF/PB, 2 Face)', 702], ['HPL Lamination (Plywood, 1 Face)', 895], ['HPL Lamination (Plywood, 2 Face)', 1790], ['Trimming', 12]].map(x => ({ name: x[0], unit: /Lamin/.test(x[0]) ? 'piece' : 'lm', price: x[1] }));
  prodSettings.cutAllowance = 10; prodSettings.ebtWastage = 5; prodSettings.asmAllowance = 10;
  const r3 = x => Math.round(x * 1000) / 1000;
  function run(o) {
    const asm = o.asm || [], hpl = (o.hpl || []).map(h => Object.assign({ faces: '1F' }, h, { sub: typeof h.sub === 'number' ? _asmBuildLabel(asm[h.sub]) : h.sub }));
    const names = _hplBuildNames(hpl);
    const panels = o.rows.map(p => Object.assign({ group: 'K', part: 'Top', ebt: '', emat: '', grain: '', svcs: [], remark: '' }, p, { mat: p.h != null ? names[p.h] : p.a != null ? _asmBuildLabel(asm[p.a]) : p.mat, th: p.th || 36 }));
    const a = _cutListToAnalysis({ grain: o.grain || 'L', hardware: [], hpl, asm, panels });
    prodLoadStructuredList(a, 'T', 'test'); const res = prodState.result; const sum = prodBuildSummary(res) || prodState.summary;
    const jo = _joBuild(res, { joNumber: 'JO-T00000001-1' });
    return { names, flags: res.components.filter(c => c.needsReview).map(c => c.reviewNote), sizes: res.components.map(c => [c.thickness, c.length, c.width]),
      bom: res._bom.map(b => b.boardsNeeded), net: r3(res._services.cuttingLMNet), hplCut: res._services.hplCutLM, eb: res._services.edgebandingLM,
      mats: sum.materials.map(m => m.name + ' x' + m.qty + (m.needsReview ? ' !' : '') + (m.clientSupplied ? ' client' : '')), svcs: sum.services.map(s => s.name + ' x' + s.qty + (s.needsReview ? ' !' : '')),
      routes: jo.parts.map(p => p.route.filter(x => !/ASM|QC|PACK/.test(x)).join('>')), issue: (jo.hplIssue || []).map(x => [x.name, x.whole, x.cut, x.total]), tape: jo.parts.map(p => p.tape), remark: jo.parts[0].remark,
      doc: _joDocHtml(jo, 'reserved').length > 500, sheets: (jo.hplSheets || []).map(s => [s.boardsNeeded, s.layout.flat().map(p => Math.round(p.h) + 'x' + Math.round(p.w)).sort().filter((x, i, v) => v.indexOf(x) === i).join(' ')]), jo };
  }
  const A = { l1: RAW, l2: RAW, mode: 'comp' }, W = { l1: RAW, l2: RAW, mode: 'whole' };
  const res = {
    comp1F: run({ asm: [A], hpl: [{ sub: 0, fin: H1 }], rows: [{ h: 0, L: 490, W: 390, qty: 2, ebt: '4S', emat: T }] }),
    comp2Flip: run({ asm: [A], hpl: [{ sub: 0, fin: H1, faces: '2F' }], rows: [{ h: 0, L: 490, W: 390, qty: 2, ebt: '4S', edgeWith: 'lip' }] }),
    whole: run({ asm: [W], hpl: [{ sub: 0, fin: H1, faces: '2F' }], rows: [{ h: 0, L: 1200, W: 600, qty: 4, ebt: '1L', emat: T }] }),
    wholeUncut: run({ asm: [A], hpl: [{ sub: 0, fin: H1, L: 2440, W: 1220, qty: 3, cut: false }], rows: [] }),
    mixed: run({ asm: [{ l1: RAW, l2: PLY, mode: 'comp' }], hpl: [{ sub: 0, fin: H1, fin2: H2, faces: '2F' }], rows: [{ h: 0, L: 1000, W: 500, qty: 1 }] }),
    melamine: run({ asm: [{ l1: MEL, l2: MEL, mode: 'comp' }], rows: [{ a: 0, L: 490, W: 390, qty: 2, ebt: '4S', emat: T }] }),
    melWhole: run({ asm: [{ l1: MEL, l2: MEL, mode: 'whole' }], rows: [{ a: 0, L: 1200, W: 600, qty: 4, ebt: '4S', emat: T }] }),
    plainLip: run({ rows: [{ mat: MEL, th: 18, L: 800, W: 400, qty: 3, ebt: '1L', edgeWith: 'lip', lipMat: H2 }] }),
    lipNone: run({ rows: [{ mat: MEL, th: 18, L: 800, W: 400, qty: 1, ebt: '1L', edgeWith: 'lip' }] }),
    lipTwice: run({ rows: [{ mat: MEL, th: 18, L: 800, W: 400, qty: 1, ebt: '1L', edgeWith: 'lip', lipMat: H2, svcs: ['Lipping × 2 lm'] }] }),
    client: run({ asm: [A], hpl: [{ sub: 0, fin: H1, csHpl: true }], rows: [{ h: 0, L: 490, W: 390, qty: 2 }] }),
    rawOnly: run({ asm: [A], rows: [{ a: 0, L: 490, W: 390, qty: 2 }] }),
    plainHpl: run({ hpl: [{ sub: RAW, fin: H1, faces: '2F' }], rows: [{ h: 0, th: 18, L: 600, W: 400, qty: 4, ebt: '4S', emat: T }] }),
    // 4 pieces of 1215 x 605: at finished size all 4 share one board; at 1225 x 615 only one fits, so 4 boards a layer and 4 sheets.
    allow: run({ asm: [A], hpl: [{ sub: 0, fin: H1 }], rows: [{ h: 0, L: 1215, W: 605, qty: 4 }] })
  };
  return res;
});
const eq = (n, a, b) => { const ok = JSON.stringify(a) === JSON.stringify(b); if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + n + (ok ? '' : '\n     got  ' + JSON.stringify(a) + '\n     want ' + JSON.stringify(b))); }; let bad = 0;
if (process.env.DUMP) console.log(JSON.stringify(out, null, 1));
const R = out, pick = (o, re) => o.filter(x => re.test(x));
eq('names', R.comp1F.names, ['Pure White HPL 4x8 36mm MDF 1F Assembly (18mm, 18mm)']);
eq('components 1F: layers cut with the allowance', R.comp1F.sizes, [[18, 500, 400], [18, 500, 400]]);
// 2 layers x 2 pcs x 1.8 = 7.2; trim 2 x 1.76 = 3.52; HPL 2 x 1.8 = 3.6
eq('components 1F: cutting = layers + final cut + HPL', [R.comp1F.net, R.comp1F.hplCut], [14.32, 3.96]);
eq('components 1F: services', R.comp1F.svcs, ['Cutting (acrylic,HPL,6x8) x3.96', "Cutting  MDF/PB/Plywood (4' x 8') x11.79", 'Edgebanding EVA x3.7', 'Board Assembly x3.52', 'HPL Lamination (MDF/PB, 1 Face) x1']);
eq('components 1F: materials', R.comp1F.mats, ['Raw Boards 4x8 18mm MDF x1', 'Pure White HPL 4x8 0.7mm x1', 'Edgeband Real White 1mmx45mm x3.7']);
eq('components 1F: steps', R.comp1F.routes, ['CUT>GLU>GCR>TRM>HCUT>MHPL>HCUR>HTRM>EBB', 'CUT']);
eq('components 1F: nothing flagged', R.comp1F.flags, []);
eq('components 2F lipping: 3.52 lm, no tape or banding', [pick(R.comp2Flip.svcs, /Lipping|Edgeb|2 Face/), R.comp2Flip.eb, pick(R.comp2Flip.mats, /Edgeband/)], [['Lipping x3.52', 'HPL Lamination (MDF/PB, 2 Face) x1'], 0, []]);
eq('components 2F lipping: steps', R.comp2Flip.routes[0], 'CUT>GLU>GCR>TRM>HCUT>MHPL>HCUR>HTRM>LIP');
eq('components 2F lipping: strips 46mm wide, 10mm longer', /500x46/.test(R.comp2Flip.sheets[0][1]) && /400x46/.test(R.comp2Flip.sheets[0][1]), true);
// 4 pcs of 1200 x 600 fill 1 board each layer: 1 glued board, 2 sheets, 1 lamination; cutting 4 x 3.6 = 14.4
eq('whole boards 2F', [R.whole.bom, R.whole.net, R.whole.hplCut, R.whole.issue, pick(R.whole.svcs, /Lamin|Assembly/)], [[1, 1], 14.4, null, [['Pure White HPL 4x8 0.7mm', 2, 0, 2]], ['Board Assembly x7.32', 'HPL Lamination (MDF/PB, 2 Face) x1']].map(x => x === null ? undefined : x));
eq('whole boards: steps', R.whole.routes, ['TRM>EBB', '']);
// Counted by what comes out of each step (Rommel, 2026-12-22).
const counts = (jo) => { const o = {}; jo.parts.concat(jo.asmBoards || []).forEach(p => p.route.forEach(r => { o[r] = (o[r] || 0) + p.barcodes.length; })); return ['CUT', 'GLU', 'GCR', 'AHPL', 'TRM', 'MHPL', 'PACK'].map(k => o[k] || 0); };
eq('counts, components: 4 cut, 2 from gluing on', counts(R.comp1F.jo), [4, 2, 2, 0, 2, 2, 2]);
eq('counts, whole boards: 1 assembled board, then 4 parts', counts(R.whole.jo), [0, 1, 1, 1, 4, 0, 4]);
eq('assembled board says what to do', R.whole.jo.asmBoards[0].remark, 'glue 2 whole boards, cure, laminate whole with Pure White HPL 4x8 0.7mm on 2 faces, cure; then cut into 4 × Top (P1)');
eq('whole boards handed over uncut', [R.wholeUncut.bom, R.wholeUncut.net, R.wholeUncut.issue, R.wholeUncut.routes, pick(R.wholeUncut.svcs, /Lamin|Assembly|Cutting/)], [[3, 3], 0, [['Pure White HPL 4x8 0.7mm', 3, 0, 3]], ['HTRM', ''], ['Board Assembly x21.96', 'HPL Lamination (MDF/PB, 1 Face) x3']]);
eq('MDF + plywood, two colours', [pick(R.mixed.svcs, /Lamin/), R.mixed.issue], [['HPL Lamination (MDF/PB, 1 Face) x1', 'HPL Lamination (Plywood, 1 Face) x1'], [['Pure White HPL 4x8 0.7mm', 0, 1, 1], ['Walnut HPL 4x8 0.7mm', 0, 1, 1]]]);
eq('melamine components: no HPL steps', [R.melamine.routes[0], R.melamine.issue, pick(R.melamine.svcs, /HPL/)], ['CUT>GLU>GCR>TRM>EBB', [], []]);
eq('melamine whole boards', [R.melWhole.routes[0], R.melWhole.issue], ['TRM>EBB', []]);
eq('lipping on an ordinary row', [pick(R.plainLip.svcs, /Lipping|Edgeb/), R.plainLip.issue, R.plainLip.routes, R.plainLip.tape, R.plainLip.sheets], [['Lipping x2.4'], [['Walnut HPL 4x8 0.7mm', 0, 1, 1]], ['CUT>LIP'], ['HPL lipping: Walnut HPL 4x8 0.7mm'], [[1, '810x28']]]);
eq('lipping with no HPL chosen is flagged', R.lipNone.flags.length, 1);
eq('lipping chosen twice is flagged', /priced twice/.test(R.lipTwice.flags[0] || ''), true);
eq('client brings the HPL', pick(R.client.mats, /HPL/), ['Pure White HPL 4x8 0.7mm x1 client']);
eq('raw assembly unchanged', [R.rawOnly.routes[0], R.rawOnly.issue, R.rawOnly.net], ['CUT>GLU>GCR>TRM', [], 10.72]);
eq('ordinary HPL build unchanged', [R.plainHpl.issue, pick(R.plainHpl.svcs, /Lamin/), pick(R.plainHpl.mats, /HPL/)], [[], ['HPL Lamination (MDF/PB, 2 Face) x1'], ['Pure White HPL 4x8 0.7mm x2']]);
eq('the allowance is in the boards AND the sheets, layout = quotation', [R.allow.bom, R.allow.mats, R.allow.issue, pick(R.allow.svcs, /Lamin/)], [[8], ['Raw Boards 4x8 18mm MDF x8', 'Pure White HPL 4x8 0.7mm x4'], [['Pure White HPL 4x8 0.7mm', 0, 4, 4]], ['HPL Lamination (MDF/PB, 1 Face) x4']]);
console.log('page errors:', errs.length ? errs : 'none'); console.log(bad || errs.length ? 'RESULT: FAIL ' + bad : 'RESULT: PASS');
await browser.close(); process.exit(bad || errs.length ? 1 : 0);
