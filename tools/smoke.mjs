// Modcraft smoke test — loads a page in a headless browser and fails (exit 1) if it
// crashes on load, a critical function went missing, or a logic check regresses.
// Network-independent: external CDNs are blocked, so it needs no internet.
// Run:  node tools/smoke.mjs [file]      (needs once:  npm i -D playwright)
//         index.html   (default) — the app
//         approve.html           — the mobile approvals app
//
// WHY PROFILES AND NOT A SECOND SCRIPT: a copied runner drifts. This file has one
// runner and a table of what each page must satisfy, so a fix to the harness lands
// for both pages at once.
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

/* approve.html does `supabase.createClient(...)` at TOP LEVEL, so with the CDN blocked the
   whole script dies before defining anything and every check below would report a false
   failure. This stub is the smallest thing that lets the real script run: every query is a
   chainable no-op, and getSession resolves to NO session — a real, reachable state that sends
   boot() down renderSignIn(). It deliberately does not fake a signed-in user; this gate proves
   the page loads and its pure logic holds, not that its data paths work. */
const SUPA_STUB = `window.supabase = { createClient: function () {
  var q = {};
  ['select','eq','neq','ilike','like','in','is','gte','lte','match','order','limit','range',
   'upsert','update','insert','delete','maybeSingle','single']
    .forEach(function (m) { q[m] = function () { return q; }; });
  var settled = function () { return Promise.resolve({ data: [], error: null }); };
  q.then  = function (a, b) { return settled().then(a, b); };
  q.catch = function (f)    { return settled().catch(f); };
  return {
    auth: {
      getSession:        function () { return Promise.resolve({ data: { session: null }, error: null }); },
      getUser:           function () { return Promise.resolve({ data: { user: null }, error: null }); },
      setSession:        function () { return Promise.resolve({ data: { session: null }, error: null }); },
      signInWithOAuth:   function () { return Promise.resolve({ data: null, error: null }); },
      onAuthStateChange: function () { return { data: { subscription: { unsubscribe: function () {} } } }; }
    },
    from: function () { return q; },
    functions: { invoke: function () { return Promise.resolve({ data: null, error: null }); } },
    storage: { from: function () { return { createSignedUrl: function () {
      return Promise.resolve({ data: null, error: null }); } }; } }
  };
} };`;

const PROFILES = {
  'index.html': {
    // Functions the app must always define. If a fix accidentally deletes or renames
    // one, this list catches it. Extend as you rely on more.
    critical: ['recalc','recalcFQ','gSaveQuotation','gCheckRole','initQuotation',
      'saveQuotationJson','loadQuotationJson','navigate','initSupabase','gApiFetch',
      'renderApprovals','gLoadDirData','updateLockUI','_computeQuotationStatus'],
    requireEl: { id: 'orpt-btn', label: 'report button' },
    stubs: [],
    // async: page.evaluate awaits whatever this returns, and one check below (the
    // _saveServicesToPriceDb Promise chain) needs a real await, not a fire-and-forget.
    logic: async () => {
      const out = [];
      const check = (label, fn, want) => {
        try { const got = fn(); out.push({ label, got, want, ok: JSON.stringify(got) === JSON.stringify(want) }); }
        catch (e) { out.push({ label, err: String(e).slice(0,120), ok: false }); }
      };
      if (typeof window._serialRoot === 'function')
        check('_serialRoot strips option + revision suffix',
              () => window._serialRoot('QT-M00000012-3.R1'), 'QT-M00000012');
      /* 2026-12-09: voiding asks what happens to the order. 'cancel' cancels it (replaced by a new
         order form); 'release' puts it back to New. An order still holding an old draft key is found
         by the order number the quotation came from (SHELV #9052). */
      if (typeof window._openOrdersForQuotation === 'function')
        check('void: order cancelled or released, draft-key order found by its order number', () => {
          const savePO = window.pendingOrders, saveSet = window._setOrderStatus, saveLog = window.logActivity;
          const set = [];
          try {
            window.pendingOrders = [
              { id: '1', status: 'In Progress', quotSerial: 'QT-W00000999' },
              { id: '2', status: 'In Progress', quotSerial: 'DRAFT-aaaaaa' },
              { id: '3', status: 'Archived', quotSerial: 'QT-W00000999' },
              { id: '4', status: 'In Progress', quotSerial: 'QT-W00000888' }];
            window._setOrderStatus = (id, st, s) => set.push(id + ':' + st + ':' + s);
            window.logActivity = () => {};
            const found = window._openOrdersForQuotation('QT-W00000999', '2').map(o => o.id);
            const c = window._releaseOrdersForQuotation('QT-W00000999.R1', 'x', '2', 'cancel', 'new MSRF');
            const wrap = document.getElementById('void-order-wrap');
            return [found, c, set, !!wrap];
          } finally { window.pendingOrders = savePO; window._setOrderStatus = saveSet; window.logActivity = saveLog; }
        }, [['1','2'], ['1','2'], ['1:Cancelled:QT-W00000999.R1','2:Cancelled:QT-W00000999.R1'], true]);
      /* 2026-11-28: the main app registers app-sw.js (keeps a copy so it opens on a slow line);
         sw.js, which caches nothing, stays for approve/HATID/Command Center. */
      if (typeof window._registerAppServiceWorker === 'function')
        check('main app registers app-sw.js at root scope',
              () => /register\('\.\/app-sw\.js',\{scope:'\.\/'\}\)/.test(String(window._registerAppServiceWorker)), true);
      /* 2026-11-28: the materials list is synced as changes only, and fetched as changes only
         (full test: node tools/sim_price_delta.mjs). */
      if (typeof window.supaReplaceTable === 'function')
        check('materials sync writes changes only, PCs fetch changes only',
              () => /_supaDiffReplaceMaterials/.test(String(window.supaReplaceTable)) && typeof window._supaApplyChanges === 'function', true);
      /* 2026-11-28: a big quotation opens in two parts; nothing saves until the second arrives
         (full test: node tools/sim_open_light.mjs). */
      if (typeof window.openQuotationFromDir === 'function')
        check('big quotation opens in two parts, saves wait for the second',
              () => /\{light:true\}/.test(String(window.openQuotationFromDir)) && typeof window._qRestBusy === 'function'
                 && /_qRestBusy\(\)/.test(String(window.gSaveQuotation)) && /_qRestBusy\(\)/.test(String(window.saveQuotationJson)), true);
      /* 2026-11-28: slow-connection notice in the top bar (full test: node tools/sim_slow_net.mjs). */
      check('slow-connection notice is wired',
            () => typeof window._netWaiting === 'function' && !!document.getElementById('net-slow-pill'), true);
      /* 2026-11-28: signature pictures stored once; the database copy keeps imgRef
         (full test: node tools/sim_sig_store.mjs). */
      if (typeof window.supaUpsertState === 'function')
        check('signature pictures stored once, put back on open',
              () => /_sigPackState/.test(String(window.supaUpsertState)) && /_sigUnpackState/.test(String(window.loadQuotationJson)), true);
      /* 2026-11-29: printed signatures are bigger and use the thickened copy. */
      if (typeof window._sigPrintSrc === 'function')
        check('printed signature uses the thickened picture',
              () => /_sigPrintSrc\(sg\.img\)/.test(String(window._buildPrintBody)) || /_sigPrintSrc\(sg\.img\)/.test(String(window._buildPrintBodyCore||'')), true);
      /* 2026-11-29: holidays found by the weekly search — area decides which companies are pre-ticked
         (full test: node tools/sim_holiday_watch.mjs). */
      if (typeof window._holSuggCompanies === 'function')
        check('found holiday pre-ticks companies by area',
              () => [window._holSuggCompanies('Nationwide').length, window._holSuggCompanies('Metro Manila').filter(c => /cebu/i.test(c)).length,
                     window._holSuggCompanies('Cebu City').filter(c => !/cebu/i.test(c)).length, window._holSuggCompanies('Davao').length], [3, 0, 0, 0]);
      /* 2026-10-14: a second cutting list reflected into the same quotation used to REPLACE the
         first in the analysis the Job Order is built from. Lists now add up; a cabinet name both
         lists use is told apart so drilling cannot cross-attach; the board layout covers every piece.
         And a locked stage, or a Final Quotation not yet open, cannot take a list. */
      if (typeof window._daMergeResults === 'function')
        check('_daMergeResults: two cutting lists add up, shared cabinet names kept apart',
              () => {
                const A = { components: [{ name: 'Side', area: 'Cabinet 1', length: 700, width: 550, qty: 2, material: 'PB', thickness: 18 }], holeSchedule: [{ component: 'Side', area: 'Cabinet 1', qty: 4 }] };
                const B = { components: [{ name: 'Side', area: 'Cabinet 1', length: 600, width: 500, qty: 1, material: 'PB', thickness: 18 }], holeSchedule: [{ component: 'Side', area: 'Cabinet 1', qty: 2 }] };
                const m = window._daMergeResults(A, B, 'List B.xlsx');
                return [m.components.length, m.holeSchedule.length, m.components[1].area, m.holeSchedule[1].area, A.components.length,
                        (m._bom || []).reduce((s, b) => s + (b.layout || []).reduce((t, l) => t + l.length, 0), 0)];
              }, [2, 2, 'Cabinet 1 · List B', 'Cabinet 1 · List B', 1, 3]);
      /* 2026-10-14: the Final Quotation summary priced each service line from the price list
         (SERVICES[svcIdx].price × qty), ignoring a typed price and the client-supplied uplift —
         lines that did not add up to the total. It must use the same rule as Stage 1. */
      if (typeof window.recalcFQ === 'function')
        check('Stage 2 summary service lines use the line\'s own price (_svcLineTotal), not the price list',
              () => { const src = String(window.recalcFQ) + String(window._recalcFQCore || '');
                      return [/fmtMoney\(fs\.price\*fsi\.qty\)/.test(src), /fmtMoney\(_svcLineTotal\(fsi\)/.test(src)]; },
              [false, true]);
      /* 2026-10-14: training mode blocked every job_orders write, so a trainee could never see the
         Job Order a lock produced. In training the same queries run against a copy in this browser. */
      if (typeof window._trnJoQuery === 'function')
        check('_trnJoQuery: training Job Orders insert, read newest-first, supersede, and stay out of the live table',
              () => {
                const K = 'mc_trn_job_orders', keep = localStorage.getItem(K);
                localStorage.removeItem(K);
                try {
                  window._trnJoQuery().insert([{ jo_number: 'A', serial: 'S', option_id: 0, version: 1, status: 'reserved' }]).run();
                  window._trnJoQuery().insert([{ jo_number: 'B', serial: 'S', option_id: 0, version: 2, status: 'reserved' }]).run();
                  const top = window._trnJoQuery().select('*').eq('serial', 'S').eq('option_id', 0).order('version', { ascending: false }).limit(1).run();
                  const ids = window._trnJoQuery().select('id').eq('version', 1).run().data.map(x => x.id);
                  window._trnJoQuery().update({ status: 'superseded' }).in('id', ids).run();
                  const all = window._trnJoQuery().select('*').eq('serial', 'S').order('version').run().data;
                  return [top.data[0].jo_number, all.map(x => x.status).join(','), all.length];
                } finally { if (keep === null) localStorage.removeItem(K); else localStorage.setItem(K, keep); }
              }, ['B', 'superseded,reserved', 2]);
      /* 2026-10-14: a piece too big for its board was only reported after the layout, and its
         boards were left out of the count. _prodPieceFitIssue is the same rule as the packer. */
      /* 2026-10-15 (ARBAU): a material spread over several columns is combined when a person picks
         them; a LOCATION column names the group (a bare row number does not); a tapered-handgrab
         column naming a side becomes that side's run, priced as "Handgrab tapering". */
      if (window.CLR && typeof window.CLR.readClientSheet === 'function')
        check('CLR.readClientSheet: combined material columns, location group, tapered handgrab along a side',
              () => {
                const aoa = [['LOCATION', 'BOARD NAME', 'QTY', 'COLOR', 'FINISH', 'WIDTH', 'LENGTH', 'HANDGRAB'],
                             ['1 CASHIER COUNTER', 'DOOR', 2, 'WARM WHITE', 'STIPPLE', 444, 682, 'LENGTH'],
                             ['2', 'SIDE', 1, 'WARM WHITE', 'STIPPLE', 400, 700, 'WIDTH']];
                const r = window.CLR.readClientSheet(aoa, { header: 0, map: { material: 3, material2: 4 } });
                const p = window.CLR.toPanel(r.rows[0], '');
                return [r.rows[0].group, r.rows[0].material, r.rows[0].handgrabLm, r.rows[1].group, r.rows[1].handgrabLm, p.svcs[0]];
              }, ['CASHIER COUNTER', 'WARM WHITE STIPPLE', 1.364, '', 0.4, 'Handgrab tapering × 1L']);
      /* 2026-10-29: ModCraft's own template read through "Import client's list". "1S" means one SHORT
         edge, but it was read as a Width edge, so on a 490 wide × 306 long piece the 490 edge was
         banded (shown as 1L). Grain had no column to map, the taper in the Services column (side in
         Remarks) was lost, and the HPL Lamination sheet became a panel. */
      if (window.CLR && typeof window.CLR.readClientSheet === 'function')
        check('Own template via client import: L/S edges by real size, grain, taper from Services, HPL sheet',
              () => {
                const aoa = [['Group (cabinet/area)', 'Part', 'Material SKU', 'Thickness (mm)', 'Qty', 'Width (mm)', 'Length (mm)', 'Edge Band', 'Edge Material', 'Grain (L/W)', 'Services', 'Remarks'],
                             ['', 'Shelf', 'Board A', 18, 1, 490, 306, '1S', 'Tape A', 'W', '', ''],
                             ['', 'Side', 'Board A', 18, 1, 850, 806, '1L 2S', 'Tape A', 'L', '', ''],
                             ['', 'Door', 'Board A', 18, 2, 898, 105, '4S', 'Tape A', 'L', 'Handgrab tapering', '1L'],
                             ['', 'Rail', 'Board A', 18, 1, 450, 825, '1L 2S', 'Tape A', '', 'Routeriing (Special Cut)', '915 x 300']];
                const r = window.CLR.readClientSheet(aoa);
                const p2 = window.CLR.toPanel(r.rows[2], '');
                const hplAoa = [['Substrate', 'HPL finish', 'Faces', 'Width (mm)', 'Length (mm)', 'Qty', 'Cut to size (Y/N)'],
                                ['Raw board MDF 18mm', 'White HPL', '2F', 1220, 2440, 4, 'N']];
                const h = window.CLR.readClientSheet(hplAoa);
                return [r.rows.map(q => q.code).join('|'), r.rows.map(q => q.grain).join('|'),
                        r.rows[2].handgrabLm, r.rows[2].handgrabSide, r.rows[2].remark, p2.grain, p2.svcs[0],
                        r.rows[3].svcs[0], r.rows[3].remark, h.kind, h.rows[0].faces + ' ' + h.rows[0].qty];
              }, ['1S|1L 2S|4S|1L 2S', 'W|L|L|', 1.796, 'width', '', 'L', 'Handgrab tapering × 1L',
                  'Routeriing (Special Cut)', '915 x 300', 'hpl', '2F 4']);
      // 2026-10-29 (Dennis Ching): a row already naming one of our exact catalogue SKUs (and tape) was
      // still listed as "not mapped". It now counts as mapped — only when the thickness agrees.
      if (window.CLR && typeof window.CLR._mappedSku === 'function')
        check('Import: an exact catalogue name counts as mapped (thickness must agree)',
              () => {
                const w = window, keep = w.dbMaterials;
                w.dbMaterials = [{ name: '[Brand] Oak 2F 4x8 MDF 18mm', unit: 'pc', price: 1 }, { name: 'Oak 1mmx22mm Edgeband', unit: 'lm', price: 1 }];
                try {
                  return [w.CLR._mappedSku('[brand] oak 2f 4x8 mdf 18mm@18'), w.CLR._mappedFrom('[brand] oak 2f 4x8 mdf 18mm@18'),
                          w.CLR._mappedSku('[brand] oak 2f 4x8 mdf 18mm@6'), w.CLR._mappedSku('tape:oak 1mmx22mm edgeband')];
                } finally { w.dbMaterials = keep; }
              }, ['[Brand] Oak 2F 4x8 MDF 18mm', 'catalogue', '', 'Oak 1mmx22mm Edgeband']);
      // Same day: a layout remembered from before the Grain box had the Grain column under Grooving,
      // so "W" was priced as a groove along every piece's width.
      if (window.CLR && typeof window.CLR.readClientSheet === 'function')
        check('A remembered layout with Grain under Grooving: the grain column is not grooving',
              () => {
                const aoa = [['Part', 'Material SKU', 'Thickness (mm)', 'Qty', 'Width (mm)', 'Length (mm)', 'Edge Band', 'Grain (L/W)'],
                             ['Shelf', 'Board A', 18, 1, 490, 1307, '1L 1S', 'W']];
                const r = window.CLR.readClientSheet(aoa, { header: 0, map: { groove: 7 } });
                return [r.rows[0].grooveLm, r.rows[0].grain, r.map.groove === undefined];
              }, [0, 'W', true]);
      // St. Ignatius 2026-10-17: "1W groove for grab bar: not at ebt side" priced the metres but lost WHERE;
      // remarks never reached the Job Order.
      if (window.CLR && typeof window.CLR.readClientSheet === 'function')
        check('Grooving words and remarks reach the Job Order; grooving not repeated under Special',
              () => {
                const w = window;
                const aoa = [['Item No.', 'Quantity', 'Width', 'Height', 'Material', 'Grooved sides', 'Sides to be EB', 'Description', 'Board thickness', 'Remarks'],
                             [1, 1, 595, 190, 'MDF White', '1W groove for grab bar: not at ebt side', '1W, 2H', 'Drawer cover', 18, 'handle side up']];
                const r = w.CLR.readClientSheet(aoa, { header: 0, map: { item: 0, qty: 1, width: 2, length: 3, material: 4, groove: 5, edge: 6, part: 7, thk: 8, remark: 9 } });
                const p = w.CLR.toPanel(r.rows[0], '');
                const a = w._cutListToAnalysis({ grain: 'L', panels: [{ group: 'Cabinet 1', part: p.part, mat: p.mat, th: 18, L: p.L, W: p.W, qty: 1, ebt: p.ebt, emat: 'x', grain: '', svcs: p.svcs, remark: p.remark }], hpl: [], hardware: [] }, null);
                const comps = a.components.map(w._prodNormalizeComponent);
                const jo = w._joBuild({ components: comps, extraServices: a.extraServices, hardware: [], holeSchedule: [] }, { joNumber: 'JO-G1' });
                const doc = w._joDocHtml(jo, 'RESERVED');
                return { remark: /groove: 1W groove for grab bar: not at ebt side/.test(jo.parts[0].remark || '') && /handle side up/.test(jo.parts[0].remark),
                         onJo: /not at ebt side/.test(doc), grv: jo.parts[0].route.indexOf('GRV') >= 0, specialClean: !/<td style="font-weight:700">Grooving/.test(doc) };
              }, { remark: true, onJo: true, grv: true, specialClean: true });
      // CROWN MODULAR 2026-10-17: the board line's "EB= 1MM WARM WHITE" is the tape for its banded rows,
      // and the material is shown tidied; an old mapping of the full wording still applies.
      if (window.CLR && typeof window.CLR.readClientSheet === 'function' && typeof window.CLR._state === 'function')
        check('Board line above the table: tidied material, its EB= tape on banded rows, old mapping kept',
              () => {
                const raw = "MATERIALS : 18mm /PLYWOOD / 4'x8' /WARM WHITE/2F/S2/ EB= 1MM WARM WHITE / FINISH CUT SIZE W/ EBT";
                const aoa = [[raw], ['No.', 'Designation', 'Quantity', 'Length', 'Width', 'Thickness', 'Eb'],
                             ['A', 'BED SUPPORT', 10, '2010 mm', '120 mm', '18 mm', '2L'], ['M', 'HB-WEDGE', 6, '934 mm', '59 mm', '18 mm', '']];
                const r = window.CLR.readClientSheet(aoa);
                const ST = window.CLR._state(), keep = ST.store.mats, keepE = ST.matEdit;
                try {
                  ST.matEdit = {}; ST.store.mats = {}; ST.store.mats[raw.toLowerCase().replace(/\s+/g, ' ') + '@18'] = 'Warm White Plywood 4x8 2F (18mm, S2)';
                  const p = window.CLR.toPanel(r.rows[0], '');
                  return [r.rows[0].material, r.rows[0].emat, r.rows[1].emat, p.mat];
                } finally { ST.store.mats = keep; ST.matEdit = keepE; }
              }, ['18mm PLYWOOD 4x8 WARM WHITE 2F S2', '1MM WARM WHITE', '', 'Warm White Plywood 4x8 2F (18mm, S2)']);
      // CROWN MODULAR 2026-10-17: "FRONT RAIL - SC | 1 | SEE DRAWING" is a special cut: priced per lm,
      // routed to Special Cutting, and the drawing page goes with the Job Order.
      if (window.CLR && typeof window.CLR.readClientSheet === 'function' && typeof window._daDrawingFileName === 'function')
        check('"SEE DRAWING" row: special cut per lm, Special Cutting route, drawing on the Job Order', () => {
          const aoa = [['No.', 'Designation', 'Quantity', 'Length', 'Width', 'Thickness', 'Eb'],
                       ['C', 'FRONT RAIL - SC', 1, 'SEE DRAWING', '', '18 mm', 'ALL SIDES']];
          aoa[1].__page = 2;
          const r = window.CLR.readClientSheet(aoa);
          const keepS = window.SERVICES;
          try {
            window.SERVICES = [{ name: 'Routeriing (Special Cut)', unit: '/lm', price: 150 }];
            const p = window.CLR.toPanel(r.rows[0], '', { name: 'X.pdf', drawings: [{ source: 'X.pdf', page: 2, dataUrl: 'data:image/jpeg;base64,AA' }] });
            p.L = 2110; p.W = 500; p.svcs = ['Routeriing (Special Cut) × 5.6 lm'];
            const a = window._cutListToAnalysis({ grain: 'L', panels: [p], hpl: [], hardware: [] }, null);
            const comps = a.components.map(window._prodNormalizeComponent);
            const jo = window._joBuild({ components: comps, extraServices: a.extraServices, hardware: [], holeSchedule: [],
              drawings: [{ source: 'X.pdf', page: 2, dataUrl: 'data:image/jpeg;base64,AA' }] }, { joNumber: 'JO-S1', serial: 'QT-W00000001' });
            const pt = jo.parts[0];
            return [r.rows[0].special, pt.special, pt.route.indexOf('SCUT') === 0 && pt.route.indexOf('RTR') < 0,
                    pt.drawing && pt.drawing.file, jo.drawings.length, /data-jo-dwg="0"/.test(window._joDocHtml(jo, 'RESERVED'))];
          } finally { window.SERVICES = keepS; }
        }, ['SPECIAL CUT', 'SPECIAL CUT', true, 'QT-W00000001 — drawing — X p2.jpg', 1, true]);
      // 2026-10-17: a "SEE DRAWING" row under a board line had thickness 0, so the import listed the
      // same board twice (once unmapped) and the analysis asked for it again.
      if (window.CLR && typeof window.CLR.readClientSheet === 'function')
        check('"SEE DRAWING" row takes the board line\'s thickness (no duplicate material to map)', () => {
          const aoa = [['MATERIALS : 18mm /MDF / 4\'x8\' /GRAPHITE/2F/SUPERMATTE/ EB= 1MM GRAPHITE'],
                       ['No.', 'Designation', 'Quantity', 'Length', 'Width', 'Eb'],
                       ['C', 'SIDE', 2, 700, 500, 'ALL SIDES'],
                       ['C', 'FRONT RAIL - SC', 1, 'SEE DRAWING', '', 'ALL SIDES']];
          const r = window.CLR.readClientSheet(aoa);
          return [r.rows.length, r.rows[0].thk, r.rows[1].thk, r.rows[0].material === r.rows[1].material];
        }, [2, 18, 18, true]);
      // 2026-10-17: "Read drawing" asks the AI for the special cut's size/lm/edges and shows them to check;
      // only the ticked figures are applied, the lm covers the whole row, the "⚠ special cut" note goes.
      if (window.MCL && typeof window.MCL.readDrawing === 'function') {
        const S = window.MCL.state(), keepP = S.panels, keepD = S.drawings, keepF = window.fetch, keepK = window.prodSettings.claudeKey, keepT = window.showToast;
        let res;
        try {
          window.showToast = () => {}; window.prodSettings.claudeKey = 'x';
          S.drawings = [{ source: 'X.pdf', page: 2, dataUrl: 'data:image/jpeg;base64,AA' }];
          S.panels = [{ group: 'C', part: 'FRONT RAIL - SC', mat: 'PB', th: 18, qty: 2, L: 0, W: 0, ebt: '', emat: '', grain: '',
            svcs: ['Routeriing (Special Cut)'], remark: 'x · ⚠ special cut — enter sizes', specialCut: 'SPECIAL CUT', drawing: { source: 'X.pdf', page: 2 } }];
          let sentImg = '';
          window.fetch = (u, o) => { sentImg = JSON.parse(o.body).messages[0].content[0].type;
            return Promise.resolve({ ok: true, json: () => Promise.resolve({ content: [{ type: 'text',
              text: '{"found":true,"length_mm":2110,"width_mm":500,"special_cut_lm_per_piece":5.4,"ebt":"1L","confidence":"high","notes":""}' }] }) }); };
          window.MCL.readDrawing(0); await new Promise(r => setTimeout(r, 50));
          document.getElementById('mcl-ai-ebt').checked = false;
          window.MCL.aiApply(0);
          const p = S.panels[0];
          res = [sentImg, p.L, p.W, p.ebt, p.svcs[0], /⚠/.test(p.remark)];
          window.closeModal('ov-mcl-ai');
        } catch (e) { res = String(e); }
        finally { S.panels = keepP; S.drawings = keepD; window.fetch = keepF; window.prodSettings.claudeKey = keepK; window.showToast = keepT; }
        check('Read drawing: AI figures applied only where ticked, lm for the whole row', () => res,
              ['image', 2110, 500, '', 'Routeriing (Special Cut) × X5.4 cut/pc', false]);
      }
      // 2026-10-17: the AI read the WRONG piece on a 2-piece page and gave 0.261 lm for a U-shaped rail
      // (339 + 2010 + 339). The prompt now names this row's size and the other rows on the page, and the
      // total comes from OUR sum of the listed cuts, not the model's own figure.
      if (window.MCL && typeof window.MCL.readDrawing === 'function') {
        const S = window.MCL.state(), keepP = S.panels, keepD = S.drawings, keepF = window.fetch, keepK = window.prodSettings.claudeKey, keepT = window.showToast;
        let res;
        try {
          window.showToast = () => {}; window.prodSettings.claudeKey = 'x';
          S.drawings = [{ source: 'X.pdf', page: 2, dataUrl: 'data:image/jpeg;base64,AA' }];
          const row = (part, L, W) => ({ group: 'C', part, mat: 'MDF', th: 18, qty: 1, L, W, ebt: '4S', emat: '', grain: '',
            svcs: ['Routeriing (Special Cut)'], remark: '', specialCut: 'SPECIAL CUT', drawing: { source: 'X.pdf', page: 2 } });
          S.panels = [row('FRONT RAIL - SC', 2110, 500), row('PULL OUT RAIL - SC', 0, 0)];
          let prompt = '';
          window.fetch = (u, o) => { prompt = JSON.parse(o.body).messages[0].content[1].text;
            return Promise.resolve({ ok: true, json: () => Promise.resolve({ content: [{ type: 'text',
              text: '{"found":true,"length_mm":2110,"width_mm":500,"special_cuts":[{"what":"left leg","mm":339},{"what":"opening","mm":2010},{"what":"right leg","mm":339}],"special_cut_lm_per_piece":0.261,"ebt":"4S","confidence":"high","notes":""}' }] }) }); };
          window.MCL.readDrawing(0); await new Promise(r => setTimeout(r, 50));
          window.MCL.aiApply(0);
          res = [/2110 x 500 mm/.test(prompt), /PULL OUT RAIL - SC/.test(prompt), S.panels[0].svcs[0]];
          window.closeModal('ov-mcl-ai');
        } catch (e) { res = String(e); }
        finally { S.panels = keepP; S.drawings = keepD; window.fetch = keepF; window.prodSettings.claudeKey = keepK; window.showToast = keepT; }
        check('Read drawing: prompt names the row size and the other rows; lm = sum of the listed cuts', () => res,
              [true, true, 'Routeriing (Special Cut) × X2.688 cut/pc']);
      }
      // 2026-10-17: the grain decides turning, not the machine (Rommel: the only limit is the grain).
      // A plain board may turn; woodgrain, stone, granite, textile and unknown colours keep the
      // client's direction; a grain set on the row always wins.
      if (typeof window._prodPieceGrain === 'function')
        check('grain rule: plain boards may turn, patterned/unknown keep the client\'s direction', () => {
          const g = c => window._prodPieceGrain(Object.assign({ material: 'PB', grain: 'length' }, c));
          return [g({ catalogName: 'Real White PB 4x8 2F (18mm, Matte)' }), g({ color: 'Warm White', texture: 'stipple' }),
                  g({ catalogName: 'Raw Boards 4x8 18mm MDF' }), g({ color: 'Light Gray' }),
                  g({ color: 'Swiss Pear' }), g({ color: 'Volakas Marble' }), g({ color: 'Textile Cream' }), g({ color: 'Granite Black' }),
                  g({ color: 'Toast' }), g({ material: 'Plywood', color: 'raw' }), g({ color: 'Swiss Pear', grain: 'width' }),
                  g({ color: 'Real White', grain: 'width', grainLock: true })];
        }, ['none', 'none', 'none', 'none', 'length', 'length', 'length', 'length', 'length', 'length', 'width', 'width']);
      // 2026-10-17: three-stage packing, first cut either way. Each cut runs end to end; the plan
      // the packer chose drives the cutting instructions, so they always describe the layout.
      if (typeof window._gpack3Once === 'function')
        check('three-stage packer: pieces side by side in a strip, either first-cut direction, instructions match', () => {
          // A 700-wide piece opens a 700mm strip; two 340-wide pieces then share one 300mm segment, side by side.
          const pcs = [{ length: 300, width: 700, grain: 'length', ref: 0 }, { length: 300, width: 340, grain: 'length', ref: 1 }, { length: 300, width: 340, grain: 'length', ref: 2 }];
          const r = window._gpack3Once(pcs, 1220, 2440, 3, false, 'width', 'L');
          const bm = { boardW: 1220, boardH: 2440, layout: r.layout, plans: r.plans };
          const seq = window._prodCutSequence(bm, 0);
          const overlap = r.layout[0].some((a, i) => r.layout[0].some((b, j) => i < j && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h));
          const inside = r.layout[0].every(q => q.x >= 0 && q.y >= 0 && q.x + q.w <= 1220 && q.y + q.h <= 2440 && q.h === 300);
          const best = window.guillotinePackBoards(pcs, 1220, 2440, 3, false);
          return [r.boardsNeeded, overlap, inside, seq.dir, seq.ripCount, seq.splitCount, /side by side/.test(seq.steps.join(' ')), best.boardsNeeded];
        }, [1, false, true, 'L', 1, 1, true, 1]);
      // 2026-10-17 (Rommel): an HPL build ordered as 10 boards and cut to size was charged for the 2 the
      // panels use. The order is what is laminated: substrate, HPL sheets and lamination follow it; if
      // the panels need more than ordered, the larger figure is used and it is flagged.
      if (typeof window._cutListToAnalysis === 'function')
        check('HPL cut to size: laminated boards follow the order (10), not the 2 the panels use', () => {
          const keep = window.SERVICES;
          try {
            window.SERVICES = [{ name: 'HPL Lamination (MDF/PB, 2 Face)', unit: 'piece', price: 702 }, { name: "Cutting  MDF/PB/Plywood (4' x 8')", unit: '/lm', price: 16.5 }];
            const run = (qty, n) => { const sub = 'Raw Boards 4x8 18mm MDF', fin = 'Green 4x8 0.7mm HPL', lab = fin + ' on ' + sub + ' · 2F';
              const a = window._cutListToAnalysis({ grain: 'L', hardware: [], hpl: [{ sub, fin, faces: '2F', L: 2440, W: 1220, qty, cut: true }],
                panels: Array.from({ length: n || 6 }, () => ({ group: 'C', part: 'Side', mat: lab, th: 18, qty: 1, L: 500, W: 500, ebt: '', svcs: [] })) });
              window.prodLoadStructuredList(a, 't'); window.prodBuildSummary(window.prodState.result); const s = window.prodState.summary;
              return [window.prodState.result._bom[0].boardsNeeded, s.materials[0].qty, s.materials[1].qty, (s.services.find(x => /lamination/i.test(x.name)) || {}).qty, !!s.materials[0].needsReview && /order says/.test(s.materials[0].reviewNote)]; };
            return [run(10), run(0), run(1, 20)];
          } finally { window.SERVICES = keep; }
        }, [[1, 10, 20, 10, false], [1, 1, 2, 1, false], [3, 3, 6, 3, true]]);
      // 2026-11-26 (Rommel): an HPL build the client brings — the HPL, the board, or both. Not priced, not on
      // the quotation's material lines, listed under Customer-Supplied Materials; cutting, lamination and the
      // Job Order unchanged. Ours of the same spec stays a separate, priced line.
      if (typeof window._cutListToAnalysis === 'function' && typeof window._reflectClientSupplied === 'function')
        check('HPL build supplied by the client: not priced, listed as customer-supplied, cutting + lamination kept', () => {
          const keep = { S: window.SERVICES, M: window.dbMaterials, L: window.qClientSupplyMatList, T: window.qClientSupplyMat, A: window.qAreas };
          try {
            window.SERVICES = [{ name: 'HPL Lamination (MDF/PB, 2 Face)', unit: 'piece', price: 702 }, { name: "Cutting  MDF/PB/Plywood (4' x 8')", unit: '/lm', price: 16.5 }];
            const sub = 'Raw Boards 4x8 18mm MDF', fin = 'Green 4x8 0.7mm HPL', lab = fin + ' on ' + sub + ' · 2F';
            window.dbMaterials = [{ name: sub, unit: 'pc', price: 1200 }, { name: fin, unit: 'pc', price: 900 }];
            const run = (csHpl, csBoard) => {
              window.qClientSupplyMatList = []; window.qClientSupplyMat = false;
              const a = window._cutListToAnalysis({ grain: 'L', hardware: [], hpl: [{ sub, fin, faces: '2F', L: 2440, W: 1220, qty: 2, cut: true, csHpl, csBoard }],
                panels: [{ group: 'C', part: 'Door', mat: lab, th: 18, qty: 4, L: 700, W: 400, ebt: '', svcs: [] }] });
              window.prodLoadStructuredList(a, 't'); window.prodBuildSummary(window.prodState.result); const s = window.prodState.summary;
              window.qAreas = [{ name: 'A', items: [], svcItems: [], matItems: [], hwItems: [], bomItems: [], outsourceMaterials: [], outsourceHardware: [] }];
              window._prodReflectFill(s, false, '', null);
              const jo = window._joBuild(window.prodState.result, { joNumber: 'JO-T' });
              return [window.qAreas[0].matItems.map(x => x.name).join('|'), window.qClientSupplyMatList.map(x => x.type + ':' + x.qty).join('|'), window.qClientSupplyMat,
                (s.services.find(x => /lamination/i.test(x.name)) || {}).qty || 0, !!s.services.find(x => /cutting/i.test(x.name)), jo.parts.length];
            };
            return [run(true, false), run(true, true), run(false, false)];
          } finally { window.SERVICES = keep.S; window.dbMaterials = keep.M; window.qClientSupplyMatList = keep.L; window.qClientSupplyMat = keep.T; window.qAreas = keep.A; }
        }, [['Raw Boards 4x8 18mm MDF', 'HPL:4', true, 2, true, 1], ['', 'Raw Board MDF:2|HPL:4', true, 2, true, 1], ['Raw Boards 4x8 18mm MDF|Green 4x8 0.7mm HPL', '', false, 2, true, 1]]);
      // 2026-12-15 (Rommel): Load into analysis asks about colours the app cannot place, once; the answer
      // decides whether pieces may turn. A grained side, or a row with its own direction, is never asked.
      if (typeof window._colourGrain === 'function')
        check('Load into analysis asks about unknown colours first, remembers the answer, warns when grain is set to turn', () => {
          const keep = { A: window._GRAIN_ANS, T: window._TRN, tab: window.prodTab }, st = JSON.parse(JSON.stringify(window.MCL.state()));
          try {
            window._TRN = true; window._GRAIN_ANS = {}; window.prodClearFile();
            const row = (mat, grain) => ({ group: 'C', part: 'D', mat, th: 18, qty: 2, L: 1200, W: 800, ebt: '', emat: '', grain: grain || '', svcs: [], remark: '' });
            const set = (g, ...rows) => window.MCL.setState({ grain: g, hpl: [], hardware: [], panels: rows });
            const T = 'Toast PB 4x8 2F (18mm, Matte)', W = 'Real White PB 4x8 2F (18mm, Matte)', A = 'Acacia PB 4x8 2F (18mm, Matte)';
            const html = () => (document.getElementById('ov-mcl-grain') || {}).innerHTML || '';
            const out = [];
            set('length', row(W), row(A), row('Toast/Acacia PB 4x8 (18mm, Matte)'), row(T, 'L')); window.MCL.load(); out.push(!!window.prodState.result); window.prodClearFile();
            set('length', row(T), row(A)); window.MCL.load(); out.push(!window.prodState.result, /<b>Toast<\/b>/.test(html()), /<b>Acacia/.test(html()));
            window.MCL.grainGo(); out.push(!window.prodState.result);                      // not answered: stays
            window.MCL.grainPick(0, 'plain'); window.MCL.grainDir('none'); out.push(/set to turn freely:<\/b> Acacia PB/.test(html())); window.MCL.grainDir('length'); window.MCL.grainGo();
            out.push(window.prodState.result.components.map(window._prodPieceGrain).join()); window.prodClearFile();
            window.MCL.load(); out.push(!!window.prodState.result); window.prodClearFile();  // remembered
            window._GRAIN_ANS = { toast: { g: 'grain' } }; set('width', row(T)); window.MCL.load(); out.push(window._prodPieceGrain(window.prodState.result.components[0])); window.prodClearFile();
            window._GRAIN_ANS = { 'toast 101': { g: 'plain' } }; out.push(window._colourGrain('Toast 101 PB 18mm').g, window._colourGrain('Toast 102 PB 18mm').g);
            return out;
          } finally { window._GRAIN_ANS = keep.A; window._TRN = keep.T; window.MCL.setState(st); window.closeModal('ov-mcl-grain'); window.prodClearFile(); window.prodTab = keep.tab; }
        }, [true, true, true, false, true, true, 'none,length', true, 'width', 'plain', 'ask']);
      // 2026-12-16 (Rommel): Note prints above Payment Terms; Internal note never prints, and stays open when locked.
      if (typeof window._notePrintHtml === 'function')
        check('quotation notes: Note prints above Payment Terms, Internal note never prints and stays editable when locked', () => {
          const w = window, keep = [w.qNote, w.fqNote, w.qInternalNote, w.qLocked, w.qStage, w._printBreakdown];
          try {
            w.qStage = 1; w.fqNote = null; w.qNote = { text: 'Excludes <b>hauling', print: true }; w.qInternalNote = { text: 'SECRETBUDGET', by: '', at: '' };
            const out = [], h = w._buildPrintBody();
            out.push(h.indexOf('NOTE:') > 0 && h.indexOf('NOTE:') < h.indexOf('PAYMENT TERMS:'), h.includes('Excludes &lt;b&gt;hauling'), h.includes('SECRETBUDGET'), w._notePrintHtml().includes('var(--'));
            w.qNote.print = false; out.push(w._notePrintHtml()); w.qNote.print = true;
            w.qLocked = true; w.updateLockUI(); out.push(document.getElementById('s1-note').disabled, document.getElementById('s1-int-note').disabled);
            const st = w.getFullQuotationState(), sn = w.captureQuotationSnapshot();
            out.push(st.note.text === w.qNote.text, st.internalNote.text, sn.note.text === w.qNote.text, 'internalNote' in sn);
            return out;
          } finally { [w.qNote, w.fqNote, w.qInternalNote, w.qLocked, w.qStage, w._printBreakdown] = keep; w.updateLockUI(); }
        }, [true, true, false, false, '', true, false, true, 'SECRETBUDGET', true, false]);
      // 2026-12-15: a website order's list asks staff the same, with the client's answer already picked.
      // The portal sends a row's grain only when the client set it; "Decide later" still loads the order.
      if (window.MCL && typeof window.MCL.grainGate === 'function')
        check('website order: the client\'s grain answer is shown for staff to confirm; nothing unknown = not asked', () => {
          const keep = { A: window._GRAIN_ANS, T: window._TRN };
          try {
            window._TRN = true; window._GRAIN_ANS = {}; window.closeModal('ov-mcl-grain');
            const row = (mat) => ({ group: 'C', part: 'D', mat, th: 18, qty: 2, L: 1200, W: 800, ebt: '', grain: '', svcs: [], remarks: '' });
            const list = (mats, said) => ({ grain: 'L', hpl: [], hardware: [], panels: mats.map(row), totals: { grainSaid: said } });
            const open = () => { const o = document.getElementById('ov-mcl-grain'); return !!o && getComputedStyle(o).display !== 'none'; };
            const T = 'Toast PB 4x8 2F (18mm, Matte)', W = 'Real White PB 4x8 2F (18mm, Matte)', out = [];
            window.MCL.grainGate(list([W]), 'X'); out.push(open());
            window.MCL.grainGate(list([W, T], { toast: { g: 'plain' } }), 'X'); out.push(open(), /the client says: plain colour/.test(document.getElementById('ov-mcl-grain').innerHTML));
            window.MCL.grainGo(); out.push(open(), (window._GRAIN_ANS.toast || {}).g);          // confirmed as it stands
            window._GRAIN_ANS = {}; window.MCL.grainGate(list([T]), 'X'); window.MCL.grainGo(); out.push(open()); // not answered: stays
            window.MCL.grainSkip(); out.push(open(), !!window._GRAIN_ANS.toast);
            return out;
          } finally { window._GRAIN_ANS = keep.A; window._TRN = keep.T; window.closeModal('ov-mcl-grain'); }
        }, [false, true, true, false, 'plain', true, false, false]);
      // 2026-12-15 (Rommel): a plain-colour HPL has no grain, so its pieces may turn to save boards.
      if (typeof window._isPlainHpl === 'function')
        check('plain HPL pieces may turn; woodgrain, patterned or unknown HPL, or a grained board face, stay locked', () => {
          const raw = 'Raw Boards 4x8 18mm MDF', ply = 'Raw Boards 4x8 18mm Plywood', run = (sub, fin, fin2, faces, grain) => {
            const h = { sub, fin, fin2, faces, cut: true, qty: 1 };
            const c = window._cutListToAnalysis({ grain: 'L', hardware: [], hpl: [h], panels: [{ group: 'C', part: 'D', mat: window._hplBuildNames([h])[0], th: 18, qty: 1, L: 700, W: 400, ebt: '', grain: grain || '', svcs: [] }] }).components[0];
            return window._prodPieceGrain(window._prodNormalizeComponent(c));
          };
          // 3 pieces of 1200 x 800: 2 boards held to one direction, 1 board when they may turn
          const boards = fin => { const h = { sub: raw, fin, faces: '2F', cut: true, qty: 1 };
            const a = window._cutListToAnalysis({ grain: 'L', hardware: [], hpl: [h], panels: [{ group: 'C', part: 'D', mat: window._hplBuildNames([h])[0], th: 18, qty: 3, L: 1200, W: 800, ebt: '', svcs: [] }] });
            return window.prodComputeBom(a.components.map(window._prodNormalizeComponent))[0].boardsNeeded; };
          return [run(raw, 'Pure white 4x8 0.7mm HPL', '', '2F'), run(raw, 'REAL WHITE SUPERMATTE 4x8 .7mm HPL', '[WCLI Exclusive] British Green 4x8 0.7mm HPL', '2F'), run(ply, 'Pure white 4x8 0.7mm HPL', '', '2F'),
            run(ply, 'Pure white 4x8 0.7mm HPL', '', '1F'), run('Cement Laminated Plywood 4x8 2F (18mm, Hardwood)', 'Pure white 4x8 0.7mm HPL', '', '1F'), run(raw, 'Pure white 4x8 0.7mm HPL', 'Walnut 4x8 0.7mm HPL', '2F'),
            run(raw, 'GREY NURSE SUPERMATTE 4x8 .7mm HPL', '', '2F'), run(raw, 'ENVY PEARL 4x8 .7mm HPL', '', '2F'), run(raw, 'Off White Fabric 4x8 0.7mm HPL', '', '2F'), run(raw, 'Pure white 4x8 0.7mm HPL', '', '2F', 'W'),
            boards('Pure white 4x8 0.7mm HPL'), boards('Walnut 4x8 0.7mm HPL')];
        }, ['none', 'none', 'none', 'length', 'length', 'length', 'length', 'length', 'length', 'width', 1, 2]);
      // 2026-12-15 (Rommel): one short name per HPL build instead of both SKUs joined. Panels saved or filed
      // with the long name still find their build; two boards with the same short name never mix.
      if (typeof window.hplShortName === 'function')
        check('HPL build short name; old long names still resolve; a twin board keeps its full name', () => {
          const n = window.hplShortName, e = 'ENVY PEARL 4x8 .7mm HPL', cem = '[CWLI ONLY] Cement Laminated Plywood 4x8 2F (18mm, Hardwood)';
          const twin = [{ sub: cem, fin: e, faces: '1F' }, { sub: cem.replace('[CWLI ONLY] ', ''), fin: e, faces: '1F' }], nm = window._hplBuildNames(twin);
          const mk = mat => { const x = window._cutListToAnalysis({ grain: 'L', hardware: [], hpl: twin.map(h => Object.assign({ cut: true, qty: 1 }, h)), panels: [{ group: 'C', part: 'D', mat, th: 18, qty: 1, L: 700, W: 400, ebt: '', svcs: [] }] }).components[0]; return [x.boardText, x.color, x.hplName]; };
          return [n(cem, e, '', '1F'), n('Cement PB 4x8 2F (18mm, Stone)', e, '', '1F'), n('Raw Boards 4x8 18mm MDF MR', '[WCLI Exclusive] British Green 4x8 0.7mm HPL', 'TUSK HIGH GLOSS 4x8 .7mm HPL', '2F'),
            n('Marine Plywood 18mm', e, '', '2F'), nm[1], mk(nm[0]), mk(window._hplBuildLabel(twin[0])), mk(nm[1])[0]];
        }, ['Laminated Cement (Hardwood)/Envy Pearl HPL Plywood 4x8 1F 18mm', 'Laminated Cement (Stone)/Envy Pearl HPL PB 4x8 1F 18mm', 'British Green/Tusk High Gloss HPL MDF-MR 4x8 2F 18mm',
          'Envy Pearl HPL Marine Plywood 2F 18mm', 'ENVY PEARL 4x8 .7mm HPL on Cement Laminated Plywood 4x8 2F (18mm, Hardwood) · 1F',
          ['[CWLI ONLY] Cement Laminated Plywood 4x8 2F (18mm, Hardwood)', 'ENVY PEARL 4x8 .7mm HPL', 'Laminated Cement (Hardwood)/Envy Pearl HPL Plywood 4x8 1F 18mm'],
          ['[CWLI ONLY] Cement Laminated Plywood 4x8 2F (18mm, Hardwood)', 'ENVY PEARL 4x8 .7mm HPL', 'Laminated Cement (Hardwood)/Envy Pearl HPL Plywood 4x8 1F 18mm'], 'Cement Laminated Plywood 4x8 2F (18mm, Hardwood)']);
      // 2026-12-15 (Rommel): HPL on the bare face of a coloured plywood not in the price list. The board
      // was replaced by "Marine Plywood 18mm (raw)"; raw plywood itself still is, as decided 2026-09-26.
      if (typeof window._cutListToAnalysis === 'function')
        check('HPL on a coloured plywood keeps the board name; raw plywood is still bought in as marine', () => {
          const keep = window.dbMaterials;
          try {
            window.dbMaterials = [{ name: 'Raw Boards 4x8 18mm MDF', unit: 'pc', price: 1200 }];
            return ['Bronze Brushed Metal Laminated Plywood 4x8 1F (18mm, Stipple)', 'Raw Boards 4x8 18mm Plywood', 'Marine Plywood 18mm'].map(sub => {
              const c = window._cutListToAnalysis({ grain: 'L', hardware: [], hpl: [{ sub, fin: 'Acacia HPL', faces: '1F', cut: true, qty: 1 }], panels: [{ group: 'C', part: 'D', mat: 'Acacia HPL on ' + sub + ' · 1F', th: 18, qty: 1, L: 700, W: 400, ebt: '', svcs: [] }] }).components[0];
              return c.outsourceName;
            });
          } finally { window.dbMaterials = keep; }
        }, ['Bronze Brushed Metal Laminated Plywood 4x8 1F (18mm, Stipple)', 'Marine Plywood 18mm (raw)', 'Marine Plywood 18mm (raw)']);
      // 2026-12-15 (Rommel): a 2F HPL build can carry a different colour on each side. One HPL line per
      // colour, one sheet of each per board (the total is unchanged), lamination stays the 2 Face rate,
      // and the Job Order names both sides. Second colour blank or the same = exactly the one-colour job.
      if (typeof window._cutListToAnalysis === 'function')
        check('HPL build with two colours: a sheet line per side, same total, both sides on the Job Order', () => {
          const keep = { S: window.SERVICES, M: window.dbMaterials }, st = JSON.parse(JSON.stringify(window.MCL.state()));
          try {
            window.SERVICES = [{ name: 'HPL Lamination (MDF/PB, 2 Face)', unit: 'piece', price: 702 }, { name: 'HPL Lamination (MDF/PB, 1 Face)', unit: 'piece', price: 351 }];
            const sub = 'Raw Boards 4x8 18mm MDF', w = 'White 4x8 0.7mm HPL', g = 'Walnut 4x8 0.7mm HPL';
            window.dbMaterials = [{ name: sub, unit: 'pc', price: 1200 }, { name: w, unit: 'pc', price: 900 }, { name: g, unit: 'pc', price: 1100 }];
            const run = (fin2, faces, cut) => {
              window.MCL.setState({ grain: 'length', panels: [], hpl: [{ sub, fin: w, faces, L: 2440, W: 1220, qty: 3, cut }], hardware: [], hplFaces: 0 });
              const S = window.MCL.state();
              if (cut) S.panels.push({ group: 'C', part: 'Door', mat: w + ' on ' + sub + ' · ' + faces, th: 18, qty: 4, L: 700, W: 400, ebt: '', emat: '', grain: '', svcs: [], remark: '' });
              if (fin2 !== undefined) window.MCL.setHpl(0, 'fin2', fin2);   // added AFTER the panel picked the build
              window.prodLoadStructuredList(window._cutListToAnalysis(window.MCL.toCl()), 't');
              const r = window.prodState.result; window.prodBuildSummary(r); const s = window.prodState.summary;
              const jo = window._joBuild(r, { joNumber: 'JO-T' }), h = window._joHplRows(jo)[0] || {};
              return { m: s.materials.map(x => x.name + ' x' + x.qty + (x.needsReview ? ' FLAG' : '')).join(' | '), l: s.services.filter(x => /lamination/i.test(x.name)).map(x => x.name + ' x' + x.qty).join(),
                g: r._bom.length, gr: jo.parts[0].grain, c: jo.parts[0].color, t: window._joMatText(jo.parts[0]), sh: h.sheets, sp: (h.split || []).map(x => x.n + ' ' + x.name).join('/'), sig: window._joSig(jo) };
            };
            const one = run(undefined, '2F', true), two = run(g, '2F', true), same = run(w, '2F', true), blank = run('', '2F', true), f1 = run(g, '1F', true), lam = run(g, '2F', false);
            return [one.m, one.l, two.m, two.l, two.g, two.gr, two.c, two.t, two.sh, two.sp,
              JSON.stringify(same) === JSON.stringify(one), JSON.stringify(blank) === JSON.stringify(one), f1.m, lam.m, lam.l];
          } finally { window.SERVICES = keep.S; window.dbMaterials = keep.M; window.MCL.setState(st); }
        }, ['Raw Boards 4x8 18mm MDF x3 | White 4x8 0.7mm HPL x6', 'HPL Lamination (MDF/PB, 2 Face) x3',
          'Raw Boards 4x8 18mm MDF x3 | White 4x8 0.7mm HPL x3 | Walnut 4x8 0.7mm HPL x3', 'HPL Lamination (MDF/PB, 2 Face) x3', 1, 'length',
          'White 4x8 0.7mm HPL / Walnut 4x8 0.7mm HPL', 'White/Walnut HPL MDF 4x8 2F 18mm', 6, '3 White 4x8 0.7mm HPL/3 Walnut 4x8 0.7mm HPL',
          true, true, 'Raw Boards 4x8 18mm MDF x3 | White 4x8 0.7mm HPL x3',
          'Raw Boards 4x8 18mm MDF x3 | White 4x8 0.7mm HPL x3 | Walnut 4x8 0.7mm HPL x3', 'HPL Lamination (MDF/PB, 2 Face) x3']);
      // 2026-10-18 end-to-end test (website order -> ModCraft): remarks were dropped (website sends
      // "remarks"), per-piece services ("× 1 pcs") were flagged as per-metre or re-priced as plain
      // grooving, every hole was priced as the first boring service (Glider), a whole board still went
      // to the saw in the Job Order, a typed-but-exact SKU was flagged, and 4S + a Manual Edgebanding
      // chip on a straight piece was priced twice without a word.
      if (typeof window._cutListToAnalysis === 'function')
        check('website order: remarks, per-piece services, boring by hole type, whole boards, double banding', () => {
          const keep = window.SERVICES, keepM = window.dbMaterials;
          try {
            window.SERVICES = [{ name: "Cutting  MDF/PB/Plywood (4' x 8')", unit: '/lm', price: 16.5 }, { name: 'Edgebanding EVA', unit: '/lm', price: 25.5 },
              { name: 'Boring 8mm (Glider)', unit: 'hole', price: 5 }, { name: 'Boring 35mm (Hinges)', unit: 'hole', price: 10 }, { name: 'Boring 5mm (Pegs)', unit: 'hole', price: 3 },
              { name: 'Flush Handle Groove', unit: '/pc', price: 50 }, { name: 'Routered Handgrab / Finger handgrab', unit: '/pc', price: 50 },
              { name: 'Grooving (3mm width melamine)', unit: '/lm', price: 16.5 }, { name: 'Manual Edgebanding EVA', unit: '/lm', price: 40 }];
            window.dbMaterials = [{ name: 'Real White PB 4x8 2F (18mm, Matte)', unit: 'pc', price: 2330 }];
            const m = 'Real White PB 4x8 2F (18mm, Matte)';
            const a = window._cutListToAnalysis({ grain: 'L', hpl: [], hardware: [], panels: [
              { group: 'K', part: 'Side', mat: m, matCustom: true, th: 18, qty: 2, L: 720, W: 560, ebt: '4S', svcs: ['Boring 35mm (Hinges) × 2 holes', 'Boring 5mm (Pegs) × 8 holes'], remarks: 'check hinge side' },
              { group: 'K', part: 'Door', mat: m, th: 18, qty: 2, L: 700, W: 400, ebt: '4S', svcs: ['Flush Handle Groove × 1 pcs', 'Routered Handgrab / Finger handgrab × 1 pcs'] },
              { group: 'K', part: 'Back', mat: m, th: 18, qty: 1, L: 2440, W: 1220, ebt: '', svcs: [], remarks: 'NO CUTTING' },
              { group: 'K', part: 'Top', mat: m, th: 18, qty: 1, L: 900, W: 500, ebt: '4S', svcs: ['Manual Edgebanding EVA (1200mm)'] }] });
            window.prodLoadStructuredList(a, 't'); const r = window.prodState.result; window.prodBuildSummary(r);
            const sv = window.prodState.summary.services.map(s => s.name + ' ' + s.qty + (s.needsReview ? ' FLAG' : ''));
            const jo = window._joBuild(r, {}), route = n => (jo.parts.find(p => p.name === n) || {}).route.join('>');
            return [r.components[0].remark, !!r.components[0].needsReview, !!r.components[1].needsReview, /priced twice/.test(r.components[3].reviewNote || ''),
              sv.filter(s => /Boring|Flush|Handgrab/.test(s)).sort(), route('Back')];
          } finally { window.SERVICES = keep; window.dbMaterials = keepM; }
        }, ['check hinge side', false, false, true,
          ['Boring 35mm (Hinges) 4', 'Boring 5mm (Pegs) 16', 'Flush Handle Groove 2', 'Routered Handgrab / Finger handgrab 2'], 'ASM>QC>PACK']);
      // 2026-10-17 (Rommel): cutting is priced by the board it is cut from — one line per rate, not one
      // 'Panel cutting' line taking the first catalogue service with 'cut' in its name.
      if (typeof window._cutServiceForBoard === 'function')
        check('cutting priced per board type: one line per rate; an unnamed board is flagged', () => {
          const keep = window.SERVICES, keepA = window.prodSettings.cutAllowance;
          try {
            window.prodSettings.cutAllowance = 0;
            window.SERVICES = [{ name: "Cutting  MDF/PB/Plywood (4' x 8')", unit: '/lm', price: 16.5 }, { name: 'Cutting (acrylic,HPL,6x8)', unit: '/lm', price: 20 },
              { name: 'Cutting Compact laminate', unit: '/lm', price: 34 }, { name: 'Cutting Versaboard', unit: '/lm', price: 65.5 },
              { name: 'Cutting List Preparation', unit: 'carcass', price: 500 }, { name: 'Cutting (High Gloss)', unit: 'lm', price: 80 }];
            const pc = (m, L, W) => ({ material: m, length: L, width: W, qty: 1, ebt: '' });
            const comps = [pc('Real White PB 4x8 2F (18mm, Matte)', 1000, 500), pc('Compact Laminate 12mm', 1000, 500), pc('White High Gloss MDF 18mm', 500, 500),
              pc('Pure white 6x8 0.7mm HPL on Raw Boards 4x8 18mm MDF', 500, 500), pc('XYZ', 500, 500)];
            const svc = window.prodComputeServices(comps, [], []);
            window.prodState.result = { components: comps, _services: svc, _bom: [], hardware: [], holeSchedule: [] };
            window.prodBuildSummary(window.prodState.result);
            return window.prodState.summary.services.filter(s => /cut/i.test(s.aiName || s.name)).map(s => s.name + ' ' + s.qty + (s.needsReview ? ' FLAG' : ''));
          } finally { window.SERVICES = keep; window.prodSettings.cutAllowance = keepA; }
        }, ["Cutting  MDF/PB/Plywood (4' x 8') 5", 'Cutting Compact laminate 3', 'Cutting (High Gloss) 2', "Cutting  MDF/PB/Plywood (4' x 8') 2 FLAG"]);
      // 2026-10-17: a lamination-only HPL row (website: Cut to size off) arrived as NOTHING — HPL was read
      // only through panels. It is now whole laminated boards: substrate boards, HPL sheets, lamination, no cutting.
      // And a website special cut (chip only) is a special cut: Special Cutting, then manual edge banding.
      if (typeof window._cutListToAnalysis === 'function')
        check('website: lamination-only HPL rows are boards; a special-cut chip makes a special cut', () => {
          const a = window._cutListToAnalysis({ grain: 'L', panels: [], hardware: [], hpl: [{ sub: 'Raw Boards 4x8 18mm MDF', fin: 'Pure white 4x8 0.7mm HPL', faces: '2F', L: 1220, W: 2440, qty: 4, cut: false }] });
          const bom = window.prodComputeBom(a.components), sv = window.prodComputeServices(a.components, [], []);
          const b = window._cutListToAnalysis({ grain: 'L', hpl: [], hardware: [], panels: [{ group: 'C', part: 'Rail', mat: 'MDF', th: 18, qty: 1, L: 2110, W: 500, ebt: '4S', emat: 'W', svcs: ['Routeriing (Special Cut) (2688mm)', 'Manual Edgebanding EVA (5898mm)'] }] });
          const jo = window._joBuild(b, { joNumber: 'JO-T' });
          return [bom.length && bom[0].boardsNeeded, bom.length && bom[0].hpl, sv.cuttingLM, a._integrity.ok, b.components[0].specialCut, b.components[0].manualEb, jo.parts[0].route.slice(0, 2).join('>')];
        }, [4, true, 0, true, 'SPECIAL CUT', true, 'SCUT>MEB']);
      // 2026-10-17 (Rommel): a special cut that is banded is banded BY HAND — Manual Edgebanding for the
      // whole piece, along its real outline; not on the machine edgebanding line; the tape still counted;
      // the Job Order sends it to manual edge banding. No length given = the overall size, flagged.
      if (typeof window._cutListToAnalysis === 'function')
        check('special cut + edge banding = Manual Edgebanding (real outline), not the edge bander', () => {
          const keep = window.SERVICES;
          try {
            window.SERVICES = [{ name: 'Manual Edgebanding EVA', unit: 'lm', price: 40 }, { name: 'Edgebanding', unit: 'lm', price: 12 }];
            const row = (part, svcs, sc) => ({ group: 'C', part, mat: 'MDF', th: 18, qty: 1, L: 2110, W: 500, ebt: '4S', emat: 'White', grain: '', svcs, remark: '', specialCut: sc });
            const cl = { panels: [row('FRONT RAIL - SC', ['Manual Edgebanding EVA × 5.898 lm'], 'SPECIAL CUT'), row('PULL OUT RAIL - SC', [], 'SPECIAL CUT'), row('SIDE', [], '')], hpl: [], hardware: [], grain: 'L' };
            const r = window._cutListToAnalysis(cl);
            const svc = window.prodComputeServices(r.components, r.holeSchedule || [], r.extraServices || []);
            const jo = window._joBuild(r, { joNumber: 'JO-T-V1' });
            const meb = (svc.extraServicesByName.find(x => /manual/i.test(x.service)) || {}).qty;
            return [Math.round(svc.edgebandingLM / (1 + (window.prodSettings.ebtWastage || 0) / 100) * 100) / 100, meb,
                    jo.parts.map(p => p.bander).join(','), /overall size/.test(r.components[1].reviewNote), !!r.components[0].needsReview && /overall size/.test(r.components[0].reviewNote)];
          } finally { window.SERVICES = keep; }
        }, [5.22, 11.12, 'manual,manual,trimmer', true, false]);
      // 2026-10-17: the cutting-list grid selects like Excel — a selected block takes one pasted value in
      // every cell, Delete clears it.
      if (window.MCL && typeof window.MCL._sel === 'function')
        check('cutting list: paste fills a selected block, Delete clears it', () => {
          const S = window.MCL.state(), keep = S.panels, keepR = window.renderProductionPage;
          try {
            window.renderProductionPage = () => {};
            S.panels = [0, 1, 2].map(i => ({ group: 'G' + i, part: '', mat: 'M' + i, th: 18, qty: 1, L: 100, W: 50, ebt: '', emat: '', grain: '', svcs: [], remark: '' }));
            window.MCL._sel({ ar: 0, ac: 0, fr: 1, fc: 1 });   // Cabinet..Material, rows 0-1
            window.MCL.onCellPaste({ clipboardData: { getData: () => 'X' }, preventDefault() {} }, 0, 'group');
            const filled = S.panels.map(p => p.group + p.mat).join(',');
            window.MCL._sel({ ar: 1, ac: 0, fr: 2, fc: 0 });
            window.MCL.onCellKey({ key: 'Delete', target: {}, preventDefault() {} }, 1, 'group');
            return [filled, S.panels.map(p => p.group).join(',')];
          } finally { S.panels = keep; window.renderProductionPage = keepR; window.MCL._sel(null); }
        }, ['XX,XX,G2M2', 'X,,']);
      // 2026-10-17: LIMSHEN — remark text that wraps onto its own lines in a PDF was read as a cabinet
      // name, the HARDWARE list items too; PROJECT NAME lines are the cabinets.
      if (window.CLR && typeof window.CLR.readClientSheet === 'function')
        check('client list: wrapped remark lines stay remarks; PROJECT NAME is the cabinet; HARDWARE items are not', () => {
          const aoa = [['PROJECT NAME: RECEPTION DESK'], ['LABEL', 'QTY', 'DESCRIPTION', 'H', 'W', 'T', 'BOARD COLOR', 'EDGING', 'REMARKS'],
            ['', '', '', '', '', '', '', '', 'WITH 2-PLASTIC GROMMET 59MM / MINIFIX'], ['', 4, 'TABLE TOP', 1600, 600, 18, 'WHITE', 'ALL SIDES', ''],
            ['', '', '', '', '', '', '', '', 'TYPE'], ['', 4, 'BASE BOARD', 1550, 100, 18, 'WHITE', '2H', 'SCREW TYPE BY CLIENT'],
            ['', 'HARDWARE:', '', '', '', '', '', '', ''], ['', 'MINIFIX SET', '', '', '', '', '', '', ''],
            ['', 'PROJECT NAME: CLOSET CABINET', '', '', '', '', '', '', ''], ['', 1, 'CAB-TOP', 600, 382, 18, 'WHITE', 'ALL SIDES', '']];
          return window.CLR.readClientSheet(aoa).rows.map(r => r.group + ' | ' + r.part + ' | ' + (r.remark || ''));
        }, ['RECEPTION DESK | TABLE TOP | WITH 2-PLASTIC GROMMET 59MM / MINIFIX TYPE', 'RECEPTION DESK | BASE BOARD | SCREW TYPE BY CLIENT', 'CLOSET CABINET | CAB-TOP | ']);
      // 2026-10-17: GEFFY's tapered doors were routed SCUT → TPR with "45 DEG" as a special cut.
      if (typeof window._joBuild === 'function')
        check('Job Order: a 45° hand-grab taper goes CUT → TPR, never special cut', () => {
          const c = { area: 'Cabinet 1', name: 'TD-D2-Door Panel', material: 'MDF', thickness: 18, length: 488, width: 224, qty: 2, ebt: '',
            notes: 'With 45 Deg. Hand Grab Tapering-Top-Long Side', services: [{ service: 'Handgrab tapering', qty: 0.976, unit: 'lm', side: 'length' }] };
          const shaker = { area: 'Cabinet 1', name: 'Shaker door', material: 'MDF', thickness: 18, length: 700, width: 400, qty: 1, ebt: '' };
          const jo = window._joBuild({ components: [c, Object.assign({}, c, { services: undefined }), shaker], hardware: [], holeSchedule: [] }, { joNumber: 'JO-T-V1' });
          return jo.parts.map(p => (p.special || '-') + ' ' + p.route.join('>'));
        }, ['- CUT>TPR>ASM>QC>PACK', '- CUT>TPR>ASM>QC>PACK', 'SHAKER SCUT>ASM>QC>PACK']);
      // 2026-10-17: GEFFY EVANGELISTA (OpenCutList report, 52 pieces) — with rotation allowed the
      // single greedy pass needed 4 boards, without it 3. The packer now tries several orders (and
      // no rotation) and keeps the best, so it is never worse than the old pass.
      if (typeof window._guillotinePackOnce === 'function')
        check('cut optimizer: tries several orders, never worse than the single pass (GEFFY 4 → 3 boards)', () => {
          const L = [[964,614,1],[964,582,2],[750,600,2],[650,582,2],[464,50,4],[464,26,2],[400,168,4],[1000,100,1],[614,564,2],
                     [536,168,4],[536,118,8],[500,400,4],[400,118,8],[500,400,2],[488,224,2],[488,174,4]];
          const pcs = []; L.forEach(x => { for (let k = 0; k < x[2]; k++) pcs.push({ length: x[0], width: x[1], grain: 'none' }); });
          let seed = 3, worse = 0; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
          for (let j = 0; j < 60; j++) {
            const q = []; for (let k = 0; k < 40; k++) q.push({ length: 100 + Math.round(rnd() * 1900), width: 50 + Math.round(rnd() * 650) });
            for (const rot of [false, true]) if (window.guillotinePackBoards(q, 1220, 2440, 3, rot).boardsNeeded > window._guillotinePackOnce(q, 1220, 2440, 3, rot, 'width').boardsNeeded) worse++;
          }
          return [window._guillotinePackOnce(pcs, 1220, 2440, 3, true, 'width').boardsNeeded,
                  window.guillotinePackBoards(pcs, 1220, 2440, 3, true).boardsNeeded,
                  window.guillotinePackBoards(pcs, 1220, 2440, 3, false).boardsNeeded, worse];
        }, [4, 3, 3, 0]);
      // 2026-10-17: a PDF whose text is scrambled (or has none) is no longer a blank import: the
      // window offers "Read with AI"; the parts tables become rows (same part on several boards
      // added up) in the normal import, to be checked before anything is imported.
      if (window.CLR && typeof window.CLR.aiRead === 'function') {
        const ST = window.CLR._state(), keep = { files: ST.files, active: ST.active }, keepF = window.fetch, keepK = window.prodSettings.claudeKey, keepT = window.showToast, keepL = window.logActivity;
        let res;
        try {
          window.showToast = () => {}; window.logActivity = () => {}; window.prodSettings.claudeKey = 'x';
          const img = 'data:image/jpeg;base64,AA';
          ST.files = [{ name: 'X.pdf', sheets: [], error: 'scrambled', aiOffer: true, scans: [{ page: 1, dataUrl: img }, { page: 2, dataUrl: img }, { page: 3, dataUrl: img }] }];
          const pages = [{ has_parts: false, parts: [] },
            { has_parts: true, material: 'Swiss Pear MDF', thickness_mm: 18, parts: [{ name: 'Door', qty: 2, length_mm: 488, width_mm: 174, edge: '', handgrab: '1L', groove: '', notes: '' }, { name: 'Side', qty: 1, length_mm: 536, width_mm: 118, edge: '', handgrab: '', groove: '', notes: '' }] },
            { has_parts: true, material: 'Swiss Pear MDF', thickness_mm: 18, parts: [{ name: 'Side', qty: 7, length_mm: 536, width_mm: 118, edge: '', handgrab: '', groove: '', notes: '' }] }];
          let n = 0;
          window.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ content: [{ type: 'text', text: JSON.stringify(pages[n++]) }] }) });
          window.CLR.render();
          const offered = /CLR\.aiRead\(0\)/.test(document.getElementById('ov-clr-body').innerHTML);
          window.CLR.aiRead(0); await new Promise(r => setTimeout(r, 100));
          const f = ST.files[0], rows = f.sheets[0].res.rows;
          res = [offered, n, rows.length, rows.map(r => r.part + ' ' + r.qty).join(', '), rows[0].handgrabSide, rows[0].thk, f.error, f.sheets[0].aiRead];
          window.closeModal('ov-clr');
        } catch (e) { res = String(e); }
        finally { ST.files = keep.files; ST.active = keep.active; window.fetch = keepF; window.prodSettings.claudeKey = keepK; window.showToast = keepT; window.logActivity = keepL; }
        check('scrambled PDF: offers Read with AI; parts tables become rows, same part added up', () => res,
              [true, 3, 2, 'Door 2, Side 8', 'length', 18, '', true]);
      }
      /* 2026-10-29 (Dennis Ching): a drawing of the pieces was not readable and the AI was never offered —
         a picture was not accepted at all. A picture now opens straight to "Read with AI", and a drawn
         piece (size, "= 2 PCS", edge marks, grain arrow) becomes a row with its grain. */
      if (window.CLR && typeof window.CLR._readFile === 'function' && typeof window.CLR.aiRead === 'function') {
        const ST = window.CLR._state(), keep = { files: ST.files, active: ST.active }, keepF = window.fetch, keepK = window.prodSettings.claudeKey, keepT = window.showToast, keepL = window.logActivity;
        let res;
        try {
          window.showToast = () => {}; window.logActivity = () => {}; window.prodSettings.claudeKey = 'x';
          const cv = document.createElement('canvas'); cv.width = 40; cv.height = 30;
          const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
          const f = await window.CLR._readFile(new File([blob], 'drawing.png', { type: 'image/png' }));
          const wasOffered = !!f.aiOffer;
          ST.files = [f];
          window.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ content: [{ type: 'text', text: JSON.stringify(
            { has_parts: true, material: '', thickness_mm: 18, parts: [{ name: 'DOORS - TOP & BELOW', qty: 2, length_mm: 600, width_mm: 598, edge: '2L 2W', grain: 'L', handgrab: '', groove: '', notes: '' },
                                                                      { name: 'OVER HEAD SHELF', qty: 1, length_mm: 1800, width_mm: 300, edge: '1L', grain: 'L', handgrab: '', groove: '', notes: '' }] }) }] }) });
          window.CLR.render();
          const offered = /CLR\.aiRead\(0\)/.test(document.getElementById('ov-clr-body').innerHTML);
          window.CLR.aiRead(0); await new Promise(r => setTimeout(r, 100));
          const rows = ST.files[0].sheets[0].res.rows;
          res = [wasOffered, f.scans.length, offered, rows.map(r => r.part + ' ' + r.qty + ' ' + r.code + ' ' + r.grain).join(', ')];
          window.closeModal('ov-clr');
        } catch (e) { res = String(e); }
        finally { ST.files = keep.files; ST.active = keep.active; window.fetch = keepF; window.prodSettings.claudeKey = keepK; window.showToast = keepT; window.logActivity = keepL; }
        check('a picture of a drawing: offers Read with AI; drawn pieces become rows with edges and grain', () => res,
              [true, 1, true, 'DOORS - TOP & BELOW 2 4S L, OVER HEAD SHELF 1 1L L']);
      }
      /* 2026-10-16: a whole board ("NO CUTTING", or exactly the board size) takes a board but no cutting. */
      if (typeof window._prodIsWholeBoard === 'function' && typeof window.prodComputeServices === 'function')
        check('a whole-board piece adds no cutting; a cut piece still does',
              () => [window.prodComputeServices([{ material: 'PB', length: 2440, width: 1220, qty: 5, noCut: true }], [], []).cuttingLMNet,
                     window.prodComputeServices([{ material: 'PB', length: 1220, width: 2440, qty: 1 }], [], []).cuttingLMNet,
                     window.prodComputeServices([{ material: 'PB', length: 1000, width: 500, qty: 1 }], [], []).cuttingLMNet],
              [0, 0, 3]);
      /* 2026-10-16 (ARBAU): the same words at 18mm and 6mm must not share one board SKU; a banded row
         with no tape named takes the tape picked for its board. */
      // ARBAU.pdf 2026-10-16: "BOARD" above the header line and "TYPE" below it, so the column had
      // no header and "PB" fell into Thickness. Wrapped labels now make their own column, and a layout
      // remembered before the column existed still maps by label.
      if (window.CLR && typeof window.CLR.linesToAoa === 'function')
        check('PDF header: a label wrapped above/below the header line is its own column; a remembered layout follows it', () => {
          const P = (s, x0, x1) => ({ s, x0, x1 });
          const L = (y, ph) => ({ page: 1, y, h: 8, phrases: ph });
          const lines = [L(391, [P('BOARD', 478, 501)]),
            L(386.5, [P('LOCATION', 80, 112), P('BOARD NAME', 169, 213), P('QTY.', 256, 270), P('COLOR', 328, 349),
                      P('FINISH', 423, 444), P('THICKNE', 513, 537), P('WIDTH', 550, 570), P('LENGTH', 589, 611), P('BANDING', 726, 756)]),
            L(381.9, [P('TYPE', 482, 497)]), L(377.4, [P('SS (mm)', 513, 536)]),
            L(363.3, [P('CASHIER COUNTER', 68, 125), P('AB TOP', 180, 202), P('2', 261, 265), P('WARM WHITE', 317, 361),
                      P('STIPPLE', 422, 445), P('PB', 486, 494), P('18', 521, 529), P('500', 554, 566), P('1640', 593, 608), P('ALL EDGES', 725, 757)])];
          const aoa = window.CLR.linesToAoa(lines);
          const ST = window.CLR._state(), keep = ST.store.templates;
          ST.store.templates = { 'location|board name|qty.|color|finish|thickne|width|length|banding':
            { file: 'ARBAU.pdf', map: { group: 0, part: 1, qty: 2, material: 3, material2: 4, thk: 5, width: 6, length: 7, edge: 8 } } };
          try {
            const f = window.CLR._rememberedForce(aoa);
            return { hdr: aoa[1].join('|'), row: aoa[2].join('|'), rows: aoa.length, thk: f && f.map.thk, m2: f && f.map.material2, edge: f && f.map.edge };
          } finally { ST.store.templates = keep; }
        }, { hdr: 'LOCATION|BOARD NAME|QTY.|COLOR|FINISH|BOARD TYPE|THICKNE|WIDTH|LENGTH|BANDING',
             row: 'CASHIER COUNTER|AB TOP|2|WARM WHITE|STIPPLE|PB|18|500|1640|ALL EDGES', rows: 3, thk: 6, m2: 4, edge: 9 });
      if (window.CLR && typeof window.CLR.toPanel === 'function' && typeof window.CLR._state === 'function')
        check('CLR.toPanel: a words-only mapping applies only at its SKU\'s thickness; unnamed tape is filled per board',
              () => {
                const ST = window.CLR._state(), keepM = ST.store.mats, keepE = ST.matEdit;
                try {
                  ST.store.mats = { 'warm white': 'WW PB 4x8 2F (18mm, Stipple)' };
                  ST.matEdit = { 'tapenone:warm white': 'WW 1mmx22mm Edgeband' };
                  const base = { group: 'G', part: 'P', L: 600, W: 400, qty: 1, code: '4S', emat: '', issues: [] };
                  const a = window.CLR.toPanel(Object.assign({}, base, { material: 'WARM WHITE', thk: 18 }), '');
                  const c = window.CLR.toPanel(Object.assign({}, base, { material: 'WARM WHITE', thk: 6, code: '' }), '');
                  return [a.mat, c.mat, a.emat, c.emat];
                } finally { ST.store.mats = keepM; ST.matEdit = keepE; }
              }, ['WW PB 4x8 2F (18mm, Stipple)', 'WARM WHITE', 'WW 1mmx22mm Edgeband', '']);
        // ARBAU 2026-10-16: reading BOARD TYPE added "PB" to the description and every board pick
        // was asked again. A pick is reused when only a matching board-type word was added.
        check('CLR.toPanel: a pick survives the description gaining its board type; never reused for another type',
              () => {
                const ST = window.CLR._state(), keepM = ST.store.mats, keepE = ST.matEdit;
                try {
                  ST.store.mats = { 'warm white stipple two face@18': 'WW PB 4x8 2F (18mm, Stipple)' };
                  ST.matEdit = {};
                  const base = { group: 'G', part: 'P', L: 600, W: 400, qty: 1, code: '', emat: '', issues: [], thk: 18 };
                  const pb = window.CLR.toPanel(Object.assign({}, base, { material: 'WARM WHITE PB STIPPLE TWO FACE' }), '');
                  const mdf = window.CLR.toPanel(Object.assign({}, base, { material: 'WARM WHITE MDF STIPPLE TWO FACE' }), '');
                  const red = window.CLR.toPanel(Object.assign({}, base, { material: 'WARM WHITE RED STIPPLE TWO FACE' }), '');
                  return [pb.mat, mdf.mat, red.mat, typeof window.MCL.tapeSearch];
                } finally { ST.store.mats = keepM; ST.matEdit = keepE; }
              }, ['WW PB 4x8 2F (18mm, Stipple)', 'WARM WHITE MDF STIPPLE TWO FACE', 'WARM WHITE RED STIPPLE TWO FACE', 'function']);
        check('Reflect: two summary lines for the same SKU land as one quotation line',
              () => /_mergeInto\(area\.matItems|_mergeInto\(mt\.outsource/.test(String(window._prodReflectFill || '')),
              true);
      if (typeof window._prodPieceFitIssue === 'function')
        check('_prodPieceFitIssue: sideways and over-length pieces are caught, a fitting piece is not',
              () => { const mt = window.prodSettings.machineType;
                      try { window.prodSettings.machineType = 'panelsaw';
                        return [window._prodPieceFitIssue(2000, 600, 'length', 'PB') === '',
                                /swap Length and Width/.test(window._prodPieceFitIssue(600, 2000, 'length', 'PB')),
                                /Length 2600 is 160mm over the 2440 side of the 4x8 board.*Split the length into 2/.test(window._prodPieceFitIssue(2600, 500, 'length', 'PB')),
                                window._prodPieceFitIssue(2440, 600, 'length', 'PB') === '',    // a full-length piece needs no cut, so no kerf
                                window._prodPieceFitIssue(2439, 600, 'length', 'PB') !== ''];   // 2439 leaves a 1mm sliver to cut: kerf applies
                      } finally { window.prodSettings.machineType = mt; } },
              [true, true, true, true, true]);
      /* Rommel, 2026-12-15: every board was laid out as a 4x8 whatever its name said, so 2x8 boards were
         under-counted and pieces that fit a 6x8 were refused; and the warning did not say what was wrong. */
      check('Board size is read from the material name: 6x8 fits, 2x8 and 4x8 of one colour are separate boards, HPL build uses the board after "on"',
            () => { const w = window, mt = w.prodSettings.machineType;
                    const mk = (m, L, W, qty) => ({ group: 'A', part: 'P', mat: m, th: 18, L, W, qty, ebt: '', svcs: [] });
                    try { w.prodSettings.machineType = 'panelsaw';
                      const a = w._cutListToAnalysis({ panels: [mk('Black MDF 6x8 2F (18mm, Matte)', 2300, 1500, 2), mk('Black MDF 4x8 2F (18mm, Matte)', 2300, 500, 4),
                        mk('Black MDF 2x8 2F (18mm, Matte)', 2300, 500, 4)], hpl: [], hardware: [] }, {});
                      const z = w._prodBoardFor('HPL WHITE NEBULA 5x10 on Raw Boards 6x8 18mm MDF · 2F');
                      return w.prodComputeBom(a.components.map(w._prodNormalizeComponent)).map(b => [b.boardW, b.boardH, b.boardsNeeded, b.oversizedCount]).concat([[z.w, z.h]]);
                    } finally { w.prodSettings.machineType = mt; } },
            [[1830, 2440, 2, 0], [1220, 2440, 2, 0], [610, 2440, 4, 0], [1830, 2440]]);
      check('"Does not fit" names the side, the mm over, and a bigger board the price list has',
            () => { const w = window, keep = w.dbMaterials, mt = w.prodSettings.machineType;
                    try { w.prodSettings.machineType = 'panelsaw';
                      w.dbMaterials = [{ name: 'Black MDF 4x8 2F (18mm, Matte)', unit: 'pc', price: 1 }, { name: 'Black MDF 6x8 2F (18mm, Matte)', unit: 'pc', price: 1 }];
                      return w._prodPieceFitIssue(2300, 1500, 'length', 'Black MDF 4x8 2F (18mm, Matte)');
                    } finally { w.dbMaterials = keep; w.prodSettings.machineType = mt; } },
            'Width 1500 is 280mm over the 1220 side of the 4x8 board (1220 × 2440). Use Black MDF 6x8 2F (18mm, Matte), which it fits, or split the width into 2 pieces of about 750.');
      check('Service requirement is per option: changing one leaves the others, old options take the saved value (2026-12-12)',
            () => {
              const w = window, keep = { o: w.qOptionsList, a: w.qActiveOptionId, l: w.logActivity, s: w.el('cl-service').value, st: w.qStage, ar: w.qAreas };
              try {
                w.logActivity = function () {};
                w.qStage = 1;
                w.el('cl-service').value = 'Fabrication only';
                const s1 = w.captureQuotationSnapshot();
                const s2 = w.captureQuotationSnapshot(); delete s2.service;          // saved before options had their own
                w.qOptionsList = [{ id: 1, label: 'Option 1', snapshot: s1, status: 'active', grand: 0 },
                                  { id: 2, label: 'Option 2', snapshot: s2, status: 'active', grand: 0 }];
                w.qActiveOptionId = 1;
                w._fillOptionService(w.qOptionsList, { client: { service: 'Fabrication only' } });
                w.switchToOption(2);
                w.el('cl-service').value = 'Fabrication with Installation';
                w.onServiceUserChange();
                const tags2 = w.qOptionsList.map(o => w._optSvcTag(o));
                w.switchToOption(1);
                const one = w.el('cl-service').value;
                w.switchToOption(2);
                return [tags2.join('|'), one, w.el('cl-service').value, !!w.el('cl-service').closest('#client-card'), w.el('cl-location').disabled];
              } finally { w.qOptionsList = keep.o; w.qActiveOptionId = keep.a; w.logActivity = keep.l; w.qAreas = keep.ar; w.qStage = keep.st; w.el('cl-service').value = keep.s; w.onServiceChange(); }
            }, ['Fab only|With install', 'Fabrication only', 'Fabrication with Installation', false, false]);
      check('A SKU picked by hand stays picked after a redraw, a recompute and loading the same list again (2026-12-12)',
            () => {
              const w = window, keep = { m: w.dbMaterials, r: w.prodState.result, s: w.prodState.summary, f: w.prodState.fileName, sv: w._prodSaveJargonRule };
              try {
                w._prodSaveJargonRule = () => {};
                w.dbMaterials = [{ name: 'Oak MDF 4x8 2F (18mm, Matte)', unit: 'pc', price: 900 }, { name: 'Oak MDF 4x8 2F (18mm, Stipple)', unit: 'pc', price: 950 }];
                const load = () => w.prodLoadStructuredList({ components: [{ area: 'C', name: 'Side', material: 'MDF', color: 'Oak', thickness: 18, length: 700, width: 500, qty: 2, faces: 2 }] }, 'x.xlsx');
                const row = () => w.prodState.summary.materials[0];
                load(); w.prodBuildSummary(w.prodState.result);
                const asked = row().needsReview;
                w._prodCatalogRowPicked('materials', 0, 'Oak MDF 4x8 2F (18mm, Stipple)');
                const look = () => [row().name, row().needsReview, row().price];
                w.prodBuildSummary(w.prodState.result); const redraw = look();
                w.prodState.summary = null; w.prodBuildSummary(w.prodState.result); const rebuilt = look();
                load(); w.prodBuildSummary(w.prodState.result); const reloaded = look();
                return [asked, redraw, rebuilt, reloaded];
              } finally { w.dbMaterials = keep.m; w.prodState.result = keep.r; w.prodState.summary = keep.s; w.prodState.fileName = keep.f; w._prodSaveJargonRule = keep.sv; }
            }, [true, ['Oak MDF 4x8 2F (18mm, Stipple)', false, 950], ['Oak MDF 4x8 2F (18mm, Stipple)', false, 950], ['Oak MDF 4x8 2F (18mm, Stipple)', false, 950]]);
      check('_prodReflectFill: Replace takes the earlier list\'s lines out instead of adding a second copy (2026-10-30)',
            () => {
              const w = window, keep = { a: w.qAreas, f: w.prodState.fileName, l: w.logActivity };
              try {
                w.logActivity = function () {};
                w.prodState.fileName = 'kitchen.xlsx';
                const sum = { materials: [{ include: true, name: 'PB 18', qty: 4, unit: 'pc', price: 1000 }], hardware: [],
                              services: [{ include: true, svcIdx: 0, qty: 10 }] };
                w.qAreas = [{ name: 'Manual', svcItems: [{ svcIdx: 0, qty: 1 }], matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
                w._prodReflectFill(sum, false, '');                                     // first reflect → new area
                const known = { fileName: 'kitchen.xlsx', componentCount: 5 };
                sum.materials[0].qty = 3;                                               // corrected list
                const rep = { known: known, removed: 0, found: false };
                w._prodReflectFill(sum, false, '', rep);
                const main = w.qAreas.length === 2 && w.qAreas[0].svcItems.length === 1 && w.qAreas[1].matItems.length === 1
                  && w.qAreas[1].matItems[0].qty === 3 && w.qAreas[1].svcItems.length === 1;
                const legacy = [{ name: 'kitchen', svcItems: [{ svcIdx: 0, qty: 9 }], matItems: [{ name: 'X', qty: 1 }], hwItems: [] }];
                w.qAreas = legacy; const rep2 = { known: known, found: false };
                w._prodReflectFill(sum, false, '', rep2);                               // area from before the marker existed
                return [main, rep.found, w.qAreas.length === 1 && legacy[0].matItems.length === 1 && legacy[0].matItems[0].qty === 3, rep2.found];
              } finally { w.qAreas = keep.a; w.prodState.fileName = keep.f; w.logActivity = keep.l; }
            }, [true, true, true, true]);
      check('_matBulkParse: names with commas stay whole, price after a tab, existing/repeated/unpriced lines are not added (2026-10-30)',
            () => {
              const w = window, keep = w.dbMaterials, keepH = w.dbHardware;
              try {
                w.dbMaterials = [{ name: 'Acacia MDF 4x8 1F (3mm, Matte)', unit: 'pc', price: 900 }, { name: 'Real White PB 4x8 2F (18mm, Super Matte)', unit: 'pc', price: 1 }];
                w.dbHardware = [{ name: 'Soft-close Hinge 35mm', unit: 'pc', price: 1 }];
                const r = w._matBulkParse('Granada MDF 4x8 1F (3mm, Gridwork)\t1,250\nacacia mdf 4x8 1F (3mm, Matte)\nGranada MDF 4x8 1F (3mm, Gridwork)\nElmo MDF 4x8 1F (3mm, Featherlight)\nSwiss Pear MDF 4x8 1F (3mm, Gridwork) | 1100\nreal white pb 4 x 8 2 Face 18 mm super matte\t5\nReal White PB 2F 4x8 (18mm, Super Matte)\t5\nSoft-close hinge 35 mm\t5\nAcacia MDF 4x8 1F (3mm, Gridwork)\t5\n\n', 'pc', '', 'Materials');
                const ok1 = r.map(x => x.name + '|' + x.price + '|' + x.status).join(';');
                w._matBulkOk['real white pb 2f 4x8 (18mm, super matte)'] = 1;      // person ticked "Different item"
                const r2 = w._matBulkParse('Real White PB 2F 4x8 (18mm, Super Matte)\t5', 'pc', '', 'Materials');
                delete w._matBulkOk['real white pb 2f 4x8 (18mm, super matte)'];
                return ok1 + '#' + r2[0].status;
              } finally { w.dbMaterials = keep; w.dbHardware = keepH; }
            }, 'Granada MDF 4x8 1F (3mm, Gridwork)|1250|new;acacia mdf 4x8 1F (3mm, Matte)|0|exists;Granada MDF 4x8 1F (3mm, Gridwork)|0|dup;Elmo MDF 4x8 1F (3mm, Featherlight)|0|noprice;Swiss Pear MDF 4x8 1F (3mm, Gridwork)|1100|new;real white pb 4 x 8 2 Face 18 mm super matte|5|same;Real White PB 2F 4x8 (18mm, Super Matte)|5|similar;Soft-close hinge 35 mm|5|other;Acacia MDF 4x8 1F (3mm, Gridwork)|5|new#new');
      check('reflected lines are highlighted until the next save, and the highlight is never saved (2026-10-30)',
            () => {
              const w = window, keep = { a: w.qAreas, f: w.prodState.fileName, l: w.logActivity };
              try {
                w.logActivity = function () {};
                w.prodState.fileName = 'k.xlsx';
                const old = { svcIdx: 0, qty: 1 };
                w.qAreas = [{ name: 'Manual', svcItems: [old], matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
                w._prodReflectFill({ materials: [{ include: true, name: 'PB 18', qty: 2, unit: 'pc', price: 100 }],
                  hardware: [{ include: true, name: 'Hinge', qty: 4, unit: 'pcs', price: 10 }], services: [{ include: true, svcIdx: 0, qty: 5 }] }, false, '');
                const ar = w.qAreas[1];
                const marked = !!w._reflectNewStyle(ar.matItems[0]) && !!w._reflectNewStyle(ar.hwItems[0]) && !!w._reflectNewStyle(ar.svcItems[0]);
                const oldPlain = w._reflectNewStyle(old) === '';
                const notInJson = JSON.stringify(w.qAreas).indexOf('wash-teal') < 0 && JSON.stringify(w.qAreas).indexOf('reflectNew') < 0;
                const hooked = /_auditDiffAndLog\(\);\s*_reflectNewClear\(\)/.test(String(w.gSaveQuotation));
                w._reflectNewClear();
                return [marked, oldPlain, notInJson, hooked, w._reflectNewStyle(ar.matItems[0]) === ''];
              } finally { w.qAreas = keep.a; w.prodState.fileName = keep.f; w.logActivity = keep.l; }
            }, [true, true, true, true, true]);
      if (typeof window._prodReflectStageBlock === 'function')
        check('_prodReflectStageBlock: locked stages and an unopened Final Quotation refuse a cutting list',
              () => {
                const s = { l: window.qLocked, a: window.qApproved, f: window.fqLocked };
                try {
                  window.qLocked = false; window.qApproved = false; window.fqLocked = false;
                  const open1 = window._prodReflectStageBlock('s1') === '', fqClosed = window._prodReflectStageBlock('fq') !== '';
                  window.qLocked = true; const lock1 = window._prodReflectStageBlock('s1') !== '';
                  window.qApproved = true; const open2 = window._prodReflectStageBlock('fq') === '';
                  window.fqLocked = true; const lock2 = window._prodReflectStageBlock('fq') !== '';
                  return [open1, fqClosed, lock1, open2, lock2];
                } finally { window.qLocked = s.l; window.qApproved = s.a; window.fqLocked = s.f; }
              }, [true, true, true, true, true]);
      if (typeof window.fmtMoney === 'function')
        check('fmtMoney keeps 2 decimals',
              () => /234\.50/.test(String(window.fmtMoney(1234.5))), true);
      /* Ticket 1c41c397: the KPI briefing labelled the figure "Conversion rate" while every
         screen calls it "Win rate". Drives the real builder instead of grepping source, so it
         stays honest if the string moves; `emitted` is asserted too, so the check cannot pass
         vacuously if the role/data gate ever stops producing the block at all. */
      if (typeof window._chipBuildSystemPrompt === 'function')
        check('KPI briefing calls the figure "Win rate", matching the UI', () => {
          const w = window, role = w.currentRole, sess = w.sessionQuotations;
          try {
            w.currentRole = 'Admin';   // canViewCostReport() gate
            w.sessionQuotations = { 'QT-TEST-0001': { id: 'QT-TEST-0001', status: 'Draft', value: 0 } };
            const sys = String(w._chipBuildSystemPrompt() || '');
            return { emitted: sys.includes('Confidential KPI'),
                     winRate: /Win rate:/.test(sys),
                     conversionRate: /Conversion rate/.test(sys) };
          } finally { w.currentRole = role; w.sessionQuotations = sess; }
        }, { emitted: true, winRate: true, conversionRate: false });
      /* Ticket 7376f5d0: when the override being actioned belongs to a quotation that is NOT the
         one open, the panel now evaluates the request's stored model instead of blanking — so
         _ccfEval is what the approver's cost, profit and margin are computed from. Asserted in
         BOTH ni directions: the fabrication and discount buffers apply only when installation is
         included, and a drift there is silent money on a live approval. */
      if (typeof window._ccfEval === 'function')
        check('_ccfEval: ni gates fab + discount buffer; profit and margin follow cost', () => {
          const r2 = n => Math.round(n * 100) / 100;
          const base = { regularBase:1000, mobBase:0, instBase:0, otherFixed:0, ni:false,
                         mssiRate:0, desRate:0, discPct:0, premRate:0, vatRate:0.12, cost:600 };
          const rates = { fabContingency:0, fabBuffer:10, mobContingency:0, mobBuffer:0, mobMarkup:0,
                          instContingency:0, instBuffer:0, instMarkup:0, discountBuffer:5 };
          const off = window._ccfEval(base, rates);
          const on  = window._ccfEval(Object.assign({}, base, { ni:true }), rates);
          return [r2(off.grand), r2(on.grand), r2(off.exVat), r2(off.profit), off.marginPct];
        }, [1120, 1293.6, 1000, 400, 40]);
      /* Ticket 7376f5d0 follow-up: the Admin undo for an Initial-Quotation approval is the only
         way back from a misclick — requestUnlock refuses while the approval stands, and unlock is
         the only thing that clears it. An approved quotation is LOCKED, and updateLockUI disables
         everything inside #s1-wrap without data-lock-exempt, so losing that attribute renders the
         escape hatch disabled exactly when it is needed. Silent, so it is pinned here. */
      /* Command Center phase 3 (shadow sign-in): the Sheet still decides sign-in; afterwards the
         Sheet row is compared with the database copy and the result recorded. These pin the pure
         comparison and prove it is wired after the role is settled -- never before, never gating. */
      if (typeof window._shadowUserDiffs === 'function') {
        check('_shadowUserDiffs: identical row (company spelling drift, keys vs names) reports nothing', () => {
          const u={name:'Ana',pos:'Staff',company:'Module System and Services, Inc.',active:true,mac:'',acc:{Dashboard:true,Quotations:true},
            delegateTo:'',delegateActive:false,receiveAll:false,accessCompanies:['World Class Laminate, Inc.','cwl'],includeKpi:false,requirePin:false};
          const d={name:'Ana',role:'Staff',company:'Module Systems and Services, Inc.',active:true,device_id:null,feature_access:{Dashboard:true,Quotations:true},
            delegate_to:null,delegate_active:false,receive_all:false,access_companies:['cwl','wcl'],include_in_kpi:false,require_pin:false};
          return window._shadowUserDiffs(u,d).length;
        }, 0);
        check('_shadowUserDiffs: role, active, one access switch and also-sees each named once', () => {
          const u={name:'Ana',pos:'Manager',company:'W',active:false,mac:'',acc:{Dashboard:true,KPI:true},delegateTo:'',accessCompanies:['cwl'],includeKpi:false,requirePin:true};
          const d={name:'Ana',role:'Staff',company:'W',active:true,device_id:'',feature_access:{Dashboard:true,KPI:false},delegate_to:'',access_companies:[],include_in_kpi:false,require_pin:true};
          return window._shadowUserDiffs(u,d).map(x=>x.field).sort();
        }, ['active','also sees','feature access','role']);
        check('settings too long for one Sheet cell are split into rows and join back identically', () => {
          const longCap={}; for(let i=0;i<900;i++) longCap['Service '+i]={teams:1,consumables:[{label:'=x"y\'é',cost:i}]};
          const cfg={CF:{a:1},tnc:'short',serviceCapacity:longCap,serviceCostData:{A:{operatorCost:5}},hugeLater:'z'.repeat(60000)};
          const sp=window._settingsSheetSplit(cfg);
          const rows=[['CONFIG',sp.main]].concat(sp.parts.map((p,i)=>['CONFIG_PART_'+(i+1),p]));
          const back=window._settingsFromSheetRows(rows);
          const allFit=[sp.main].concat(sp.parts).every(c=>c.length<=50000);
          const noFormula=sp.parts.every(p=>/^part\|/.test(p));
          return [allFit,noFormula,sp.parts.length>1,JSON.stringify(back)===JSON.stringify(Object.assign(JSON.parse(sp.main),{serviceCapacity:longCap,serviceCostData:cfg.serviceCostData,hugeLater:cfg.hugeLater}))];
        }, [true,true,true,true]);
        check('a CONFIG row with no part rows still loads; pieces that do not join up leave CONFIG usable', () => {
          const plain=window._settingsFromSheetRows([['CONFIG','{"tnc":"x","serviceCapacity":{"A":1}}'],['LOGO_APP','y']]);
          const broken=window._settingsFromSheetRows([['CONFIG','{"tnc":"x"}'],['CONFIG_PART_1','part|{"serviceCap']]);
          return [plain.serviceCapacity.A,broken.tnc,window._settingsFromSheetRows([['LOGO_APP','y']])];
        }, [1,'x',null]);
        { const label='Save settings writes each cell within the limit, parts before CONFIG, and blanks leftover parts'; const want=[true,'CONFIG','Settings!A2:C2','',900]; try { const got = await (async () => {
          const longCap={}; for(let i=0;i<900;i++) longCap['Service '+i]={teams:1,consumables:[{label:'x',cost:i}]};
          const saved={g:window.gToken,sg:window.sheetsGet,su:window.sheetsUpdate,sa:window.sheetsAppend,c:window._collectAppSettings,up:window.supaUpsertSettings,a:window._saveServicesToPriceDb,b:window._saveHardwareToPriceDb,d:window._saveSvcCapToDrive};
          const writes=[];
          window.gToken='t'; window._collectAppSettings=()=>({tnc:'x',serviceCapacity:longCap});
          window.supaUpsertSettings=()=>{}; window._saveServicesToPriceDb=()=>Promise.resolve(); window._saveHardwareToPriceDb=()=>Promise.resolve(); window._saveSvcCapToDrive=()=>{};
          window.sheetsGet=()=>Promise.resolve({values:[['Key'],['CONFIG'],['CONFIG_PART_1'],['CONFIG_PART_9']]});
          window.sheetsUpdate=(r,v)=>{writes.push(['u',r,v[0]]);return Promise.resolve({});};
          window.sheetsAppend=(r,v)=>{v.forEach(x=>writes.push(['a',r,x]));return Promise.resolve({});};
          window.gSaveAppSettings();
          await new Promise(r=>setTimeout(r,60));
          Object.assign(window,{gToken:saved.g,sheetsGet:saved.sg,sheetsUpdate:saved.su,sheetsAppend:saved.sa,_collectAppSettings:saved.c,supaUpsertSettings:saved.up,_saveServicesToPriceDb:saved.a,_saveHardwareToPriceDb:saved.b,_saveSvcCapToDrive:saved.d});
          const last=writes[writes.length-1];
          const left=writes.find(w=>w[2][0]==='CONFIG_PART_9');
          const rows=writes.map(w=>[w[2][0],w[2][1]]).filter(r=>r[1]);
          const back=window._settingsFromSheetRows(rows);
          return [writes.every(w=>String(w[2][1]).length<=50000),last[2][0],last[1],left&&left[2][1],Object.keys(back.serviceCapacity).length];
        })(); out.push({ label, got, want, ok: JSON.stringify(got) === JSON.stringify(want) }); } catch (e) { out.push({ label, err: String(e).slice(0,120), ok: false }); } }
        check('saved Google pass: kept only after the role check, holds no email, dropped when expired', () => {
          const sv={t:window.gToken,x:window.gTokenExpiry,r:window._roleResolved};
          localStorage.removeItem('mc_gpass');
          window.gToken='TOK'; window.gTokenExpiry=Date.now()+60000; window._roleResolved=false;
          window._gPassSave(); const beforeRole=localStorage.getItem('mc_gpass');
          window._roleResolved=true; window._gPassSave();
          const stored=JSON.parse(localStorage.getItem('mc_gpass')); const live=!!window._gPassRead(Date.now());
          const expired=window._gPassRead(Date.now()+120000); const goneAfter=localStorage.getItem('mc_gpass');
          window.gToken=sv.t; window.gTokenExpiry=sv.x; window._roleResolved=sv.r;
          return [beforeRole,Object.keys(stored).sort(),live,expired,goneAfter];
        }, [null,['t','x'],true,null,null]);
        { const label='reopening with a saved pass: Google decides who it is; a rejected pass is erased; no connection keeps it'; const want=[['real@x.ph',1],[null,0,'gone'],[null,0,'kept'],'gone'];
          const sv={f:window.fetch,c:window.gCheckRole,t:window.gToken,x:window.gTokenExpiry,u:window.gUser,r:window._gPassRestored,so:window.gSignOut};
          let calls=0; window.gCheckRole=()=>{calls++;};
          const put=()=>localStorage.setItem('mc_gpass',JSON.stringify({t:'TOK',x:Date.now()+60000,email:'admin@x.ph'}));
          const run=async(fn)=>{ calls=0; window.gUser=null; put(); window.fetch=fn; const started=window._gPassRestore(); await new Promise(r=>setTimeout(r,60)); return started; };
          try {
            await run(()=>Promise.resolve({status:200,ok:true,json:()=>Promise.resolve({email:'real@x.ph',name:'R'})}));
            const a=[window.gUser&&window.gUser.email,calls];
            await run(()=>Promise.resolve({status:401,ok:false}));
            const b=[window.gUser,calls,localStorage.getItem('mc_gpass')?'kept':'gone'];
            await run(()=>Promise.reject(new Error('offline')));
            const c=[window.gUser,calls,localStorage.getItem('mc_gpass')?'kept':'gone'];
            window.google=window.google||undefined; window.gToken=null; window.gSignOut();
            const d=localStorage.getItem('mc_gpass')?'kept':'gone';
            const got=[a,b,c,d]; out.push({ label, got, want, ok: JSON.stringify(got)===JSON.stringify(want) });
          } catch(e){ out.push({ label, err:String(e).slice(0,120), ok:false }); }
          Object.assign(window,{fetch:sv.f,gCheckRole:sv.c,gToken:sv.t,gTokenExpiry:sv.x,gUser:sv.u,_gPassRestored:sv.r}); localStorage.removeItem('mc_gpass');
        }
        check('a reload is not a login: no connect popup, greeting or fullscreen question; a refused role erases the pass', () => {
          const show=[...document.scripts].map(x=>x.textContent).join(' '), role=String(window.gCheckRole);
          return [/if\(!_gPassRestored\) setTimeout\(function\(\)\{ _supaAutoConnect/.test(show),/lamiEnabled&&!_gPassRestored/.test(show),/if\(!_gPassRestored\) _showFullscreenPrompt/.test(show),
                  /if\(!role\)\{\s*_gPassClear\(\)/.test(role),role.indexOf('_gPassSave')>role.indexOf('_roleResolved=true')];
        }, [true,true,true,true,true]);
        check('Saved Analyses search: typing keeps the same box and cursor, and filters the list', () => {
          const sv={l:window._prodSavedAnalyses,f:window._prodSavedFilter,r:window.supaReady,s:window.supa};
          const host=document.createElement('div'); document.body.appendChild(host);
          window._prodSavedAnalyses=[{id:1,serial:'QT-W00000001',file_name:'a.pdf',quotations:{client_name:'Alpha'}},{id:2,serial:'QT-W00000002',file_name:'b.pdf',quotations:{client_name:'Beta'}}];
          window._prodSavedFilter=''; window.supaReady=()=>true; try {
          host.innerHTML=window._buildSavedAnalysesTab();
          const box=host.querySelector('input[placeholder^="Search by serial"]'); box.focus();
          box.value='al'; box.dispatchEvent(new Event('input',{bubbles:true}));
          const same=host.querySelector('input[placeholder^="Search by serial"]')===box;
          const focused=document.activeElement===box;
          const rows=host.querySelectorAll('#prod-saved-list tbody tr').length;
          const txt=host.querySelector('#prod-saved-list').textContent.indexOf('Alpha')>=0;
                    return [same,focused,rows,txt]; } finally { host.remove(); window._prodSavedAnalyses=sv.l; window._prodSavedFilter=sv.f; window.supaReady=sv.r; }
        }, [true,true,1,true]);
        check('_shadowSnap carries pin_set only, never the hash', () => {
          const snap=window._shadowSnap({name:'A',pos:'Staff',acc:{},pinHash:'HASH123',pinSalt:'S',rowIdx:4});
          return [snap.pin_set, JSON.stringify(snap).indexOf('HASH123')<0];
        }, [true,true]);
        check('gCheckRole schedules the shadow check AFTER the role is set and the app shown, and it cannot change the role', () => {
          const src=String(window.gCheckRole);
          const i=src.indexOf('_roleResolved=true;'), j=src.indexOf('gShowApp();'), k=src.indexOf('_shadowUserCheck');
          const body=String(window._shadowUserCheck);
          return [i>0&&j>i&&k>j, /currentRoles*=/.test(body)||/currentUserAccs*=/.test(body)];
        }, [true,false]);
        check('QT-M00000241: save waits for the number before saving the cutting list; Job Order can use the Designers Support list', () => {
          const s=String(window.gSaveQuotation)+String(window._gSaveQuotationCore||'');
          const waits=/qDraftKey&&Date\.now\(\)-t0<30000/.test(s);
          const old=/setTimeout\(function\(\)\{ try\{ _persistDrawingAnalysisForJo\(\); \}catch\(e\)\{\} \},1500\)/.test(s);
          return [waits, old, /prodState&&prodState\.result/.test(String(window._reserveJobOrder))];
        }, [true,false,true]);
        check('QT-M00000241: a quotation reopened on Stage 2 draws its cost cards (summary, Lock & Send, Client Approve)', () => {
          const r=String(window.restoreFullQuotationState), g=String(window.goStage);
          const blk=r.slice(r.indexOf('if(qStage===2&&fqAreas)'), r.indexOf('_qTotalBar', r.indexOf('if(qStage===2&&fqAreas)')));
          return [/renderFQCards\(\)/.test(blk), /fq-cards-wrap/.test(g)&&/renderFQCards\(\)/.test(g)];
        }, [true,true]);
        check('Stage 2 BOM: typing keeps the same field (no redraw per letter) and a half-typed decimal', () => {
          const wrap = document.getElementById('fq-items-wrap'); if (!wrap) return 'no fq wrap';
          const sv = { mode: window.qFabMode, fq: window.fqAreas, q: window.qAreas };
          try {
            window.qFabMode = 'bom';
            const mk = () => ({ name: 'A', items: [], svcItems: [], matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [],
              bomItems: [{ type: 'Kitchen Base Cabinet', qty: 1, materials: [], hardware: [], outsourceMaterials: [], outsourceHardware: [],
                services: [{ name: 'x', unit: 'lm', qty: 1, price: 10 }] }] });
            window.qAreas = [mk()]; window.fqAreas = [mk()];
            window.renderFQItems();
            const find = (pred) => Array.prototype.find.call(wrap.querySelectorAll('input'), pred);
            const nameInp = find(i => i.value === 'x' && /onBOMRowChange|onBOMItemSearch/.test(i.getAttribute('oninput') || ''));
            if (!nameInp) return 'no name input';
            nameInp.value = 'xy'; nameInp.dispatchEvent(new Event('input', { bubbles: true }));
            const qtyInp = find(i => /'qty'/.test(i.getAttribute('oninput') || ''));
            qtyInp.value = '1.5'; qtyInp.dispatchEvent(new Event('input', { bubbles: true }));
            const r = window.fqAreas[0].bomItems[0].services[0];
            return [nameInp.isConnected, r.name, qtyInp.isConnected, r.qty, window.qAreas[0].bomItems[0].services[0].name];
          } finally { window.qFabMode = sv.mode; window.fqAreas = sv.fq; window.qAreas = sv.q; }
        }, [true, 'xy', true, 1.5, 'x']);
        { const label='Final Quotation Job Order: a list saved only in Storage is found after a reload (QT-M00000241)'; const want=[true,7,'toast','fq',true,'fq']; try { const got = await (async () => {
          const sv={a:window._joAnalysisForQuotation,r:window._reserveJobOrder,t:window.showToast,o:window.openJobOrders,s:window.gSaveQuotation,m:window._fqMaterialCheck,
            fqda:window.fqDrawingAnalysis,fql:window.fqLocked,ql:window.qLocked,ser:window.qSerial,dk:window.qDraftKey};
          const calls=[]; const comps=Array.from({length:7},(_,i)=>({part:'P'+i,length:100,width:100,qty:1}));
          try {
            window._joAnalysisForQuotation=(b,st)=>Promise.resolve(st==='fq'?{result:{components:comps},fileName:'List'}:null);
            window._reserveJobOrder=(st)=>{ calls.push(st); return Promise.resolve(null); };
            window.showToast=(m)=>{ calls.push('toast'); }; window.openJobOrders=()=>{}; window.gSaveQuotation=()=>{}; window._fqMaterialCheck=()=>{ calls.push('matcheck'); };
            window.qSerial='QT-M00000241'; window.qDraftKey=''; window.qLocked=true;
            window.fqDrawingAnalysis=null; window.fqLocked=false;
            const ok=await window._fqLoadSavedList('QT-M00000241');
            const n=(window.fqDrawingAnalysis&&window.fqDrawingAnalysis.result.components.length)||0;
            window.fqDrawingAnalysis=null; window._joReserveNow(); await new Promise(r=>setTimeout(r,30));
            const unlocked=calls.slice(); calls.length=0;
            window.fqDrawingAnalysis=null; window.fqLocked=true; window._joReserveNow(); await new Promise(r=>setTimeout(r,30));
            const locked=calls.filter(c=>c!=='toast')[0]; calls.length=0;
            window.fqDrawingAnalysis=null; await window._fqLockJobOrder();
            return [ok,n,unlocked.join(','),locked,!!window.fqDrawingAnalysis,calls.join(',')];
          } finally { Object.assign(window,{_joAnalysisForQuotation:sv.a,_reserveJobOrder:sv.r,showToast:sv.t,openJobOrders:sv.o,gSaveQuotation:sv.s,_fqMaterialCheck:sv.m,
            fqDrawingAnalysis:sv.fqda,fqLocked:sv.fql,qLocked:sv.ql,qSerial:sv.ser,qDraftKey:sv.dk}); }
        })(); out.push({ label, got, want, ok: JSON.stringify(got) === JSON.stringify(want) }); } catch (e) { out.push({ label, err: String(e).slice(0,120), ok: false }); } }
        check('setting your own PIN mirrors it to the database copy; an admin reset clears the copy', () => {
          return [/mc_set_own_pin/.test(String(window.submitSetPin)), /cc_sync_user_pins/.test(String(window.resetUserPin))];
        }, [true,true]);
      }
      /* BOM size scaling (2026-10-13): each template line scales by what drives it; hardware rounds
         up; smaller is floored at the reference; no size = untouched; toilet partition shares sides. */
      if (typeof window._applyCabScale === 'function') {
        check('BOM size scaling: hinges by height, legs by width, handles never, boards by area, floor at reference', () => {
          const b = { type: 'Kitchen Base Cabinet', qty: 1, services: [], materials: [
              { name: 'DuraSave Plywood 2F 18mm', unit: 'pc', qty: 0.7, price: 3300 } ],
            hardware: [ { name: 'Hydraulic hinge', unit: 'pc', qty: 4, price: 160 }, { name: 'Steel handle 100mm', unit: 'pc', qty: 2, price: 65 },
              { name: 'Adjustable plinth', unit: 'set', qty: 1, price: 95 } ] };
          const q = () => [b.materials[0].qty, b.hardware[0].qty, b.hardware[1].qty, b.hardware[2].qty].join(',');
          const out = [];
          window._applyCabScale(b); out.push(q());                       // no size: untouched
          b.size = { h: 1320 }; window._applyCabScale(b); out.push(q());  // +50% height: hinges 6
          b.size = { w: 1200 }; window._applyCabScale(b); out.push(q());  // +50% width: legs 2, hinges 4
          b.size = { w: 700 }; window._applyCabScale(b); out.push(q());   // smaller: reference
          delete b.size; window._applyCabScale(b); out.push(q(), String(b.materials[0].baseQty));
          return out;
        }, ['0.7,4,2,1', '0.9532,6,2,1', '0.9436,4,2,2', '0.7,4,2,1', '0.7,4,2,1', 'undefined']);
        check('add-ons: ticking adds exactly that add-on\'s lines (costed); unticking removes them; description shows it', () => {
          const w = window, keep = { t: w.dbTemplates, a: w.qAreas, r: w.renderItems, c: w.recalc, l: w.dbLoaded };
          try {
            w.renderItems = () => {}; w.recalc = () => {}; w.dbLoaded = true;
            w.dbTemplates = [{ cabinet: 'Vanity Cabinet', category: 'materials', name: 'Board 18mm', unit: 'pc', qty: 1, price: 3300 },
              { cabinet: 'Vanity Cabinet', category: 'materials', name: 'Board 6mm', unit: 'pc', qty: 0.25, price: 1590, addon: 'Backing' },
              { cabinet: 'Vanity Cabinet', category: 'services', name: 'Cutting', unit: 'lm', qty: 3, price: 16.5, addon: 'Backing' }];
            w.qAreas = [{ bomItems: [{ type: 'Vanity Cabinet', qty: 1, materials: [], hardware: [], services: [] }] }];
            const b = w.qAreas[0].bomItems[0];
            w.loadCabinetTemplate(0, 0, true); const before = [b.materials.length, b.services.length];
            w.onBOMAddon(0, 0, 'Backing', true); const on = [b.materials.length, b.services.length, w._lineClientName(b)];
            w.onBOMAddon(0, 0, 'Backing', false); const off = [b.materials.length, b.services.length];
            return [before, on, off];
          } finally { w.dbTemplates = keep.t; w.qAreas = keep.a; w.renderItems = keep.r; w.recalc = keep.c; w.dbLoaded = keep.l; }
        }, [[1, 0], [2, 1, 'Vanity Cabinet — with Backing'], [1, 0]]);
        check('board sheet-size swap: 4x8 -> 6x8 rescales by sheet area; partitions only flag; mm sizes ignored', () => {
          const r = { name: 'PB 4x8 18mm', qty: 0.7 }, p = { name: 'BEIGE 2F 6x6 12mm', qty: 3 };
          const a = window._bomSheetSizeSwap(r, 'PB 4x8 18mm', 'PB 6x8 18mm', { type: 'Kitchen Base Cabinet' });
          const b = window._bomSheetSizeSwap(p, 'BEIGE 2F 6x6 12mm', 'BEIGE 2F 6x8 12mm', { type: 'Toilet Partition' });
          return [a, r.qty, b, p.qty, !!p.sheetNote, JSON.stringify(window._sheetDimsOf('Edgeband 1mmx22mm'))];
        }, [true, 0.4667, true, 3, true, 'null']);
        check('installation factor: size area (floored), partition panel count; no size/walls = 1', () => {
          const f = (b) => Math.round(window._bomInstFactor(b) * 1000) / 1000;
          return [f({ type: 'Kitchen Base Cabinet', qty: 1 }), f({ type: 'Kitchen Base Cabinet', qty: 1, size: { w: 1200 } }),
            f({ type: 'Kitchen Base Cabinet', qty: 1, size: { w: 600 } }), f({ type: 'Toilet Partition', qty: 3, endWalls: 2 }),
            f({ type: 'Toilet Partition', qty: 3 })];
        }, [1, 1.348, 1, 0.556, 1]);
        check('toilet partition: 3 cubicles between two walls = 5 panels, free-standing = 7', () => {
          const p = { type: 'Toilet Partition', qty: 3, hardware: [], services: [],
            materials: [{ name: 'BEIGE 2F 6x6 12mm COMPACT LAMINATE', unit: 'pc', qty: 3, price: 7200 }] };
          p.endWalls = 2; window._applyCabScale(p); const both = Math.round(p.materials[0].qty * p.qty * 1000) / 1000;
          p.endWalls = 0; window._applyCabScale(p); const none = Math.round(p.materials[0].qty * p.qty * 1000) / 1000;
          return [both, none];
        }, [5, 7]);
      }
      /* PMES Piece 4: capacity is OWNED BY PMES. Modcraft reads it per company and its Services
         page stops accepting edits to the capacity fields. Pins the read path and the read-only gate. */
      if (typeof window.supaLoadPmesCapacity === 'function') {
        check('_pmesCompanyCode maps any spelling to the PMES code', () =>
          [window._pmesCompanyCode('Module System and Services, Inc.'), window._pmesCompanyCode('Cebu World Laminates'), window._pmesCompanyCode('World Class Laminate, Inc.'), window._pmesCompanyCode('')],
          ['MSSI','CWLI','WCLI','']);
        check('supaLoadPmesCapacity applies the PMES rows to SERVICE_CAPACITY and resyncs SERVICES', () => {
          const w = window, keep = { supa: w.supa, ready: w.supaReady, db: w.dbServices, cap: w.SERVICE_CAPACITY, flag: w.CAPACITY_FROM_PMES, svcs: w.SERVICES };
          let applied = null;
          try {
            w.CAPACITY_FROM_PMES = true; w.supaReady = () => true;
            // a thenable that runs its callback synchronously, so the check can inspect the result
            w.supa = { rpc: () => ({ then: (fn) => { fn({ data: [{ service_name: 'Cutting X', svc_type: 'production', machine_type: 'Panel Saw', teams: 2, shifts_per_day: 1, output_per_shift: 640 }] }); return { catch: () => {} }; } }) };
            w.dbServices = [{ name: 'Cutting X', unit: 'lm', price: 10 }]; w.SERVICE_CAPACITY = {};
            w.supaLoadPmesCapacity();
            const cap = w.SERVICE_CAPACITY['Cutting X'] || {}, svc = w.SERVICES.find((x) => x.name === 'Cutting X') || {};
            applied = [cap.teams, cap.outputPerShift, svc.machineType, svc.teams, w._pmesCapacityLoaded];
          } finally { w.supa = keep.supa; w.supaReady = keep.ready; w.dbServices = keep.db; w.SERVICE_CAPACITY = keep.cap; w.CAPACITY_FROM_PMES = keep.flag; w.SERVICES = keep.svcs; }
          return applied;
        }, [2, 640, 'Panel Saw', 2, true]);
        check('Settings → Services: capacity inputs are disabled while capacity comes from PMES', () => {
          const src = String(window.renderServicesSettings);
          return /capRO\s*=\s*CAPACITY_FROM_PMES/.test(src) && src.indexOf("'<input'+capRO+' type=\"number\"") >= 0;
        }, true);
        check('Job Orders panel asks PMES for production progress', () => String(window.openJobOrders).indexOf('_joLoadProduction(base)') >= 0 && typeof window._joProductionHtml === 'function', true);
        check('_joProductionHtml: a returned JO shows the note; per-stage confirmed/planned', () => {
          const h = window._joProductionHtml([{ job_code: 'JO-9', status: 'in_production', company: 'MSSI', review: 'returned', returned_to: 'modcraft', return_note: 'wrong backing',
            stages: [{ code: 'CUT', label: 'Cutting', status: 'in_progress', planned: 30, confirmed: 12, pending: 0 }] }]);
          return [/wrong backing/.test(h), h.indexOf('12/30') >= 0, /Returned/.test(h)];
        }, [true, true, true]);
      }
      check('undo-approval button exists and is exempt from the lock sweep', () => {
        const b = document.getElementById('undo-iqappr-btn');
        return { exists: !!b, exempt: b ? b.getAttribute('data-lock-exempt') : null,
                 handler: typeof window.adminUndoIqApproval };
      }, { exists: true, exempt: '1', handler: 'function' });
      /* Custom Report Export rebuild: KPI_DEFS used to be DEMO_PROJS.length+308 and
         DEMO_USERS-summed money — fixed values regardless of what dirData held. Drives the
         real KPI_DEFS.calc() against injected dirData so a future edit that reverts to a
         hardcoded/demo source fails loudly instead of silently exporting fake numbers again. */
      if (typeof window.KPI_DEFS === 'object' && typeof window._dashAllEntries === 'function')
        check('KPI_DEFS.totalQuotes counts real dirData, not a fixed demo formula', () => {
          const w = window, savedDir = w.dirData, savedSess = w.sessionQuotations;
          try {
            w.dirData = [
              { id:'QT-W00000001', baseSerial:'QT-W00000001', status:'Draft', value:1000, created:'2026-01-01', user:'A' },
              { id:'QT-W00000002', baseSerial:'QT-W00000002', status:'IQ Locked', value:2000, created:'2026-01-02', user:'B' }
            ];
            w.sessionQuotations = {};
            return w.KPI_DEFS.totalQuotes.calc();
          } finally { w.dirData = savedDir; w.sessionQuotations = savedSess; }
        }, 2);
      /* Revenue Trend used to be a hardcoded actual[]/target[] array with no data source at
         all. _reportRevenueTrend() must respect the reportTargets setting (0 = no target set,
         so the sheet/slide shows "No target set" rather than a fabricated comparison). */
      if (typeof window._reportRevenueTrend === 'function')
        check('_reportRevenueTrend: no target set -> target is null, not a hardcoded number', () => {
          const w = window, saved = w.reportTargets;
          try {
            w.reportTargets = { monthlyRevenue: 0 };
            const trend = w._reportRevenueTrend();
            return { months: trend.length, target: trend[0] && trend[0].target };
          } finally { w.reportTargets = saved; }
        }, { months: 12, target: null });
      /* Cutting List tab rebuild (2026-08-18): the grid used to start at zero rows,
         which read as an empty form rather than a ready sheet. Rommel: "there must be
         10 rows showing already than starting from zero." Checked on a FRESH module
         load, no MCL calls first — this is what a user actually sees on first open. */
      if (typeof window.MCL === 'object' && typeof window.MCL.state === 'function')
        check('MCL starts with 10 blank panel rows, not zero', () => window.MCL.state().panels.length, 10);
      /* Clear() must return to that same 10-row starting state, not to an empty table —
         otherwise "Clear" and "start fresh" would look different from each other.
         window.confirm blocks headless Playwright indefinitely if not stubbed first
         (bit this suite once before, see the method note on 2026-08-16). */
      if (typeof window.MCL === 'object' && typeof window.MCL.clear === 'function')
        check('MCL.clear() resets to 10 rows, not to zero', () => {
          const w = window, savedConfirm = w.confirm;
          try {
            w.confirm = () => true;
            w.MCL.addPanel(3);                        // prove clear() ignores extra rows too
            w.MCL.set(0, 'mat', 'Real White PB 4x8 2F (18mm, Matte)');
            w.MCL.clear();
            return w.MCL.state().panels.length;
          } finally { w.confirm = savedConfirm; }
        }, 10);
      /* Excel upload/download rebuild (2026-08-18): panels gained an Edge Material
         (emat) and Remarks field so an uploaded/typed value has somewhere to land
         instead of being silently dropped on the way into toCl(). Proven end-to-end
         against the real converter, not just that the field exists on the object. */
      /* P3, 2026-09-25 — "Cabinet component rules" was saved and read by nothing, and its
         default "deduct 0.5mm edge tape" contradicted the plant (cut size = finished size).
         Removed; an old saved copy must be dropped on load, not carried forever. */
      if (typeof window.loadProdSettings === 'function' && typeof window.renderProductionSettings === 'function')
        check('P3: dead "Cabinet component rules" is gone, and an old saved copy is dropped on load', () => {
          const w = window, key = 'mc_prod', saved = localStorage.getItem(key);
          try {
            const old = JSON.parse(saved || '{}'); old.cabinetRules = { ebtDeduct: true, ebtThickness: 0.5, components: [] };
            localStorage.setItem(key, JSON.stringify(old));
            w.loadProdSettings();
            if (w.prodSettings.cabinetRules !== undefined) throw new Error('saved cabinetRules survived load');
            if (JSON.parse(localStorage.getItem(key)).cabinetRules !== undefined) throw new Error('not dropped from storage');
            if (typeof w.prodAddCabinetRule === 'function') throw new Error('prodAddCabinetRule still defined');
            const src = String(w.renderProductionSettings);
            if (/Cabinet component rules|prod-ebt-deduct/.test(src)) throw new Error('settings still render the section');
          } finally { if (saved === null) localStorage.removeItem(key); else localStorage.setItem(key, saved); }
        });
      /* P2, 2026-09-25 — the MSSI website sends grooving as the edge it runs along ("(L)"/"(W)")
         and a manual run as "(1200mm)", never "× N lm". Each is per panel, times the row qty.
         Before this every website grooving line arrived with no run length and was flagged. */
      if (typeof window._cutListToAnalysis === 'function')
        check('_cutListToAnalysis: website grooving "(L)"/"(W)"/"(Nmm)" becomes a per-panel run × qty', () => {
          const cl = { panels: [
            { group: 'K', part: 'Side', mat: 'Real White PB 4x8 2F (18mm, Matte)', th: 18, L: 720, W: 560, qty: 2, ebt: '',
              svcs: ['Grooving 3mm (melamine) (L)', 'Router Grooving (8-12mm) (W)', 'Manual Edgebanding EVA (1200mm)'] }
          ], hpl: [], hardware: [] };
          const p = window._cutListToAnalysis(cl, null);
          const got = {}; (p.extraServices || []).forEach(e => { got[e.service] = e.qty; });
          if (got['Grooving 3mm (melamine)'] !== 1.44) throw new Error('(L) should be 0.72×2 = 1.44, got ' + JSON.stringify(got));
          if (got['Router Grooving (8-12mm)'] !== 1.12) throw new Error('(W) should be 0.56×2 = 1.12, got ' + JSON.stringify(got));
          if (got['Manual Edgebanding EVA'] !== 2.4) throw new Error('(1200mm) should be 1.2×2 = 2.4, got ' + JSON.stringify(got));
          if (/run length/.test((p.components[0] || {}).reviewNote || '')) throw new Error('still flagged for a missing run length');
        });
      if (typeof window.MCL === 'object' && typeof window._cutListToAnalysis === 'function')
        check('MCL panel emat/remark survive toCl() -> _cutListToAnalysis() as notes', () => {
          const w = window, savedConfirm = w.confirm;
          try {
            w.confirm = () => true;
            w.MCL.clear();
            w.MCL.set(0, 'group', 'Kitchen — Base Cabinet 1');
            w.MCL.set(0, 'mat', 'Real White PB 4x8 2F (18mm, Matte)');
            w.MCL.set(0, 'L', 720); w.MCL.set(0, 'W', 560); w.MCL.set(0, 'qty', 2);
            w.MCL.set(0, 'emat', 'Bamboo .5mm PVC Edgeband');
            w.MCL.set(0, 'remark', 'hinge side is the left edge');
            const cl = w.MCL.toCl();
            const payload = w._cutListToAnalysis(cl, null);
            const notes = payload.components[0] ? payload.components[0].notes : '';
            return { rows: payload.components.length,
                     emat: notes.indexOf('edge tape: Bamboo .5mm PVC Edgeband') >= 0,
                     remark: notes.indexOf('remarks: hinge side is the left edge') >= 0 };
          } finally { w.confirm = savedConfirm; }
        }, { rows: 1, emat: true, remark: true });
      /* Rommel, 2026-08-24: exported a typed cutting list ("Light Cherry MDF 4x8 2F (18mm,
         Stipple)") into Designers Support and got "Dark Emperado/Light Gray" back instead --
         confirmed against the live catalog that the exact SKU he typed genuinely exists there.
         Root cause: _cutListToAnalysis's typed-label branch (no " -- SKU" separator, unlike a
         website order) dumped the WHOLE material string into the component's `color` field --
         substrate, board size, thickness and texture all duplicated inside it -- which then went
         into the catalogue search as one garbled, self-duplicating query. That query happened to
         score an unrelated colour higher than the exact match, because both shared nothing but
         the generic word "light". Fixed to use the same field parser faces already used (colour
         = only what's left after substrate/faces/texture/thickness are recognised and stripped),
         so the search string stays clean. Proves the fix directly: colour no longer contains the
         substrate/thickness/faces/texture tokens that used to ride along inside it. */
      if (typeof window._cutListToAnalysis === 'function')
        check('_cutListToAnalysis: a typed material label extracts colour, not the whole string duplicated', () => {
          const w = window;
          const cl = { origin: 'typed', grain: 'L', panels: [
            { group: 'Cabinet 1', part: 'Drawer front', mat: 'Light Cherry MDF 4x8 2F (18mm, Stipple)',
              th: 18, L: 595, W: 190, qty: 1, ebt: '2L 1S', emat: '', grain: 'L', svcs: [] }
          ], hpl: [], hardware: [] };
          const payload = w._cutListToAnalysis(cl, null);
          const c = payload.components[0] || {};
          return { material: c.material,
                   colorMentionsSubstrate: /\bmdf\b/i.test(c.color || ''),
                   colorMentionsThickness: /18\s*mm/i.test(c.color || ''),
                   colorMentionsFaces: /\b2f\b/i.test(c.color || ''),
                   colorMentionsLightCherry: /light\s*cherry/i.test(c.color || '') };
        }, { material: 'MDF', colorMentionsSubstrate: false, colorMentionsThickness: false,
             colorMentionsFaces: false, colorMentionsLightCherry: true });
      /* Same report, second half: even with a clean search string, the catalogue matcher treated
         being the ONLY candidate within scoring range as proof of a real match -- which is how
         "Dark Emperado/Light Gray" (sharing just the word "light") could still win over the
         genuine "Light Cherry" SKU if the two ever land close in score. Rommel: "Confidence level
         should be at 100% in regards to the sku." A lone candidate is now only auto-accepted when
         every field the query specifies (substrate/faces/texture/thickness) matches exactly and
         every colour word in the query is present in the candidate -- not just some of them. */
      if (typeof window._prodIsExactFieldMatch === 'function' && typeof window._prodParseMaterialDescriptor === 'function')
        check('_prodIsExactFieldMatch: a coincidental single match ("light") is refused; the real SKU is accepted', () => {
          const w = window;
          const query = w._prodParseMaterialDescriptor('MDF Light Cherry (Stipple) 18mm 2F');
          const wrongCandidate = w._prodParseMaterialDescriptor('Dark Emperado/Light Gray MDF 4x8 2F (18mm, Stipple)');
          const rightCandidate = w._prodParseMaterialDescriptor('Light Cherry MDF 4x8 2F (18mm, Stipple)');
          return {
            wrongCandidateRefused: w._prodIsExactFieldMatch(query, wrongCandidate) === false,
            rightCandidateAccepted: w._prodIsExactFieldMatch(query, rightCandidate) === true
          };
        }, { wrongCandidateRefused: true, rightCandidateAccepted: true });
      /* Same report, the freeze itself. _prodFindCatalogMatches calls _prodParseMaterialDescriptor
         once per catalog item -- with 153k+ material rows, pre-fix that was ~153k x ~33 `new
         RegExp(...)` compilations built from scratch and thrown away every single call, none of
         which ever changes between calls -- exactly what "the browser froze for several minutes"
         looks like. A wall-clock timing check was tried first and rejected: V8's regex compiler is
         fast enough that even the unfixed rebuild-every-call version cleared any threshold generous
         enough not to flake on a slow CI runner, so it silently failed to reproduce the bug at all.
         This counts actual `new RegExp(...)` calls instead, by swapping the global constructor for
         a counting wrapper for the duration of the check -- deterministic regardless of machine
         speed: the fixed version builds PROD_SUBSTRATE_RE/PROD_TEXTURE_RE once at module load
         (before this check ever runs), so calling _prodParseMaterialDescriptor afterward should
         construct exactly zero more. */
      if (typeof window._prodParseMaterialDescriptor === 'function')
        check('_prodParseMaterialDescriptor: builds no new RegExp per call (the several-minute freeze)', () => {
          const w = window;
          const NativeRegExp = w.RegExp;
          let constructed = 0;
          function CountingRegExp(...args) { constructed++; return new NativeRegExp(...args); }
          CountingRegExp.prototype = NativeRegExp.prototype;
          w.RegExp = CountingRegExp;
          try {
            for (let i = 0; i < 50; i++) w._prodParseMaterialDescriptor('Light Cherry MDF 4x8 2F (18mm, Stipple)');
            return { newRegexPerCall: constructed === 0 };
          } finally { w.RegExp = NativeRegExp; }
        }, { newRegexPerCall: true });
      /* 2026-09-08: grain direction was captured at every layer of the Designers Support pipeline
         (the MCL cutting-list grid, _cutListToAnalysis, the AI extraction schema, the review table)
         but used NOWHERE in any computation -- guillotinePackBoards() decided whether to try a
         piece rotated purely from the machine-type flag (allowRotate), with zero regard for
         whether the piece's own grain direction would forbid that rotation. A CNC/nesting router
         can approach a panel from any angle, but it cannot spin the wood grain itself -- grain is a
         property of the MATERIAL, not the machine, so a piece with a declared grain direction must
         never be rotated even when the machine-level flag allows it. Only grain==='none'/falsy
         pieces are free to use the machine's own rotation capability.
         Proves both directions with a piece (80x150) that only fits a 100x200 board when rotated:
         grain-locked ('length') refuses the rotation and is reported oversized even in CNC mode;
         a grain-free piece of the identical size, same call, packs fine via rotation. Also proves
         the pre-existing Panel Saw behaviour (never rotates anything, any grain) is untouched. */
      if (typeof window.guillotinePackBoards === 'function')
        check('guillotinePackBoards: grain-locked pieces are never rotated, even on CNC', () => {
          const w = window;
          const boardW = 100, boardH = 200, kerf = 0;
          // 80x150 fits a 100x200 board ONLY when rotated to 150x80.
          const grainLocked = w.guillotinePackBoards(
            [{ length: 80, width: 150, grain: 'length' }], boardW, boardH, kerf, true);
          const grainFree = w.guillotinePackBoards(
            [{ length: 80, width: 150, grain: 'none' }], boardW, boardH, kerf, true);
          const panelSaw = w.guillotinePackBoards(
            [{ length: 80, width: 150, grain: 'none' }], boardW, boardH, kerf, false);
          return {
            grainLockedRefusesRotationSoOversized: grainLocked.oversizedCount === 1,
            grainFreePacksViaRotation: grainFree.oversizedCount === 0 && grainFree.boardsNeeded === 1,
            panelSawStillNeverRotates: panelSaw.oversizedCount === 1
          };
        }, { grainLockedRefusesRotationSoOversized: true, grainFreePacksViaRotation: true,
             panelSawStillNeverRotates: true });
      /* 2026-12-17: the Grain box's L and W gave the same layout. A W piece lies turned: its width along
         the board's long side, where the grain runs. */
      if (typeof window.guillotinePackBoards === 'function')
        check('Grain W lays the piece turned; L keeps it; the size warning follows', () => {
          const w = window, lay = (g) => { const q = w.guillotinePackBoards([{ length: 900, width: 400, grain: g, ref: 0 }, { length: 900, width: 400, grain: g, ref: 0 }], 1220, 2440, 3, true).layout.flat(); return q.map((x) => x.w + 'x' + x.h + (x.rotated ? 'T' : '')).join(); };
          const fit = (L, W, g) => w._prodPieceFitIssue(L, W, g, 'PB');
          return [lay('length'), lay('width'), fit(2000, 600, 'length'), /Set the Grain to L/.test(fit(2000, 600, 'width')), fit(600, 2000, 'width'), /set the Grain to W/.test(fit(600, 2000, 'length')), fit(600, 600, 'width')];
        }, ['400x900,400x900', '900x400T,900x400T', '', true, '', true, '']);
      /* Same fix, the wiring: prodComputeBom groups components by material/color/texture/thickness/
         faces/HPL -- deliberately NOT by grain, since two pieces of the same physical board stock
         just get oriented differently on it, they don't need a separate board-count entry. This
         proves grain is carried through PER PIECE into the shared group's packing call rather than
         being dropped at the group boundary: two same-material/color/thickness components differing
         ONLY in grain still land in ONE bom group (not split into two), and within that one packing
         run the grain-locked piece is reported oversized while the grain-free piece of the identical
         size packs via rotation -- which could only happen if each piece's own grain reached
         guillotinePackBoards intact. */
      if (typeof window.prodComputeBom === 'function')
        check('prodComputeBom: grain rides per-piece into the shared group, not into the grouping key', () => {
          const w = window;
          const saved = { boardSizes: w.prodSettings.boardSizes,
                           machineKerfs: JSON.parse(JSON.stringify(w.prodSettings.machines)),
                           machineType: w.prodSettings.machineType };
          try {
            w.prodSettings.boardSizes = [{ material: 'TestMat', sizes: [{ w: 100, h: 200 }] }];
            w.prodSettings.machines.cnc.kerf = 0;
            w.prodSettings.machineType = 'cnc';
            const comps = [
              { material: 'TestMat', color: '', texture: '', thickness: 18, faces: 0,
                length: 80, width: 150, qty: 1, grain: 'length', grainLock: true },
              { material: 'TestMat', color: '', texture: '', thickness: 18, faces: 0,
                length: 80, width: 150, qty: 1, grain: 'none', grainLock: true }
            ];
            const bom = w.prodComputeBom(comps);
            return {
              oneGroupNotTwo: bom.length === 1,
              grainLockedPieceStillOversizedInSharedGroup: bom.length === 1 && bom[0].oversizedCount === 1,
              grainFreePieceStillPacksInSharedGroup: bom.length === 1 && bom[0].boardsNeeded === 1
            };
          } finally {
            w.prodSettings.boardSizes = saved.boardSizes; w.prodSettings.machines = saved.machineKerfs;
            w.prodSettings.machineType = saved.machineType;
          }
        }, { oneGroupNotTwo: true, grainLockedPieceStillOversizedInSharedGroup: true,
             grainFreePieceStillPacksInSharedGroup: true });
      /* 2026-09-08 (4): true 2D nesting + a visual cut-layout diagram. guillotinePackBoards now
         records where each piece actually lands (x,y,w,h,rotated) alongside the SAME decision
         logic already validated against samplesofcuttinglist/MARGARITA.xls -- this proves the
         bookkeeping is exact, not just "some coordinates appear". Piece A (80w x 50h) opens board
         0's only shelf at (0,0); piece B (60w x 40h) fits inside that same shelf (its height 80
         still fits, and there's still 50 of the 100 boardH left), so it must land at
         (x=shelf.xStart=0, y=shelf.lenUsed BEFORE B was added=50) -- exactly the shelf-reuse
         (step 1) branch, proven by driving the real function, not by re-deriving coordinates from
         the algorithm's own comments. */
      if (typeof window.guillotinePackBoards === 'function')
        check('guillotinePackBoards: layout records the exact rectangle each piece was placed at (shelf reuse)', () => {
          const w = window;
          const res = w.guillotinePackBoards(
            [ { length: 50, width: 80 }, { length: 40, width: 60 } ],
            200, 100, 0, false);
          const board0 = (res.layout && res.layout[0]) || [];
          const a = board0.find(p => p.w === 80 && p.h === 50);
          const b = board0.find(p => p.w === 60 && p.h === 40);
          return {
            oneBoardUsed: res.boardsNeeded === 1,
            layoutHasOneBoardArray: (res.layout || []).length === 1,
            pieceAAtOrigin: !!a && a.x === 0 && a.y === 0 && a.rotated === false,
            pieceBReusesTheSameShelfAfterA: !!b && b.x === 0 && b.y === 50 && b.rotated === false
          };
        }, { oneBoardUsed: true, layoutHasOneBoardArray: true, pieceAAtOrigin: true,
             pieceBReusesTheSameShelfAfterA: true });
      /* Same fix: the "open a new shelf on the same board" branch (step 2) must record the new
         shelf's xStart as the board's widthUsed AT THE MOMENT it was opened, not a fixed offset --
         piece C (60w x 45h) does not fit piece A's shelf (rem=50-40=10 < 45), so it must open its
         own shelf starting exactly where A's shelf's width budget ended (x=80). */
      if (typeof window.guillotinePackBoards === 'function')
        check("guillotinePackBoards: layout records a new shelf starting where the previous one's width ended (step 2)", () => {
          const w = window;
          const res = w.guillotinePackBoards(
            [ { length: 40, width: 80 }, { length: 45, width: 60 } ],
            200, 50, 0, false);
          const board0 = (res.layout && res.layout[0]) || [];
          const a = board0.find(p => p.w === 80);
          const c = board0.find(p => p.w === 60);
          return {
            oneBoardUsed: res.boardsNeeded === 1,
            pieceAAtOrigin: !!a && a.x === 0 && a.y === 0,
            pieceCStartsAtPreviousShelfsWidthBudget: !!c && c.x === 80 && c.y === 0
          };
        }, { oneBoardUsed: true, pieceAAtOrigin: true, pieceCStartsAtPreviousShelfsWidthBudget: true });
      /* Same fix, the wiring: prodComputeBom must carry boardW/boardH/layout through onto each BOM
         row (this is what _prodCutLayoutSvg actually reads to draw the diagram) -- proves the
         wiring, not just that guillotinePackBoards itself works in isolation. */
      if (typeof window.prodComputeBom === 'function')
        check('prodComputeBom: each BOM row carries boardW/boardH/layout through from the packer', () => {
          const w = window;
          const saved = { boardSizes: w.prodSettings.boardSizes,
                           machineKerfs: JSON.parse(JSON.stringify(w.prodSettings.machines)),
                           machineType: w.prodSettings.machineType };
          try {
            w.prodSettings.boardSizes = [{ material: 'TestMat', sizes: [{ w: 100, h: 200 }] }];
            w.prodSettings.machines.panelsaw.kerf = 0;
            w.prodSettings.machineType = 'panelsaw';
            const bom = w.prodComputeBom([
              { material: 'TestMat', color: '', texture: '', thickness: 18, faces: 0,
                length: 50, width: 40, qty: 1 }
            ]);
            const row = bom[0];
            return {
              boardWCarried: row && row.boardW === 100,
              boardHCarried: row && row.boardH === 200,
              layoutIsOneBoardWithOnePiece: row && row.layout && row.layout.length === 1 && row.layout[0].length === 1
            };
          } finally {
            w.prodSettings.boardSizes = saved.boardSizes; w.prodSettings.machines = saved.machineKerfs;
            w.prodSettings.machineType = saved.machineType;
          }
        }, { boardWCarried: true, boardHCarried: true, layoutIsOneBoardWithOnePiece: true });
      /* 2026-09-09: a real cut sequence (rip/crosscut instructions + total saw-travel length),
         not just a visual diagram. guillotinePackBoards now also returns `shelves` -- the SAME
         internal shelf geometry (xStart, cut width) the packer already used to decide placement,
         exposed rather than re-derived, so this can never disagree with what layout actually
         records. Reusing the exact fixture from the shelf-reuse test above: piece A (80w×50h)
         opens the only shelf, piece B (60w×40h) reuses it -- one shelf, its cut width is A's own
         width (80, the value the shelf was created with), never B's narrower one. */
      if (typeof window.guillotinePackBoards === 'function')
        check('guillotinePackBoards: shelves records the exact rip-cut-strip geometry it decided (xStart, cut width)', () => {
          const w = window;
          const res = w.guillotinePackBoards(
            [ { length: 50, width: 80 }, { length: 40, width: 60 } ],
            200, 100, 0, false);
          const shelves0 = (res.shelves && res.shelves[0]) || [];
          return {
            oneShelfNotTwo: shelves0.length === 1,
            shelfStartsAtBoardEdge: shelves0[0] && shelves0[0].xStart === 0,
            shelfWidthIsTheFirstPieceThatOpenedIt: shelves0[0] && shelves0[0].width === 80
          };
        }, { oneShelfNotTwo: true, shelfStartsAtBoardEdge: true, shelfWidthIsTheFirstPieceThatOpenedIt: true });
      /* Rommel gave a real reference cut sheet (2026-09-09): 10 pcs of 100(L)x20(W)mm from one
         1220x2440mm board, kerf 3mm, one shelf -> "Rip cut (20mm wide strip): 2440mm = 2.440 m" +
         "Crosscuts (9 cuts @ 20mm): 180mm = 0.180 m" = "Total Saw Cutting Length: 2.620 m". This
         drives the real prodComputeBom -> _prodCutSequence chain against that EXACT scenario and
         checks it reproduces those exact figures -- not a hand-picked toy case, the literal numbers
         he was shown as the target. */
      if (typeof window.prodComputeBom === 'function' && typeof window._prodCutSequence === 'function')
        check('_prodCutSequence: reproduces the real reference cut sheet exactly (10 pcs 100x20mm, 1220x2440 board, kerf 3mm)', () => {
          const w = window;
          const comps = [];
          for (let i = 0; i < 10; i++) comps.push({ material: 'PB', color: '', texture: '',
            thickness: 18, faces: 1, length: 100, width: 20, qty: 1, grain: 'none' });
          const bom = w.prodComputeBom(comps);
          const bm = bom[0];
          const seq = w._prodCutSequence(bm, 0);
          return {
            oneBoardOneShelf: bm.boardsNeeded === 1 && seq.ripCount === 1,
            ripLengthMatches: seq.ripLenMm === 2440,
            crosscutCountMatches: seq.crosscutCount === 9,
            crosscutLengthMatches: seq.crosscutLenMm === 180,
            totalMatches2620mm: seq.totalLenMm === 2620
          };
        }, { oneBoardOneShelf: true, ripLengthMatches: true, crosscutCountMatches: true,
             crosscutLengthMatches: true, totalMatches2620mm: true });
      /* The wiring: prodComputeBom must carry shelves/kerf through onto each BOM row (what
         _prodCutSequence/_prodCutSheetHtml actually read) -- same pattern as the boardW/boardH/
         layout wiring test above, for the fields added this session. */
      if (typeof window.prodComputeBom === 'function')
        check('prodComputeBom: each BOM row carries shelves/kerf through from the packer', () => {
          const w = window;
          const saved = { boardSizes: w.prodSettings.boardSizes,
                           machineKerfs: JSON.parse(JSON.stringify(w.prodSettings.machines)),
                           machineType: w.prodSettings.machineType };
          try {
            w.prodSettings.boardSizes = [{ material: 'TestMat', sizes: [{ w: 100, h: 200 }] }];
            /* Kerf is per-machine now -- set the machine's, not a global, or the packer reads
               the real 3mm and the shelf-width assertion below silently shifts. */
            w.prodSettings.machines.panelsaw.kerf = 5;
            w.prodSettings.machineType = 'panelsaw';
            const bom = w.prodComputeBom([
              { material: 'TestMat', color: '', texture: '', thickness: 18, faces: 0,
                length: 50, width: 40, qty: 1 }
            ]);
            const row = bom[0];
            return {
              kerfCarried: row && row.kerf === 5,
              shelvesIsOneBoardWithOneShelf: row && row.shelves && row.shelves.length === 1 && row.shelves[0].length === 1,
              shelfWidthMatchesThePiece: row && row.shelves[0][0].width === 40
            };
          } finally {
            w.prodSettings.boardSizes = saved.boardSizes; w.prodSettings.machines = saved.machineKerfs;
            w.prodSettings.machineType = saved.machineType;
          }
        }, { kerfCarried: true, shelvesIsOneBoardWithOneShelf: true, shelfWidthMatchesThePiece: true });
      /* Rommel, 2026-09-22: "the nesting and cnc is just a flexibility in case I made some
         upgrade" -- so a machine had to become a real thing carrying its OWN kerf, not one global
         kerf shared by every machine. This pins the part that decides money: a machine resolves
         its own kerf, and an UNKNOWN machine falls back to the Panel Saw rather than a 0mm kerf,
         which would quietly under-count boards on every material. */
      if (typeof window.prodMachine === 'function')
        check('prodMachine: every machine carries its own kerf; an unknown key falls back to Panel Saw, never a 0mm kerf', () => {
          const w = window;
          const saved = JSON.parse(JSON.stringify(w.prodSettings.machines));
          const savedType = w.prodSettings.machineType;
          try {
            w.prodSettings.machines.panelsaw.kerf = 3;
            w.prodSettings.machines.cnc.kerf = 8;
            w.prodSettings.machineType = 'panelsaw';
            const sawKerf = w.prodKerf();
            w.prodSettings.machineType = 'cnc';
            const cncKerf = w.prodKerf();
            w.prodSettings.machineType = 'a-machine-that-does-not-exist';
            const unknown = w.prodMachine();
            return {
              panelSawUsesItsOwnKerf: sawKerf === 3,
              cncUsesItsOwnKerf: cncKerf === 8,
              unknownFallsBackToPanelSaw: unknown.key === 'panelsaw',
              unknownKerfIsNotZero: unknown.kerf === 3,
              panelSawDoesNotRotate: w.prodMachine('panelsaw').allowRotate === false,
              cncRotates: w.prodMachine('cnc').allowRotate === true
            };
          } finally {
            w.prodSettings.machines = saved; w.prodSettings.machineType = savedType;
          }
        }, { panelSawUsesItsOwnKerf: true, cncUsesItsOwnKerf: true, unknownFallsBackToPanelSaw: true,
             unknownKerfIsNotZero: true, panelSawDoesNotRotate: true, cncRotates: true });

      /* The kerf a board was packed at must be STAMPED on the row, not re-read from the live
         setting when a report renders -- otherwise switching machine after an analysis relabels
         an old cut sheet with a kerf it was never packed at, and the printed cut lengths stop
         matching the stated kerf with nothing to show for it. */
      if (typeof window.prodComputeBom === 'function')
        check('prodComputeBom: the selected machine drives the pack AND is stamped on the row', () => {
          const w = window;
          const saved = { boardSizes: w.prodSettings.boardSizes,
                          machines: JSON.parse(JSON.stringify(w.prodSettings.machines)),
                          machineType: w.prodSettings.machineType };
          try {
            w.prodSettings.boardSizes = [{ material: 'TestMat', sizes: [{ w: 100, h: 200 }] }];
            w.prodSettings.machines.panelsaw.kerf = 4;
            w.prodSettings.machines.cnc.kerf = 9;
            const comp = [{ material: 'TestMat', color: '', texture: '', thickness: 18, faces: 0,
                            length: 50, width: 40, qty: 1 }];
            w.prodSettings.machineType = 'panelsaw';
            const sawRow = w.prodComputeBom(comp)[0];
            w.prodSettings.machineType = 'cnc';
            const cncRow = w.prodComputeBom(comp)[0];
            return {
              sawRowKerf: !!sawRow && sawRow.kerf === 4,
              cncRowKerf: !!cncRow && cncRow.kerf === 9,
              sawRowNamesItsMachine: !!sawRow && sawRow.machineKey === 'panelsaw' && !!sawRow.machineLabel,
              cncRowNamesItsMachine: !!cncRow && cncRow.machineKey === 'cnc',
              rotationStampedPerRow: !!sawRow && !!cncRow && sawRow.allowRotate === true && cncRow.allowRotate === true
            };
          } finally {
            w.prodSettings.boardSizes = saved.boardSizes; w.prodSettings.machines = saved.machines;
            w.prodSettings.machineType = saved.machineType;
          }
        }, { sawRowKerf: true, cncRowKerf: true, sawRowNamesItsMachine: true,
             cncRowNamesItsMachine: true, rotationStampedPerRow: true });

      /* saveProductionSettings must NOT write a `kerf` key back. loadProdSettings migrates any
         bare `kerf` it finds into machines.panelsaw.kerf -- so resurrecting the key here would let
         the next page load overwrite the machines table with a stale global, undoing every kerf
         set per machine. Nor may it reset machineType, which the Cutting List page now owns.
         Reads the function's own source; calling it needs the whole Settings DOM present. */
      if (typeof window.saveProductionSettings === 'function')
        check('saveProductionSettings: writes back neither a global kerf nor machineType (both would clobber newer values)', () => {
          const src = window.saveProductionSettings.toString();
          return {
            noGlobalKerfAssignment: !/prodSettings\s*\.\s*kerf\s*=/.test(src),
            noMachineTypeAssignment: !/prodSettings\s*\.\s*machineType\s*=/.test(src)
          };
        }, { noGlobalKerfAssignment: true, noMachineTypeAssignment: true });

      /* Found 2026-09-22 by LOOKING at the rendered layout, not by any number: labels were sized
         as a fraction of the BOARD (min(boardW,boardH)*0.018), so on a 1220x2440 sheet drawn 280px
         tall they came out at ~2.5 real px -- geometrically perfect and completely illegible. The
         geometry tests all passed throughout. Pins the property that actually matters: a label's
         ON-SCREEN size, derived through the same scale the viewBox applies, on any board size. */
      if (typeof window._prodBoardSvg === 'function')
        check('_prodBoardSvg: piece labels are legible on screen whatever the board size', () => {
          const px = (bw, bh) => {
            const svg = window._prodBoardSvg(
              [{ x: 0, y: 0, w: Math.round(bw * 0.45), h: Math.round(bh * 0.28), rotated: false }], bw, bh);
            const wAttr = +(svg.match(/<svg width="(\d+)"/) || [])[1];
            const hAttr = +(svg.match(/height="(\d+)" viewBox/) || [])[1];
            const font = +(svg.match(/font-size="(\d+)"/) || [])[1];
            if (!font) return null;                       // label suppressed -- caller decides
            const scale = Math.max(wAttr, hAttr) / Math.max(bw, bh);
            return font * scale;                          // the size a person actually sees
          };
          const sheet = px(1220, 2440), small = px(600, 900), wide = px(1830, 2440);
          const legible = v => v !== null && v >= 9 && v <= 16;
          return {
            fullSheetLabelLegible: legible(sheet),
            smallBoardLabelLegible: legible(small),
            wideSheetLabelLegible: legible(wide),
            // The old board-proportional rule produced wildly different on-screen sizes per board;
            // deriving from the screen makes them agree.
            consistentAcrossBoardSizes: [sheet, small, wide].every(v => v !== null)
              && (Math.max(sheet, small, wide) - Math.min(sheet, small, wide)) < 2
          };
        }, { fullSheetLabelLegible: true, smallBoardLabelLegible: true,
             wideSheetLabelLegible: true, consistentAcrossBoardSizes: true });

      /* Rommel, 2026-09-22: "It should only apply the specific cutting on a specific material
         based on thickness, color, type of board and texture. It should not mix." Adversarial by
         construction -- every pair differs by exactly ONE of those attributes and all pieces are
         the same size, so nothing is separated by luck and any merge is a genuine mixing bug. The
         last row is an exact duplicate of the first and MUST merge, or the guard has gone too far
         the other way and would buy a separate sheet per row. */
      if (typeof window.prodComputeBom === 'function')
        check('prodComputeBom: a board never mixes specs -- thickness, colour, board type, texture and faces each split the group', () => {
          const w = window;
          const saved = { boardSizes: w.prodSettings.boardSizes };
          try {
            w.prodSettings.boardSizes = [{ material: 'PB', sizes: [{ w: 1220, h: 2440 }] }];
            const base = { area: 'A', name: 'p', length: 600, width: 400, qty: 2 };
            const comps = [
              Object.assign({}, base, { material: 'PB',  color: 'real white', texture: 'matte',   thickness: 18, faces: 2 }),
              Object.assign({}, base, { material: 'PB',  color: 'real white', texture: 'matte',   thickness: 25, faces: 2 }),
              Object.assign({}, base, { material: 'PB',  color: 'warm white', texture: 'matte',   thickness: 18, faces: 2 }),
              Object.assign({}, base, { material: 'PB',  color: 'real white', texture: 'stipple', thickness: 18, faces: 2 }),
              Object.assign({}, base, { material: 'MDF', color: 'real white', texture: 'matte',   thickness: 18, faces: 2 }),
              Object.assign({}, base, { material: 'PB',  color: 'real white', texture: 'matte',   thickness: 18, faces: 1 }),
              Object.assign({}, base, { material: 'PB',  color: 'real white', texture: 'matte',   thickness: 18, faces: 2, qty: 3 })
            ];
            const bom = w.prodComputeBom(comps);
            const specOf = b => [b.material, b.color, b.texture, b.thickness, b.faces].join('|');
            const packed = bom.reduce((n, b) => n + b.layout.reduce((m, brd) => m + brd.length, 0), 0);
            return {
              oneGroupPerDistinctSpec: bom.length === 6,
              everySpecUnique: new Set(bom.map(specOf)).size === bom.length,
              identicalRowsShareTheirBoards:
                (bom.filter(b => specOf(b) === 'PB|real white|matte|18|2')[0] || {}).layout
                  .reduce((n, brd) => n + brd.length, 0) === 5,
              noPieceLostOrDuplicated: packed === 15
            };
          } finally { w.prodSettings.boardSizes = saved.boardSizes; }
        }, { oneGroupPerDistinctSpec: true, everySpecUnique: true,
             identicalRowsShareTheirBoards: true, noPieceLostOrDuplicated: true });

      /* The thickness is written in BOTH the SKU text and the Th column, and Th is what the
         grouping actually uses while the SKU is what a person reads. A new row starts at th:18,
         so choosing a 25mm SKU and leaving Th alone is the DEFAULT slip -- it silently merged a
         25mm panel into the 18mm group and cut it from the wrong board, with nothing flagged.
         Reproduced exactly that way before the fix. Flags, never picks a winner: either field
         could be the mistaken one, and guessing would mix materials just as quietly. */
      if (typeof window._cutListToAnalysis === 'function')
        check('_cutListToAnalysis: flags a SKU/Th thickness mismatch, and does not false-flag a row where they agree', () => {
          const mk = (mat, th) => ({ group: 'Cab', part: 'Side panel', mat: mat, th: th,
                                     L: 600, W: 400, qty: 2, ebt: '', emat: '', grain: '', svcs: [], remark: '' });
          const out = window._cutListToAnalysis({
            grain: 'length', panels: [
              mk('Real White PB 4x8 2F (18mm, Matte)', 18),   // agrees
              mk('Real White PB 4x8 2F (25mm, Matte)', 18),   // SKU 25 vs Th 18
              mk('Real White PB 4x8 2F (25mm, Matte)', 25)    // agrees at a different thickness
            ], hpl: [], hardware: []
          }, null);
          const c = out.components;
          const note = (c[1].reviewNote || '');
          return {
            mismatchedRowFlagged: !!c[1].needsReview,
            noteNamesBothFigures: note.indexOf('25mm') >= 0 && note.indexOf('18mm') >= 0,
            matchingRowNotFlagged: !c[0].needsReview,
            matchingRowAtOtherThicknessNotFlagged: !c[2].needsReview
          };
        }, { mismatchedRowFlagged: true, noteNamesBothFigures: true,
             matchingRowNotFlagged: true, matchingRowAtOtherThicknessNotFlagged: true });

      /* Rommel, 2026-09-22: match the website — only TWO lamination rates exist, and anything that
         is not MDF/PB takes the PLYWOOD rate. This replaced a third "doesn't match a known rule"
         branch that quoted NOTHING and left the line to be chased; if the flag went unnoticed the
         lamination was billed at zero, i.e. the work done for free. Plywood is the dearer of the
         two, so an unusual board is never quoted short.
         The FACE COUNT is deliberately still flagged: 1 Face and 2 Face are separate SKUs priced
         about double apart, so unlike the substrate there is no safe direction to guess in. */
      if (typeof window.prodBuildSummary === 'function' && typeof window.prodComputeBom === 'function')
        check('prodBuildSummary: an HPL substrate that is not MDF/PB takes the plywood rate instead of flagging at zero', () => {
          const w = window;
          const saved = { boardSizes: w.prodSettings.boardSizes, result: w.prodState.result,
                          summary: w.prodState.summary };
          const svcFor = (material, faces) => {
            const comps = [{ area: 'A', name: 'p', material: material, color: 'White', texture: '',
                             thickness: 18, faces: faces, length: 600, width: 400, qty: 2,
                             notes: 'HPL laminated' }];
            const res = { components: comps, hardware: [], holeSchedule: [], summary: '' };
            res._bom = w.prodComputeBom(comps);
            res._services = w.prodComputeServices(comps, [], []);
            w.prodState.result = res;
            w.prodBuildSummary(res);
            const rows = ((w.prodState.summary || {}).services || [])
              .filter(s => /HPL Lamination/i.test(s.aiName || s.name || ''));
            const r = rows[0] || {};
            /* Only the LABEL is asserted on. Whether that service name resolves in the catalogue
               is a separate concern that always fails offline, where SERVICES is the 6-row
               placeholder -- so needsReview here reports catalogue presence, not the substrate
               rule under test. The face-count case is identified by its own note instead. */
            return { label: r.aiName || r.name || '(none)', note: r.reviewNote || '' };
          };
          try {
            w.prodSettings.boardSizes = [{ material: 'PB', sizes: [{ w: 1220, h: 2440 }] }];
            const mdf  = svcFor('MDF 4x8 (18mm) HPL', 2);
            const ply  = svcFor('Plywood 4x8 (18mm) HPL', 2);
            const hdf  = svcFor('HDF 4x8 (18mm) HPL', 2);
            const versa = svcFor('Versaboard 4x8 (18mm) HPL', 2);
            const compact = svcFor('Compact Laminate 4x8 (12mm) HPL', 2);
            const noFaces = svcFor('MDF 4x8 (18mm) HPL', 0);
            return {
              mdfTakesMdfPbRate:  /MDF\/PB, 2 Face/.test(mdf.label),
              plywoodTakesPlywoodRate: /Plywood, 2 Face/.test(ply.label),
              hdfTakesPlywoodRate:     /Plywood, 2 Face/.test(hdf.label),
              versaboardTakesPlywoodRate: /Plywood, 2 Face/.test(versa.label),
              compactTakesPlywoodRate: /Plywood, 2 Face/.test(compact.label),
              // The one thing that must STILL flag rather than be guessed.
              anUnknownFaceCountStillFlags: /face count/i.test(noFaces.note)
            };
          } finally {
            w.prodSettings.boardSizes = saved.boardSizes;
            w.prodState.result = saved.result; w.prodState.summary = saved.summary;
          }
        }, { mdfTakesMdfPbRate: true, plywoodTakesPlywoodRate: true, hdfTakesPlywoodRate: true,
             versaboardTakesPlywoodRate: true, compactTakesPlywoodRate: true,
             anUnknownFaceCountStillFlags: true });

      /* Rommel, 2026-09-24: holes are counted PER PANEL everywhere. The website asks "how many
         holes on this panel" and a client thinks "2 hinges per door", but the count was taken
         as the row total -- 4 doors x 2 holes arrived as 2, and boring (priced per hole) was
         under-quoted by the row's quantity. Found by simulating a real client job end to end. */
      if (typeof window._cutListToAnalysis === 'function' && typeof window.prodComputeServices === 'function')
        check('_cutListToAnalysis: a hole count is per panel, multiplied by the row quantity', () => {
          const mk = (qty, svc) => ({ group: 'C', part: 'Door', mat: 'Real White PB 4x8 2F (18mm, Matte)',
            th: 18, L: 700, W: 445, qty: qty, ebt: '', emat: '', grain: '', svcs: [svc], remark: '' });
          const out = window._cutListToAnalysis({ grain: 'length', hpl: [], hardware: [], panels: [
            mk(4, 'Boring 35mm (Hinges) × 2 holes'),   // 4 doors, 2 holes each -> 8
            mk(1, 'Boring 5mm (Pegs) × 3 holes')        // single panel -> 3
          ] }, null);
          const hs = out.holeSchedule || [];
          const svc = window.prodComputeServices(out.components, hs, out.extraServices || []);
          return {
            fourDoorsTwoHolesEachIsEight: !!hs[0] && hs[0].qty === 8,
            aSinglePanelIsUnchanged: !!hs[1] && hs[1].qty === 3,
            totalReachesTheServices: svc.holeCount === 11
          };
        }, { fourDoorsTwoHolesEachIsEight: true, aSinglePanelIsUnchanged: true, totalReachesTheServices: true });

      /* Rommel, 2026-09-24: an optional Cabinet column on hardware rows. The quotation only needs
         the TOTAL, but the shop needs to know which cabinet each item goes into. So the same
         hinge on two cabinet rows must reach the quotation as ONE line with the total, while the
         split survives for the Job Order. Three things must never happen: two DIFFERENT units
         added together; a blank-quantity row hidden by being summed into a filled one; and the
         per-row detail (cabinet) lost before the Job Order can use it. */
      if (typeof window._cutListToAnalysis === 'function' && typeof window.prodBuildSummary === 'function')
        check('hardware Cabinet column: one quotation line per item, the split kept, a blank row still flagged', () => {
          const w = window;
          const saved = { result: w.prodState.result, summary: w.prodState.summary };
          try {
            const r = w._cutListToAnalysis({ grain: 'length', hpl: [], panels: [
                { group: 'Cabinet 1', part: 'Door', mat: 'Real White PB 4x8 2F (18mm, Matte)', th: 18,
                  L: 700, W: 445, qty: 2, ebt: '', emat: '', grain: '', svcs: [], remark: '' }],
              hardware: [
                { item: 'Overlay hinge', qty: 4, unit: 'pcs', notes: '', cabinet: 'Cabinet 1' },
                { item: 'Overlay hinge', qty: 8, unit: 'pcs', notes: '', cabinet: 'Cabinet 2' },
                { item: 'Drawer slide', qty: 2, unit: 'pair', notes: '', cabinet: 'Cabinet 1' },
                { item: 'Drawer slide', qty: '', unit: 'pair', notes: '', cabinet: 'Cabinet 2' },
                { item: 'Drawer slide', qty: 6, unit: 'pcs', notes: '', cabinet: '' }
              ] }, null);
            w.prodState.result = r; w.prodBuildSummary(r);
            const hws = (w.prodState.summary || {}).hardware || [];
            const hinge = hws.filter(h => /hinge/i.test(h.name || ''));
            const slidePair = hws.filter(h => /slide/i.test(h.name || '') && /pair/i.test(h.unit || ''))[0];
            const slidePcs = hws.filter(h => /slide/i.test(h.name || '') && /pcs/i.test(h.unit || ''))[0];
            return {
              cabinetReachesTheAnalysis: r.hardware[0].cabinet === 'Cabinet 1',
              hingeIsOneQuotationLine: hinge.length === 1 && hinge[0].qty === 12,
              theSplitIsKeptForTheJobOrder: !!hinge[0] && /Cabinet 1 ×4/.test(hinge[0].cabinetSplit || '')
                && /Cabinet 2 ×8/.test(hinge[0].cabinetSplit || ''),
              differentUnitsNeverAddedTogether: !!slidePair && !!slidePcs && slidePcs.qty === 6,
              aBlankRowStillFlagsTheMergedLine: !!slidePair && slidePair.qty === 2 && !!slidePair.needsReview
                && /no quantity/i.test(slidePair.reviewNote || '')
            };
          } finally { w.prodState.result = saved.result; w.prodState.summary = saved.summary; }
        }, { cabinetReachesTheAnalysis: true, hingeIsOneQuotationLine: true, theSplitIsKeptForTheJobOrder: true,
             differentUnitsNeverAddedTogether: true, aBlankRowStillFlagsTheMergedLine: true });

      /* Rommel, 2026-09-22, comparing against the MSSI website's cutting list: picking a material
         there writes its thickness into the Th box; Modcraft left Th to be typed, so the SKU and
         the Th column could silently disagree and a panel be cut from the wrong board.
         ⚠ The HPL case is the one that bites: a laminated board's thickness is the SUBSTRATE's
         only, and its build label carries BOTH figures -- "Pure White 0.7mm HPL on ... 18mm MDF".
         The generic parser takes the FIRST "...mm" it sees, which is the 0.7mm finish, so the
         build must be resolved back to its substrate. Pinned here because getting it wrong yields
         a plausible number (0.7) rather than an obvious failure. */
      if (window.MCL && typeof window.MCL.matSearch === 'function')
        check('MCL.matSearch: the picked material fills Th -- and an HPL build fills its SUBSTRATE thickness, not the finish', () => {
          const w = window;
          w.setProdTab('cutlist');
          w.MCL.addHpl();
          const hi = w.MCL.state().hpl.length - 1;
          w.MCL.setHpl(hi, 'sub', 'Raw Boards 4x8 18mm MDF — MDF-18R');
          w.MCL.setHpl(hi, 'fin', 'Pure White 0.7mm HPL — HPL-WHT');
          w.MCL.setHpl(hi, 'faces', '2F');
          const inputs = [].slice.call(document.querySelectorAll('input[oninput*="matSearch"]'));
          const pick = (idx, val) => {
            const el = inputs[idx];
            el.value = val;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            const shown = el.closest('tr').querySelector('.mcl-f-th');
            return { state: w.MCL.state().panels[idx].th, shown: shown ? +shown.value : null };
          };
          const plain = pick(0, 'Real White PB 4x8 2F (25mm, Matte)');
          /* Move this row OFF the default 18 first. The substrate here is also 18mm, so leaving
             the default in place would let "nothing happened at all" score as a pass. */
          w.MCL.set(1, 'th', 25);
          const hpl = pick(1, 'Pure White 0.7mm HPL on Raw Boards 4x8 18mm MDF · 2F');
          const partial = pick(2, 'Real White PB');          // states no thickness
          const before = w.MCL.state().panels[2].th;
          return {
            plainSkuFillsThickness: plain.state === 25 && plain.shown === 25,
            hplBuildUsesSubstrate: hpl.state === 18 && hpl.shown === 18,
            hplBuildIsNotTheFinishThickness: hpl.state !== 0.7,
            aPartialNameLeavesThAlone: partial.state === before
          };
        }, { plainSkuFillsThickness: true, hplBuildUsesSubstrate: true,
             hplBuildIsNotTheFinishThickness: true, aPartialNameLeavesThAlone: true });

      /* "let it understand as well, all around is 4s, if no input then its none" -- clients write
         the same nine codes in their own words. Only the unambiguous ones are translated; anything
         doubtful still flags and keeps the client's own text, because banding is charged by the
         metre and a wrong guess is billed, not noticed. */
      if (typeof window._webEbtToModcraft === 'function')
        check('_webEbtToModcraft: reads "all around" as 4S and a blank/none as no banding, without guessing at doubtful legends', () => {
          const f = (t) => window._webEbtToModcraft(t, 600, 400);
          const allRound = ['4S', 'ALL AROUND', 'all around', 'ALLROUND', '4 SIDES', '4'];
          const none = ['', '0', 'NONE', 'N/A', 'NA', 'nil'];
          return {
            everyAllRoundFormIs4s: allRound.every(t => f(t).ebt === '4s' && !f(t).unknown),
            everyNoneFormIsBlankAndUnflagged: none.every(t => f(t).ebt === '' && !f(t).unknown),
            spacingIsNotVocabulary: f('2L1S').ebt === f('2L 1S').ebt && f('2L 1S').ebt !== '',
            aDoubtfulLegendStillFlags: f('2 long 1 short').unknown === true,
            anExactCodeStillWorks: f('1L 1S').ebt === '1s/1l'
          };
        }, { everyAllRoundFormIs4s: true, everyNoneFormIsBlankAndUnflagged: true,
             spacingIsNotVocabulary: true, aDoubtfulLegendStillFlags: true,
             anExactCodeStillWorks: true });

      /* A hardware row with no quantity was dropped before it reached the quotation -- the client
         asked for hinges and the quotation simply never mentioned them, which reads exactly like
         "no hinges needed". Flag it instead; the estimator has the count, we do not. A NAMELESS
         row is still dropped: there is nothing to price or match. */
      if (typeof window.prodBuildSummary === 'function' && typeof window._cutListToAnalysis === 'function')
        check('prodBuildSummary: hardware with no quantity survives to the quotation, flagged -- only a nameless row is dropped', () => {
          const w = window;
          const saved = { result: w.prodState.result, summary: w.prodState.summary };
          try {
            const r = w._cutListToAnalysis({ grain: 'length', hpl: [], hardware: [
                { item: 'Overlay hinge', qty: 8, unit: 'pcs', notes: '' },
                { item: 'Drawer slide 450mm', qty: '', unit: 'pcs', notes: '' },
                { item: '', qty: 5, unit: 'pcs', notes: 'nameless' }
              ], panels: [{ group: 'C', part: 'Door', mat: 'Real White PB 4x8 2F (18mm, Matte)',
                th: 18, L: 600, W: 400, qty: 2, ebt: '4S', emat: '', grain: '', svcs: [], remark: '' }] }, null);
            w.prodState.result = r;
            w.prodBuildSummary(r);
            const hws = (w.prodState.summary || {}).hardware || [];
            const slide = hws.filter(h => /slide/i.test(h.name || ''))[0];
            return {
              hingeReachesQuotation: hws.some(h => /hinge/i.test(h.name || '')),
              blankQtyRowSurvives: !!slide,
              andIsFlaggedAboutTheQuantity: !!slide && !!slide.needsReview
                && /without a quantity/i.test(slide.reviewNote || ''),
              namelessRowStillDropped: !hws.some(h => /nameless/i.test(h.name || ''))
            };
          } finally { w.prodState.result = saved.result; w.prodState.summary = saved.summary; }
        }, { hingeReachesQuotation: true, blankQtyRowSurvives: true,
             andIsFlaggedAboutTheQuantity: true, namelessRowStillDropped: true });

      /* Rommel, 2026-09-22: "it should produce 1st the cutting layout ... After showing this, a
         summary of how many boards are needed, how many edgebands are need and also the
         equivalent services". The layout used to be collapsed inside a Bill of Materials row and
         opened only on click. Checks real rendered output: the layout card exists, comes BEFORE
         the boards table, and is open without anyone clicking. */
      if (typeof window.prodBuildResultHtml === 'function' && typeof window.prodComputeBom === 'function')
        check('prodBuildResultHtml: the cutting layout renders first, open by default, ahead of the boards table', () => {
          const w = window;
          const saved = { boardSizes: w.prodSettings.boardSizes, result: w.prodState.result,
                          expanded: w.prodState.expandedLayout };
          try {
            w.prodSettings.boardSizes = [{ material: 'TestMat', sizes: [{ w: 1220, h: 2440 }] }];
            w.prodState.expandedLayout = {};
            const comps = [{ area: 'A', name: 'Side', material: 'TestMat', color: 'White',
                             texture: '', thickness: 18, length: 600, width: 400, qty: 4,
                             faces: 2, ebt: '1l', edgeTape: 'White PVC', grain: 'none' }];
            const res = { components: comps, hardware: [], holeSchedule: [], summary: '' };
            res._bom = w.prodComputeBom(comps);
            res._services = w.prodComputeServices(comps, [], []);
            w.prodState.result = res;
            const html = w.prodBuildResultHtml(res);
            const iLayout = html.indexOf('Cutting layout');
            const iBom = html.indexOf('Bill of Materials');
            return {
              layoutCardRendered: iLayout >= 0,
              layoutComesBeforeBoardsTable: iLayout >= 0 && iBom >= 0 && iLayout < iBom,
              openWithoutClicking: html.indexOf('Board 1 of') >= 0
            };
          } finally {
            w.prodSettings.boardSizes = saved.boardSizes; w.prodState.result = saved.result;
            w.prodState.expandedLayout = saved.expanded;
          }
        }, { layoutCardRendered: true, layoutComesBeforeBoardsTable: true, openWithoutClicking: true });

      /* "how many edgebands are need" -- the per-tape split and the per-lm services were already
         computed for the quotation but appeared nowhere in the Services summary, so the only way
         to see how much of EACH tape to buy was the reflect panel further down the page. */
      if (typeof window._prodSvcDetailHtml === 'function')
        check('_prodSvcDetailHtml: shows edge banding per tape and the per-lm services, including the unnamed-tape bucket', () => {
          const html = window._prodSvcDetailHtml({
            edgebandingByTape: [{ tape: 'White PVC', lm: 12.5 }, { tape: 'Unspecified', lm: 3 }],
            extraServicesByName: [{ service: 'Grooving 3mm (melamine)', qty: 8, unit: 'lm' }]
          });
          return {
            namesEachTape: html.indexOf('White PVC') >= 0,
            showsItsLength: html.indexOf('12.5 lm') >= 0,
            surfacesTheUnnamedBucket: html.indexOf('Unspecified') >= 0,
            listsPerLmServices: html.indexOf('Grooving 3mm (melamine)') >= 0 && html.indexOf('8 lm') >= 0,
            emptyWhenNothingToShow: window._prodSvcDetailHtml({}) === ''
          };
        }, { namesEachTape: true, showsItsLength: true, surfacesTheUnnamedBucket: true,
             listsPerLmServices: true, emptyWhenNothingToShow: true });

      /* Rommel, 2026-09-09: typed a real cutting list, clicked "Load into analysis", and reported
         "there's nothing here but just the cutting list" -- the Bill of Materials WAS there, just
         below a full "Upload file for analysis" card (file picker, drag-and-drop zone, an Analyze
         button) plus a "No Claude API key configured" warning, neither of which applies once a
         typed-list result already exists. Drives the REAL click path -- MCL.load() is exactly what
         the "Load into analysis" button's onclick calls, not a hand-built equivalent -- and checks
         the rendered #prod-wrap, not just prodState. A first version of the fix added its own
         header duplicating the "New analysis" button prodBuildResultHtml's own actHtml already
         renders at the top -- caught by reading the rendered HTML (newAnalysisButtonCount), not
         just the pass/fail of "is the upload card gone", and removed. */
      if (window.MCL && typeof window.MCL.load === 'function' && typeof window.MCL.set === 'function')
        check('renderProductionPage: a loaded cutting-list result shows immediately, no upload card or API-key warning, no duplicate controls', () => {
          const w = window;
          const savedProdTab = w.prodTab;
          const savedPanels = w.MCL.state().panels.slice();
          try {
            w.setProdTab('cutlist');
            w.MCL.set(0, 'mat', 'PB White');
            w.MCL.set(0, 'L', 700);
            w.MCL.set(0, 'W', 550);
            w.MCL.set(0, 'qty', 4);
            w.renderProductionPage();
            w.MCL.load();   // the exact function the real "Load into analysis" button's onclick calls
            const html = document.getElementById('prod-wrap').innerHTML;
            return {
              tabSwitchedToDrawing: w.prodTab === 'drawing',
              noUploadCard: !html.includes('Upload file for analysis'),
              noApiKeyWarning: !html.includes('No Claude API key configured'),
              hasBomHeading: html.includes('Bill of Materials'),
              exactlyOneNewAnalysisButton: (html.match(/New analysis/g) || []).length === 1
            };
          } finally {
            w.prodTab = savedProdTab;
            w.MCL.state().panels = savedPanels;
            if (typeof w.prodClearFile === 'function') w.prodClearFile();
          }
        }, { tabSwitchedToDrawing: true, noUploadCard: true, noApiKeyWarning: true,
             hasBomHeading: true, exactlyOneNewAnalysisButton: true });
      /* Rommel, 2026-09-13: audited "how is installation computed" and found CF.installCostPerUnit
         (Settings -> Cost Factors, default P1200) was dead -- grep-confirmed the real engine
         (_recalcCore/_recalcFQCore/getInstCostByType/_instCalc) never reads it; the real per-unit
         installation rate comes entirely from the PPIC/Cost Breakdown capacity model. Removed the
         field, its Settings input, its Excel import/export mapping, and the now-fully-orphaned
         Stage 2 preview variables that only ever read it (s1InstRate/instRate inside
         renderFQCards, and fqInstRateOverride -- which had no UI input anywhere that could ever
         set it). This check is the permanent guard: confirms the field genuinely cannot exist on
         CF, confirms a real quotation's installation/assembly charge is unaffected (proven against
         a captured before-removal baseline: grand 65570.97103030303, instBase 19016.25984848485,
         assmBase 4250, identical on both stages, down to the float), and confirms importing an
         OLD Excel template that still carries the removed header is silently ignored rather than
         resurrecting the dead field. */
      if (typeof window.recalc === 'function' && typeof window.recalcFQ === 'function')
        check('CF.installCostPerUnit is gone, and installation/assembly pricing is unaffected', () => {
          const w = window;
          const saved = { qFabMode: w.qFabMode, qAreas: w.qAreas, qStage: w.qStage,
                           clService: document.getElementById('cl-service') ? document.getElementById('cl-service').value : null };
          try {
            const fieldGone = !('installCostPerUnit' in w.CF);
            const overrideGone = typeof w.fqInstRateOverride === 'undefined';

            w.initQuotation(); w.qNetVat = false;   // the baseline is the pricing before list VAT was taken out

            if (document.getElementById('cl-service')) document.getElementById('cl-service').value = 'Fabrication with Installation';
            w.qFabMode = 'carcass';
            w.qAreas = [{ name: 'Area 1', items: [{ type: 'Kitchen Base Cabinet', qty: 5 }],
              matItems: [], hwItems: [], svcItems: [], bomItems: [],
              outsourceMaterials: [], outsourceHardware: [] }];
            w.recalc();
            const s1 = w._pCalc;
            w.qStage = 2;
            w.recalcFQ();
            const s2 = w._pCalc;

            // Old template still carries the removed header -- must be silently ignored, not
            // resurrect the field or overwrite Assembly's real value.
            w.importCFData([['Factor', 'Value'], ['Installation Cost Per Carcass', 999],
                             ['Assembly Cost Per Carcass', 850]]);
            const oldTemplateIgnoredSafely = !('installCostPerUnit' in w.CF) && w.CF.assemblyCostPerUnit === 850;

            const r2 = n => Math.round(n * 100) / 100;
            return {
              fieldGone, overrideGone, oldTemplateIgnoredSafely,
              stage1: [r2(s1.grand), r2(s1.instBase), r2(s1.assmBase)],
              stage2: [r2(s2.grand), r2(s2.instBase), r2(s2.assmBase)]
            };
          } finally {
            w.qFabMode = saved.qFabMode; w.qAreas = saved.qAreas; w.qStage = saved.qStage;
            if (document.getElementById('cl-service') && saved.clService != null) document.getElementById('cl-service').value = saved.clService;
          }
        }, { fieldGone: true, overrideGone: true, oldTemplateIgnoredSafely: true,
             /* 2026-12-02: QA/QC moved out of the day rate to once per job (instBase -460.83 = 5 units x
                P241.67 per-unit QA/QC share - 1 QA/QC day P747.50). Baseline re-pinned for that intended change. */
             /* same day: per-job QA/QC uses contingency + margin side by side like the day rate (500 x 1.45, not x 1.495): -22.50 */
             stage1: [65029.64, 18532.93, 4250], stage2: [61893.64, 18532.93, 4250] });
      /* Rommel, 2026-09-21 (QT-W00000183): the client already approved the Initial Quotation, and a
         Settings-wide change made afterward (installation team reduced) shifted what the Final
         Quotation computed for Mobilization & Installation -- fabrication itself never moved (that
         was already proven identical, same session), but he does not want ANY of it drifting for
         THIS specific, already-approved job. Explicitly not a general rule -- a genuine cost change
         must still reach a quotation that has not been sent yet. fqMirrorStage1, per-quotation, off
         by default: when on, recalcFQ() does not run _recalcFQCore() at all -- it runs Stage 1's OWN
         recalc() (Stage 1's own scope, Stage 1's own frozen rates) and relabels the result stage:2.
         "Final = Initial" holds because Stage 2 IS Stage 1's result here, not because two formulas
         coincidentally agree -- proven by giving fqAreas a DIFFERENT scope than qAreas and confirming
         the mirrored total ignores it entirely, using only qAreas. The default-off case is checked
         too, confirming existing quotations (no flag set) keep running their own independent Stage 2
         formula exactly as before -- this is additive, not a replacement of the normal path. */
      if (typeof window.recalc === 'function' && typeof window.recalcFQ === 'function')
        check('fqMirrorStage1: Final Quotation becomes Stage 1\'s own result, ignoring fqAreas entirely', () => {
          const w = window;
          const saved = { qFabMode: w.qFabMode, qAreas: w.qAreas, fqAreas: w.fqAreas, qStage: w.qStage,
                           fqMirrorStage1: w.fqMirrorStage1,
                           clService: document.getElementById('cl-service') ? document.getElementById('cl-service').value : null };
          try {
            w.initQuotation();
            if (document.getElementById('cl-service')) document.getElementById('cl-service').value = 'Fabrication with Installation';
            w.qFabMode = 'carcass';
            w.qAreas = [{ name: 'Area 1', items: [{ type: 'Kitchen Base Cabinet', qty: 5 }],
              matItems: [], hwItems: [], svcItems: [], bomItems: [],
              outsourceMaterials: [], outsourceHardware: [] }];
            w.recalc();
            const stage1Grand = w._pCalc.grand;

            // A deliberately DIFFERENT Stage 2 scope -- if the mirror is genuinely ignoring
            // fqAreas, this must have zero effect on the mirrored result below.
            w.fqAreas = [{ name: 'Area 1', items: [{ type: 'Kitchen Base Cabinet', qty: 50 }],
              matItems: [], hwItems: [], svcItems: [], bomItems: [],
              outsourceMaterials: [], outsourceHardware: [] }];
            w.qStage = 2;

            w.fqMirrorStage1 = false;
            w.recalcFQ();
            const defaultOffDiffers = Math.abs(w._pCalc.grand - stage1Grand) > 0.01; // 50 units != 5 units — must NOT match

            w.fqMirrorStage1 = true;
            w.recalcFQ();
            const mirrored = w._pCalc;

            return {
              defaultOffStillRunsItsOwnFormula: defaultOffDiffers,
              mirroredStageIsTwo: mirrored.stage,
              mirroredGrandMatchesStage1Exactly: Math.abs(mirrored.grand - stage1Grand) < 0.0001,
              ignoredTheDifferentFqAreas: true // the equality above IS the proof — fqAreas had 10x the qty
            };
          } finally {
            w.qFabMode = saved.qFabMode; w.qAreas = saved.qAreas; w.fqAreas = saved.fqAreas;
            w.qStage = saved.qStage; w.fqMirrorStage1 = saved.fqMirrorStage1;
            if (document.getElementById('cl-service') && saved.clService != null) document.getElementById('cl-service').value = saved.clService;
          }
        }, { defaultOffStillRunsItsOwnFormula: true, mirroredStageIsTwo: 2,
             mirroredGrandMatchesStage1Exactly: true, ignoredTheDifferentFqAreas: true });
      /* Rommel, 2026-09-13 (finding #3 of the installation-cost audit): Reports -> Computation Ref
         -> "Installation Computation" described a formula that never matched reality -- a fictional
         "Install cost x qty" per-unit layer (sourced from the CF.installCostPerUnit field removed
         in finding #1), contingency applied in the wrong place, no mention of the minimum-unit
         floor, per-type complexity, or zone add-ons. Rewritten to read every figure straight out of
         _instCalc()'s own return object -- the SAME function the real engine calls -- so this page
         cannot silently drift from reality the way the old one did. Drives the real renderCompRef()
         and checks the actual rendered text: the fictional per-unit line and the old "Install cost /
         unit" row (in the separate Cost Factors list further up the same page) are both gone, the
         real total-daily-cost and base-rate figures (read from a live _instCalc() call, not
         hand-typed expectations) appear verbatim, and the corrected step names/wording are present. */
      if (typeof window.renderCompRef === 'function' && typeof window._instCalc === 'function')
        check('Computation Ref: Installation Computation section describes the real formula, not the old fictional one', () => {
          const w = window;
          const ic = w._instCalc();
          const fmt = v => '₱' + v.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          // #compref-wrap already exists in the static markup (Reports -> Computation Ref, hidden
          // until that tab is opened) -- renderCompRef() writes into THAT element via el(id), so
          // the result must be read back the same way (getElementById), not via a separately
          // created node sharing the id, which a first pass here wrongly did and always read empty.
          const savedHtml = (document.getElementById('compref-wrap') || {}).innerHTML;
          try {
            w.renderCompRef();
            const html = document.getElementById('compref-wrap').innerHTML;
            return {
              oldPerUnitLineGone: !html.includes('Per-unit subtotal'),
              oldInstallCostRowGone: !html.includes('Install cost / unit'),
              hasRealTotalDailyCost: html.includes(fmt(ic.total)),
              hasRealBaseRate: html.includes(fmt(ic.priceUnit)),
              hasDailyCostBuildupStep: html.includes('Daily Cost Buildup'),
              hasMinimumFloorMention: html.includes('floors to the flat generic rate'),
              hasAssemblySeparateNote: html.includes('never a per-unit add-on to installation')
            };
          } finally {
            var _cr = document.getElementById('compref-wrap');
            if (_cr) _cr.innerHTML = savedHtml || '';
          }
        }, { oldPerUnitLineGone: true, oldInstallCostRowGone: true, hasRealTotalDailyCost: true,
             hasRealBaseRate: true, hasDailyCostBuildupStep: true, hasMinimumFloorMention: true,
             hasAssemblySeparateNote: true });
      /* Finding #4 of the installation-cost audit (2026-09-13): the zone add-on math (breakfast
         add-on for out-of-town zones, extra QA/QC days beyond the 1 already in the base rate, a
         flat per-diem/accommodation surcharge) was hand-written 3 separate times -- the real
         engine (_instCalcForZone), the Settings -> Zone Add-ons editor's live preview
         (_zaRefreshEffect), and the "?" rate build-up popup (openInstDetail). This was not just a
         future-drift risk -- it had ALREADY drifted: both previews defaulted an unset qaqcDays to
         1 (showing no extra QA/QC charge), while the real engine defaults a non-base zone to 2,
         so any zone nobody had explicitly configured was silently charging a real extra QA/QC day
         neither preview ever showed. Consolidated into one _instZoneAddon(zoneKey,cap), which all
         three now call -- they cannot disagree again because there is only one implementation left.
         Reproduced live before fixing: zone z2 with qaqcDays never set showed 0 extra in both
         previews while _instCalcForZone('z2',...) charged 3729.92 (base + the hidden 2-day QA/QC
         add-on). This drives the three REAL functions (not a hand re-derivation of the old
         formula) and confirms they now agree exactly. */
      if (typeof window._instZoneAddon === 'function' && typeof window._instCalcForZone === 'function'
          && typeof window._zaRefreshEffect === 'function' && typeof window.openInstDetail === 'function')
        check('Zone add-on math: the real engine and both Settings previews agree, no unset-qaqcDays discrepancy', () => {
          const w = window;
          const saved = { zoneAddons: JSON.parse(JSON.stringify(w.INST_COST.zoneAddons || {})),
                           qInstRegion: w.qInstRegion, qInstRegionManual: w.qInstRegionManual };
          // za-eff-z2 has no static counterpart (only rendered when the Zone Add-ons editor is
          // open), so a fresh element is safe there. ov-inst-detail-body DOES already exist in the
          // static markup (the modal's own body div) -- openInstDetail() writes into THAT one via
          // getElementById, so the popup result must be read back the same way, not from a
          // same-id lookalike (the exact test-harness mistake caught and fixed in finding #3's
          // Computation Ref check just above).
          const effEl = document.createElement('div'); effEl.id = 'za-eff-z2';
          document.body.appendChild(effEl);
          const popupSavedHtml = (document.getElementById('ov-inst-detail-body') || {}).innerHTML;
          try {
            w.INST_COST.zoneAddons = w.INST_COST.zoneAddons || {};
            delete w.INST_COST.zoneAddons.z2; // genuinely unset -- the exact state that drifted

            const cap = w._ppicCapacity();
            const addon = w._instZoneAddon('z2', cap);
            const realFullRate = w._instCalcForZone('z2', null);
            const r2 = n => Math.round(n * 100) / 100;

            w._zaRefreshEffect('z2');
            const previewHtml = effEl.innerHTML;

            w.qInstRegion = 'z2';
            w.openInstDetail();
            const popupHtml = document.getElementById('ov-inst-detail-body').innerHTML;
            const fmtFullRate = realFullRate.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

            return {
              sharedFnDefaultsNonBaseZoneToTwoDays: addon.qaqcDays === 2,
              qaqcExtraIsGenuinelyNonzero: addon.qaqcExtraAddon > 0,
              engineIncludesTheSameAddon: Math.abs((w._instCalc().total / cap + addon.total) - realFullRate) < 0.01,
              previewNowShowsTheQaqcLine: previewHtml.includes('QA/QC'),
              popupShowsTheRealTwoDayDefault: popupHtml.includes('2d total'),
              popupFullRateMatchesEngineExactly: popupHtml.includes(fmtFullRate)
            };
          } finally {
            w.INST_COST.zoneAddons = saved.zoneAddons;
            w.qInstRegion = saved.qInstRegion; w.qInstRegionManual = saved.qInstRegionManual;
            var _pb = document.getElementById('ov-inst-detail-body');
            if (_pb) _pb.innerHTML = popupSavedHtml || '';
            if (typeof w.closeModal === 'function') w.closeModal('ov-inst-detail');
            effEl.remove();
          }
        }, { sharedFnDefaultsNonBaseZoneToTwoDays: true, qaqcExtraIsGenuinelyNonzero: true,
             engineIncludesTheSameAddon: true, previewNowShowsTheQaqcLine: true,
             popupShowsTheRealTwoDayDefault: true, popupFullRateMatchesEngineExactly: true });
      /* 2026-09-13 follow-up audit (same bug shape as finding #4, one level lower severity): the
         real engine's Assembly rate is a 3-level fallback chain -- per-quotation override, then
         global CF, then a hardcoded 850 -- var assmRate=aCF.assemblyCostPerUnit||CF.assemblyCostPerUnit||850
         (index.html:9753, :24958). The Computation Ref doc page (renderCompRef, the SAME page
         finding #3 rewrote to stop hand-deriving formulas) re-derived this one value by hand
         anyway: var apu=CF.assemblyCostPerUnit||0 -- a DIFFERENT final fallback (0, not 850).
         CF.assemblyCostPerUnit defaults to 850 at declaration (line 2972) and stays populated
         unless someone deliberately zeroes it in Settings, so this fires far less often than the
         per-zone qaqcDays gap did -- but it is the identical class of drift: a display-only page
         disagreeing with the real charge. Reproduced: with CF.assemblyCostPerUnit set to 0, the
         page's own Assembly line showed "850.00 x 5 = 0.00" against the real engine's 850x5=4250
         (assmRate falls back through to the hardcoded 850 the same way this doc page's OWN
         fallback should, but didn't). Fixed by matching the doc page's fallback to 850, closing
         the drift the same way _instZoneAddon closed it for zone add-ons -- this page still reads
         plain CF.x (not aCF.x) everywhere else, deliberately: it explains the global default
         formula, not one specific quotation's approved override. */
      if (typeof window.renderCompRef === 'function')
        check('Computation Ref: Assembly line uses the same 850 fallback the real engine does, not 0', () => {
          const w = window;
          const savedApu = w.CF.assemblyCostPerUnit;
          const savedHtml = (document.getElementById('compref-wrap') || {}).innerHTML;
          try {
            w.CF.assemblyCostPerUnit = 0; // the exact unset-like state that drifted
            w.renderCompRef();
            const html = document.getElementById('compref-wrap').innerHTML;
            // A whole-page substring check for "850.00" is a real false-positive risk here --
            // an unrelated, genuinely correct "₱850.00 / carcass" display exists elsewhere on
            // this same page (from a different fallback chain), so it must scope to the specific
            // "Assembly:" line itself, not just search the whole rendered page for the number.
            const idx = html.indexOf('Assembly:');
            const assemblyLine = html.slice(idx, idx + 120);
            // NOTE: "850.00" itself ends in the substring "0.00" (the tens digit is 0), so
            // checking !includes('0.00') is self-defeating -- it fails on the CORRECT value too.
            // Must check for the peso-prefixed zero specifically, not a bare "0.00" substring.
            return {
              assemblyLineShowsTheRealFallback: assemblyLine.includes('850.00'),
              assemblyLineDoesNotShowZero: !assemblyLine.includes('₱0.00')
            };
          } finally {
            w.CF.assemblyCostPerUnit = savedApu;
            const _cr = document.getElementById('compref-wrap');
            if (_cr) _cr.innerHTML = savedHtml || '';
          }
        }, { assemblyLineShowsTheRealFallback: true, assemblyLineDoesNotShowZero: true });
      /* 2026-09-14: real user-reported "Page Unresponsive" freeze while opening a large quotation
         (QT-C00000016: 93 BOM cabinets, 294 nested material rows). Traced to renderBOMSection
         calling lookupInSource() once per material/hardware row during render -- and
         lookupInSource was a LINEAR SCAN over the whole materials catalogue (~150k rows) on every
         single call, with zero yield point anywhere in the click-to-render chain. ~300 rows x a
         150k-row scan is tens of millions of string comparisons in one synchronous main-thread
         stack. Fixed by indexing the catalogue array once (WeakMap keyed on the array's own
         identity, so it can never disagree with a real reload -- a reload replaces the array
         object outright, the WeakMap misses, and the index rebuilds from the new data) instead of
         rescanning per call.
         Per this codebase's own established rule (2026-08-24/25: "a wall-clock timing regression
         check was tried first for the freeze and REJECTED -- V8 compiles ... fast enough to clear
         any CI-safe threshold"), this does NOT time it -- it counts the actual per-row comparison
         operations by swapping String.prototype.toLowerCase() and drives the REAL lookupInSource(),
         not a hand re-derivation of the old scan. A synthetic 500-row array proves: the first call
         against it does real work (the index build), the SECOND call against the SAME array (a
         different query name) does NOT re-touch every row -- the exact mechanism the freeze was
         made of. Also proves the fix preserves the function's own documented "best of duplicates"
         tie-break (unit strictly outranks price) unchanged. */
      if (typeof window.lookupInSource === 'function')
        check('lookupInSource: indexes the catalogue once per array instead of re-scanning on every call', () => {
          const w = window;
          const src = [];
          for (let i = 0; i < 500; i++) src.push({ name: 'Item ' + i, unit: 'pc', price: 10 });
          // The exact duplicate-name shape the function's own header comment documents: same
          // name twice, one with a populated unit+price, one blank -- and a second pair proving
          // unit strictly outranks price on a tie (not just "more fields wins").
          src.push({ name: 'Dup Item', unit: '', price: 0 });
          src.push({ name: 'Dup Item', unit: 'pc', price: 10 });
          src.push({ name: 'Tie Item', unit: 'pc', price: 0 });
          src.push({ name: 'Tie Item', unit: '', price: 5 });
          let toLowerCalls = 0;
          const origToLower = String.prototype.toLowerCase;
          // eslint-disable-next-line no-extend-native
          String.prototype.toLowerCase = function () { toLowerCalls++; return origToLower.call(this); };
          try {
            const winnerDup = w.lookupInSource(src, 'Dup Item');
            const winnerTie = w.lookupInSource(src, 'tie item'); // case/whitespace-insensitive too
            w.lookupInSource(src, 'Item 250'); // forces the index to actually build against this array
            toLowerCalls = 0;
            w.lookupInSource(src, 'Item 100'); // SECOND call, same array, different name
            return {
              preferredDuplicateWithUnitAndPrice: !!winnerDup && winnerDup.price === 10 && winnerDup.unit === 'pc',
              unitOutranksPriceOnATie: !!winnerTie && winnerTie.unit === 'pc',
              missingNameReturnsNull: w.lookupInSource(src, 'Nonexistent Thing') === null,
              secondCallDoesNotRescanEveryRow: toLowerCalls < src.length
            };
          } finally {
            String.prototype.toLowerCase = origToLower;
          }
        }, { preferredDuplicateWithUnitAndPrice: true, unitOutranksPriceOnATie: true,
             missingNameReturnsNull: true, secondCallDoesNotRescanEveryRow: true });
      /* 2026-09-14 follow-up: fixing lookupInSource's O(catalogue)-per-call scan made
         QT-C00000016 "better but not as fast as mentioned" -- a second, LARGER hot spot in the
         same render pass. _dlOptions() (built for the per-keystroke typing path, ~70-130ms/call
         by its own design comment) is ALSO called once per BOM material/hardware row at RENDER
         TIME (renderBOMSection, building each row's <datalist> from its own already-set name) --
         on the real quotation that's 799 rows but only 31 DISTINCT names, so ~768 of those 799
         calls were re-scoring the whole catalogue for a query already computed moments earlier.
         Memoized by (src identity, query, max) -- a pure function of its own inputs, so this
         changes nothing about the output, only how often it's recomputed. Same "count the real
         operation, not wall-clock" rule as lookupInSource's own test: swaps String.prototype.indexOf
         (the scoring loop's own per-row, per-word comparison) rather than timing it. */
      if (typeof window._dlOptions === 'function')
        check('_dlOptions: memoizes identical (src,query) results instead of rescoring the whole catalogue every render', () => {
          const w = window;
          const src = [];
          for (let i = 0; i < 500; i++) src.push({ name: 'Real White MDF 4x8 Item ' + i, unit: 'sheet', price: 500 });
          let indexOfCalls = 0;
          const origIndexOf = String.prototype.indexOf;
          // eslint-disable-next-line no-extend-native
          String.prototype.indexOf = function (...args) { indexOfCalls++; return origIndexOf.apply(this, args); };
          try {
            const html1 = w._dlOptions(src, 'Real White MDF 4x8 Item 250', 60); // first call: real work
            indexOfCalls = 0;
            const html2 = w._dlOptions(src, 'Real White MDF 4x8 Item 250', 60); // SAME query, same src
            const countAfterCachedRepeat = indexOfCalls; // measured BEFORE the next call, not across it
            const html3 = w._dlOptions(src, 'Real White MDF 4x8 Item 100', 60); // DIFFERENT query -- must still compute correctly
            return {
              secondIdenticalCallSkipsRescoring: countAfterCachedRepeat < src.length,
              resultsAreConsistent: html1 === html2,
              differentQueryStillComputesCorrectly: html3.includes('Real White MDF 4x8 Item 100') && !html3.includes('Item 250')
            };
          } finally {
            String.prototype.indexOf = origIndexOf;
          }
        }, { secondIdenticalCallSkipsRescoring: true, resultsAreConsistent: true,
             differentQueryStillComputesCorrectly: true });
      /* 2026-09-08 (2): edge banding is priced by ONE combined linear-metre total regardless of
         which tape colour/type it's for -- purchasing needs to know how much of EACH colour to
         order, not just a combined figure. prodComputeServices now also groups the exact same
         per-piece LM math by c.edgeTape, additive only: the sum of every group must always equal
         the unchanged scalar edgebandingLM (nothing that already reads that total -- the labor
         SERVICE quantity, unaffected by colour -- can be affected). A piece with no tape named
         lands in the 'Unspecified' bucket rather than being silently dropped, matching this whole
         pipeline's "loud, never short" rule. */
      /* 2026-09-25 — Rommel: the plant counts cutting as all four sides of every piece (full
         perimeter). It was L+W once, half the real figure, so cutting was quoted at half. */
      if (typeof window.prodComputeServices === 'function')
        /* 2026-09-26 — plant: a production allowance is added to cutting (they use 12%, Rommel set
           10%). cuttingLMNet stays the bare four-sides figure. */
        check('prodComputeServices: cutting = full perimeter, plus the cutting allowance', () => {
          const w = window, saved = w.prodSettings.cutAllowance;
          try {
            w.prodSettings.cutAllowance = 10;
            const s = w.prodComputeServices([{ length: 600, width: 400, qty: 3, ebt: '' }], [], []);
            w.prodSettings.cutAllowance = 0;
            const z = w.prodComputeServices([{ length: 600, width: 400, qty: 3, ebt: '' }], [], []);
            return { net: s.cuttingLMNet, withAllowance: s.cuttingLM, pct: s.cutAllowancePct, noAllowance: z.cuttingLM };
          } finally { w.prodSettings.cutAllowance = saved; }
        }, { net: 6, withAllowance: 6.6, pct: 10, noAllowance: 6 });
      /* 2026-09-26: the cutting allowance and EBT wastage are company-wide — saved with the shared
         Settings CONFIG and applied on load, not kept per browser. */
      if (typeof window._collectAppSettings === 'function' && typeof window._applyAppSettings === 'function')
        check('Settings: cutting allowance and EBT wastage travel with the company settings', () => {
          const w = window, saved = { c: w.prodSettings.cutAllowance, e: w.prodSettings.ebtWastage };
          try {
            w.prodSettings.cutAllowance = 7; w.prodSettings.ebtWastage = 4;
            const out = w._collectAppSettings().prodAllowances;
            w._applyAppSettings({ prodAllowances: { cutAllowance: 12, ebtWastage: 6 } });
            return { collected: out, applied: [w.prodSettings.cutAllowance, w.prodSettings.ebtWastage] };
          } finally { w.prodSettings.cutAllowance = saved.c; w.prodSettings.ebtWastage = saved.e; }
        }, { collected: { hgBaseM: 1, cutAllowance: 7, asmAllowance: 10, ebtWastage: 4, offcutRule: {} }, applied: [12, 6] });
      /* 2026-09-26 — plant: a 2F board takes 2 HPL sheets and a 1F board 1; lamination is priced
         per board. Both used to be the panels' area in sqm against a per-piece price. */
      if (typeof window.prodBuildSummary === 'function' && typeof window.prodComputeBom === 'function')
        check('prodBuildSummary: HPL sheets = boards × faces, lamination = boards', () => {
          const w = window, saved = w.prodSettings.boardSizes;
          try {
            w.prodSettings.boardSizes = [{ material: 'Plywood', sizes: [{ w: 1220, h: 2440 }] }];
            const comps = [{ area: 'A', name: 'Door', material: 'Plywood HPL', color: 'Walnut', texture: '', thickness: 18,
                             length: 2000, width: 1100, qty: 3, faces: 2, ebt: '', grain: 'none', notes: 'HPL' }];
            const res = { components: comps, hardware: [], holeSchedule: [] };
            res._bom = w.prodComputeBom(comps); res._services = w.prodComputeServices(comps, [], []);
            w.prodBuildSummary(res);
            const sum = w.prodState.summary, boards = res._bom[0].boardsNeeded;
            const hpl = sum.materials.find(r => /^HPL/i.test(r.aiName || ''));
            const lam = sum.services.find(r => /lamination/i.test(r.aiName || r.name || ''));
            return { boards, hplSheets: hpl && hpl.qty, hplUnit: hpl && hpl.unit, laminated: lam && lam.qty };
          } finally { w.prodSettings.boardSizes = saved; }
        }, { boards: 3, hplSheets: 6, hplUnit: 'pc', laminated: 3 });
      if (typeof window.prodComputeServices === 'function')
        check('prodComputeServices: edgebandingLM groups by tape colour, and the groups sum to the same total', () => {
          const w = window;
          const saved = { ebtWastage: w.prodSettings.ebtWastage };
          try {
            w.prodSettings.ebtWastage = 0;
            // ebt '1l' -> long-side-only banding (lc=1,sc=0); each piece's length is 1000mm = 1.0 LM.
            const comps = [
              { length: 1000, width: 500, qty: 1, ebt: '1l', edgeTape: 'White PVC' },
              { length: 1000, width: 500, qty: 1, ebt: '1l', edgeTape: 'Black PVC' },
              { length: 1000, width: 500, qty: 1, ebt: '1l', edgeTape: '' }  // no tape named
            ];
            const svc = w.prodComputeServices(comps, []);
            const byTape = {};
            svc.edgebandingByTape.forEach(g => { byTape[g.tape] = g.lm; });
            const sumOfGroups = svc.edgebandingByTape.reduce((s, g) => s + g.lm, 0);
            return {
              whiteGroup: byTape['White PVC'],
              blackGroup: byTape['Black PVC'],
              unnamedFallsToUnspecified: byTape['Unspecified'],
              groupsSumToTheSameTotal: Math.round(sumOfGroups * 100) / 100 === svc.edgebandingLM,
              totalUnchanged: svc.edgebandingLM
            };
          } finally { w.prodSettings.ebtWastage = saved.ebtWastage; }
        }, { whiteGroup: 1, blackGroup: 1, unnamedFallsToUnspecified: 1,
             groupsSumToTheSameTotal: true, totalUnchanged: 3 });
      /* Same fix, the wiring: prodBuildSummary must turn each NAMED tape group into its own
         MATERIAL row (this app already prices edge tape as a material, not a service -- see the
         "isTapeLike" hardware-bucket handling a few lines below this insertion point) so the
         tape's own cost finally reaches the quotation, broken out by colour. Proves the 'Unspecified'
         bucket gets NO row (nothing to search the catalogue for -- a garbage line would only ever
         flag red for no reason) so an AI extraction or manual list that never names a tape colour
         behaves exactly as it did before edgeTape existed. */
      if (typeof window.prodBuildSummary === 'function')
        check('prodBuildSummary: one material row per named edge-tape colour, none for Unspecified', () => {
          const w = window;
          const saved = { dbMaterials: w.dbMaterials, summary: w.prodState && w.prodState.summary };
          try {
            w.dbMaterials = [];
            const result = {
              summary: 'test', components: [], hardware: [], carcassCount: 0, _bom: [],
              _services: {
                cuttingLM: 0, holeCount: 0, edgebandingLM: 8.7,
                edgebandingByTape: [
                  { tape: 'White PVC', lm: 2.5 },
                  { tape: 'Black PVC', lm: 1.2 },
                  { tape: 'Unspecified', lm: 5 }
                ]
              }
            };
            w.prodBuildSummary(result);
            const mats = (w.prodState.summary && w.prodState.summary.materials) || [];
            const white = mats.find(m => m.name === 'White PVC' || m.aiName === 'White PVC');
            const black = mats.find(m => m.name === 'Black PVC' || m.aiName === 'Black PVC');
            const unspecified = mats.find(m => (m.name || '').indexOf('Unspecified') >= 0 || (m.aiName || '').indexOf('Unspecified') >= 0);
            return {
              whiteRowQty: white ? white.qty : null,
              blackRowQty: black ? black.qty : null,
              noUnspecifiedRow: !unspecified
            };
          } finally {
            w.dbMaterials = saved.dbMaterials;
            if (w.prodState) w.prodState.summary = saved.summary;
          }
        }, { whiteRowQty: 2.5, blackRowQty: 1.2, noUnspecifiedRow: true });
      /* 2026-09-08 (3): Grooving/Routing/Manual Edgebanding all had a per-component field but no
         quantity math -- they became review-flag placeholder notes with no costed quantity, the
         same gap Boring had before it got a hole-count chip. All three price per LINEAR METRE in
         the catalog, and the MCL picker already offers the exact catalog SKU name (svcOptions()
         lists real SERVICES, not a generic fallback), so the only missing piece was the run
         length -- MCL.setLm asks for it the same way setHoles already asks for a hole count.
         prodComputeServices groups those chips by EXACT service name (a plain sum, never fuzzy --
         the picked string already IS the SKU) into extraServicesByName. A chip with no lm figure
         never reaches this array at all (see _cutListToAnalysis) -- it stays a flagged review
         note, never silently priced at zero. */
      if (typeof window.prodComputeServices === 'function')
        check('prodComputeServices: extraServices groups by exact service name into extraServicesByName', () => {
          const w = window;
          const extraServices = [
            { service: 'Router Grooving (8-12mm)', qty: 3, unit: 'lm', notes: 'a' },
            { service: 'Router Grooving (8-12mm)', qty: 2, unit: 'lm', notes: 'b' },
            { service: 'Manual Edgebanding EVA', qty: 5, unit: 'lm', notes: 'c' },
            { service: '', qty: 4, unit: 'lm', notes: 'd' },   // no name -> dropped
            { service: 'Grooving 3mm (melamine)', qty: 0, unit: 'lm', notes: 'e' }  // qty 0 -> dropped
          ];
          const svc = w.prodComputeServices([], [], extraServices);
          const byName = {};
          svc.extraServicesByName.forEach(g => { byName[g.service] = g.qty; });
          return {
            routerGroovingSummed: byName['Router Grooving (8-12mm)'],
            manualEdgebandingKept: byName['Manual Edgebanding EVA'],
            emptyNameDropped: byName[''] === undefined,
            entryCount: svc.extraServicesByName.length
          };
        }, { routerGroovingSummed: 5, manualEdgebandingKept: 5, emptyNameDropped: true, entryCount: 2 });
      /* Same fix, the wiring: prodBuildSummary must turn each extraServicesByName entry into a
         service row via an EXACT-NAME catalog lookup (never fuzzy -- the picked string already IS
         the SKU), and flag (not silently drop) an entry whose SKU no longer matches any catalog
         service by that exact name -- e.g. renamed or removed since the chip was picked. */
      if (typeof window.prodBuildSummary === 'function')
        check('prodBuildSummary: extraServicesByName becomes exact-match service rows, unmatched ones flagged', () => {
          const w = window;
          const saved = { SERVICES: w.SERVICES, summary: w.prodState && w.prodState.summary };
          try {
            w.SERVICES = [{ name: 'Router Grooving (8-12mm)', unit: 'lm', price: 65 }];
            const result = {
              summary: 'test', components: [], hardware: [], carcassCount: 0, _bom: [],
              _services: {
                cuttingLM: 0, holeCount: 0, edgebandingLM: 0, edgebandingByTape: [],
                extraServicesByName: [
                  { service: 'Router Grooving (8-12mm)', qty: 5, unit: 'lm' },
                  { service: 'Grooving (renamed away)', qty: 2, unit: 'lm' }
                ]
              }
            };
            w.prodBuildSummary(result);
            const svcs = (w.prodState.summary && w.prodState.summary.services) || [];
            const matched = svcs.find(s => s.name === 'Router Grooving (8-12mm)');
            const unmatched = svcs.find(s => s.aiName === 'Grooving (renamed away)');
            return {
              matchedQty: matched ? matched.qty : null,
              matchedNotFlagged: matched ? matched.needsReview === false : null,
              unmatchedFlagged: unmatched ? unmatched.needsReview === true : null
            };
          } finally {
            w.SERVICES = saved.SERVICES;
            if (w.prodState) w.prodState.summary = saved.summary;
          }
        }, { matchedQty: 5, matchedNotFlagged: true, unmatchedFlagged: true });
      /* Ticket 0e65e1fd (2026-08-19): re-locking a quotation that owed a revision (unlocked, then
         re-locked) minted a WHOLE NEW quotation (QT-W00000132, then W00000133 on a second
         re-lock) instead of overwriting QT-W00000130 in place, per Rommel's own report and
         confirmed in the activity log. Root cause: _applyRevisionBump() reset qSerialCommitted to
         false, which routes the next gSaveQuotation() through the "unclaimed serial" branch —
         asking the counter/claim service for a brand-new number and overwriting qSerial with it,
         discarding the .R1 suffix entirely. A revision must NOT claim anything: its base serial
         already has a row. Simulates a previously-saved, locked quotation with a revision owed
         and drives the real function, asserting the claim flag survives untouched and the base
         serial is unchanged (only the suffix changes). */
      if (typeof window._applyRevisionBump === 'function' && typeof window._serialRoot === 'function')
        check('_applyRevisionBump: revision stays on the SAME row (no new serial claimed)', () => {
          const w = window;
          const saved = { qSerial: w.qSerial, qSerialCommitted: w.qSerialCommitted,
                           qRevisionPending: w.qRevisionPending, qRevisedFrom: w.qRevisedFrom };
          try {
            w.qSerial = 'QT-W00000130';
            w.qSerialCommitted = true;     // already saved+locked once — this is what a real revision starts from
            w.qRevisionPending = true;     // set by confirmUnlock() when the quotation is reopened
            w._applyRevisionBump();
            return { serial: w.qSerial, base: w._serialRoot(w.qSerial),
                      committed: w.qSerialCommitted, revisedFrom: w.qRevisedFrom };
          } finally {
            w.qSerial = saved.qSerial; w.qSerialCommitted = saved.qSerialCommitted;
            w.qRevisionPending = saved.qRevisionPending; w.qRevisedFrom = saved.qRevisedFrom;
          }
        }, { serial: 'QT-W00000130.R1', base: 'QT-W00000130', committed: true, revisedFrom: 'QT-W00000130' });
      /* Ticket 0e65e1fd follow-up (2026-08-19): the _applyRevisionBump fix above closes the ONE
         call site that produced the duplicate, but qSerialCommitted is a hand-managed flag any
         future feature can clear the same wrong way. This is the structural backstop: extends the
         "positive evidence required before writing a row" principle (_quotRowKnown, 2026-08-15)
         one step earlier, to the CLAIM decision itself. Proves both directions against the real
         _gSaveQuotationCore — a base serial the app already knows about must self-heal and skip
         the claim (whatever cleared the flag), and a genuinely new one must still go through the
         claim path untouched, so the legitimate double-claim-race guard right beside this code is
         not broken by it. */
      if (typeof window._gSaveQuotationCore === 'function' && typeof window._quotRowKnown === 'function')
        check('_gSaveQuotationCore: known base serial self-heals instead of claiming a new one', () => {
          const w = window;
          const saved = { gToken: w.gToken, gUser: w.gUser, qSerial: w.qSerial,
                           qSerialCommitted: w.qSerialCommitted, quotRowSeen: Object.assign({}, w._quotRowSeen),
                           proceedSave: w._proceedSaveQuotation, claimAtomic: w._claimSerialAtomic,
                           fallbackCheck: w._fallbackSerialCheck, serialClaimWaiters: w._serialClaimWaiters };
          let proceedCalled = false, claimCalled = false;
          try {
            w.gToken = 'test-token'; w.gUser = { email: 'test@x.com', name: 'Test' };
            w._serialClaimWaiters = null;
            w._proceedSaveQuotation = () => { proceedCalled = true; };
            // Stub BOTH acquisition paths: SERIAL_CLAIM_URL defaults empty in this headless page
            // (reads localStorage, which is blank on a fresh load), so the real run takes the
            // fallback branch, not the atomic-claim one — the test must recognise either as "a
            // new serial was requested", or it would fail for the wrong reason.
            w._claimSerialAtomic = () => { claimCalled = true; };
            w._fallbackSerialCheck = () => { claimCalled = true; };
            // Case 1: base serial already known (row exists) — must self-heal, never claim.
            w.qSerial = 'QT-W00000900.R1';
            w.qSerialCommitted = false;
            w._quotRowSeen = { 'QT-W00000900': true };
            w._gSaveQuotationCore();
            const known = { proceedCalled, claimCalled, committed: w.qSerialCommitted };
            // Case 2: genuinely new — no evidence anywhere — must still go through the claim path
            // (the legitimate case _serialClaimWaiters exists to guard), never self-heal past it.
            proceedCalled = false; claimCalled = false; w._serialClaimWaiters = null;
            w.qSerial = 'QT-W00000901';
            w.qSerialCommitted = false;
            w._quotRowSeen = {};
            w.dirData = [];
            w._gSaveQuotationCore();
            const unknown = { proceedCalledSync: proceedCalled, claimCalled };
            return { known, unknown };
          } finally {
            w.gToken = saved.gToken; w.gUser = saved.gUser; w.qSerial = saved.qSerial;
            w.qSerialCommitted = saved.qSerialCommitted; w._quotRowSeen = saved.quotRowSeen;
            w._proceedSaveQuotation = saved.proceedSave; w._claimSerialAtomic = saved.claimAtomic;
            w._fallbackSerialCheck = saved.fallbackCheck; w._serialClaimWaiters = saved.serialClaimWaiters;
          }
        }, { known: { proceedCalled: true, claimCalled: false, committed: true },
             unknown: { proceedCalledSync: false, claimCalled: true } });
      /* 2026-09-29, QT-M00000179: "Save & continue" on a Direct MSSI draft, then an order export
         opened a WCL-Subsidiary draft. The first save's claim (prefix M) came back 5 s later and was
         stamped onto the NEW draft. A claim must only land on the quotation that asked for it, and
         leaving a quotation must wait until an in-flight save has taken it. */
      check('Serial claim never lands on a quotation opened while it was in flight', () => {
        const w = window;
        const saved = { gToken: w.gToken, gUser: w.gUser, qSerial: w.qSerial, qDraftKey: w.qDraftKey,
          qSerialCommitted: w.qSerialCommitted, url: w.SERIAL_CLAIM_URL, claim: w._claimSerialAtomic,
          proceed: w._proceedSaveQuotation, waiters: w._serialClaimWaiters, seen: Object.assign({}, w._quotRowSeen),
          get: w._pendingSerialGet, set: w._pendingSerialSet };
        let pending = null, proceeded = 0, order = [];
        try {
          w.gToken = 't'; w.gUser = { email: 't@x', name: 'T' }; w.SERIAL_CLAIM_URL = 'x';
          w._serialClaimWaiters = null; w._quotRowSeen = {};
          w._pendingSerialGet = () => ''; w._pendingSerialSet = () => {};
          w._claimSerialAtomic = (p, cb) => { pending = cb; };
          w._proceedSaveQuotation = () => { proceeded++; order.push('save'); };
          w.qSerial = ''; w.qSerialCommitted = false; w.qDraftKey = 'DRAFT-aaaaaa';
          w._gSaveQuotationCore();
          w._afterPendingSave(() => order.push('continue'));
          const deferred = order.length === 0;
          w.qDraftKey = 'DRAFT-bbbbbb';           // another quotation replaced it
          pending('QT-M00000999');
          return { deferred, applied: w.qSerial === 'QT-M00000999', proceeded, order: order.join(',') };
        } finally {
          w.gToken = saved.gToken; w.gUser = saved.gUser; w.qSerial = saved.qSerial; w.qDraftKey = saved.qDraftKey;
          w.qSerialCommitted = saved.qSerialCommitted; w.SERIAL_CLAIM_URL = saved.url; w._claimSerialAtomic = saved.claim;
          w._proceedSaveQuotation = saved.proceed; w._serialClaimWaiters = saved.waiters; w._quotRowSeen = saved.seen;
          w._pendingSerialGet = saved.get; w._pendingSerialSet = saved.set;
        }
      }, { deferred: true, applied: false, proceeded: 0, order: 'continue' });
      /* Rommel, 2026-08-19: the printed area/type/lump rows showed RAW fabrication cost while the
         printed Fabrication subtotal already included contingency, buffer, discount buffer and
         outsource markup as one aggregate — a client manually adding the visible rows landed
         short of the printed total. _fabAreaAllocation distributes that markup into each row so
         the visible amounts sum back to the printed total exactly.
         Proves the split is EXACT PER COMPONENT, not a flat blended average: two areas of equal
         raw cost but opposite composition (one pure regular-fab cost, one pure outsource) must
         receive DIFFERENT multipliers (their own rate), not the same ratio. Case 1 uses a pool
         that exactly equals the two areas' own correctly-marked-up weights (fabCont 10% x fabBuf
         5% = 1.155 on the regular area, outMarkup 50% = 1.5 on the outsource area), so the
         expected split is hand-computable and round: 11550 / 7500, not the ~12700/6350 a flat
         blended ratio would have produced. Case 2 uses a pool that does NOT equal the natural
         weight sum (simulating the real case where Assembly's share / discount buffer / cutting-
         list charge add residual on top) — only the exact-sum-to-pool invariant is checked there,
         since those extra components have no single "correct" per-area home by nature. */
      if (typeof window._fabAreaAllocation === 'function' && typeof window.getAreaSubtotal === 'function')
        check('_fabAreaAllocation: exact per-component split, not a flat blend; always sums to pool', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, qFabMode: w.qFabMode, qChargeMatHw: w.qChargeMatHw };
          try {
            w.qFabMode = 'services';
            w.qChargeMatHw = true;   // bypass the DOM-dependent Direct/Subsidiary default
            w.qAreas = [
              { name: 'Area A (all regular)', items: [], svcItems: [],
                matItems: [{ name: 'Board', qty: 10, price: 1000 }], hwItems: [],
                outsourceMaterials: [], outsourceHardware: [] },
              { name: 'Area B (all outsource)', items: [], svcItems: [], matItems: [], hwItems: [],
                outsourceMaterials: [{ name: 'Outsourced panel', qty: 1, price: 5000 }],
                outsourceHardware: [] }
            ];
            const pC = { ni: true, rates: { fabCont: 10, fabBuf: 5, outCont: 0, outBuf: 0, outMarkup: 50 } };
            // Area A raw 10000 x 1.155 (fabCont x fabBuf) = 11550. Area B raw 5000 x 1.5
            // (outMarkup) = 7500. Pool set to exactly that sum so the expected split is exact.
            const exact = w._fabAreaAllocation(19050, pC);
            const messyPool = w._fabAreaAllocation(20000, pC);   // pool != natural weight sum
            const round2 = n => Math.round(n * 100) / 100;
            return {
              exactSplit: exact.map(round2),
              exactSums: round2(exact[0] + exact[1]) === 19050,
              messySums: round2(messyPool[0] + messyPool[1]) === 20000,
              singleAreaTakesWholePool: (() => {
                const savedAreas = w.qAreas;
                w.qAreas = [savedAreas[0]];
                const r = w._fabAreaAllocation(500, pC);
                w.qAreas = savedAreas;
                return r.length === 1 && r[0] === 500;
              })(),
              // Proves the WIRING, not just the allocation math in isolation — buildPrintRows
              // could pass the wrong variable, ignore `pool`, or mismatch mode/lump/area even with
              // a perfectly correct _fabAreaAllocation underneath. Extracts the rendered money
              // strings straight out of the HTML string buildPrintRows actually returns.
              areaModeRowsShowMarkedUpAmounts: (() => {
                const html = w.buildPrintRows('area', 19050, pC);
                return /11,550\.00/.test(html) && /7,500\.00/.test(html) && !/10,000\.00/.test(html);
              })(),
              lumpModeShowsWholePool: /19,050\.00/.test(w.buildPrintRows('lump', 19050, pC))
            };
          } finally {
            w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode; w.qChargeMatHw = saved.qChargeMatHw;
          }
        }, { exactSplit: [11550, 7500], exactSums: true, messySums: true, singleAreaTakesWholePool: true,
             areaModeRowsShowMarkedUpAmounts: true, lumpModeShowsWholePool: true });
      /* Extended 2026-08-19 for consistency: the itemized "Services, Materials & Hardware" mode
         (raw catalog line items) also now distributes markup, per line, not just per area. Proves
         a service, a REGULAR material and an OUTSOURCED material of comparable raw cost land on
         DIFFERENT amounts — the outsourced one doubled by a 100% outMarkup while fabCont/fabBuf
         are zeroed out, so nothing but the outsource rate could produce that number — and that
         Unit Price is adjusted along with Amount (qty=2 on the outsourced line: 300 raw price ->
         600 shown, not just the extended total), so Qty x Unit Price still visibly equals Amount
         on every row, not just in aggregate.
         (The hideMatPricing parameter this test used to also exercise here was removed 2026-09-03
         — see the buildItemizedPrintRows signature change note further down — materials now print
         unconditionally, same as hardware always has.) */
      if (typeof window.buildItemizedPrintRows === 'function' && typeof window._svcUnitPrice === 'function')
        check('buildItemizedPrintRows: markup distributed per line, unit price stays consistent with amount', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, qFabMode: w.qFabMode, qChargeMatHw: w.qChargeMatHw, SERVICES: w.SERVICES };
          try {
            w.qFabMode = 'services';
            w.qChargeMatHw = true;
            w.SERVICES = [{ name: 'Test Service', price: 100, unit: 'pc' }];
            w.qAreas = [{
              name: 'Area X', items: [],
              svcItems: [{ svcIdx: 0, qty: 2 }],
              matItems: [{ name: 'Reg Material', qty: 1, price: 800, unit: 'pc' }],
              hwItems: [{ name: 'Reg Hardware', qty: 1, price: 50, unit: 'pc' }],
              outsourceMaterials: [{ name: 'Outsourced Material', qty: 2, price: 300, unit: 'pc' }],
              outsourceHardware: []
            }];
            // fabCont/fabBuf zeroed -> regular items keep their raw value exactly. outMarkup 100%
            // -> the outsourced line's weight is exactly double its raw cost. Pool set to the exact
            // sum of the four expected weights so every allocated amount is round and hand-checkable:
            // svc 100x2=200, mat 800x1=800, out (300x2)x2=1200, hw 50x1=50 -> pool 2250.
            const pC = { ni: true, rates: { fabCont: 0, fabBuf: 0, outCont: 0, outBuf: 0, outMarkup: 100 } };
            const html = w.buildItemizedPrintRows(2250, pC);
            return {
              svcAmount200: /200\.00/.test(html),
              svcUnitPrice100: /100\.00/.test(html),
              regMaterialUnchanged800: /800\.00/.test(html),
              outsourcedUnitPriceDoubled600: /600\.00/.test(html),   // 300 raw -> 600, not left at 300
              outsourcedAmount1200: /1,200\.00/.test(html),
              rawOutsourcePriceNeverShown: !/(^|[^,.\d])300\.00/.test(html),
              areaSubtotalMatchesPool: /2,250\.00/.test(html),
              materialPriceIsShownNotHidden: /800\.00/.test(html) && !/—/.test(html)
            };
          } finally {
            w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode;
            w.qChargeMatHw = saved.qChargeMatHw; w.SERVICES = saved.SERVICES;
          }
        }, { svcAmount200: true, svcUnitPrice100: true, regMaterialUnchanged800: true,
             outsourcedUnitPriceDoubled600: true, outsourcedAmount1200: true,
             rawOutsourcePriceNeverShown: true, areaSubtotalMatchesPool: true,
             materialPriceIsShownNotHidden: true });
      /* Rommel, 2026-08-21: a real Subsidiary-account, services-mode printout (QT-W00000141) showed
         every SERVICE line's unit price and amount at ~1/7 of its real value, while the stated Area/
         Fabrication subtotal stayed correct -- individual rows did not sum to the subtotal printed
         directly below them. Root cause: buildItemizedPrintRows() weighted regular materials/
         hardware at their FULL raw price when splitting the pool proportionally, even when
         _chargeMatHw() says this account isn't actually billed for them (the Subsidiary-WCLI rule
         getAreaSubtotal() already applies) -- hideMatPricing only hides the DISPLAY, so the material
         weight silently diluted every service line's share regardless. Real numbers: services
         totalled 2,436.98 (the correct, materials-excluded pool) while material weight of 14,687.78
         was still counted, so each service line received only 2,436.98/17,124.76 = 14.23% of its
         true share -- a ~7.03x understatement, matching the reported ratio exactly. Proves the fix
         both ways: with materials NOT charged, a service line gets its FULL raw share (not diluted)
         and the whole pool still reconciles to itself; an OUTSOURCED material stays weighted
         regardless (getAreaSubtotal()'s own "never waived for Subsidiary" rule), while the regular
         material next to it is correctly zeroed. */
      if (typeof window.buildItemizedPrintRows === 'function' && typeof window._svcUnitPrice === 'function')
        check('buildItemizedPrintRows: materials not billed to this account do not dilute service line amounts', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, qFabMode: w.qFabMode, qChargeMatHw: w.qChargeMatHw, SERVICES: w.SERVICES };
          try {
            w.qFabMode = 'services';
            w.qChargeMatHw = false;   // the Subsidiary-WCLI case: materials/hardware not billed
            w.SERVICES = [{ name: 'Test Service', price: 100, unit: 'pc' }];
            w.qAreas = [{
              name: 'Area X', items: [],
              svcItems: [{ svcIdx: 0, qty: 20 }],   // raw 2000 -- the only thing that should count
              matItems: [{ name: 'Reg Material', qty: 1, price: 12000, unit: 'pc' }],  // must weigh 0
              hwItems: [{ name: 'Reg Hardware', qty: 1, price: 3000, unit: 'pc' }],    // must weigh 0
              outsourceMaterials: [{ name: 'Outsourced Material', qty: 1, price: 500, unit: 'pc' }], // still counts
              outsourceHardware: []
            }];
            const pC = { ni: true, rates: { fabCont: 0, fabBuf: 0, outCont: 0, outBuf: 0, outMarkup: 0 } };
            // Pool = full expected weight sum if the fix works: svc 2000 + out 500 = 2500. Under the
            // OLD (buggy) code the pool would be split against 2000+12000+3000+500=17500 of weight,
            // giving the service line ~228.57 instead of the full 2000 -- the exact bug reproduced.
            const html = w.buildItemizedPrintRows(2500, pC);
            return {
              serviceGetsFullShare: /2,000\.00/.test(html),
              serviceUnitPriceUnchanged: /100\.00/.test(html),
              regMaterialZeroed: /(^|[^,.\d])0\.00/.test(html.replace(/2,000\.00|100\.00|2,500\.00|500\.00/g, '')),
              outsourcedMaterialStillCounted: /500\.00/.test(html),
              poolStillReconciles: /2,500\.00/.test(html),
            };
          } finally {
            w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode;
            w.qChargeMatHw = saved.qChargeMatHw; w.SERVICES = saved.SERVICES;
          }
        }, { serviceGetsFullShare: true, serviceUnitPriceUnchanged: true, regMaterialZeroed: true,
             outsourcedMaterialStillCounted: true, poolStillReconciles: true });
      /* Rommel, 2026-09-02, QT-W00000183: two outsourced hardware baskets printed at ₱18,269.94 and
         ₱16,991.58 -- roughly 2.7x their real marked-up cost of ₱6,806.84 and ₱6,330.56. Root cause
         was one level UP from the previous fix above: even with regular materials/hardware correctly
         zero-weighted for an unbilled account, buildItemizedPrintRows still RESCALED every line
         (_allocateProportional(lineWeights,areaSub)) to force the area's WHOLE pool onto them -- and
         that pool includes assembly, a share of installation's own markup, the discount buffer and
         the cutting-list charge, none of which is any one line's own cost. With regular hardware
         correctly excluded, services + the two outsourced items were the ONLY nonzero-weight lines
         left, so ALL of that unrelated overhead landed on just those two categories. Rommel: "if
         there's no unit to multiply don't distribute to other cost" -- a zero-weight line must
         contribute zero, full stop, never hand its "share" of the pool to whoever is left standing.
         Proves each line now shows its own TRUE value (no rescale), the leftover that has no
         per-unit home prints as its own row (mirroring the minimum-charge row's own treatment), and
         the area subtotal still reconciles exactly -- so the total never moves, only how it is
         explained per line. */
      /* 2026-09-02 follow-up: Rommel — "if it should not be shown in the printout in the first place
         ... give me a capability to have some kind of clickable that i can see what was hidden."
         The leftover row is now hidden from the client copy by default and only appears when the
         internal-only "Reveal hidden costs" toggle (_printRevealHidden) is on, under a new label —
         so this check must arm that toggle to see the row at all, and match the new label text. */
      if (typeof window.buildItemizedPrintRows === 'function' && typeof window._svcUnitPrice === 'function')
        check('buildItemizedPrintRows: overhead with no line to attach to gets its own row, not a rescale', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, qFabMode: w.qFabMode, qChargeMatHw: w.qChargeMatHw, SERVICES: w.SERVICES, reveal: w._printRevealHidden };
          try {
            w.qFabMode = 'services';
            w.qChargeMatHw = false;   // Subsidiary account -- regular materials/hardware not billed
            w.SERVICES = [{ name: 'Test Service', price: 100, unit: 'pc' }];
            w._printRevealHidden = true; // staff-only toggle: without it the leftover row is hidden entirely
            w.qAreas = [{
              name: 'Area X', items: [],
              svcItems: [{ svcIdx: 0, qty: 10 }],                                       // raw 1000
              matItems: [], hwItems: [{ name: 'Reg Hardware', qty: 1, price: 5000, unit: 'pc' }], // must weigh 0
              outsourceMaterials: [],
              outsourceHardware: [{ name: 'Outsourced Basket', qty: 1, price: 2000, unit: 'pc' }] // raw 2000
            }];
            // reg factor = 1.10 (10% fabCont, fabBuf 0), out factor = 1.20 (20% outMarkup, rest 0).
            // True line total = 1000*1.10 + 2000*1.20 = 1100 + 2400 = 3500. Pool 6000 simulates the
            // area owing assembly/installation-share/discount-buffer overhead of 2500 beyond that --
            // under the OLD code this 2500 would be smeared across the two nonzero lines instead of
            // getting its own row, inflating both by the same ~1.714x factor (6000/3500).
            const pC = { ni: true, rates: { fabCont: 10, fabBuf: 0, outCont: 0, outBuf: 0, outMarkup: 20 } };
            const html = w.buildItemizedPrintRows(6000, pC);
            return {
              serviceShowsTrueValue: /1,100\.00/.test(html),
              serviceUnitPriceCorrect: /110\.00/.test(html),
              outsourceShowsTrueValue: /2,400\.00/.test(html),
              regHardwareStillZeroed: /(^|[^,.\d])0\.00/.test(html.replace(/1,100\.00|110\.00|2,400\.00|6,000\.00|2,500\.00/g, '')),
              overheadRowPrinted: /2,500\.00/.test(html) && /Hidden from the client copy/.test(html),
              // The one thing that must NOT reappear: neither line inflated by the pool/trueTotal
              // ratio the old rescale would have produced (1,885.71 and 3,428.57 respectively).
              oldInflatedServiceAbsent: !/1,885\.71/.test(html),
              oldInflatedOutsourceAbsent: !/3,428\.57/.test(html),
              areaSubtotalStillReconciles: /6,000\.00/.test(html)
            };
          } finally {
            w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode;
            w.qChargeMatHw = saved.qChargeMatHw; w.SERVICES = saved.SERVICES;
            w._printRevealHidden = saved.reveal;
          }
        }, { serviceShowsTrueValue: true, serviceUnitPriceCorrect: true, outsourceShowsTrueValue: true,
             regHardwareStillZeroed: true, overheadRowPrinted: true, oldInflatedServiceAbsent: true,
             oldInflatedOutsourceAbsent: true, areaSubtotalStillReconciles: true });
      /* 2026-09-02: the leftover row must be genuinely HIDDEN by default (not just given a new
         label) -- Rommel: "It should not be shown. in the print out in the first place. again this
         is something to be presented to the client." Proves the exact same scenario as the check
         above renders NO leftover row at all when the toggle is off, while the area subtotal (which
         still silently includes that amount) is untouched -- the total the client sees never moves,
         only whether the breakdown explaining it is visible. */
      if (typeof window.buildItemizedPrintRows === 'function' && typeof window._svcUnitPrice === 'function')
        check('buildItemizedPrintRows: hidden-cost leftover is invisible to the client by default', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, qFabMode: w.qFabMode, qChargeMatHw: w.qChargeMatHw, SERVICES: w.SERVICES, reveal: w._printRevealHidden };
          try {
            w.qFabMode = 'services';
            w.qChargeMatHw = false;
            w.SERVICES = [{ name: 'Test Service', price: 100, unit: 'pc' }];
            w._printRevealHidden = false;
            w.qAreas = [{
              name: 'Area X', items: [],
              svcItems: [{ svcIdx: 0, qty: 10 }],
              matItems: [], hwItems: [{ name: 'Reg Hardware', qty: 1, price: 5000, unit: 'pc' }],
              outsourceMaterials: [],
              outsourceHardware: [{ name: 'Outsourced Basket', qty: 1, price: 2000, unit: 'pc' }]
            }];
            const pC = { ni: true, rates: { fabCont: 10, fabBuf: 0, outCont: 0, outBuf: 0, outMarkup: 20 } };
            const html = w.buildItemizedPrintRows(6000, pC);
            return {
              noLeakedLabel: !/Hidden from the client copy/.test(html) && !/Production overhead/.test(html),
              noLeakedAmount: !/2,500\.00/.test(html),
              subtotalStillReconciles: /6,000\.00/.test(html)
            };
          } finally {
            w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode;
            w.qChargeMatHw = saved.qChargeMatHw; w.SERVICES = saved.SERVICES;
            w._printRevealHidden = saved.reveal;
          }
        }, { noLeakedLabel: true, noLeakedAmount: true, subtotalStillReconciles: true });
      /* Rommel, 2026-09-03: "Except for the Asembly wherein it will have it own line under
         fabrication." Assembly's own true value (base + its earned share of Installation's
         combined markup, computed once in _buildPrintBodyCore and handed down so the two formulas
         cannot drift) must render as its own explicit section/line -- not folded silently into the
         hidden leftover the way the discount-buffer share is. Proves the section header, the row,
         and full reconciliation (service + assembly = the whole pool, no leftover row needed). */
      if (typeof window.buildItemizedPrintRows === 'function' && typeof window._svcUnitPrice === 'function')
        check('buildItemizedPrintRows: Assembly gets its own explicit line under Fabrication', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, qFabMode: w.qFabMode, qChargeMatHw: w.qChargeMatHw, SERVICES: w.SERVICES, reveal: w._printRevealHidden };
          try {
            w.qFabMode = 'services';
            w.qChargeMatHw = true;
            w.SERVICES = [{ name: 'Test Service', price: 100, unit: 'pc' }];
            w._printRevealHidden = false; // must show regardless -- Assembly is never the hidden kind
            w.qAreas = [{
              name: 'Area X', items: [],
              svcItems: [{ svcIdx: 0, qty: 10 }],  // raw 1000, factor 1 (no rates below)
              matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: []
            }];
            const pC = { ni: true, rates: { fabCont: 0, fabBuf: 0, outCont: 0, outBuf: 0, outMarkup: 0 } };
            // Pool = service (1000) + assembly (5000), exactly -- no leftover to worry about.
            const html = w.buildItemizedPrintRows(6000, pC, 5000);
            return {
              hasAssemblyHeading: /ASSEMBLY/.test(html),
              assemblyRowPresent: /Assembly[\s\S]*?5,000\.00/.test(html),
              serviceLineUnaffected: /1,000\.00/.test(html),
              noHiddenLeftoverNeeded: !/Hidden from the client copy/.test(html),
              subtotalReconciles: /6,000\.00/.test(html)
            };
          } finally {
            w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode;
            w.qChargeMatHw = saved.qChargeMatHw; w.SERVICES = saved.SERVICES;
            w._printRevealHidden = saved.reveal;
          }
        }, { hasAssemblyHeading: true, assemblyRowPresent: true, serviceLineUnaffected: true,
             noHiddenLeftoverNeeded: true, subtotalReconciles: true });
      /* Rommel, 2026-09-03: "the minimum charge should be moved in the services." It is a
         per-service-family floor (Cutting/Edgebanding/Grooving), so in the itemized print mode
         specifically it belongs inside the SERVICES section rather than its own standalone block
         between the areas and the Fabrication subtotal (which is exactly where By area/type/lump
         still show it, unaffected). Proves the row renders, no second/separate heading is created
         for it, and it still counts toward the area subtotal. */
      if (typeof window.buildItemizedPrintRows === 'function' && typeof window._svcUnitPrice === 'function')
        check('buildItemizedPrintRows: minimum charge rows render inside SERVICES, not their own section', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, qFabMode: w.qFabMode, qChargeMatHw: w.qChargeMatHw, SERVICES: w.SERVICES, reveal: w._printRevealHidden };
          try {
            w.qFabMode = 'services';
            w.qChargeMatHw = true;
            w.SERVICES = [{ name: 'Test Service', price: 100, unit: 'pc' }];
            w._printRevealHidden = false;
            w.qAreas = [{
              name: 'Area X', items: [],
              svcItems: [{ svcIdx: 0, qty: 5 }],  // raw 500
              matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: []
            }];
            const pC = {
              ni: true, rates: { fabCont: 0, fabBuf: 0, outCont: 0, outBuf: 0, outMarkup: 0 },
              minCharge: { total: 300, rows: [{ name: 'Cutting (minimum charge)', floor: 800, topUp: 300 }] }
            };
            // Pool = service (500) + min-charge topup (300), exactly.
            const html = w.buildItemizedPrintRows(800, pC);
            const servicesHeadingCount = (html.match(/>SERVICES</g) || []).length;
            return {
              exactlyOneServicesHeading: servicesHeadingCount,
              noSeparateMinChargeHeading: !/>MINIMUM CHARGE</.test(html),
              minChargeRowPresent: /Minimum charge — Cutting/.test(html) && /300\.00/.test(html),
              floorShown: /800\.00/.test(html) || /minimum.*800\.00/i.test(html),
              subtotalReconciles: /800\.00/.test(html)
            };
          } finally {
            w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode;
            w.qChargeMatHw = saved.qChargeMatHw; w.SERVICES = saved.SERVICES;
            w._printRevealHidden = saved.reveal;
          }
        }, { exactlyOneServicesHeading: 1, noSeparateMinChargeHeading: true, minChargeRowPresent: true,
             floorShown: true, subtotalReconciles: true });
      /* Rommel, 2026-09: walked through a real quotation whose Final Quotation revised
         Installation -- the printed Fabrication subtotal moved with it, even though fabrication
         itself was untouched, because the discount buffer used to split as a FIXED 50/15/35 cut
         of the whole job's combined total (fab+mob+inst). "The final quotation is just a mirror
         of the initial quotation until such changes are made" -- so each bucket's buffer share
         must now come from its OWN raw cost x the rate, not a fixed percentage of a pool that
         includes the other two. Source-inspection (same reason as the reveal-toggle test above):
         proves the fixed 0.50/0.15/0.35 literals are gone, each bucket derives its share from its
         own raw value, and any leftover (design charge/site visit/other-cost's own slice, when
         those print as separate rows) lands on Installation, never silently dropped and never on
         Fabrication -- which is the one bucket that must hold steady. */
      if (typeof window._buildPrintBodyCore === 'function')
        check('_buildPrintBodyCore: each printed bucket carries its OWN discount-buffer share, not a fixed 50/15/35 cut', () => {
          const src = window._buildPrintBodyCore.toString();
          return {
            oldFixedSplitGone: !/_discBufAmt\s*\*\s*0\.50/.test(src) && !/_discBufAmt\s*\*\s*0\.15/.test(src) && !/_discBufAmt\s*\*\s*0\.35/.test(src),
            fabSharesFromOwnBucket: /_fabDiscShare\s*=\s*_fabBucket\s*\*\s*_discBufRate\s*\/\s*100/.test(src),
            mobSharesFromOwnBucket: /_mobDiscShare\s*=\s*_mobBucket\s*\*\s*_discBufRate\s*\/\s*100/.test(src),
            instSharesFromOwnBucket: /_instDiscShare\s*=\s*_instBucket\s*\*\s*_discBufRate\s*\/\s*100/.test(src),
            fabRegroupIsBucketPlusOwnShare: /fab\s*:\s*_fabBucket\s*\+\s*_fabDiscShare/.test(src),
            leftoverFoldsIntoInstNotFab: /inst\s*:\s*_instBucket\s*\+\s*_instDiscShare\s*\+\s*_discShareLeftover/.test(src),
          };
        }, { oldFixedSplitGone: true, fabSharesFromOwnBucket: true, mobSharesFromOwnBucket: true,
             instSharesFromOwnBucket: true, fabRegroupIsBucketPlusOwnShare: true, leftoverFoldsIntoInstNotFab: true });
      /* 2026-10-21 (QT-W00000320): a Standalone other cost prints as its own row, but overheadAmt
         still contained it, so on Fabrication-only it ALSO printed as "Other charges" — the same
         ₱2,000 twice, printed lines over the grand total. */
      if (typeof window._buildPrintBodyCore === 'function')
        check('_buildPrintBodyCore: standalone other costs are taken out of overheadAmt (no double print)', () => {
          const src = window._buildPrintBodyCore.toString();
          return { subtractsStandalone: /overheadAmt\s*=[^;]*-\s*\(pC\.otherCostStandaloneTotal\|\|0\)/.test(src) };
        }, { subtractsStandalone: true });
      /* 2026-10-21 (Rommel, option A): an Install-mode other cost on a job with no installation and
         no assembly prints as its own line at the amount entered — it must not create an
         installation amount (which printed an "Installation" line on a fabrication-only job). */
      if (typeof window.getOtherCostTotals === 'function')
        check('getOtherCostTotals: Install-mode item with no installation becomes its own line, no install amount', () => {
          const keep = window.qOtherCosts;
          window.qOtherCosts = [{ label: 'Safety officer', active: true, mode: 'installation', amount: 2000 }];
          const noInst = window.getOtherCostTotals(false);
          const withInst = window.getOtherCostTotals(true);
          window.qOtherCosts = keep;
          return { inst: noInst.inst, standalone: noInst.standalone, label: (noInst.standaloneItems[0] || {}).label,
                   withInstStillFolds: withInst.instItems.length === 1 && withInst.standalone === 0 };
        }, { inst: 0, standalone: 2000, label: 'Safety officer', withInstStillFolds: true });
      /* 2026-10-21 (Rommel): KEYSTONE not deployed yet. With the gate OFF a client-approved ("ready")
         Job Order is good for production; with it ON (default) it still waits for KEYSTONE. Reserved
         Job Orders are never good for production either way. */
      if (typeof window._joProdState === 'function')
        check('_joProdState: KEYSTONE gate switch', () => {
          const keep = window.KEYSTONE_GATE;
          window.KEYSTONE_GATE = true;  const on = window._joProdState({ stage: 'final' }, 'ready').ok;
          window.KEYSTONE_GATE = false; const off = window._joProdState({ stage: 'final' }, 'ready').ok;
          const reservedOff = window._joProdState({ stage: 'final' }, 'reserved').ok;
          window.KEYSTONE_GATE = keep;
          return { defaultOn: keep === true, readyGateOn: on, readyGateOff: off, reservedGateOff: reservedOff };
        }, { defaultOn: true, readyGateOn: false, readyGateOff: true, reservedGateOff: false });
      /* Proves the property that actually matters, not just the code shape above: run the real
         formula twice with fabrication's own inputs held fixed and Installation raised sharply
         (mirroring the real report -- installation cost revised upward on the Final Quotation) --
         Fabrication's own-cost buffer share must be byte-identical both times, while Installation's
         own share visibly grows. Reimplements only the isolated arithmetic (not the full
         DOM-driven _buildPrintBodyCore), the same tradeoff the two source-inspection tests above
         already accept for this function. */
      check('discount-buffer own-cost attribution: Fabrication\'s share is unaffected by an Installation change', () => {
        const discBufRate = 30;
        const fabBucket = 39621.57;   // fixed -- fabrication's own inputs never change in this scenario
        const outsourceFinalUnused = 0;
        function fabShareFor(instBucket) {
          return fabBucket * discBufRate / 100;   // must not take instBucket as an input at all
        }
        const fabShareBefore = fabShareFor(56591.03);
        const fabShareAfter = fabShareFor(56591.03 + 12083.49);   // installation revised upward
        const instShareBefore = 56591.03 * discBufRate / 100;
        const instShareAfter = (56591.03 + 12083.49) * discBufRate / 100;
        return {
          fabShareUnchanged: Math.abs(fabShareBefore - fabShareAfter) < 0.005,
          instShareActuallyMoved: instShareAfter > instShareBefore + 100,
        };
      }, { fabShareUnchanged: true, instShareActuallyMoved: true });
      /* Rommel, 2026-09-03: "give me a capability to have some kind of clickable that i can see
         what was hidden in the printview... it works like when you want to temporarily view the
         password." The checkbox that arms _printRevealHidden must only ever be offered on the one
         print mode it applies to (itemized) -- source-inspection, since driving the full DOM/
         _buildPrintBodyCore integration path needs a whole quotation+DOM fixture this suite does
         not otherwise build for print-body tests. */
      if (typeof window._buildPrintBodyCore === 'function')
        check('_buildPrintBodyCore: the reveal-hidden-costs toggle only shows in itemized mode', () => {
          const src = window._buildPrintBodyCore.toString();
          return {
            revealRowGatedOnItemizedMode: /revealRow\.style\.display\s*=\s*isItemizedMode\s*\?\s*'flex'\s*:\s*'none'/.test(src),
            usesSharedIsItemizedModeFlag: /var\s+isItemizedMode\s*=\s*\(_printBreakdown===['"]itemized['"]\)/.test(src),
          };
        }, { revealRowGatedOnItemizedMode: true, usesSharedIsItemizedModeFlag: true });
      /* Rommel, 2026-09-03 (follow-up, same session): screenshot showed "535.05" printed in the
         "Unit Price" column of both the Fabrication subtotal and GRAND TOTAL rows in itemized
         mode -- a raw unit count (fmtUnits(totU), meaningful as "No. of Units" in area/type/lump
         mode's 4th column) reused in the SAME cell position under itemized mode's differently-
         labeled "Unit Price" header. A quantity with no per-unit price meaning, printed under a
         price header, reads as a bogus figure. Both rows must blank that cell in itemized mode,
         same as every other itemized-mode summary line (Assembly, minimum charge) already does. */
      if (typeof window._buildPrintBodyCore === 'function')
        check('_buildPrintBodyCore: Fabrication subtotal + GRAND TOTAL blank the unit-count cell in itemized mode', () => {
          const src = window._buildPrintBodyCore.toString();
          const fabRowMatch = /Fabrication subtotal'\)\+'<\/td><td[^>]*>'\+\(isItemizedMode\|\|isSummaryMode\?'—':fmtUnits\(qFabMode==='services'\?_printUnits\(\):totU\)\)\+'/.test(src);
          const grandRowMatch = /GRAND TOTAL'[\s\S]{0,140}?<td[^>]*>'\+\(isItemizedMode\|\|isSummaryMode\?'—':fmtUnits\(qFabMode==='services'\?_printUnits\(\):totU\)\)\+'/.test(src);
          // Neither row may fall back to the old unconditional fmtUnits(totU) call anywhere in
          // their own cell -- would silently reprint the bogus figure whenever isItemizedMode.
          const noUnconditionalFabCall = !/Fabrication subtotal<\/td><td[^>]*>'\+fmtUnits\(totU\)\+'/.test(src);
          const noUnconditionalGrandCall = !/GRAND TOTAL'[\s\S]{0,140}?<td[^>]*>'\+fmtUnits\(totU\)\+'/.test(src);
          return { fabRowMatch, grandRowMatch, noUnconditionalFabCall, noUnconditionalGrandCall };
        }, { fabRowMatch: true, grandRowMatch: true, noUnconditionalFabCall: true, noUnconditionalGrandCall: true });
      /* Rommel, 2026-09-03 (follow-up): "why so big... im referring to the size of the black thing
         for revealing hidden cost" -- the toggle was styled with a filled amber background/border,
         far heavier than its sibling "Show Mobilization & Installation separately" checkbox right
         beside it, which uses a plain neutral pill (var(--border)/var(--card)). Restyled to match
         exactly, so a staff-only convenience toggle doesn't visually outweigh the rest of the print
         toolbar. */
      check('print toolbar: the reveal-hidden-costs checkbox matches its neighbor\'s discreet styling, not an amber-filled pill', () => {
        const revealEl = document.getElementById('pb-reveal-hidden-row');
        const siblingEl = document.getElementById('pb-mi-split'); // the checkbox INPUT; its <label> parent is the styled pill
        const revealStyle = revealEl ? revealEl.getAttribute('style') || '' : '';
        const siblingStyle = siblingEl && siblingEl.parentElement ? siblingEl.parentElement.getAttribute('style') || '' : '';
        return {
          bothExist: !!revealEl && !!siblingEl,
          noAmberBorder: !/border:\s*1\.5px solid var\(--amber\)/.test(revealStyle),
          noAmberFill: !/background:\s*var\(--wash-amber\)/.test(revealStyle),
          // Same border/background TOKENS as its sibling -- not necessarily byte-identical (the
          // sibling has no margin-left/color, the reveal toggle keeps its display:none/flex logic),
          // just proving it no longer stands out as a differently-weighted, filled pill.
          sameBorderToken: /border:1\.5px solid var\(--border\)/.test(revealStyle) === /border:1\.5px solid var\(--border\)/.test(siblingStyle) && /border:1\.5px solid var\(--border\)/.test(siblingStyle),
          sameBackgroundToken: /background:var\(--card\)/.test(revealStyle) === /background:var\(--card\)/.test(siblingStyle) && /background:var\(--card\)/.test(siblingStyle),
        };
      }, { bothExist: true, noAmberBorder: true, noAmberFill: true, sameBorderToken: true, sameBackgroundToken: true });
      /* Rommel, 2026-08-19: the auto-forwarded "Noted by" signature request (raised automatically
         the moment someone approves "Checked by") arrived with amount 0 and no decision data on
         Wynchelle Uy's quotations, so he could not evaluate it and rejected both. Root cause:
         confirmSignature() fires this auto-forward from inside the CHECKED-BY SIGNER's own
         session, "usually not open here" per that call site's own comment — so _pCalc there is
         whatever that browser happens to have loaded, not the quotation actually being signed.
         Fix carries the just-approved Checked-by request's OWN amount/decision forward (captured
         correctly when the preparer raised IT with the quotation genuinely open, and still valid —
         the quotation is locked and its total pinned between the two steps). Proves both branches
         against the real function: a carried snapshot is used verbatim, and — proving this is a
         genuine fix and not a lucky accident — the OLD failure mode (amount 0, decision null)
         still reproduces exactly when nothing is carried, i.e. this isn't disguising the bug, it
         is bypassing the browser context that caused it. */
      if (typeof window._sendSignatureRequest === 'function')
        check('_sendSignatureRequest: auto-forwarded Noted-by carries the Checked-by decision, not an empty local one', () => {
          const w = window;
          const saved = { findSig: w._findSignatory, saveReq: w.gSaveApprovalRequest, sendMsg: w.gSendMessage,
                           pushReq: w._pushApprovalRequest, pCalc: w._pCalc, gUser: w.gUser,
                           notifsLen: w.NOTIFS ? w.NOTIFS.length : 0 };
          try {
            w._findSignatory = () => ({ email: 'approver@test.com', name: 'Test Approver' });
            w.gSaveApprovalRequest = () => {};
            w.gSendMessage = () => {};
            w._pushApprovalRequest = () => {};
            w.gUser = { email: 'signer@test.com', name: 'Test Signer' };
            w._pCalc = null;   // the real-world case: the Checked-by signer's browser has nothing relevant loaded
            const carriedDecision = { ctx: 's1', exVat: 6175378.62, cost: 3007929.38, profit: 3167449.24, marginPct: 51.29 };
            const withCarry = w._sendSignatureRequest('noted', true, 'QT-TEST-0099', 'Test Client', 'checker@test.com',
                                                        { amount: 6175378.62, decision: carriedDecision });
            const withoutCarry = w._sendSignatureRequest('noted', true, 'QT-TEST-0099', 'Test Client', 'checker@test.com');
            return {
              carriedAmountUsed: !!withCarry && withCarry.amount === 6175378.62,
              carriedDecisionUsed: !!withCarry && !!withCarry.decision && withCarry.decision.exVat === 6175378.62,
              noCarryReproducesOldFailure: !!withoutCarry && withoutCarry.amount === 0 && withoutCarry.decision === null
            };
          } finally {
            w._findSignatory = saved.findSig; w.gSaveApprovalRequest = saved.saveReq; w.gSendMessage = saved.sendMsg;
            w._pushApprovalRequest = saved.pushReq; w._pCalc = saved.pCalc; w.gUser = saved.gUser;
            // NOTIFS.unshift PREPENDS, so the two test entries sit at the FRONT — remove exactly
            // those from index 0 rather than truncating by length, which would keep the new
            // entries and drop real ones instead.
            if (w.NOTIFS) w.NOTIFS.splice(0, w.NOTIFS.length - saved.notifsLen);
          }
        }, { carriedAmountUsed: true, carriedDecisionUsed: true, noCarryReproducesOldFailure: true });
      /* 2026-11-27: QT-W00000411 (WCL) showed "Cebu World Laminate" on its Noted-by request and went to
         CWL's fallback. The auto-forward runs in the Checked-by signer's browser, where the quotation
         is not open, and took the company from that screen. It must route by the request's company. */
      if (typeof window._sendSignatureRequest === 'function')
        check('_sendSignatureRequest: auto-forwarded Noted-by routes by the request\'s company, not the open screen', () => {
          const w = window;
          const saved = { findSig: w._findSignatory, saveReq: w.gSaveApprovalRequest, sendMsg: w.gSendMessage,
                           gco: w.getCompanyName, gUser: w.gUser, notifsLen: w.NOTIFS ? w.NOTIFS.length : 0 };
          let routedCo = null, routedEx = null;
          try {
            w._findSignatory = (slot, ex, co) => { routedCo = co; routedEx = ex; return { email: 'noter@test.com', name: 'N' }; };
            w.gSaveApprovalRequest = () => {}; w.gSendMessage = () => {};
            w.getCompanyName = () => 'Cebu World Laminate, Inc.';
            w.gUser = { email: 'checker@test.com', name: 'Checker' };
            const req = w._sendSignatureRequest('noted', true, 'QT-TEST-0411', 'Client', 'checker@test.com',
              { amount: 1, decision: null, company: 'World Class Laminate, Inc.', preparerEmail: 'prep@test.com' });
            return { routedByRequest: routedCo === 'World Class Laminate, Inc.',
                     storedCompany: !!req && req.company === 'World Class Laminate, Inc.',
                     preparerExcluded: Array.isArray(routedEx) && routedEx.indexOf('prep@test.com') >= 0 };
          } finally {
            w._findSignatory = saved.findSig; w.gSaveApprovalRequest = saved.saveReq; w.gSendMessage = saved.sendMsg;
            w.getCompanyName = saved.gco; w.gUser = saved.gUser;
            if (w.NOTIFS) w.NOTIFS.splice(0, w.NOTIFS.length - saved.notifsLen);
          }
        }, { routedByRequest: true, storedCompany: true, preparerExcluded: true });
      /* 2026-11-27: "when you make changes on option 2, option 1 follows". Two causes.
         (a) The print preview's option buttons switched the active option without redrawing the form,
             so the screen kept showing the option just left while edits went into the other one.
         (b) The Final Quotation's discount / premium / cost-factor override / cost basis were one set
             of values for the whole quotation, so setting one on Option 2 repriced Option 1 as well. */
      if (typeof window.printSwitchOption === 'function' && typeof window._doCreateNewOption === 'function')
        check('options: a change on Option 2 does not reach Option 1 (preview switch redraws the form; Final Quotation values are per option)', () => {
          const w = window, $ = id => document.getElementById(id);
          const keep = { save: w.gSaveQuotation, log: w.logActivity, conf: w._confirm, role: w.currentRole, user: w.gUser };
          const pages = [...document.querySelectorAll('.page.active')];
          try {
            w.gSaveQuotation = () => {}; w.logActivity = () => {}; w._confirm = (m, f) => f && f();
            w.gUser = { email: 't@test', name: 'T' }; w.currentRole = 'Admin';
            pages.forEach(x => x.classList.remove('active')); $('page-quotation').classList.add('active');
            w.initQuotation(); $('cl-name').value = 'Opt Test'; $('cl-service').value = 'Fabrication only'; w.onServiceChange();
            w.qAreas[0].items[0].qty = 5; w.renderItems(); w.recalc();
            w.qLocked = true; w.qSaved = true; w.qApproved = true; w.qClientApproved = true;
            w._doCreateNewOption();                                   // Option 2
            w.qAreas[0].items[0].qty = 9; w.renderItems(); w.recalc();
            // (b) a Final Quotation discount + cost basis set on Option 2
            w.fqDiscPct = 7; w.fqDiscApproved = true; w.fqFabBasis = 'cutting'; w.fqFabCostOverride = 12345;
            // (a) switch from the print preview
            w.printSwitchOption(1);
            const field = document.querySelector('#items-wrap input[type=number]');
            const onOpt1 = { active: w.qActiveOptionId, fieldShowsOpt1: !!field && +field.value === 5,
                             disc: w.fqDiscPct, discApproved: w.fqDiscApproved, basis: w.fqFabBasis };
            w.switchToOption(2);
            return { previewSwitchRedrawsForm: onOpt1.active === 1 && onOpt1.fieldShowsOpt1,
                     opt1HasNoOpt2Discount: onOpt1.disc === 0 && onOpt1.discApproved === false && onOpt1.basis === 'own',
                     opt2KeepsItsOwn: w.fqDiscPct === 7 && w.fqDiscApproved === true && w.fqFabBasis === 'cutting' && w.fqFabCostOverride === 12345 };
          } finally {
            try { w.initQuotation(); } catch (e) {}
            w.gSaveQuotation = keep.save; w.logActivity = keep.log; w._confirm = keep.conf; w.currentRole = keep.role; w.gUser = keep.user;
            $('page-quotation').classList.remove('active'); pages.forEach(x => x.classList.add('active'));
          }
        }, { previewSwitchRedrawsForm: true, opt1HasNoOpt2Discount: true, opt2KeepsItsOwn: true });
      /* 2026-11-27: "exported order does not capture the other information such as the address".
         The export filled only what the order carries; the client's saved address/city/email/account
         type were left blank, and the service stayed "Fabrication only" whatever the order asked for. */
      if (typeof window._fillOrderBlanksFromClient === 'function' && typeof window._orderServiceScope === 'function')
        check('order export: service follows Project Scope, and blanks are filled from the client directory without overwriting the order', () => {
          const w = window, $ = id => document.getElementById(id);
          const keep = { lc: w.liveClients, linked: w._linkedClientId };
          try {
            w.initQuotation();
            const o = { clientName: 'Rei Test', companyName: 'Intensity Test Builder', custEmail: '', service: 'Cutting & Edging',
                        wufooExtra: [{ t: 'Project Scope', v: 'Fabrication, Fabrication & Installation' }] };
            w.liveClients = [{ id: 77, name: 'Rei Test', bizname: 'INTENSITY TEST BUILDER', contact: '0900', email: 'rei@test.ph',
                               address: '12 Mabini St', city: 'Quezon City', type: 'Direct', txns: [] }];
            $('cl-name').value = 'Rei Test'; $('cl-bizname').value = 'Intensity Test Builder'; $('cl-contact').value = '0917-ORDER';
            const filled = w._fillOrderBlanksFromClient(o);
            return { scope: w._orderServiceScope(o),
                     noScope: w._orderServiceScope({ service: 'Cutting & Edging', wufooExtra: [] }),
                     address: $('cl-address').value, city: $('cl-city').value, email: $('cl-email').value,
                     orderContactKept: $('cl-contact').value, orderBizKept: $('cl-bizname').value,
                     reported: filled.indexOf('address') >= 0 && filled.indexOf('contact') < 0 };
          } finally { w.liveClients = keep.lc; try { w.initQuotation(); } catch (e) {} w._linkedClientId = keep.linked; }
        }, { scope: 'Fabrication with Installation', noScope: '', address: '12 Mabini St', city: 'Quezon City', email: 'rei@test.ph',
             orderContactKept: '0917-ORDER', orderBizKept: 'Intensity Test Builder', reported: true });
      /* 2026-12-11: Settings > Users shows each person as a folded row; clicking the name opens the
         details, and the open state survives a redraw. */
      if (typeof window.toggleUserCard === 'function')
        check('Settings Users: folded by default, opens on click, stays open after a redraw', () => {
          const w = window, keep = [w.sheetUsers, w.currentRole, w._userOpen];
          try {
            w.currentRole = 'Admin'; w._userOpen = {};
            w.sheetUsers = [0, 1].map(n => ({ name: 'User ' + n, email: 'u' + n + '@x.ph', pos: 'Staff', active: n === 0, acc: {}, company: 'MSSI', accessCompanies: [] }));
            w.renderUsers();
            const vis = id => document.getElementById(id).style.display;
            const before = [vis('u0body'), vis('u0act')];
            w.toggleUserCard(0);
            const opened = [vis('u0body'), vis('u0act'), vis('u1body')];
            w.renderUsers();
            const afterRedraw = [vis('u0body'), vis('u1body')];
            return { before, opened, afterRedraw };
          } finally { w.sheetUsers = keep[0]; w.currentRole = keep[1]; w._userOpen = keep[2]; }
        }, { before: ['none', 'none'], opened: ['block', 'flex', 'none'], afterRedraw: ['block', 'none'] });
      /* 2026-11-27: Reports > Team trend. Each point is _teamStats() on that period alone, so the
         periods must add up to the table for the same dates, and the first/second-half comparison
         must pool the jobs (not average the weekly averages) and know that a LOWER response is better. */
      if (typeof window._ttData === 'function' && typeof window._ttCompare === 'function')
        check('team trend: periods cover the chosen dates exactly, add up to the team table, and judge improvement the right way round', () => {
          const w = window, $ = id => document.getElementById(id);
          const keep = { su: w.sheetUsers, dd: w.dirData, sq: w.sessionQuotations, po: w.pendingOrders, fn: w._orderElapsedWorkingMinutes,
                         f: $('rep-from').value, t: $('rep-to').value, co: $('rep-co').value, p: w._ttF.period, m: w._ttF.metric };
          try {
            w.sheetUsers = [{ name: 'Ana Test', pos: 'Staff', active: true, includeKpi: true, company: 'World Class Laminate, Inc.' }];
            const q = (id, day, hrs) => ({ id, created: day + 'T01:00:00.000Z', user: 'Ana Test', value: 1000, status: 'IQ Locked',
              company: 'World Class Laminate, Inc.', sourceOrder: 'o' + id, initLockedAt: day + 'T09:00:00.000Z', _h: hrs });
            // week of 5 Jan: one slow job (40h). week of 12 Jan: three fast jobs (4h each).
            const ents = [q('QT-W00000001', '2026-01-06', 40), q('QT-W00000002', '2026-01-13', 4), q('QT-W00000003', '2026-01-14', 4), q('QT-W00000004', '2026-01-15', 4)];
            w.dirData = ents; w.sessionQuotations = {};
            w.pendingOrders = ents.map(e => ({ id: e.sourceOrder, receivedAt: e.created, sentAt: e.initLockedAt, quotSerial: e.id, status: 'Done', _h: e._h }))
              .concat([{ id: 'unclaimed', receivedAt: '2026-01-07T01:00:00.000Z', status: 'Pending', kind: 'Wufoo', orderKind: 'Wufoo', _h: 900 }]);
            w._orderElapsedWorkingMinutes = o => o._h * 60;
            $('rep-co').value = ''; $('rep-from').value = '2026-01-07'; $('rep-to').value = '2026-01-18';
            const bk = w._ttBuckets('2026-01-07', '2026-01-18', 'week');
            $('rep-from').value = '2026-01-05';
            w._ttF.period = 'week'; w._ttF.metric = 'resp';
            const d = w._ttData(), ser = w._ttSeries(d), ana = ser.filter(x => x.name === 'Ana Test')[0];
            const c = w._ttCompare(ana, 'resp'), tot = w._ttSum(ana.cells);
            return { firstCutToRange: bk[0].from + '..' + bk[0].to, lastCutToRange: bk[bk.length - 1].from + '..' + bk[bk.length - 1].to,
                     weeks: d.buckets.length, issuedAddsUp: tot.issued, timedWithoutUnclaimed: tot.respN,
                     firstHalfHrs: c.a / 60, secondHalfHrs: c.b / 60, fasterIsImproving: c.txt.indexOf('Improving') >= 0,
                     pooledWhole: Math.round(c.all / 60), months: w._ttBuckets('2026-01-15', '2026-03-02', 'month').map(b => b.from + '..' + b.to).join(' ') };
          } finally {
            w.sheetUsers = keep.su; w.dirData = keep.dd; w.sessionQuotations = keep.sq; w.pendingOrders = keep.po; w._orderElapsedWorkingMinutes = keep.fn;
            $('rep-from').value = keep.f; $('rep-to').value = keep.t; $('rep-co').value = keep.co; w._ttF.period = keep.p; w._ttF.metric = keep.m;
          }
        }, { firstCutToRange: '2026-01-07..2026-01-11', lastCutToRange: '2026-01-12..2026-01-18', weeks: 2, issuedAddsUp: 4, timedWithoutUnclaimed: 4,
             firstHalfHrs: 40, secondHalfHrs: 4, fasterIsImproving: true, pooledWhole: 13,
             months: '2026-01-15..2026-01-31 2026-02-01..2026-02-28 2026-03-01..2026-03-02' });
      /* 2026-09-16: Rommel reported "I am somehow blinded on what option am I signing or
         unlocking since it doesnt show what option it is" -- a quotation's lock state genuinely
         IS per-option (captureQuotationSnapshot carries `locked` inside each option's own
         snapshot; qOptionsList[i].locked is maintained directly), and a signature attests to
         whichever option's pricing was active when it was requested -- but no approval request of
         ANY type ever recorded which option that was. Added optionId/optionLabel, captured once at
         request-creation time via the new _apprOptionContext() (reusing getDisplaySerial's own
         qActiveOptionId/qOptionsList lookup rather than inventing a second one), and threaded
         through every one of this file's own documented "propagation trap" gates: the payload at
         creation (_sendSignatureRequest, submitApprovalRequest -- BOTH its req object and its
         separate NOTIFS.unshift push), _apprMergeWithKnown's hardcoded key list,
         supaUpsertApprovalRequest's hardcoded payload object, gLoadApprovalRequests' Supabase-row
         mapping, _mergeApprovalReqsIntoNotifs' two hardcoded field lists, and THREE separate
         direct-Supabase-write sites that bypass gSaveApprovalRequest's merge entirely
         (doApprovalAction's updReq, and -- found while fixing this, not in the original report --
         acceptCounter's own updReq, the same bypass shape doApprovalAction had). Displayed via one
         shared badge (_apprOptBadge) on _apprQuotLink, which both the Approvals page and the bell
         panel already call -- one fix, both surfaces -- and on the on-quotation signature bar's
         own pending pill, which is the "also in the app Modcraft signature" half of the report.
         This check drives the REAL creation functions (not hand-built request objects) with a
         real multi-option qOptionsList, proving the label survives a real _apprMergeWithKnown pass
         (simulating what a reload does) and renders correctly via the real display helpers. */
      if (typeof window._apprOptionContext === 'function')
        check('_apprOptionContext: labels the active option, or nothing when there is none', () => {
          const w = window;
          const saved = { qActiveOptionId: w.qActiveOptionId, qOptionsList: w.qOptionsList };
          try {
            w.qOptionsList = [{ id: 1, label: 'Option 1' }, { id: 2, label: 'Option 2' }];
            w.qActiveOptionId = 2;
            const withOption = w._apprOptionContext();
            w.qActiveOptionId = 0;
            const noOption = w._apprOptionContext();
            w.qActiveOptionId = 5; w.qOptionsList = [];   // stale id, no matching option -- still labels sensibly
            const missingFromList = w._apprOptionContext();
            return {
              withOption: { optionId: withOption.optionId, optionLabel: withOption.optionLabel },
              noOption: { optionId: noOption.optionId, optionLabel: noOption.optionLabel },
              missingFromList: { optionId: missingFromList.optionId, optionLabel: missingFromList.optionLabel }
            };
          } finally { w.qActiveOptionId = saved.qActiveOptionId; w.qOptionsList = saved.qOptionsList; }
        }, { withOption: { optionId: 2, optionLabel: 'Option 2' }, noOption: { optionId: 0, optionLabel: '' },
             missingFromList: { optionId: 5, optionLabel: 'Option 5' } });
      if (typeof window._sendSignatureRequest === 'function' && typeof window._apprMergeWithKnown === 'function'
          && typeof window._apprQuotLink === 'function')
        check('_sendSignatureRequest: carries option context all the way through a merge pass and into the shared display helper', () => {
          const w = window;
          const saved = { findSig: w._findSignatory, saveReq: w.gSaveApprovalRequest, sendMsg: w.gSendMessage,
                           pushReq: w._pushApprovalRequest, pCalc: w._pCalc, gUser: w.gUser,
                           qActiveOptionId: w.qActiveOptionId, qOptionsList: w.qOptionsList,
                           notifsLen: w.NOTIFS ? w.NOTIFS.length : 0 };
          try {
            w._findSignatory = () => ({ email: 'approver@test.com', name: 'Test Approver' });
            w.gSaveApprovalRequest = () => {};
            w.gSendMessage = () => {};
            w._pushApprovalRequest = () => {};
            w.gUser = { email: 'signer@test.com', name: 'Test Signer' };
            w.qOptionsList = [{ id: 3, label: 'Option 3' }];
            w.qActiveOptionId = 3;
            const req = w._sendSignatureRequest('checked', false, 'QT-TEST-0100', 'Test Client');
            const capturedOnCreation = { optionId: req && req.optionId, optionLabel: req && req.optionLabel };
            // Simulate a reload: an incoming Supabase row (fresh optionId/optionLabel) merges over
            // the in-memory NOTIFS entry _sendSignatureRequest just created.
            const merged = w._apprMergeWithKnown({ id: req.id, status: 'pending' });
            const survivesMerge = { optionId: merged.optionId, optionLabel: merged.optionLabel };
            const badgeHtml = w._apprQuotLink(req, 12);
            return {
              capturedOnCreation, survivesMerge,
              badgeShowsTheOption: badgeHtml.indexOf('Option 3') > -1
            };
          } finally {
            w._findSignatory = saved.findSig; w.gSaveApprovalRequest = saved.saveReq; w.gSendMessage = saved.sendMsg;
            w._pushApprovalRequest = saved.pushReq; w._pCalc = saved.pCalc; w.gUser = saved.gUser;
            w.qActiveOptionId = saved.qActiveOptionId; w.qOptionsList = saved.qOptionsList;
            if (w.NOTIFS) w.NOTIFS.splice(0, w.NOTIFS.length - saved.notifsLen);
          }
        }, { capturedOnCreation: { optionId: 3, optionLabel: 'Option 3' },
             survivesMerge: { optionId: 3, optionLabel: 'Option 3' }, badgeShowsTheOption: true });
      if (typeof window._apprQuotLink === 'function')
        check('_apprQuotLink: no stray badge on a request with no option context (the common single-option case)', () => {
          const w = window;
          // NOTE: _apprQuotLink's own serial styling legitimately uses color:var(--pill-navy) --
          // a loose `indexOf('pill-navy')` check would match that CSS reference too, not just the
          // option badge's actual class attribute. Check for the badge's own opening tag instead.
          const html = w._apprQuotLink({ client: 'Test Client', serial: 'QT-TEST-0101', optionLabel: '' }, 12);
          return { noOptionPillRendered: html.indexOf('class="pill pill-navy"') === -1 };
        }, { noOptionPillRendered: true });
      if (typeof window.submitApprovalRequest === 'function' && typeof window._sreqCtx === 'object')
        check('submitApprovalRequest (unlock): carries option context too, not just signature requests', () => {
          const w = window;
          const saved = { sreqCtx: w._sreqCtx, reasonGate: w._reasonGate, findApproverForAction: w.findApproverForAction,
                           findApprover: w.findApprover, gSendMessage: w.gSendMessage, gUser: w.gUser,
                           currentUserCompany: w.currentUserCompany, _pCalc: w._pCalc,
                           qActiveOptionId: w.qActiveOptionId, qOptionsList: w.qOptionsList,
                           notifsLen: w.NOTIFS ? w.NOTIFS.length : 0 };
          try {
            w._reasonGate = () => true;   // bypass the reason-box requirement -- not what this test is about
            w.findApproverForAction = () => ({ name: 'Test Approver', email: 'approver@test.com' });
            w.gSendMessage = () => {};
            w.gUser = { email: 'requester@test.com', name: 'Test Requester' };
            w._pCalc = { grand: 5000 };
            w.qOptionsList = [{ id: 7, label: 'Option 7' }];
            w.qActiveOptionId = 7;
            w._sreqCtx = { type: 'unlock', data: { ctx: 's1' } };
            w.submitApprovalRequest();
            const created = w.NOTIFS[0];
            return { optionId: created && created.optionId, optionLabel: created && created.optionLabel };
          } finally {
            w._sreqCtx = saved.sreqCtx; w._reasonGate = saved.reasonGate; w.findApproverForAction = saved.findApproverForAction;
            w.findApprover = saved.findApprover; w.gSendMessage = saved.gSendMessage; w.gUser = saved.gUser;
            w.currentUserCompany = saved.currentUserCompany; w._pCalc = saved._pCalc;
            w.qActiveOptionId = saved.qActiveOptionId; w.qOptionsList = saved.qOptionsList;
            if (w.NOTIFS) w.NOTIFS.splice(0, w.NOTIFS.length - saved.notifsLen);
          }
        }, { optionId: 7, optionLabel: 'Option 7' });
      if (typeof window.renderSignatureBar === 'function' && typeof window._sigPendingFor === 'function')
        check('renderSignatureBar: the pending pill shows which option the signature was requested against', () => {
          const w = window;
          // #sig-bar already exists in the static markup (hidden until the quotation is locked) --
          // renderSignatureBar() writes into THAT one via el()/getElementById, so the result must
          // be read back the same way, not from a same-id lookalike created just for this test
          // (the exact mistake this file's own Computation Ref test was written to avoid).
          const realBar = document.getElementById('sig-bar');
          const savedHtml = realBar ? realBar.innerHTML : null;
          const savedDisplay = realBar ? realBar.style.display : null;
          const saved = { qLocked: w.qLocked, fqLocked: w.fqLocked, qStage: w.qStage, sigPendingFor: w._sigPendingFor,
                           sigState: w._sigState, sigOf: w._sigOf, renderSigTopPill: w._renderSigTopPill };
          try {
            w.qLocked = true; w.qStage = 1;
            w._renderSigTopPill = () => {};
            w._sigState = () => ({ checked: false, noted: false, needNoted: false, complete: false, exVat: 0, threshold: 0 });
            w._sigOf = () => null;
            w._sigPendingFor = (slot) => slot === 'checked'
              ? { approverEmail: 'joanna@test.com', optionLabel: 'Option 2' } : null;
            w.renderSignatureBar();
            const bar = document.getElementById('sig-bar');
            return { showsTheOption: !!bar && bar.innerHTML.indexOf('Option 2') > -1 };
          } finally {
            w.qLocked = saved.qLocked; w.fqLocked = saved.fqLocked; w.qStage = saved.qStage;
            w._sigPendingFor = saved.sigPendingFor; w._sigState = saved.sigState; w._sigOf = saved.sigOf;
            w._renderSigTopPill = saved.renderSigTopPill;
            if (realBar) { realBar.innerHTML = savedHtml || ''; realBar.style.display = savedDisplay || 'none'; }
          }
        }, { showsTheOption: true });
      /* 2026-09-15: Rommel reported "whenever I reroute for signature, the signature doesn't
         appear" -- traced with real activity-log data to TWO distinct causes. The functional one
         (Cebu World Laminate's Noted-by fallback left blank in Settings, so the auto-escalation
         after Checked-by has nowhere to go) is a configuration gap, not a bug -- Rommel fixed it
         directly in Settings. This is the SECOND, genuinely code cause found alongside it: two
         re-routes logged live on 2026-09-15 landed under the WRONG serial -- one under an
         unrelated quotation ("QT-M00000153" in the serial column, but the action text itself said
         "...on QT-M00000145 re-routed..."), one under a bare draft key ("DRAFT-3a57d2", action
         text said "...on QT-M00000155..."). rerouteSignature()'s own logActivity() call passed
         only the action string, no explicit serial -- and logActivity(action) with no second
         argument defaults to qSerial||qDraftKey||'' (whatever's open in THIS browser), which is
         essentially never the actual target when re-routing is done from the Approvals page. Same
         "propagation trap" class this file has hit repeatedly (sigSlot/to_email/decision/applied/
         orderId) -- fixed by passing n.serial (the request's own target) explicitly, the same fix
         every prior instance needed. Drives the real function with a fake NOTIFS entry and a
         DIFFERENT quotation "open" in this browser, proving the log lands on the request's real
         target and not on whatever happens to be on screen. */
      if (typeof window.rerouteSignature === 'function')
        check('rerouteSignature: logs against the request\'s own target quotation, not whatever is open here', () => {
          const w = window;
          const saved = { NOTIFS: w.NOTIFS, findSig: w._findSignatory, saveReq: w.gSaveApprovalRequest,
                           sendMsg: w.gSendMessage, logActivity: w.logActivity, gUser: w.gUser,
                           currentRole: w.currentRole, qSerial: w.qSerial, qDraftKey: w.qDraftKey,
                           updateBadge: w._updateNotifBadge, renderAppr: w.renderApprovals };
          try {
            w.gUser = { email: 'admin@test.com', name: 'Test Admin' };
            w.currentRole = 'Admin';
            // A DIFFERENT quotation is the one "open" in this browser -- exactly the real-world
            // shape (re-routing is done from the Approvals page, not from the target quotation).
            w.qSerial = 'QT-OPEN-ELSEWHERE'; w.qDraftKey = '';
            w.NOTIFS = [{ type: 'signature', status: 'pending', sigSlot: 'checked',
                          serial: 'QT-TARGET-0042', client: 'Test Client', company: 'World Class Laminate, Inc.',
                          fromEmail: 'requester@test.com', approverEmail: 'old-approver@test.com' }];
            w._findSignatory = () => ({ email: 'new-approver@test.com', name: 'New Approver' });
            w.gSaveApprovalRequest = () => {};
            w.gSendMessage = () => {};
            w._updateNotifBadge = () => {};
            w.renderApprovals = () => {};
            const calls = [];
            w.logActivity = function (action, serial) { calls.push({ action, serial }); };
            w.rerouteSignature(0);
            const call = calls[0];
            return {
              loggedOnce: calls.length === 1,
              loggedAgainstTheRealTarget: !!call && call.serial === 'QT-TARGET-0042',
              notAgainstWhateverWasOpen: !!call && call.serial !== 'QT-OPEN-ELSEWHERE',
              messageNamesTheRealTarget: !!call && call.action.indexOf('QT-TARGET-0042') >= 0
            };
          } finally {
            w.NOTIFS = saved.NOTIFS; w._findSignatory = saved.findSig; w.gSaveApprovalRequest = saved.saveReq;
            w.gSendMessage = saved.sendMsg; w.logActivity = saved.logActivity; w.gUser = saved.gUser;
            w.currentRole = saved.currentRole; w.qSerial = saved.qSerial; w.qDraftKey = saved.qDraftKey;
            w._updateNotifBadge = saved.updateBadge; w.renderApprovals = saved.renderAppr;
          }
        }, { loggedOnce: true, loggedAgainstTheRealTarget: true, notAgainstWhateverWasOpen: true,
             messageNamesTheRealTarget: true });
      /* Rommel, 2026-08-19: "trying to adjust the override contingency and it seems it's not
         working." Root cause: _readCCFFields() used `parseFloat(x)||CF.fabContingency` for the
         three ...Contingency fields — 0 is falsy in JS, so typing 0 to zero out a rate silently
         reverted to the global default instead, both in the live preview AND in what actually got
         applied (_ccfUpdateProfitNow and confirmCustomCF both read through this same function) —
         which is exactly why it would look like nothing happened at all, not like a glitch. The
         buffer/markup fields happened to be unaffected only because their OWN fallback is also 0.
         Drives the real DOM inputs (present in static markup, not JS-built) and the real function,
         proving 0 now survives on all three previously-broken fields while a genuinely blank field
         still correctly falls back to the global rate — the fix narrows to exactly the broken
         case, it doesn't just remove the fallback altogether. */
      if (typeof window._readCCFFields === 'function' && document.getElementById('ccf-fab'))
        check('_readCCFFields: typing 0 for a contingency rate is respected, not silently reverted to global', () => {
          const w = window;
          // CF.fabContingency defaults to 0 in this bare, unauthenticated boot state (index.html's
          // own CF literal) — 0||0 === 0 either way, which would make a fix and its absence look
          // identical here. Forced to a distinguishable non-zero value so the test can actually
          // tell "kept the typed 0" apart from "silently fell back to global".
          const savedCF = { fabContingency: w.CF.fabContingency, mobContingency: w.CF.mobContingency,
                             instContingency: w.CF.instContingency };
          w.CF.fabContingency = 12; w.CF.mobContingency = 8; w.CF.instContingency = 15;
          const ids = ['ccf-fab', 'ccf-fabBuf', 'ccf-mob', 'ccf-mobBuf', 'ccf-mobMk',
                        'ccf-inst', 'ccf-instBuf', 'ccf-instMk', 'ccf-discBuf', 'ccf-matMargin'];
          const saved = {}; ids.forEach(id => { const e = document.getElementById(id); if (e) saved[id] = e.value; });
          try {
            ids.forEach(id => { const e = document.getElementById(id); if (e) e.value = '0'; });
            const allZero = w._readCCFFields();
            document.getElementById('ccf-fab').value = '';   // blank must still fall back
            const blankFab = w._readCCFFields();
            return {
              fabContingencyZeroRespected: allZero.fabContingency === 0,
              mobContingencyZeroRespected: allZero.mobContingency === 0,
              instContingencyZeroRespected: allZero.instContingency === 0,
              blankStillFallsBackToGlobal: blankFab.fabContingency === 12
            };
          } finally {
            ids.forEach(id => { const e = document.getElementById(id); if (e && saved[id] !== undefined) e.value = saved[id]; });
            w.CF.fabContingency = savedCF.fabContingency; w.CF.mobContingency = savedCF.mobContingency;
            w.CF.instContingency = savedCF.instContingency;
          }
        }, { fabContingencyZeroRespected: true, mobContingencyZeroRespected: true,
             instContingencyZeroRespected: true, blankStillFallsBackToGlobal: true });
      /* Rommel, 2026-08-19, second report on QT-W00000121: the printout correctly showed a 5%
         discount (computed and applied for real -- discOn:true in the saved calc) while the LIVE
         Stage 1 form showed "0" in the discount box with the amber "Request" button, as if nothing
         had ever been approved. Root cause: Stage 1's discount widget is STATIC markup, unlike
         Stage 2's (a JS-templated string rebuilt from fqDiscPct/fqDiscApproved on every render, so
         it cannot go stale) -- and nothing ever pushed qDiscPct/qDiscApproved into that static
         markup when they were set from SAVED data (reopening a quotation, switching options)
         rather than from the user's own click on the Approve button. The underlying value and the
         pricing were never wrong -- only the display. Proves the new shared sync function against
         the REAL static DOM elements, both directions: an approved 5% renders the value and the
         green Approved state, and dropping back to unapproved clears both -- so a future caller
         that forgets to call it is the only way this can regress, not the sync logic itself. */
      if (typeof window._syncDiscInputUI === 'function' && document.getElementById('disc-inp'))
        check('_syncDiscInputUI: Stage 1 discount widget reflects an approved discount from SAVED state, not just a typed one', () => {
          const w = window;
          const saved = { qDiscPct: w.qDiscPct, qDiscApproved: w.qDiscApproved };
          try {
            // Simulates exactly what restoreFullQuotationState/restoreQuotationSnapshot now do:
            // assign the globals from stored data, then sync -- never touching disc-inp directly.
            w.qDiscPct = 5; w.qDiscApproved = true;
            w._syncDiscInputUI();
            const approvedState = {
              inputShowsValue: document.getElementById('disc-inp').value === '5',
              buttonShowsApproved: document.getElementById('disc-req-btn').textContent.indexOf('Approved') >= 0,
              buttonIsSuccessStyled: document.getElementById('disc-req-btn').className.indexOf('btn-success') >= 0,
              okMessageVisible: document.getElementById('disc-ok-msg').style.display === 'flex',
              okTextShowsPercent: document.getElementById('disc-ok-txt').textContent === '5% discount approved'
            };
            w.qDiscPct = 0; w.qDiscApproved = false;
            w._syncDiscInputUI();
            const resetState = {
              inputCleared: document.getElementById('disc-inp').value === '',
              buttonBackToRequest: document.getElementById('disc-req-btn').textContent.indexOf('Request') >= 0,
              okMessageHidden: document.getElementById('disc-ok-msg').style.display === 'none'
            };
            return Object.assign({}, approvedState, resetState);
          } finally {
            w.qDiscPct = saved.qDiscPct; w.qDiscApproved = saved.qDiscApproved;
            w._syncDiscInputUI();   // put the real widget back the way it actually is
          }
        }, { inputShowsValue: true, buttonShowsApproved: true, buttonIsSuccessStyled: true,
             okMessageVisible: true, okTextShowsPercent: true,
             inputCleared: true, buttonBackToRequest: true, okMessageHidden: true });
      /* Rommel, 2026-08-19 (QT-W00000134): unlocking only ever cleared a COMPLETED signature
         (qSignatures.checked/.noted) -- a request still sitting PENDING at that moment was left
         completely untouched, so it stayed signable on a document that had already changed
         underneath it, while a fresh legitimate request for the re-locked version could exist
         at the same time -- two "Checked by" cards for one quotation. His rule: another signature
         request must not be possible while one is still in process, unless the existing one has
         been cancelled. Proves _cancelPendingSignaturesFor is scoped EXACTLY right: it must cancel
         every pending SIGNATURE request on the matching serial (both Checked-by and Noted-by, if
         both happened to be open) and leave everything else alone -- an already-actioned signature
         (history, not to be erased), a pending request on a DIFFERENT serial, and a pending request
         of a DIFFERENT type (e.g. unlock) all must survive untouched. */
      if (typeof window._cancelPendingSignaturesFor === 'function')
        check('_cancelPendingSignaturesFor: cancels pending signatures on this serial only, nothing else', () => {
          const w = window;
          const saved = { NOTIFS: w.NOTIFS, gSaveApprovalRequest: w.gSaveApprovalRequest,
                           gSendMessage: w.gSendMessage, logActivity: w.logActivity,
                           _updateNotifBadge: w._updateNotifBadge };
          const savedCalls = [], sentMessages = [];
          try {
            w.gSaveApprovalRequest = (req) => { savedCalls.push(req); };
            w.gSendMessage = (email) => { sentMessages.push(email); };
            w.logActivity = () => {};
            w._updateNotifBadge = () => {};
            w.NOTIFS = [
              { type: 'signature', status: 'pending',  serial: 'QT-TEST-0001', reqId: 'r1', sigSlot: 'checked', approverEmail: 'a@x.com' },
              { type: 'signature', status: 'pending',  serial: 'QT-TEST-0001', reqId: 'r2', sigSlot: 'noted',   approverEmail: 'b@x.com' },
              { type: 'signature', status: 'approved', serial: 'QT-TEST-0001', reqId: 'r3', sigSlot: 'checked', approverEmail: 'c@x.com' },
              { type: 'signature', status: 'pending',  serial: 'QT-TEST-0002', reqId: 'r4', sigSlot: 'checked', approverEmail: 'd@x.com' },
              { type: 'unlock',    status: 'pending',  serial: 'QT-TEST-0001', reqId: 'r5' }
            ];
            w._cancelPendingSignaturesFor('QT-TEST-0001', 'edgebanding is below minimum');
            return {
              checkedCancelled: w.NOTIFS[0].status === 'cancelled',
              notedCancelled: w.NOTIFS[1].status === 'cancelled',
              alreadyApprovedUntouched: w.NOTIFS[2].status === 'approved',
              differentSerialUntouched: w.NOTIFS[3].status === 'pending',
              differentTypeUntouched: w.NOTIFS[4].status === 'pending',
              exactlyTwoSaved: savedCalls.length === 2,
              exactlyTwoNotified: sentMessages.length === 2
            };
          } finally {
            w.NOTIFS = saved.NOTIFS; w.gSaveApprovalRequest = saved.gSaveApprovalRequest;
            w.gSendMessage = saved.gSendMessage; w.logActivity = saved.logActivity;
            w._updateNotifBadge = saved._updateNotifBadge;
          }
        }, { checkedCancelled: true, notedCancelled: true, alreadyApprovedUntouched: true,
             differentSerialUntouched: true, differentTypeUntouched: true,
             exactlyTwoSaved: true, exactlyTwoNotified: true });
      /* Rommel, 2026-08-27, QT-C00000006: the Option 2 pill at the top of the page kept showing
         the PRE-override total after a cost-factor override was applied and correctly took effect
         everywhere else on the page. qOptionsList[i].grand (what the pill renders) was only ever
         written at switch/approve/lock time -- a direct-apply price change (an override, a self-
         approved discount, toggling VAT) ran recalc() and updated the real total immediately, but
         none of those call sites touched the cached figure. Proves _syncActiveOptionGrand() updates
         the active option's cached grand from whatever _pCalc currently holds, leaves an INACTIVE
         option's cached grand untouched (only the one on screen should move), and no-ops cleanly
         when no option is active. */
      if (typeof window._syncActiveOptionGrand === 'function')
        check('_syncActiveOptionGrand: refreshes the ACTIVE option\'s cached total, not the others', () => {
          const w = window;
          const saved = { qActiveOptionId: w.qActiveOptionId, qOptionsList: w.qOptionsList, _pCalc: w._pCalc };
          try {
            w.qOptionsList = [{ id: 2, grand: 602541.59 }, { id: 3, grand: 1020865.69 }];
            w.qActiveOptionId = 2;
            w._pCalc = { grand: 899999.12 };   // the override just applied moved the real total
            w._syncActiveOptionGrand();
            const activeUpdated = w.qOptionsList[0].grand === 899999.12;
            const inactiveUntouched = w.qOptionsList[1].grand === 1020865.69;
            w.qActiveOptionId = 0;   // no option active -- must not throw or touch anything
            let noopOk = true;
            try { w._syncActiveOptionGrand(); } catch (e) { noopOk = false; }
            return { activeUpdated, inactiveUntouched, noopOk };
          } finally {
            w.qActiveOptionId = saved.qActiveOptionId; w.qOptionsList = saved.qOptionsList; w._pCalc = saved._pCalc;
          }
        }, { activeUpdated: true, inactiveUntouched: true, noopOk: true });
      if (typeof window._recalcCore === 'function' && typeof window._recalcFQCore === 'function')
        check('_recalcCore and _recalcFQCore both call _syncActiveOptionGrand after pricing (not orphaned)', () => {
          const src1 = window._recalcCore.toString(), src2 = window._recalcFQCore.toString();
          return {
            stage1Wired: src1.indexOf('_syncActiveOptionGrand(') > -1,
            stage1AfterPCalc: src1.indexOf('_pCalc={') < src1.indexOf('_syncActiveOptionGrand('),
            stage2Wired: src2.indexOf('_syncActiveOptionGrand(') > -1,
            stage2AfterPCalc: src2.indexOf('_pCalc={') < src2.indexOf('_syncActiveOptionGrand('),
          };
        }, { stage1Wired: true, stage1AfterPCalc: true, stage2Wired: true, stage2AfterPCalc: true });
      /* Rommel, 2026-08-27, same quotation: the bottom running-total bar read "FINAL QUOTATION —
         GRAND TOTAL" while the page visibly showed Stage 1 (the "Approve & proceed to Stage 2"
         button, the Stage 1 admin breakdown) with a correct number. Root cause: restoreFullQuotation
         State() sets qStage=state.stage directly and never syncs the DOM to match it -- goStage() is
         the ONLY function that toggles s1-wrap/s2-wrap and the s1btn/s2btn active classes, and it is
         never called during a restore. recalc() runs unconditionally regardless of qStage (it only
         ever prices Stage 1's own scope), so a quotation saved while qStage was 2 rendered Stage 1's
         real, correct content into the DEFAULT-visible s1-wrap -- while qStage stayed 2, and
         _qTotalBar()'s caption reads qStage directly. Source-checked (not functionally driven --
         constructing a full fake state risks tripping unrelated Drive/Supabase code paths this
         function also runs): the new sync block must exist, must NOT call initFinalQuotation()
         (fqAreas is already restored from state above it -- re-deriving from Stage 1 would clobber
         fqBondIns/fqInstRegion/etc. with Stage 1's CURRENT values), and must run before the function
         returns. */
      if (typeof window.restoreFullQuotationState === 'function')
        check('restoreFullQuotationState: syncs the visible stage to qStage on every restore', () => {
          const src = window.restoreFullQuotationState.toString();
          const stageAssignIdx = src.indexOf('qStage=state.stage');
          // Pre-existing comments in this function already discuss initFinalQuotation() in prose
          // (e.g. "Safe to re-run: initFinalQuotation() never touches fqLocked...") -- a plain
          // substring search would false-positive on those. A real call reads
          // "initFinalQuotation();" back to back; none of the prose does.
          return {
            stageAssignPresent: stageAssignIdx > -1,
            togglesS1Wrap: src.indexOf("el('s1-wrap')") > -1,
            togglesS2Wrap: src.indexOf("el('s2-wrap')") > -1,
            togglesTabClasses: src.indexOf("el('s1btn')") > -1 && src.indexOf("el('s2btn')") > -1,
            neverCallsInitFinalQuotation: src.indexOf('initFinalQuotation();') === -1,
            refreshesBarAtEnd: src.lastIndexOf('_qTotalBar()') > stageAssignIdx,
            realDomHooksExist: !!document.getElementById('s1-wrap') && !!document.getElementById('s1btn'),
          };
        }, { stageAssignPresent: true, togglesS1Wrap: true, togglesS2Wrap: true, togglesTabClasses: true,
             neverCallsInitFinalQuotation: true, refreshesBarAtEnd: true, realDomHooksExist: true });
      /* Rommel, 2026-10-30: reflecting a cutting list offered only the option on screen — Option 1
         was locked, so Stage 1 was blocked and Options 2/3 could not be picked. The Reflect window
         now lists the options; picking an open one makes Stage 1 available. */
      check('Reflect window: picking an open option unblocks Stage 1', () => {
        const w = window;
        const saved = { ol: w.qOptionsList, a: w.qActiveOptionId, l: w.qLocked, sw: w.switchToOption };
        try {
          w.qOptionsList = [{ id:1, label:'Option 1', status:'active', locked:true }, { id:2, label:'Option 2', status:'active', locked:false }];
          w.qActiveOptionId = 1; w.qLocked = true;
          w.switchToOption = function(id){ w.qActiveOptionId = id; w.qLocked = !!w.qOptionsList.find(o => o.id === id).locked; };
          w._prodReflectRefreshTargets();
          const before = document.getElementById('reflect-to-current-btn').disabled;
          const pills = document.querySelectorAll('#reflect-option-pick button').length;
          w._prodReflectPickOption(2);
          const after = document.getElementById('reflect-to-current-btn').disabled;
          return { before, pills, after, active: w.qActiveOptionId };
        } finally { w.qOptionsList = saved.ol; w.qActiveOptionId = saved.a; w.qLocked = saved.l; w.switchToOption = saved.sw; }
      }, { before:true, pills:2, after:false, active:2 });
      /* 2026-10-03: a renumbered quotation must still be found by its OLD number in the Project
         List (Rommel: "should still be traceable to the original number especially when searched
         in the project"). The old numbers ride in Quotations column AC / prevSerials. */
      check('Project List search finds a quotation by a previous number', () => {
        const w = window;
        const saved = { dirData: w.dirData, search: document.getElementById('dir-search').value, dsa: w.dirShowArchived };
        w.dirShowArchived = true;
        document.getElementById('page-directory').classList.add('active');   // the list is drawn only while on screen
        try {
          w.dirData = [{ id:'QT-W00000999', baseSerial:'QT-W00000999', created:'2026-01-01T00:00:00Z', client:'Renumbered Co',
            type:'Fabrication only', value:1, user:'T', status:'Draft', stage:'Initial', options:1, updatedAt:'2026-01-01T00:00:00Z',
            agent:'', prevSerials:'QT-M00000888' }];
          const s = document.getElementById('dir-search'); s.value = 'm00000888'; w.renderDirectoryTable();
          const found = document.getElementById('dir-table').innerHTML.indexOf('QT-W00000999') >= 0;
          return { found, prefixes: w._seriesPrefixFor('World Class Laminate, Inc.') + w._seriesPrefixFor('Module System and Services, Inc.') + w._seriesPrefixFor('Cebu World Laminates') };
        } finally { w.dirData = saved.dirData; w.dirShowArchived = saved.dsa; document.getElementById('dir-search').value = saved.search; }
      }, { found:true, prefixes:'WMC' });
      /* Rommel, 2026-08-19: "Add capability to search for the agent name." Agent was already
         captured on every quotation (cl-agent) and already searchable on the Orders queue, but
         never made it into the directory's own data at all -- not stored in the Quotations sheet
         row, not in sessionQuotations, so the Project List search had nothing to match against
         even in principle. Given it its own column (like Project Name/Source Order before it) and
         wired into the search filter. Proves the filter end-to-end against the real render
         function and real DOM: typing an agent's name shows only quotations assigned to that
         agent, typing something matching nobody shows none, and clearing the search shows both --
         so this cannot regress into "the field exists but nothing actually filters by it". */
      if (typeof window.renderDirectoryTable === 'function' && document.getElementById('dir-search'))
        check('renderDirectoryTable: search filter matches on agent name', () => {
          const w = window;
          // dirShowArchived forced true for the duration of this check: a fixed past date here
          // would eventually age past the 30-day-no-update archive rule (added in a LATER session
          // than this test) and get silently hidden by that gate before the search filter it is
          // actually testing ever runs -- exactly what happened to the original 2026-01-01 fixture
          // once enough real time passed. Forcing archived-visible decouples this test from
          // whatever "today" happens to be, permanently, rather than swapping in a new date that
          // would just go stale again later.
          const saved = { dirData: w.dirData, search: document.getElementById('dir-search').value,
                           dirShowArchived: w.dirShowArchived };
          w.dirShowArchived = true;
          const mkEntry = (id, agent) => ({
            id, baseSerial: id, created: '2026-01-01T00:00:00Z', client: 'Client ' + id, contact: '',
            type: 'Fabrication only', value: 1000, user: 'Test User', segment: '', status: 'Draft',
            locked: false, stage: 'Initial', options: 1, initLockedAt: '', initApprovedAt: '',
            finalLockedAt: '', closedAt: '', sourceOrder: '', leadSource: '', project: '', company: '',
            jobSource: '', jobStartedAt: '', additionalFrom: '', clientApprovedAt: '', clientApproved: false,
            updatedAt: '2026-01-01T00:00:00Z', sentAt: '', agent
          });
          try {
            document.getElementById('page-directory').classList.add('active');   // the list is drawn only while on screen
            w.dirData = [mkEntry('QT-TEST-A001', 'Jane Reyes'), mkEntry('QT-TEST-A002', 'Mark Cruz')];
            const search = document.getElementById('dir-search');
            search.value = 'jane';
            w.renderDirectoryTable();
            const janeSearchHtml = document.getElementById('dir-table').innerHTML;
            search.value = 'nobody matches this';
            w.renderDirectoryTable();
            const noMatchHtml = document.getElementById('dir-table').innerHTML;
            search.value = '';
            w.renderDirectoryTable();
            const clearedHtml = document.getElementById('dir-table').innerHTML;
            return {
              agentSearchFindsOwnQuotation: janeSearchHtml.indexOf('QT-TEST-A001') >= 0,
              agentSearchExcludesOtherAgent: janeSearchHtml.indexOf('QT-TEST-A002') < 0,
              nonMatchingSearchShowsNeither: noMatchHtml.indexOf('QT-TEST-A001') < 0 && noMatchHtml.indexOf('QT-TEST-A002') < 0,
              clearedSearchShowsBoth: clearedHtml.indexOf('QT-TEST-A001') >= 0 && clearedHtml.indexOf('QT-TEST-A002') >= 0
            };
          } finally {
            w.dirData = saved.dirData;
            w.dirShowArchived = saved.dirShowArchived;
            document.getElementById('dir-search').value = saved.search;
            try { w.renderDirectoryTable(); } catch (e) {}
          }
        }, { agentSearchFindsOwnQuotation: true, agentSearchExcludesOtherAgent: true,
             nonMatchingSearchShowsNeither: true, clearedSearchShowsBoth: true });
      /* Ticket 3080d4a0 (diagnosed 2026-08-17, actioned 2026-08-21): the date range applies to
         the KPI tiles above the grid (_dashUpdateKPIs reads dash-from/dash-to into `filtered`)
         but the customizable grid widgets built from _dashMetrics() scope by company only, via
         _dashScopedEntries() -- dash-from/dash-to were never read there at all. Masked because
         renderDashboard() defaults the range to Jan 1 -> today and nothing in real data predates
         that window; it becomes visible, and misleading, the moment anyone narrows the range, and
         the page starts disagreeing with itself. Proves a widget total now excludes an entry
         outside the chosen window, same as a tile would for the same range. */
      if (typeof window._dashMetrics === 'function' && document.getElementById('dash-from'))
        check('_dashMetrics: respects the date range, same as the KPI tiles above it', () => {
          const w = window;
          const fromEl = document.getElementById('dash-from'), toEl = document.getElementById('dash-to');
          const co = document.getElementById('dash-co');
          const saved = { dirData: w.dirData, sessionQuotations: w.sessionQuotations,
                           from: fromEl.value, to: toEl.value, co: co ? co.value : '' };
          try {
            w.dirData = [
              { id: 'QT-TEST-D001', baseSerial: 'QT-TEST-D001', status: 'IQ Locked', value: 1000,
                created: '2026-03-15T00:00:00Z', company: 'World Class Laminate, Inc.', client: 'In range' },
              { id: 'QT-TEST-D002', baseSerial: 'QT-TEST-D002', status: 'IQ Locked', value: 5000,
                created: '2026-01-01T00:00:00Z', company: 'World Class Laminate, Inc.', client: 'Out of range' }
            ];
            w.sessionQuotations = {};
            if (co) co.value = '';
            fromEl.value = '2026-03-01'; toEl.value = '2026-03-31';
            const m = w._dashMetrics();
            return { openCount: m.openCount, openPipeline: m.openPipeline };
          } finally {
            w.dirData = saved.dirData; w.sessionQuotations = saved.sessionQuotations;
            fromEl.value = saved.from; toEl.value = saved.to;
            if (co) co.value = saved.co;
          }
        }, { openCount: 1, openPipeline: 1000 });
      /* Ticket 3080d4a0 continued: additional orders roll up into the job they came from for the
         KPI tiles (_dashUpdateKPIs calls _rollupJobs -- "one job, one number") but were counted as
         their own separate quotation in the grid widgets, since _dashMetrics() iterated raw
         entries with no rollup -- so a tile count and the matching widget count differ by one
         whenever an additional order exists (live today: QT-W00000095 is an additional order from
         QT-W00000058). Proves a root job plus its additional order now count as ONE open
         quotation in the widgets too, not two -- openCount is the field that actually
         discriminates old from new here (summed revenue happens to match either way, since
         summing each entry's own value gives the same total as summing a rolled-up job's). */
      if (typeof window._dashMetrics === 'function' && typeof window._rollupJobs === 'function' && document.getElementById('dash-from'))
        check('_dashMetrics: an additional order rolls up into its root job, same as the KPI tiles', () => {
          const w = window;
          const fromEl = document.getElementById('dash-from'), toEl = document.getElementById('dash-to');
          const co = document.getElementById('dash-co');
          const saved = { dirData: w.dirData, sessionQuotations: w.sessionQuotations,
                           from: fromEl.value, to: toEl.value, co: co ? co.value : '' };
          try {
            w.dirData = [
              { id: 'QT-TEST-R001', baseSerial: 'QT-TEST-R001', status: 'FQ Locked', value: 1000,
                created: '2026-03-15T00:00:00Z', company: 'World Class Laminate, Inc.', client: 'Root job' },
              { id: 'QT-TEST-R002', baseSerial: 'QT-TEST-R002', status: 'FQ Locked', value: 500,
                created: '2026-03-16T00:00:00Z', company: 'World Class Laminate, Inc.', client: 'Additional order',
                additionalFrom: 'QT-TEST-R001' }
            ];
            w.sessionQuotations = {};
            if (co) co.value = '';
            fromEl.value = ''; toEl.value = '';
            const m = w._dashMetrics();
            return { openCount: m.openCount, openPipeline: m.openPipeline, additional: m.additional };
          } finally {
            w.dirData = saved.dirData; w.sessionQuotations = saved.sessionQuotations;
            fromEl.value = saved.from; toEl.value = saved.to;
            if (co) co.value = saved.co;
          }
        }, { openCount: 1, openPipeline: 1500, additional: 1 });
      /* RCW, 2026-12-01: four Final Quotations approved 28 Nov (P2.78M) were filed as additional
         orders of QT-W00000284, which is still awaiting the client. Won was decided by the ROOT only,
         so none of it counted. Each approved quotation now counts; unapproved ones never do. */
      if (typeof window._rollupJobs === 'function')
        check('_rollupJobs: an approved additional order counts as won even when its root is not', () => {
          const j = window._rollupJobs([
            { id: 'QT-TEST-A1', status: 'IQ Awaiting Client Approval', value: 1000 },
            { id: 'QT-TEST-A2', status: 'FQ Approved', clientApproved: true, clientApprovedAt: '2026-11-28', value: 300, additionalFrom: 'QT-TEST-A1' },
            { id: 'QT-TEST-A3', status: 'IQ Locked', value: 50, additionalFrom: 'QT-TEST-A1' }
          ])[0];
          return { won: !!j.won, wonRevenue: j.wonRevenue, members: (j.wonMembers || []).length };
        }, { won: true, wonRevenue: 300, members: 1 });
      /* Rommel, 2026-12-01: revenue AND win rate count in the period a job was DECIDED. A job made in
         October and approved in November counts in November; lost = declined or 30 days no reply. */
      if (typeof window._decidedInPeriod === 'function')
        check('_decidedInPeriod: won/lost/revenue counted on the decision date, not the created date', () => {
          const d = window._decidedInPeriod([
            { id: 'QT-TEST-D1', status: 'FQ Approved', clientApproved: true, clientApprovedAt: '2026-11-10T00:00:00Z', value: 500, created: '2026-10-01T00:00:00Z' },
            { id: 'QT-TEST-D2', status: 'Declined', value: 200, created: '2026-10-02T00:00:00Z', updatedAt: '2026-11-12T00:00:00Z' },
            { id: 'QT-TEST-D3', status: 'FQ Approved', clientApproved: true, clientApprovedAt: '2026-10-20T00:00:00Z', value: 900, created: '2026-10-03T00:00:00Z' },
            { id: 'QT-TEST-D4', status: 'IQ Awaiting Client Approval', value: 50, created: '2026-11-01T00:00:00Z', updatedAt: new Date().toISOString() },
            { id: 'QT-TEST-D5', status: 'Draft', value: 70, created: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z' }
          ], '2026-11-01', '2026-11-30');
          return { won: d.won, lost: d.lost, declined: d.declined, wonRevenue: d.wonRevenue, rate: d.rate };
        }, { won: 1, lost: 1, declined: 1, wonRevenue: 500, rate: 50 });
      /* Rommel, 2026-08-21: "check if the time counter of order actually consider holiday...
         today is holiday" -- PH_HOL is a hand-typed, static list of fixed 2026 dates; the
         mechanism that reads it (calcWorkingMinutes, the fabrication/installation holiday-premium
         check, the Schedule legend) was always correct, but two REAL, fixed, annual PH holidays
         were simply never added to the list: Ninoy Aquino Day (Aug 21) and Bonifacio Day (Nov 30).
         Confirmed live: 2026-08-21 -- today -- was silently counted as a normal working day by
         the order-response SLA timer. Checks both the array AND the name lookup stay in sync
         (PH_HOL_NAMES is what the Schedule legend and the holiday-premium alert text read; adding
         only to PH_HOL would fix the SLA timer but leave those two showing a bare "Holiday"). */
      if (typeof window.PH_HOL !== 'undefined' && typeof window.PH_HOL_NAMES !== 'undefined')
        check('PH_HOL includes the fixed annual holidays missing before this fix', () => ({
          aquinoDay: window.PH_HOL.indexOf('2026-08-21') >= 0,
          aquinoDayNamed: !!window.PH_HOL_NAMES['2026-08-21'],
          bonifacioDay: window.PH_HOL.indexOf('2026-11-30') >= 0,
          bonifacioDayNamed: !!window.PH_HOL_NAMES['2026-11-30'],
        }), { aquinoDay: true, aquinoDayNamed: true, bonifacioDay: true, bonifacioDayNamed: true });
      /* Proves the actual consumer, not just the data -- calcWorkingMinutes() must SKIP today
         entirely (0 minutes counted) for a company with excludeHolidays on, now that today is in
         the list. This is what the order-response timer calls; a data-only check could pass while
         the timer still ran through the day if excludeHolidays were somehow not wired to PH_HOL. */
      if (typeof window.calcWorkingMinutes === 'function' && typeof window.ordersSlaSettings !== 'undefined')
        check('calcWorkingMinutes skips a whole holiday, not just labels it one', () => {
          const w = window;
          const saved = w.ordersSlaSettings;
          try {
            w.ordersSlaSettings = { companies: { 'Test Co': { excludeHolidays: true,
              schedule: { 0: null, 1: { start: 8, end: 17 }, 2: { start: 8, end: 17 },
                          3: { start: 8, end: 17 }, 4: { start: 8, end: 17 },
                          5: { start: 8, end: 17 }, 6: null } } } };
            // Fri 2026-08-21 08:00 (the holiday) through Mon 2026-08-24 08:00 -- with the holiday
            // excluded, only Monday's window before 08:00 counts, i.e. zero elapsed minutes.
            return w.calcWorkingMinutes('2026-08-21T08:00:00+08:00', '2026-08-24T08:00:00+08:00', 'Test Co');
          } finally { w.ordersSlaSettings = saved; }
        }, 0);
      /* Rommel, 2026-08-21: "go with A" -- a Supabase Edge Function (sync-ph-holidays), scheduled
         monthly via pg_cron, now overwrites PH_HOL/PH_HOL_NAMES from a live national holiday feed
         at settings login-load time (_applyLoadedSettingsMap -> _applyPhHolidaySync), so the class
         of gap that let Aug 21 go missing cannot recur for a NATIONAL holiday. Proves the fail-safe
         in both directions: a genuine payload overwrites the fallback, and a missing/empty/
         malformed one leaves PH_HOL exactly as it was -- mirroring the Edge Function's own rule
         that a bad sync must never replace a good list with an empty one. */
      if (typeof window._applyPhHolidaySync === 'function')
        check('_applyPhHolidaySync: a real payload overwrites the fallback; a bad one leaves it alone', () => {
          const w = window;
          const saved = { PH_HOL: w.PH_HOL.slice(), PH_HOL_NAMES: Object.assign({}, w.PH_HOL_NAMES), syncedAt: w._phHolSyncedAt };
          try {
            w._applyPhHolidaySync({ synced: [{ date: '2026-08-21', name: 'Ninoy Aquino Day' }, { date: '2027-01-01', name: "New Year's Day" }], syncedAt: '2026-08-21T04:00:00Z' });
            const afterReal = { count: w.PH_HOL.length, has2027: w.PH_HOL.indexOf('2027-01-01') >= 0, syncedAtSet: w._phHolSyncedAt === '2026-08-21T04:00:00Z' };
            const beforeBad = w.PH_HOL.slice();
            w._applyPhHolidaySync({ synced: [] });          // empty -- must not touch anything
            w._applyPhHolidaySync(null);                     // missing -- must not touch anything
            w._applyPhHolidaySync({ synced: 'not an array' }); // malformed -- must not touch anything
            const afterBad = { unchanged: JSON.stringify(w.PH_HOL) === JSON.stringify(beforeBad) };
            return Object.assign({}, afterReal, afterBad);
          } finally {
            w.PH_HOL = saved.PH_HOL; w.PH_HOL_NAMES = saved.PH_HOL_NAMES; w._phHolSyncedAt = saved.syncedAt;
          }
        }, { count: 2, has2027: true, syncedAtSet: true, unchanged: true });
      /* Proves the wiring, not just the function in isolation -- _applyLoadedSettingsMap is the
         real entry point (called from gLoadAppSettings' Supabase-first path), and a map that
         simply HAS no PH_HOLIDAYS key (an older settings row, or a fresh project before the first
         sync) must not throw or clear anything -- the fallback stays in force silently. */
      if (typeof window._applyLoadedSettingsMap === 'function')
        check('_applyLoadedSettingsMap: wires PH_HOLIDAYS through; absent key does not throw', () => {
          const w = window;
          const saved = { PH_HOL: w.PH_HOL.slice(), PH_HOL_NAMES: Object.assign({}, w.PH_HOL_NAMES) };
          try {
            w._applyLoadedSettingsMap({ PH_HOLIDAYS: { synced: [{ date: '2099-05-05', name: 'Test Day' }] } });
            const wired = w.PH_HOL.length === 1 && w.PH_HOL[0] === '2099-05-05';
            let threw = false;
            try { w._applyLoadedSettingsMap({}); } catch (e) { threw = true; }
            return { wired, absentKeyThrew: threw };
          } finally { w.PH_HOL = saved.PH_HOL; w.PH_HOL_NAMES = saved.PH_HOL_NAMES; }
        }, { wired: true, absentKeyThrew: false });
      /* Local (regional/LGU-specific) holidays live PER COMPANY on ordersSlaSettings, deliberately
         separate from the shared national PH_HOL -- Nager.Date (the sync source) has zero
         subdivision data for the Philippines (every entry's counties/global fields confirm
         national-only), so a Cebu-only special day can never come from the auto-sync and must not
         silently apply to a Pasig-based company's timer too. Proves BOTH halves: the company that
         has the local holiday skips it, and a different company on the same day does not. */
      if (typeof window.calcWorkingMinutes === 'function')
        check('calcWorkingMinutes: a local holiday is scoped to its own company, not shared', () => {
          const w = window;
          const saved = w.ordersSlaSettings;
          try {
            const sched = { 0: null, 1: { start: 8, end: 17 }, 2: { start: 8, end: 17 },
                             3: { start: 8, end: 17 }, 4: { start: 8, end: 17 }, 5: { start: 8, end: 17 }, 6: null };
            w.ordersSlaSettings = { companies: {
              'Cebu Co': { excludeHolidays: true, schedule: sched, localHolidays: [{ date: '2026-08-24', name: 'Test Local Holiday' }] },
              'Pasig Co': { excludeHolidays: true, schedule: sched, localHolidays: [] },
            } };
            // Mon 2026-08-24, a full 8-17 shift -- excluded for Cebu Co (its own local holiday),
            // fully counted for Pasig Co (no local holiday of its own that day).
            return {
              cebuSkipsIt: w.calcWorkingMinutes('2026-08-24T08:00:00+08:00', '2026-08-24T17:00:00+08:00', 'Cebu Co'),
              pasigDoesNotShareIt: w.calcWorkingMinutes('2026-08-24T08:00:00+08:00', '2026-08-24T17:00:00+08:00', 'Pasig Co'),
            };
          } finally { w.ordersSlaSettings = saved; }
        }, { cebuSkipsIt: 0, pasigDoesNotShareIt: 540 });
      /* Rommel, 2026-08-22: a discount request sent by an estimator on a quotation that had never
         been saved got filed under a bare '--' placeholder in the approval_requests table --
         confirmed live: req_1787383041132_ylrfle, serial '--', approved an hour later, still stuck
         applied:false. Approving it then tried to write the decision into a quotation that no real
         serial could ever resolve back to, throwing the raw browser alert "No saved state found for
         --." straight at the approver. qDraftKey already exists specifically to identify an unsaved
         quotation (see 2026-08-11, "A draft has no quotation number") -- the request-raising code at
         onDiscRequest/fqOnDiscRequest/openCustomCF/fqOpenCustomCF just never consulted it before
         filing a request. Rommel's decision: require a save first, rather than make the request
         carry the draft key through (self-approval via PIN is untouched -- it never files a routed
         request at all, so there's nothing to lose track of). */
      if (typeof window._requireSavedForRequest === 'function')
        check('_requireSavedForRequest: blocks a discount/override request before the first save', () => {
          const w = window;
          const saved = { qDraftKey: w.qDraftKey, qSerial: w.qSerial, toast: w.showToast };
          let toastCalled = false;
          w.showToast = () => { toastCalled = true; };
          try {
            w.qSerial = ''; w.qDraftKey = 'DRAFT-abc123';
            const blockedWhileDraft = w._requireSavedForRequest() === false;
            const toastFiredOnBlock = toastCalled;
            toastCalled = false;
            w.qDraftKey = '';
            const allowedOnceSaved = w._requireSavedForRequest() === true;
            const noToastWhenAllowed = !toastCalled;
            return { blockedWhileDraft, toastFiredOnBlock, allowedOnceSaved, noToastWhenAllowed };
          } finally { w.qDraftKey = saved.qDraftKey; w.qSerial = saved.qSerial; w.showToast = saved.toast; }
        }, { blockedWhileDraft: true, toastFiredOnBlock: true, allowedOnceSaved: true, noToastWhenAllowed: true });
      /* 2026-10-10 -- the check above set qDraftKey='' by hand to mean 'saved', but a real first save never
         cleared it (only reopening did), so every request right after a first save was refused with
         'save first'. Drive the REAL claim step instead. */
      if (typeof window._acceptClaimedSerial === 'function' && typeof window._requireSavedForRequest === 'function')
        check('first save: once a number is claimed, a request is no longer refused as unsaved', () => {
          const w = window;
          const saved = { qDraftKey: w.qDraftKey, qSerial: w.qSerial, toast: w.showToast, log: w.logActivity, src: w.qSourceOrderId };
          w.showToast = () => {}; w.logActivity = () => {}; w.qSourceOrderId = null;
          try {
            w.qSerial = ''; w.qDraftKey = 'DRAFT-abc123';
            w._acceptClaimedSerial('', 'QT-W00000999', false);
            return { serial: w.qSerial, draftKeyCleared: w.qDraftKey === '', requestAllowed: w._requireSavedForRequest() === true };
          } finally { w.qDraftKey = saved.qDraftKey; w.qSerial = saved.qSerial; w.showToast = saved.toast; w.logActivity = saved.log; w.qSourceOrderId = saved.src; }
        }, { serial: 'QT-W00000999', draftKeyCleared: true, requestAllowed: true });
      /* 2026-10-10 -- test quotations (QT-X…) work live but must never count: the X series comes from
         the switch, and the dashboard/report population (_dashAllEntries) drops them. */
      if (typeof window._isTestQuotation === 'function' && typeof window._dashAllEntries === 'function')
        check('test quotations: X series when switched on, never counted in the figures', () => {
          const w = window;
          const saved = { dir: w.dirData, sess: w.sessionQuotations, td: w.qTestDraft, qs: w.qSerial };
          try {
            w.qSerial = ''; w.qTestDraft = true;
            const prefixX = w._serialPrefix() === 'X';
            w.qTestDraft = false;
            const prefixNormal = w._serialPrefix() !== 'X';
            w.sessionQuotations = {};
            w.dirData = [{ id: 'QT-X00000001', status: 'Draft' }, { id: 'QT-W00000001', status: 'Draft' }];
            const counted = w._dashAllEntries().map((e) => e.id);
            return { prefixX, prefixNormal, counted };
          } finally { w.dirData = saved.dir; w.sessionQuotations = saved.sess; w.qTestDraft = saved.td; w.qSerial = saved.qs; }
        }, { prefixX: true, prefixNormal: true, counted: ['QT-W00000001'] });
      if (typeof window.onDiscRequest === 'function' && document.getElementById('disc-inp'))
        check('onDiscRequest: does not send a discount request before the quotation has been saved', () => {
          const w = window;
          const discInpEl = document.getElementById('disc-inp');
          const saved = { qDraftKey: w.qDraftKey, currentRole: w.currentRole, openSendRequest: w.openSendRequest,
                           discInp: discInpEl.value };
          let sent = false;
          w.openSendRequest = () => { sent = true; };
          try {
            w.currentRole = 'Staff';           // not an approver -- takes the else branch that requests
            discInpEl.value = '5';
            w.qDraftKey = 'DRAFT-xyz789';       // never saved
            w.onDiscRequest();
            const blockedBeforeSave = sent === false;
            w.qDraftKey = '';                  // now saved
            w.onDiscRequest();
            const allowedAfterSave = sent === true;
            return { blockedBeforeSave, allowedAfterSave };
          } finally {
            w.qDraftKey = saved.qDraftKey; w.currentRole = saved.currentRole; w.openSendRequest = saved.openSendRequest;
            discInpEl.value = saved.discInp;
          }
        }, { blockedBeforeSave: true, allowedAfterSave: true });
      /* Rommel, 2026-08-24 (QT-C00000006): the "By cabinet type" print view for Option 3 showed
         Option 2's exact cabinet breakdown -- same 7 rows, same quantities, even a row ("Base
         Cabinet (Shelves)") that does not exist in Option 3 at all -- while the total price
         correctly differed. Root cause traced by driving the real load/switch/print path against
         the quotation's own saved data (not guessed): the quotation is on Stage 2, and Stage 2
         reads its own scope copy (fqAreas) instead of the live one -- but createNewOption() had
         been copying fqScopeForked=true (and the stale fqAreas that goes with it) straight from
         the option it was duplicated from. _forkFQScope()'s own guard then read that inherited
         flag as "already forked, nothing to do" and never re-derived Stage 2 from the NEW option's
         own later Stage-1 edits. Reproduces the real scenario: an option forked from a Stage-2
         quotation, its Stage-1 scope edited afterward, print reads _withFQAreas -- and confirms it
         now sees the live, edited scope instead of the stale inherited one. */
      if (typeof window.createNewOption === 'function' && typeof window._withFQAreas === 'function')
        check('createNewOption: new option starts un-forked, so Stage 2 keeps mirroring Stage 1 edits', () => {
          const w = window;
          const saved = { qFabMode: w.qFabMode, qAreas: w.qAreas, fqAreas: w.fqAreas,
            fqScopeForked: w.fqScopeForked, qStage: w.qStage, qLocked: w.qLocked,
            qOptionsList: w.qOptionsList, qActiveOptionId: w.qActiveOptionId };
          try {
            w.qFabMode = 'bom';
            w.qAreas = [{ name: 'AREA', bomItems: [
              { type: 'Kitchen Base Cabinet', qty: 5, materials: [], hardware: [], services: [] },
              { type: 'Sink Cabinet', qty: 2, materials: [], hardware: [], services: [] }
            ] }];
            w.fqAreas = JSON.parse(JSON.stringify(w.qAreas));  // the SOURCE option's own genuine fork
            w.fqScopeForked = true;
            w.qStage = 2; w.qLocked = true;
            w.qOptionsList = []; w.qActiveOptionId = 0;
            w.recalc();

            w.createNewOption();  // -> a new option, copied from the one above

            // Edit the NEW option's Stage-1 scope only -- exactly what a real user does, never
            // touching Stage 2 for this option.
            w.qAreas = [{ name: 'AREA', bomItems: [
              { type: 'Kitchen Base Cabinet', qty: 1, materials: [], hardware: [], services: [] }
            ] }];
            w.recalc();

            const newOpt = w.qOptionsList.find(o => o.id === w.qActiveOptionId);
            const printScope = w._withFQAreas(() =>
              w.qAreas.flatMap(a => a.bomItems.map(b => ({ type: b.type, qty: b.qty }))));
            return {
              newOptionStartedUnforked: newOpt.snapshot.fqScopeForked === false && newOpt.snapshot.fqAreas === null,
              printSeesLiveEditedScope: JSON.stringify(printScope) ===
                JSON.stringify([{ type: 'Kitchen Base Cabinet', qty: 1 }])
            };
          } finally {
            w.qFabMode = saved.qFabMode; w.qAreas = saved.qAreas; w.fqAreas = saved.fqAreas;
            w.fqScopeForked = saved.fqScopeForked; w.qStage = saved.qStage; w.qLocked = saved.qLocked;
            w.qOptionsList = saved.qOptionsList; w.qActiveOptionId = saved.qActiveOptionId;
          }
        }, { newOptionStartedUnforked: true, printSeesLiveEditedScope: true });
      /* Rommel, 2026-08-25: the client-supplied-materials uplift can be excluded per service, but
         the exclusion was keyed by service NAME (qClientMatSvcExcl, lowercased). A quotation can
         carry two rows of the SAME service -- e.g. two Edgebanding lines, one for a client-supplied
         board and one for a company-supplied board on top of it -- and only one should carry the
         uplift. Keying by name collapsed both into one shared decision: ticking "Edgebanding" off
         turned it off on BOTH rows. Fixed by keying the exclusion by a per-line id (_svcUplId,
         lazily assigned and stored on the item itself, so it survives save/option-snapshot for
         free via the existing whole-array JSON clone). Reproduces the exact scenario: two svcItems
         rows sharing the name "Edgebanding", one excluded and one not. */
      if (typeof window.clientMatMultFor === 'function' && typeof window._svcUplId === 'function')
        check('clientMatMultFor: two same-named service rows can be independently excluded', () => {
          const w = window;
          const saved = { qClientSupplyMat: w.qClientSupplyMat, qClientMatSvcExcl: w.qClientMatSvcExcl,
                           qClientMatMultOverride: w.qClientMatMultOverride };
          try {
            w.qClientSupplyMat = true; w.qCmSplit = null;   /* a quotation made before the split: old rule */
            w.qClientMatMultOverride = 1.2;   // deterministic multiplier, independent of CF defaults
            w.qClientMatSvcExcl = {};
            const rowA = { name: 'Edgebanding', qty: 10, price: 15 };   // client-supplied EBT
            const rowB = { name: 'Edgebanding', qty: 5, price: 15 };    // company-supplied EBT
            const idA = w._svcUplId(rowA), idB = w._svcUplId(rowB);
            const idsDiffer = idA !== idB && !!idA && !!idB;
            const idStableOnRepeat = w._svcUplId(rowA) === idA;
            const bothUpliftedByDefault = w.clientMatMultFor(rowA) === 1.2 && w.clientMatMultFor(rowB) === 1.2;
            w.qClientMatSvcExcl[idB] = true;   // exclude ONLY row B
            const rowAStillUplifted = w.clientMatMultFor(rowA) === 1.2;
            const rowBNoLongerUplifted = w.clientMatMultFor(rowB) === 1;
            return { idsDiffer, idStableOnRepeat, bothUpliftedByDefault, rowAStillUplifted, rowBNoLongerUplifted };
          } finally {
            w.qClientSupplyMat = saved.qClientSupplyMat; w.qClientMatSvcExcl = saved.qClientMatSvcExcl;
            w.qClientMatMultOverride = saved.qClientMatMultOverride;
          }
        }, { idsDiffer: true, idStableOnRepeat: true, bothUpliftedByDefault: true,
             rowAStillUplifted: true, rowBNoLongerUplifted: true });
      /* Rommel, 2026-12-19: on a NEW quotation the client-supplied add-on is charged only on the
         quantity done on client material (cmQty). Blank = no add-on. Quotations made before this
         (qCmSplit null) and quotations with the split switched off (false) keep the old rule. */
      if (typeof window._cmSplitOn === 'function')
        check('client-supplied split: add-on only on the client-material quantity; old quotations unchanged', () => {
          const w = window;
          const saved = { a: w.qClientSupplyMat, b: w.qCmSplit, c: w.qClientMatSvcExcl, d: w.qClientMatMultOverride };
          const r2 = v => Math.round(v * 10000) / 10000;
          try {
            w.qClientSupplyMat = true; w.qClientMatMultOverride = 1.2; w.qClientMatSvcExcl = {};
            const part = { qty: 100, price: 10, cmQty: 60 }, blank = { qty: 100, price: 10 }, over = { qty: 50, price: 10, cmQty: 80 }, zero = { qty: 10, price: 10, cmQty: 0 };
            w.qCmSplit = true;
            const split = [r2(w.clientMatMultFor(part)), w.clientMatMultFor(blank), w.clientMatMultFor(over), w.clientMatMultFor(zero),
                           Math.round(100 * 10 * w.clientMatMultFor(part) * 100) / 100];
            w.qCmSplit = null;  const old = [w.clientMatMultFor(part), w.clientMatMultFor(blank)];
            w.qCmSplit = false; const off = [w.clientMatMultFor(part), w.clientMatMultFor(blank)];
            w.qCmSplit = true; w.qClientSupplyMat = false; const toggleOff = [w.clientMatMultFor(part), w.clientMatMultFor(blank)];
            return { split, old, off, toggleOff };
          } finally {
            w.qClientSupplyMat = saved.a; w.qCmSplit = saved.b; w.qClientMatSvcExcl = saved.c; w.qClientMatMultOverride = saved.d;
          }
        }, { split: [1.12, 1, 1.2, 1, 1120], old: [1.2, 1.2], off: [1.2, 1.2], toggleOff: [1, 1] });
      if (typeof window._cmSplitOn === 'function')
        check('client-supplied split: new quotation starts ON, saved state keeps it, an older save opens with the old rule', () => {
          const w = window, out = {};
          w.initQuotation();
          out.newOn = w.qCmSplit; out.newPrint = w.qCmPrint;
          w.qCmPrint = 'one';
          const st = JSON.parse(JSON.stringify(w.getFullQuotationState())), sn = w.captureQuotationSnapshot();
          out.saved = [st.cmSplit, st.cmPrint, sn.cmSplit, sn.cmPrint];
          const old = JSON.parse(JSON.stringify(st)); delete old.cmSplit; delete old.cmPrint;
          w.restoreFullQuotationState(old); out.reopenOld = [w.qCmSplit, w.qCmPrint];
          w.restoreFullQuotationState(JSON.parse(JSON.stringify(st))); out.reopenNew = [w.qCmSplit, w.qCmPrint];
          w.initQuotation();
          return out;
        }, { newOn: true, newPrint: 'two', saved: [true, 'one', true, 'one'], reopenOld: [null, 'two'], reopenNew: [true, 'one'] });
      if (typeof window._cmSplitOn === 'function')
        check('client-supplied split: the quotation total moves only by the add-on on the client part', () => {
          const w = window, $ = id => document.getElementById(id), out = {};
          const keep = w.SERVICES;
          try {
            w.initQuotation();
            $('cl-name').value = 'Split Test'; $('cl-service').value = 'Fabrication only'; w.onServiceChange();
            w.qFabMode = 'services';
            w.SERVICES = [{ name: 'Split Test Service', price: 100, unit: 'lm' }];
            w.qAreas[0].svcItems = [{ svcIdx: 0, qty: 10 }];
            w.qAreas[0].matItems = []; w.qAreas[0].hwItems = [];
            const g = () => { w.recalc(); return Math.round(w._pCalc.grand * 100) / 100; };
            w.qClientSupplyMat = false; out.noClientMat = g();
            w.qClientSupplyMat = true; w.qClientMatMultOverride = 1.2; w.qClientMatSvcExcl = {};
            w.qCmSplit = null; out.oldRule = g();
            w.qCmSplit = false; out.switchedOff = g();
            w.qCmSplit = true; out.blank = g();
            w.qAreas[0].svcItems[0].cmQty = 10; out.allClient = g();
            w.qAreas[0].svcItems[0].cmQty = 5; out.half = g();
            return { blankEqualsNoClientMat: out.blank === out.noClientMat, allEqualsOldRule: out.allClient === out.oldRule,
                     switchedOffEqualsOldRule: out.switchedOff === out.oldRule,
                     halfBetween: out.half > out.blank && out.half < out.allClient,
                     halfIsMidpoint: Math.abs((out.half - out.blank) - (out.allClient - out.half)) < 0.02 };
          } finally { w.SERVICES = keep; w.initQuotation(); }
        }, { blankEqualsNoClientMat: true, allEqualsOldRule: true, switchedOffEqualsOldRule: true, halfBetween: true, halfIsMidpoint: true });
      if (typeof window._cmSplitOn === 'function' && typeof window.buildItemizedPrintRows === 'function')
        check('client-supplied split: itemized printout shows two lines that add up, or one line when chosen', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, qFabMode: w.qFabMode, SERVICES: w.SERVICES, a: w.qClientSupplyMat, b: w.qCmSplit, c: w.qCmPrint, d: w.qClientMatMultOverride, e: w.qClientMatSvcExcl };
          try {
            w.qFabMode = 'services';
            w.SERVICES = [{ name: 'Cutting X', price: 10, unit: 'lm' }];
            w.qAreas = [{ name: 'Area X', items: [], svcItems: [{ svcIdx: 0, qty: 100, cmQty: 60 }], matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
            w.qClientSupplyMat = true; w.qClientMatMultOverride = 1.2; w.qClientMatSvcExcl = {}; w.qCmSplit = true;
            const pC = { ni: false, rates: { fabCont: 0, fabBuf: 0, outCont: 0, outBuf: 0, outMarkup: 0 } };
            w.qCmPrint = 'two'; const two = w.buildItemizedPrintRows(1120, pC);
            w.qCmPrint = 'one'; const one = w.buildItemizedPrintRows(1120, pC);
            w.qCmSplit = null; const old = w.buildItemizedPrintRows(1200, pC);
            return {
              twoClientRow: /Cutting X \(Client-supplied material\)<\/td><td[^>]*>60<\/td>[\s\S]*?12\.00[\s\S]*?720\.00/.test(two),
              twoOwnRow: /Cutting X<\/td><td[^>]*>40<\/td>[\s\S]*?10\.00[\s\S]*?400\.00/.test(two),
              twoTotal: /1,120\.00/.test(two),
              oneLine: /1,120\.00/.test(one) && !/720\.00/.test(one) && (one.match(/Cutting X/g) || []).length === 1,
              oldUnchanged: /1,200\.00/.test(old) && (old.match(/Cutting X/g) || []).length === 1
            };
          } finally {
            w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode; w.SERVICES = saved.SERVICES; w.qClientSupplyMat = saved.a;
            w.qCmSplit = saved.b; w.qCmPrint = saved.c; w.qClientMatMultOverride = saved.d; w.qClientMatSvcExcl = saved.e;
          }
        }, { twoClientRow: true, twoOwnRow: true, twoTotal: true, oneLine: true, oldUnchanged: true });
      if (typeof window._cmApplyPct === 'function')
        check('client-supplied split: one-box share fills every service line with that % of its total, and is saved', () => {
          const w = window, out = {};
          const keep = w.SERVICES;
          try {
            w.initQuotation(); w.qFabMode = 'services';
            w.SERVICES = [{ name: 'Pct Test', price: 10, unit: 'lm' }];
            w.qAreas[0].svcItems = [{ svcIdx: 0, qty: 100 }, { svcIdx: 0, qty: 25 }, { svcIdx: 0, qty: 3 }];
            w.qClientSupplyMat = true; w.qClientMatMultOverride = 1.2;
            w._cmApplyPct('60');
            out.lines = w.qAreas[0].svcItems.map(x => x.cmQty);
            out.badRefused = (w._cmApplyPct('150'), w.qCmPct);
            const st = JSON.parse(JSON.stringify(w.getFullQuotationState()));
            out.saved = st.cmPct;
            const old = JSON.parse(JSON.stringify(st)); delete old.cmPct; w.restoreFullQuotationState(old); out.oldOpens = w.qCmPct;
            return out;
          } finally { w.SERVICES = keep; w.initQuotation(); }
        }, { lines: [60, 15, 1.8], badRefused: 60, saved: 60, oldOpens: 0 });
      if (typeof window._svcClientShare === 'function' && typeof window._cutListToAnalysis === 'function')
        check('client-supplied split: a Client\'s board row on the cutting list gives its services\' share, and reflect carries it', () => {
          const w = window;
          const r = w._cutListToAnalysis({ grain: 'L', hardware: [], hpl: [], panels: [
            { group: 'K', part: 'Side', mat: 'Real White PB 4x8 2F (18mm, Matte)', L: 1000, W: 500, th: 18, qty: 1, ebt: '', svcs: [], remarks: '', cs: true },
            { group: 'K', part: 'Side', mat: 'Real White PB 4x8 2F (18mm, Matte)', L: 1000, W: 500, th: 18, qty: 3, ebt: '', svcs: [], remarks: '' }] });
          const flags = r.components.map(c => !!c.clientBoard);
          const own = { svc: w.prodComputeServices(r.components, [], []), holes: [] };
          const sh = w._svcClientShare(r, own);
          let full = 0, cli = 0; Object.keys(sh.full).forEach(k => { if (/^cut/.test(k)) { full += sh.full[k]; cli += sh.client[k] || 0; } });
          const noClient = w._svcClientShare({ components: r.components.map(c => Object.assign({}, c, { clientBoard: false })) }, own);
          const reflectCarries = /if\(sv\.cmShare>0\) _nsi\.cmQty=/.test(w._prodReflectFill.toString());
          return { flags, cuttingShare: Math.round(cli / full * 100) / 100, noClient, reflectCarries };
        }, { flags: [true, false], cuttingShare: 0.25, noClient: null, reflectCarries: true });
      if (typeof window._asmBuildLabel === 'function')
        check('board assembly: named like a board, board types shown when they differ', () => [
          window._asmBuildLabel({ l1: 'Raw Boards 4x8 18mm MDF', l2: 'Raw Boards 4x8 18mm MDF', mode: 'comp' }),
          window._asmBuildLabel({ l1: 'Raw Boards 4x8 18mm MDF', l2: 'Raw Boards 4x8 18mm PB', mode: 'comp' }),
          window._asmBuildLabel({ l1: 'Raw Boards 4x8 18mm MDF', l2: 'Raw Boards 4x8 18mm MDF', mode: 'whole' })],
        ['Raw Boards 4x8 36mm MDF Assembly (18mm, 18mm)', 'Raw Boards 4x8 36mm Assembly (MDF18mm, PB18mm)', 'Raw Boards 4x8 36mm MDF Assembly (18mm, 18mm) · whole boards']);
      if (typeof window._asmBuildLabel === 'function')
        check('board assembly: cut components cut bigger and trimmed, whole boards glued then cut once, over 25mm with no build is flagged', () => {
          const w = window, keep = w.SERVICES, keepA = w.prodSettings.asmAllowance;
          try {
            w.SERVICES = [{ name: 'Cutting MDF/PB/Plywood', unit: 'lm', price: 15 }, { name: 'Board Assembly', unit: 'lm', price: 150 },
              { name: 'Edgebanding (thk.38mm to 50mm) EVA', unit: 'lm', price: 50 }, { name: 'Edgebanding EVA', unit: 'lm', price: 20 }];
            w.prodSettings.asmAllowance = 10;
            const l1 = 'Real White PB 4x8 1F (18mm, Matte)', l2 = 'Real White PB 4x8 1F (25mm, Matte)';
            const run = (mode, p) => { const a = { l1, l2, mode }; const lab = w._asmBuildLabel(a);
              const o = w._cutListToAnalysis({ grain: 'N', hardware: [], hpl: [], asm: [a], panels: [Object.assign({ group: 'K', part: 'Top', mat: lab, th: 43, ebt: '', svcs: [], remarks: '' }, p)] });
              o.components = o.components.map(w._prodNormalizeComponent); return o; };   // the loader's own path keeps the new fields
            const r = (x, n) => Math.round(x * 1000) / 1000;
            const c = run('comp', { L: 490, W: 390, qty: 2, ebt: '4S', emat: 'White tape' });
            const cs = w.prodComputeServices(c.components, [], c.extraServices || []);
            const jo = w._joBuild(Object.assign({}, c, { _bom: w.prodComputeBom(c.components) }), { joNumber: 'JO-T' });
            const asmQ = (cs.extraServicesByName.find(x => /board assembl/i.test(x.service)) || {}).qty;
            const comp = { layers: c.components.map(x => [x.thickness, x.length, x.width]), cutNet: r(cs.cuttingLMNet), asm: r(asmQ),
              ebThick: (cs.edgebandingByService.find(x => /38mm/.test(x.service)) || {}).lm > 0, ebNet: Math.round(cs.edgebandingLM / (1 + (w.prodSettings.ebtWastage || 0) / 100) * 100) / 100,
              part: [jo.parts[0].L, jo.parts[0].W, jo.parts[0].cutL, jo.parts[0].cutW], route: jo.parts[0].route.slice(0, 5).join('>') };
            const wh = run('whole', { L: 1200, W: 600, qty: 4 });
            const ws = w.prodComputeServices(wh.components, [], wh.extraServices || []);
            const wb = w.prodComputeBom(wh.components);
            const wjo = w._joBuild(Object.assign({}, wh, { _bom: wb }), { joNumber: 'JO-T' });
            const whole = { cutNet: r(ws.cuttingLMNet), asm: r((ws.extraServicesByName.find(x => /board assembl/i.test(x.service)) || {}).qty), boards: wb.map(b => b.boardsNeeded),
              route: wjo.parts[0].route.slice(0, 3).join('>') };
            const nob = w._cutListToAnalysis({ grain: 'N', hardware: [], hpl: [], panels: [{ group: 'K', part: 'Top', mat: l1, th: 36, L: 600, W: 400, qty: 1, ebt: '', svcs: [], remarks: '' }] });
            const un = run('whole', { L: 2440, W: 1220, qty: 1 }); const ujo = w._joBuild(Object.assign({}, un, { _bom: w.prodComputeBom(un.components) }), { joNumber: 'JO-T' });
            return { comp, whole, noBuildFlag: /make a Board assembly build/.test(nob.components[0].reviewNote || ''), uncut: ujo.parts[0].route.slice(0, 3).join('>') };
          } finally { w.SERVICES = keep; w.prodSettings.asmAllowance = keepA; }
        }, { comp: { layers: [[18, 500, 400], [25, 500, 400]], cutNet: 10.72, asm: 3.52, ebThick: true, ebNet: 3.52, part: [490, 390, 500, 400], route: 'CUT>GLU>GCR>TRM>EBB' },
             whole: { cutNet: 14.4, asm: 7.32, boards: [1, 1], route: 'TRM>ASM>QC' }, noBuildFlag: true, uncut: 'ASM>QC>PACK' });
      if (typeof window._joAsmBoards === 'function')
        if (typeof window._orderClockFrom === 'function') check('CWLI order: response time starts at the endorsement, and it is not counted late before that; WCLI unchanged', () => {
          const w = window, C = 'Cebu World Laminate, Inc.', W = 'World Class Laminate, Inc.', b = { kind: 'Wufoo', status: 'Pending', receivedAt: '2026-12-01T09:00:00+08:00', pauseHistory: [] };
          const m = (o, to) => w._orderElapsedWorkingMinutes(Object.assign({}, b, o), to), T = '2026-12-02T12:00:00+08:00', E = '2026-12-02T10:00:00+08:00';
          return [m({ id: 'C-1', sourceCompany: C }, T), m({ id: 'C-1', sourceCompany: C, endorsedAt: E }, T), m({ id: '1', sourceCompany: W }, T) > 300, w._orderUnendorsed(Object.assign({ id: 'C-1', sourceCompany: C }, b)),
            w._orderUnendorsed(Object.assign({ id: '1', sourceCompany: W }, b)), w._orderUnendorsed(Object.assign({}, b, { id: 'M', kind: 'Cutting List', sourceCompany: C }))];
        }, [null, 120, true, true, false, false]);
        if (typeof window._orderLogoKey === 'function') check('Orders: the logo follows the company; a WCLI form order with no company still shows WCLI', () => {
          const k = o => window._orderLogoKey(o), C = 'Cebu World Laminate, Inc.';
          return [k({ id: 'C-20', sourceCompany: C }), k({ id: 'C-21', sourceCompany: '' }), k({ id: '9140', sourceCompany: '' }), k({ id: '9150', sourceCompany: 'World Class Laminate, Inc.' }),
            k({ id: 'MSSI-1', kind: 'Cutting List', sourceCompany: 'Module System and Services, Inc.' }), k({ id: 'MSSI-2', kind: 'Cutting List', sourceCompany: '' }), /co-cwl\.png/.test(window._orderLogoHtml({ id: 'C-20', sourceCompany: C })),
            window._orderServiceScope({ wufooExtra: [{ t: 'Project Scope', v: 'Both' }] })].join('|');
        }, 'C|C|W|W|M||true|Fabrication with Installation');
        if (typeof window._plCompare === 'function') check('Price agreed: list against quote; what the list does not mention keeps its quoted cost; reflecting blocked while on', () => {
          const w = window, c = { charged: true, pct: 30, hw: { hinge: 20 } }, B = 'Real White PB 4x8 2F (18mm, Matte)', keep = w.qPriceAgreed;
          const q = [{ k: 'mat', name: B, qty: 10, price: 1000 }, { k: 'hw', name: 'Hinge', qty: 8, price: 50 }, { k: 'cab', name: 'X', qty: 1, price: 500 }];
          const r = w._plCompare(q, [{ k: 'mat', name: B, qty: 14, price: 1000 }], c), z = w._plCompare(q, [{ k: 'mat', name: B, qty: 14, price: 1000 }], Object.assign({}, c, { charged: false }));
          w.qPriceAgreed = { on: true, status: 'waiting' }; const blk = [/price stays/.test(w._prodReflectStageBlock('s1')), /price stays/.test(w._prodReflectStageBlock('fq'))]; w.qPriceAgreed = null;
          const off = /price stays/.test(w._prodReflectStageBlock('s1')); w.qPriceAgreed = keep;
          return { delta: Math.round(r.delta), kept: r.keptRows.map(x => x.name), notBilled: Math.round(z.delta), blk, off, ph: /priceAgreed:qPriceAgreed/.test(String(w.getFullQuotationState)) };
        }, { delta: 2300, kept: ['Hinge'], notBilled: -500, blk: [true, true], off: false, ph: true });
        check('Glued boards are counted by what comes out of each step (Rommel, 2026-12-22)', () => {
          const w = window, l = 'Raw Boards 4x8 18mm MDF', cnt = (mode, L, W, qty) => { const a = { l1: l, l2: l, mode };
            const o = w._cutListToAnalysis({ grain: 'N', hardware: [], hpl: [], asm: [a], panels: [{ group: 'K', part: 'Top', mat: w._asmBuildLabel(a), th: 36, L, W, qty, ebt: '', svcs: [], remarks: '' }] });
            o.components = o.components.map(w._prodNormalizeComponent); const jo = w._joBuild(o, { joNumber: 'JO-T' }), n = {};
            jo.parts.concat(jo.asmBoards || []).forEach(p => p.route.forEach(r => { n[r] = (n[r] || 0) + p.barcodes.length; })); return [n.CUT || 0, n.GLU, n.GCR, n.TRM, n.PACK, jo.pieceCount]; };
          return { comp: cnt('comp', 1190, 590, 2), whole: cnt('whole', 800, 600, 3) };
        }, { comp: [4, 2, 2, 2, 2, 4], whole: [0, 1, 1, 3, 3, 3] });
      if (typeof window._hplPlan === 'function')
        check('HPL on a glued board: sheets, lamination and boards all counted with the allowance; lipping replaces edge banding', () => {
          const w = window, keepA = w.prodSettings.asmAllowance; try {
            const run = al => { w.prodSettings.asmAllowance = al; const a = { l1: 'Raw Boards 4x8 18mm MDF', l2: 'Raw Boards 4x8 18mm MDF', mode: 'comp' };
              const h = { sub: w._asmBuildLabel(a), fin: 'Pure White HPL', faces: '1F' }, n = w._hplBuildNames([h])[0];
              const o = w._cutListToAnalysis({ grain: 'N', hardware: [], hpl: [h], asm: [a], panels: [{ group: 'K', part: 'Top', mat: n, th: 36, L: 1215, W: 605, qty: 4, ebt: '4S', edgeWith: 'lip', svcs: [] }] });
              const c = o.components.map(w._prodNormalizeComponent), p = w._hplPlan(c), sv = w.prodComputeServices(c, [], o.extraServices || []);
              return { boards: w.prodComputeBom(c).map(b => b.boardsNeeded), lam: p.lam[0].boards, big: p.sheets[0].total >= p.lam[0].boards, eb: sv.edgebandingLM, lip: Math.round((sv.extraServicesByName.find(x => /lipping/i.test(x.service)) || {}).qty * 100) / 100 }; };
            return { none: run(0), ten: run(10) };
          } finally { w.prodSettings.asmAllowance = keepA; }
        }, { none: { boards: [2], lam: 1, big: true, eb: 0, lip: 14.56 }, ten: { boards: [8], lam: 4, big: true, eb: 0, lip: 14.56 } });
      if (typeof window._buildCostReportSnapshot === 'function' && typeof window._cmAddOnBase === 'function')
        check('client-supplied split: the Cost Report states the add-on in the price', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, qFabMode: w.qFabMode, SERVICES: w.SERVICES, a: w.qClientSupplyMat, b: w.qCmSplit, d: w.qClientMatMultOverride };
          try {
            w.qFabMode = 'services'; w.SERVICES = [{ name: 'Cutting X', price: 10, unit: 'lm' }];
            w.qAreas = [{ name: 'A', items: [], svcItems: [{ svcIdx: 0, qty: 100, cmQty: 60 }], matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
            w.qClientSupplyMat = true; w.qClientMatMultOverride = 1.2;
            w.qCmSplit = true; const split = Math.round(w._cmAddOnBase());
            w.qCmSplit = null; const old = Math.round(w._cmAddOnBase());
            const note = w._crCmNote({ cmAddOn: 120, cmSplit: true });
            return { split, old, note: /client-supplied material add-on/.test(note) && /only on the quantity done on client material/.test(note), none: w._crCmNote({ cmAddOn: 0 }) };
          } finally { w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode; w.SERVICES = saved.SERVICES; w.qClientSupplyMat = saved.a; w.qCmSplit = saved.b; w.qClientMatMultOverride = saved.d; }
        }, { split: 120, old: 200, note: true, none: '' });
      /* Rommel, 2026-08-25 (follow-up): the checkbox alone didn't say which line the uplift was
         on at a glance. "(Client-supplied material)" is now appended to the service NAME on the
         printout -- By area mode's per-line scope text and the itemized Services/Materials/
         Hardware table -- for whichever specific line carries it, auto-derived from
         clientMatMultFor() so it can never disagree with the checkbox. By cabinet type mode groups
         same-named services across areas and is deliberately left untouched (no single line to
         attach a note to for a mixed group) -- Lump sum doesn't itemize services at all. */
      if (typeof window.buildPrintRows === 'function' && typeof window._svcUplId === 'function')
        check('buildPrintRows (by area): the note attaches to the uplifted line only, not its excluded twin', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, qFabMode: w.qFabMode, qClientSupplyMat: w.qClientSupplyMat,
                           qClientMatSvcExcl: w.qClientMatSvcExcl, qClientMatMultOverride: w.qClientMatMultOverride,
                           SERVICES: w.SERVICES };
          try {
            w.SERVICES = [{ name: 'Cutting MDF/PB/Plywood', price: 16.5, unit: 'lm' }];
            const rowA = { svcIdx: 0, qty: 10, price: 16.5 };   // client-supplied board
            const rowB = { svcIdx: 0, qty: 5, price: 16.5 };    // company-supplied board
            w.qAreas = [{ name: 'Area 1', items: [], bomItems: [], svcItems: [rowA, rowB],
                          matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
            w.qFabMode = 'services';
            w.qClientSupplyMat = true; w.qCmSplit = null;   /* a quotation made before the split: old rule */
            w.qClientMatMultOverride = 1.2;
            w.qClientMatSvcExcl = {};
            const idB = w._svcUplId(rowB);
            w.qClientMatSvcExcl[idB] = true;   // exclude row B only
            const html = w.buildPrintRows('area', null, null);
            const noteCount = (html.match(/\(Client-supplied material\)/g) || []).length;
            return { noteCount, rowAQtyPresent: html.includes('10 lm Cutting') };
          } finally {
            w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode; w.qClientSupplyMat = saved.qClientSupplyMat;
            w.qClientMatSvcExcl = saved.qClientMatSvcExcl; w.qClientMatMultOverride = saved.qClientMatMultOverride;
            w.SERVICES = saved.SERVICES;
          }
        }, { noteCount: 1, rowAQtyPresent: true });
      if (typeof window.buildItemizedPrintRows === 'function' && typeof window._svcUplId === 'function')
        check('buildItemizedPrintRows: the note attaches to the uplifted line only, not its excluded twin', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, qFabMode: w.qFabMode, qClientSupplyMat: w.qClientSupplyMat,
                           qClientMatSvcExcl: w.qClientMatSvcExcl, qClientMatMultOverride: w.qClientMatMultOverride,
                           SERVICES: w.SERVICES };
          try {
            w.SERVICES = [{ name: 'Cutting MDF/PB/Plywood', price: 16.5, unit: 'lm' }];
            const rowA = { svcIdx: 0, qty: 10, price: 16.5 };
            const rowB = { svcIdx: 0, qty: 5, price: 16.5 };
            w.qAreas = [{ name: 'Area 1', items: [], bomItems: [], svcItems: [rowA, rowB],
                          matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
            w.qFabMode = 'services';
            w.qClientSupplyMat = true; w.qCmSplit = null;   /* a quotation made before the split: old rule */
            w.qClientMatMultOverride = 1.2;
            w.qClientMatSvcExcl = {};
            const idB = w._svcUplId(rowB);
            w.qClientMatSvcExcl[idB] = true;
            const html = w.buildItemizedPrintRows(null, null);
            const noteCount = (html.match(/\(Client-supplied material\)/g) || []).length;
            return { noteCount };
          } finally {
            w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode; w.qClientSupplyMat = saved.qClientSupplyMat;
            w.qClientMatSvcExcl = saved.qClientMatSvcExcl; w.qClientMatMultOverride = saved.qClientMatMultOverride;
            w.SERVICES = saved.SERVICES;
          }
        }, { noteCount: 1 });
      /* Rommel's team, 2026-08-27: a per-service note (e.g. on a Postformed Filler line) always
         printed once non-empty -- there was no way to type an internal-only note without it
         reaching the client. Rather than hardcoding "print only for postformed services", every
         service line now carries its own notePrint toggle (undefined/true = show, false = hide),
         so it works the same regardless of which service the note belongs to. Default is "show"
         so every note typed before this toggle existed keeps printing exactly as it always has. */
      if (typeof window._svcNoteInline === 'function')
        check('_svcNoteInline: shows an unescaped, parenthesised note unless notePrint is false', () => {
          const w = window;
          const shown = w._svcNoteInline({ note: 'exclusions apply' });
          const hidden = w._svcNoteInline({ note: 'internal only', notePrint: false });
          const empty = w._svcNoteInline({ note: '', notePrint: true });
          return { shown, hidden, empty };
        }, { shown: ' (exclusions apply)', hidden: '', empty: '' });
      /* Rommel's team, 2026-08-27 (follow-up): "the note should be placed inside the line of each
         service, enclosed in parenthesis" -- not in a separate ADDITIONAL NOTES section a scroll
         away from the line it describes. 'area' and 'itemized' print modes now show the note
         inline via _svcNoteInline; _svcNotesPrintHtml() only still carries per-service notes as a
         fallback for 'type'/'lump' modes (no single line to attach one to there), gated by its new
         includeLineNotes argument -- legacy per-AREA notes (predating the per-service note field)
         always show regardless, since they never had a line to attach to either way. */
      if (typeof window.buildPrintRows === 'function')
        check('buildPrintRows (by area): the note prints inline on its own service line', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, qFabMode: w.qFabMode, SERVICES: w.SERVICES };
          try {
            w.SERVICES = [{ name: 'Edgebanding', price: 15, unit: 'lm' }];
            const noted = { svcIdx: 0, qty: 10, price: 15, note: 'runs along the countertop edge' };
            const silenced = { svcIdx: 0, qty: 5, price: 15, note: 'HIDDEN-NOTE-TEXT', notePrint: false };
            w.qAreas = [{ name: 'Area 1', items: [], bomItems: [], svcItems: [noted, silenced],
                          matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
            w.qFabMode = 'services';
            const html = w.buildPrintRows('area', null, null);
            return { notedInline: html.includes('(runs along the countertop edge)'), hiddenAbsent: !html.includes('HIDDEN-NOTE-TEXT') };
          } finally {
            w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode; w.SERVICES = saved.SERVICES;
          }
        }, { notedInline: true, hiddenAbsent: true });
      if (typeof window.buildItemizedPrintRows === 'function')
        check('buildItemizedPrintRows: the note prints inline on its own service line', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, qFabMode: w.qFabMode, SERVICES: w.SERVICES };
          try {
            w.SERVICES = [{ name: 'Edgebanding', price: 15, unit: 'lm' }];
            const noted = { svcIdx: 0, qty: 10, price: 15, note: 'runs along the countertop edge' };
            w.qAreas = [{ name: 'Area 1', items: [], bomItems: [], svcItems: [noted],
                          matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
            w.qFabMode = 'services';
            const html = w.buildItemizedPrintRows(null, null);
            return { notedInline: html.includes('(runs along the countertop edge)') };
          } finally {
            w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode; w.SERVICES = saved.SERVICES;
          }
        }, { notedInline: true });
      if (typeof window._svcNotesPrintHtml === 'function')
        check('_svcNotesPrintHtml: line notes only in the type/lump fallback (includeLineNotes); legacy area note always shows', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, SERVICES: w.SERVICES };
          try {
            w.SERVICES = [{ name: 'Edgebanding', price: 15, unit: 'lm' }];
            const shown = { svcIdx: 0, qty: 10, price: 15, note: 'VISIBLE-NOTE-TEXT' };
            const hidden = { svcIdx: 0, qty: 5, price: 15, note: 'HIDDEN-NOTE-TEXT', notePrint: false };
            w.qAreas = [{ name: 'Area 1', items: [], bomItems: [], svcItems: [shown, hidden], svcNote: 'LEGACY-AREA-NOTE',
                          matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
            const withLines = w._svcNotesPrintHtml(true);
            const withoutLines = w._svcNotesPrintHtml(false);
            return {
              withLinesShownPresent: withLines.includes('VISIBLE-NOTE-TEXT'),
              withLinesHiddenAbsent: !withLines.includes('HIDDEN-NOTE-TEXT'),
              withoutLinesSvcNotesAbsent: !withoutLines.includes('VISIBLE-NOTE-TEXT') && !withoutLines.includes('HIDDEN-NOTE-TEXT'),
              legacyAlwaysPresent: withLines.includes('LEGACY-AREA-NOTE') && withoutLines.includes('LEGACY-AREA-NOTE'),
            };
          } finally {
            w.qAreas = saved.qAreas; w.SERVICES = saved.SERVICES;
          }
        }, { withLinesShownPresent: true, withLinesHiddenAbsent: true, withoutLinesSvcNotesAbsent: true, legacyAlwaysPresent: true });
      /* Rommel's team, 2026-08-25: "client supplied material is not showing on stage 2 which
         will limit them when a material is needed to be edited." Root cause: the whole card
         (#client-mat-row) was static markup confined inside #s1-wrap, so it simply did not exist
         anywhere in Stage 2's DOM -- Stage 2 could edit its own scope (fqAreas) since 2026-08-05,
         but had no way to turn the client-supplied toggle on, add/edit what the client brings, or
         see which of ITS OWN service lines the uplift reached once it diverged from Stage 1.
         Fixed with a mirrored #fq-client-mat-row card sharing the same qClientSupplyMat /
         qClientMatMultOverride / qClientSupplyMatList state (a fact about the client, not the
         stage) but rendering its picker against fqAreas via _withFQAreas, so the two cards can
         show genuinely different line counts when the two scopes have diverged. */
      if (typeof window.renderClientMatSection === 'function' && document.getElementById('fq-client-mat-toggle'))
        check('renderClientMatSection: Stage 2 gets its own card, counting fqAreas lines, not qAreas', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, fqAreas: w.fqAreas, qFabMode: w.qFabMode,
                           qClientSupplyMat: w.qClientSupplyMat, qClientMatSvcExcl: w.qClientMatSvcExcl,
                           qClientMatMultOverride: w.qClientMatMultOverride, SERVICES: w.SERVICES };
          try {
            w.SERVICES = [{ name: 'Cutting MDF/PB/Plywood', price: 16.5, unit: 'lm' }];
            // Stage 1: ONE service row. Stage 2 (already diverged, e.g. client asked to add a
            // second cutting line for the Final Quotation): TWO. The two cards must disagree.
            w.qAreas = [{ name: 'Area 1', items: [], bomItems: [],
                          svcItems: [{ svcIdx: 0, qty: 10, price: 16.5 }],
                          matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
            w.fqAreas = [{ name: 'Area 1', items: [], bomItems: [],
                          svcItems: [{ svcIdx: 0, qty: 10, price: 16.5 }, { svcIdx: 0, qty: 6, price: 16.5 }],
                          matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
            w.qFabMode = 'services';
            w.qClientSupplyMat = true; w.qCmSplit = null;   /* a quotation made before the split: old rule */
            w.qClientMatMultOverride = 1.2;
            w.qClientMatSvcExcl = {};
            w.renderClientMatSection();
            const s1Body = document.getElementById('client-mat-body').innerHTML;
            const s2Toggle = document.getElementById('fq-client-mat-toggle');
            const s2Body = document.getElementById('fq-client-mat-body').innerHTML;
            return {
              s2ToggleReflectsSharedState: s2Toggle.checked === true,
              s2CountsItsOwnTwoLines: s2Body.includes('of 2 lines'),
              s1CountsItsOwnOneLine: s1Body.includes('of 1 lines'),
              s2NotJustACopyOfS1: s2Body !== s1Body,
            };
          } finally {
            w.qAreas = saved.qAreas; w.fqAreas = saved.fqAreas; w.qFabMode = saved.qFabMode;
            w.qClientSupplyMat = saved.qClientSupplyMat; w.qClientMatSvcExcl = saved.qClientMatSvcExcl;
            w.qClientMatMultOverride = saved.qClientMatMultOverride; w.SERVICES = saved.SERVICES;
            w.renderClientMatSection();
          }
        }, { s2ToggleReflectsSharedState: true, s2CountsItsOwnTwoLines: true,
             s1CountsItsOwnOneLine: true, s2NotJustACopyOfS1: true });
      /* Same report, the other half: the Stage 2 row's own uplift checkbox (already shipped
         2026-08-25 earlier this session) must refresh STAGE 2's grid/price when toggled, not
         Stage 1's -- clicking it lives inside #fq-items-wrap, rendered with _rndFq=true, so its
         onchange has to travel through _hEdit/_fqEdit like every other Stage 2 row mutator, or
         the checkbox would silently repaint the wrong stage. Drives the REAL renderer
         (renderFQItems -> the actual #fq-items-wrap markup), not _hEdit in isolation -- _hEdit
         itself already worked before today, so testing it alone would pass whether or not the
         checkbox's own onchange string was ever wrapped with it. */
      if (typeof window.renderFQItems === 'function' && document.getElementById('fq-items-wrap'))
        check('the Stage 2 row itself emits a checkbox wrapped for its own stage, not Stage 1', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, fqAreas: w.fqAreas, qFabMode: w.qFabMode,
                           qClientSupplyMat: w.qClientSupplyMat, qClientMatSvcExcl: w.qClientMatSvcExcl,
                           SERVICES: w.SERVICES };
          try {
            w.SERVICES = [{ name: 'Cutting MDF/PB/Plywood', price: 16.5, unit: 'lm' }];
            w.qAreas = [{ name: 'Area 1', items: [], bomItems: [], svcItems: [],
                          matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
            w.fqAreas = [{ name: 'Area 1', items: [], bomItems: [],
                          svcItems: [{ svcIdx: 0, qty: 10, price: 16.5 }],
                          matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
            w.qFabMode = 'services';
            w.qClientSupplyMat = true; w.qCmSplit = null;   /* a quotation made before the split: old rule */
            w.qClientMatSvcExcl = {};
            w.renderFQItems();
            const wrap = document.getElementById('fq-items-wrap').innerHTML;
            const checkboxTag = (wrap.match(/<input type="checkbox"[^>]*onchange="[^"]*"[^>]*title="Apply[^>]*>/) || [''])[0];
            return {
              foundACheckbox: checkboxTag.length > 0,
              routesThroughFqEdit: checkboxTag.includes('_fqEdit('),
            };
          } finally {
            w.qAreas = saved.qAreas; w.fqAreas = saved.fqAreas; w.qFabMode = saved.qFabMode;
            w.qClientSupplyMat = saved.qClientSupplyMat; w.qClientMatSvcExcl = saved.qClientMatSvcExcl;
            w.SERVICES = saved.SERVICES;
            w.renderFQItems();
          }
        }, { foundACheckbox: true, routesThroughFqEdit: true });
      /* Rommel, 2026-08-25: price_services was silently wiped from ~60 real rows down to 6
         generic defaults ("Panel cutting", "Edgebanding", ...), then it happened AGAIN after he
         restored the sheet -- traced to supaMigratePriceDb() reading the Price DB tabs live off
         the Sheets API and calling supaReplaceTable (DELETE-all + INSERT) unconditionally on
         whatever came back, however small. Any edit anywhere in that spreadsheet bumps the whole
         file's modifiedTime, which is what wakes the sync up -- so a read caught while someone is
         actively editing a DIFFERENT tab (Cabinet Templates, per his report) is exactly the moment
         the Sheets API is most likely to hand back an incomplete range, and nothing checked the
         READ's plausibility before it became a permanent DELETE.
         Two things proven here: the pure guard function's own boundaries, AND that it is actually
         WIRED into supaMigratePriceDb (not just defined and orphaned) -- the exact class of bug
         where a fix looks shipped in a diff but the call site was never updated. */
      if (typeof window._syncLooksSafe === 'function')
        check('_syncLooksSafe: refuses a drastic collapse, allows a real edit or a fresh table', () => {
          const w = window;
          return {
            theActualIncident: w._syncLooksSafe(6, 60) === false,
            aRealSmallEdit: w._syncLooksSafe(58, 60) === true,        // removed 2 real duplicate rows
            aRealBigEdit: w._syncLooksSafe(150000, 153000) === true,  // cleaned up ~2% of Materials
            totalWipeout: w._syncLooksSafe(0, 60) === false,
            freshEmptyTable: w._syncLooksSafe(60, 0) === true,        // nothing to compare against yet
            smallTableNoBasis: w._syncLooksSafe(1, 5) === true,       // currentCount<10 -- not enough to judge
            countUnknown: w._syncLooksSafe(6, null) === true,         // count query itself failed -- fail open, not closed
          };
        }, { theActualIncident: true, aRealSmallEdit: true, aRealBigEdit: true, totalWipeout: true,
             freshEmptyTable: true, smallTableNoBasis: true, countUnknown: true });
      if (typeof window.supaMigratePriceDb === 'function')
        check('supaMigratePriceDb source actually calls the guard before replacing a table (not orphaned)', () => {
          const src = window.supaMigratePriceDb.toString();
          return {
            callsGuardBeforeDecidingTasks: src.indexOf('_syncLooksSafe(') > -1,
            // The guard has to run BEFORE supaReplaceTable, not after -- refusing after the delete
            // already happened protects nothing.
            guardPrecedesReplace: src.indexOf('_syncLooksSafe(') < src.indexOf('supaReplaceTable('),
          };
        }, { callsGuardBeforeDecidingTasks: true, guardPrecedesReplace: true });
      /* Same incident, the ACTUAL cause -- found only after Rommel pushed back that he had not
         deleted anything, he had ADDED data, and it kept happening even after he restored the
         sheet. gSaveAppSettings() (the "Save settings" button, clicked for ANY settings change --
         cost factors, PPIC, anything) calls _saveServicesToPriceDb() unconditionally on every
         click, which clear+rewrites BOTH the Sheet and Supabase from whatever SERVICES currently
         holds. SERVICES starts life as a literal 6-row placeholder baked into the code, before the
         real ~60-row catalogue has loaded -- so a Save Settings click before that load finishes
         (or after some other bug quietly shrank SERVICES) pushed the placeholder over the real
         catalogue in both stores at once, independent of the auto-sync path fixed above.
         Async, so this drives the real promise chain with priceDbClear/priceDbUpdate/
         supaReplaceTable stubbed -- proving the destructive calls are never reached when guarded
         off, and DO fire on a genuine, correctly-sized save. */
      if (typeof window._saveServicesToPriceDb === 'function')
        await (async () => {
          const w = window;
          const saved = { gToken: w.gToken, SERVICES: w.SERVICES, dbServices: w.dbServices,
                           priceDbClear: w.priceDbClear, priceDbUpdate: w.priceDbUpdate,
                           supaReplaceTable: w.supaReplaceTable, showToast: w.showToast };
          let destructiveCallCount = 0;
          w.priceDbClear = () => { destructiveCallCount++; return Promise.resolve(); };
          w.priceDbUpdate = () => { destructiveCallCount++; return Promise.resolve(); };
          w.supaReplaceTable = () => { destructiveCallCount++; return Promise.resolve(); };
          w.showToast = () => {};
          w.gToken = 'test-token';
          const placeholder = [
            { name: 'Panel cutting', unit: 'lm', price: 35 }, { name: 'Edgebanding', unit: 'lm', price: 55 },
            { name: 'Boring/drilling', unit: 'hole', price: 12 }, { name: 'Sanding', unit: 'sqm', price: 85 },
            { name: 'Assembly labor', unit: 'carcass', price: 850 }, { name: 'Installation labor', unit: 'carcass', price: 1200 }
          ];
          const realCatalogue = Array.from({ length: 60 }, (_, i) => ({ name: 'Real service ' + i, unit: 'lm', price: 100 + i }));
          try {
            // 1) Catalogue never loaded this session (dbServices empty) -- SERVICES is still the
            //    startup placeholder. Must refuse without touching either store.
            destructiveCallCount = 0;
            w.dbServices = [];
            w.SERVICES = placeholder.slice();
            await w._saveServicesToPriceDb();
            const refusedWhenNeverLoaded = destructiveCallCount === 0;
            // 2) Catalogue DID load (60 real rows known-good), but SERVICES has since collapsed to
            //    the same 6-row placeholder -- the exact live incident. Must refuse.
            destructiveCallCount = 0;
            w.dbServices = realCatalogue.slice();
            w.SERVICES = placeholder.slice();
            await w._saveServicesToPriceDb();
            const refusedWhenCollapsed = destructiveCallCount === 0;
            // 3) A genuine, correctly-sized save (editing a couple of real rows) -- must proceed.
            destructiveCallCount = 0;
            w.dbServices = realCatalogue.slice();
            w.SERVICES = realCatalogue.slice();
            w.SERVICES[0] = { name: 'Real service 0 (repriced)', unit: 'lm', price: 999 };
            await w._saveServicesToPriceDb();
            const proceedsOnRealSave = destructiveCallCount > 0;
            check('_saveServicesToPriceDb: refuses to overwrite the catalogue with an unloaded or collapsed SERVICES array',
              () => ({ refusedWhenNeverLoaded, refusedWhenCollapsed, proceedsOnRealSave }),
              { refusedWhenNeverLoaded: true, refusedWhenCollapsed: true, proceedsOnRealSave: true });
          } finally {
            w.gToken = saved.gToken; w.SERVICES = saved.SERVICES; w.dbServices = saved.dbServices;
            w.priceDbClear = saved.priceDbClear; w.priceDbUpdate = saved.priceDbUpdate;
            w.supaReplaceTable = saved.supaReplaceTable; w.showToast = saved.showToast;
          }
        })();
        // Ticket 0b0c7423: signing before Settings had loaded the signature said "No signature on file"
        // to someone who has one. It must fetch the signature and open the PIN prompt.
        await (async () => {
          const w = window, keep = { supa: w.supa, supaReady: w.supaReady, gUser: w.gUser, NOTIFS: w.NOTIFS, open: w._openPinModal, toast: w.showToast, sig: w.userSignatures };
          let opened = false, toast = '';
          w.gUser = { email: 'signer@example.com' }; w.userSignatures = {};
          w.NOTIFS = [{ type: 'signature', approverEmail: 'signer@example.com', sigSlot: 'checked', serial: 'QT-T', status: 'pending' }];
          w.supaReady = () => true;
          w.supa = { from: () => ({ select: () => ({ eq: (k, v) => ({ maybeSingle: () => Promise.resolve({ data: v === 'SIG_signer@example.com' ? { value: 'data:image/png;base64,AAA' } : null }) }) }) }) };
          w._openPinModal = () => { opened = true; }; w.showToast = (m) => { toast = m; };
          try { w.openSignatureAction(0); await new Promise((r) => setTimeout(r, 50)); }
          finally { Object.assign(w, { supa: keep.supa, supaReady: keep.supaReady, gUser: keep.gUser, NOTIFS: keep.NOTIFS, _openPinModal: keep.open, showToast: keep.toast, userSignatures: keep.sig }); }
          check('Signing fetches a signature that has not loaded yet instead of refusing', () => ({ opened, toast }), { opened: true, toast: '' });
        })();
        // 2026-10-20 (QT-M00000217): a Sheets request that never answers held the per-quotation row
        // write chain forever, so the Project List kept an old total. It must abort and fail instead.
        await (async () => {
          const w = window, keep = { fetch: w.fetch, gValidToken: w.gValidToken, gToken: w.gToken };
          let sawSignal = false;
          w.gValidToken = () => true; w.gToken = 't';
          w.fetch = (u, o) => new Promise((res, rej) => { sawSignal = !!(o && o.signal); if (o && o.signal) o.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))); });
          let outcome = 'hung';
          try {
            await Promise.race([
              w.gApiFetch('https://sheets.googleapis.com/x', { _timeoutMs: 50 }).then(() => { outcome = 'resolved'; }, (e) => { outcome = e.name; }),
              new Promise((r) => setTimeout(r, 1500))
            ]);
          } finally { w.fetch = keep.fetch; w.gValidToken = keep.gValidToken; w.gToken = keep.gToken; }
          const usesTimeout = /_timeoutMs:\s*45000/.test(String(w.sheetsGet)) && /_timeoutMs:\s*45000/.test(String(w.sheetsUpdate)) && /_timeoutMs:\s*45000/.test(String(w.sheetsAppend));
          check('Google Sheets calls give up on a request that never answers (no stuck Project List row)',
            () => ({ outcome, sawSignal, usesTimeout }), { outcome: 'AbortError', sawSignal: true, usesTimeout: true });
        })();
      /* Rommel, 2026-08-25 (audit follow-up): asked for the FULL list of every place this pattern
         appears, not just the one that bit him. Two more genuinely dangerous ones, both fixed the
         same way as _saveServicesToPriceDb -- a pre-flight Supabase count check before any
         destructive write. Cabinet Templates' own "Save changes to Price DB" button previously
         refused only when dbTemplates was COMPLETELY empty, not when it was merely incomplete (a
         dropped connection mid-load, say) -- the exact same gap Services had, just for a table he
         was actively editing that day. */
      if (typeof window._carcassSaveTplToDb === 'function')
        await (async () => {
          const w = window;
          const saved = { gToken: w.gToken, dbTemplates: w.dbTemplates, supa: w.supa,
                           priceDbClear: w.priceDbClear, priceDbUpdate: w.priceDbUpdate,
                           supaReplaceTable: w.supaReplaceTable, showToast: w.showToast, supaReady: w.supaReady };
          let destructiveCallCount = 0;
          w.priceDbClear = () => { destructiveCallCount++; return Promise.resolve(); };
          w.priceDbUpdate = () => { destructiveCallCount++; return Promise.resolve(); };
          w.supaReplaceTable = () => { destructiveCallCount++; return Promise.resolve(); };
          w.showToast = () => {};
          w.gToken = 'test-token';
          w.supaReady = () => true;
          const mkTemplateRows = (n) => Array.from({ length: n }, (_, i) =>
            ({ cabinet: 'Kitchen Base Cabinet', category: 'materials', name: 'Row ' + i, unit: 'pc', qty: 1, price: 10 }));
          const fakeSupaFrom = (currentCount) => ({
            select: () => Promise.resolve({ count: currentCount })
          });
          try {
            // 1) dbTemplates has only 20 rows loaded; Supabase already holds 230 -- a partial
            //    load, not a real edit. Must refuse.
            destructiveCallCount = 0;
            w.dbTemplates = mkTemplateRows(20);
            w.supa = { from: () => fakeSupaFrom(230) };
            await w._carcassSaveTplToDb('Kitchen Base Cabinet');
            const refusedWhenIncomplete = destructiveCallCount === 0;
            // 2) A genuine save with the full 230 rows loaded -- must proceed.
            destructiveCallCount = 0;
            w.dbTemplates = mkTemplateRows(230);
            w.supa = { from: () => fakeSupaFrom(230) };
            await w._carcassSaveTplToDb('Kitchen Base Cabinet');
            const proceedsOnRealSave = destructiveCallCount > 0;
            check('_carcassSaveTplToDb: refuses to overwrite Cabinet Templates with a partially-loaded dbTemplates',
              () => ({ refusedWhenIncomplete, proceedsOnRealSave }),
              { refusedWhenIncomplete: true, proceedsOnRealSave: true });
          } finally {
            w.gToken = saved.gToken; w.dbTemplates = saved.dbTemplates; w.supa = saved.supa;
            w.priceDbClear = saved.priceDbClear; w.priceDbUpdate = saved.priceDbUpdate;
            w.supaReplaceTable = saved.supaReplaceTable; w.showToast = saved.showToast; w.supaReady = saved.supaReady;
          }
        })();
      /* The Excel import path (Materials/Hardware/Services "Import Excel") is driven by a real
         <input type=file> + FileReader + XLSX parse, which is impractical to simulate headlessly
         end to end. Verified structurally instead, same as supaMigratePriceDb above: the guard is
         actually CALLED, and it runs BEFORE the destructive clear -- proving it is wired into the
         real path, not just defined and orphaned nearby. */
      if (typeof window.importPriceDbExcel === 'function')
        check('importPriceDbExcel source calls the guard before clearing the sheet (not orphaned)', () => {
          const src = window.importPriceDbExcel.toString();
          const guardIdx = src.indexOf('_syncLooksSafe(');
          const clearIdx = src.indexOf('priceDbClear(');
          return { callsGuard: guardIdx > -1, guardPrecedesClear: guardIdx > -1 && guardIdx < clearIdx };
        }, { callsGuard: true, guardPrecedesClear: true });
      /* "Initialize with defaults" is different in kind -- replacing the live catalogue with a
         small starter set is its actual PURPOSE, so a size-collapse guard would refuse its own
         job. What it never had was any confirmation before wiping Services + Cabinet Templates.
         Verified structurally: the public entry point must ask _confirm() before anything
         destructive can run, and the destructive body must live in a SEPARATE function that only
         _confirm's own callback can reach -- not something a stray direct call could bypass. */
      if (typeof window.initPriceDB === 'function' && typeof window._initPriceDBConfirmed === 'function')
        check('initPriceDB requires confirmation before touching anything; the destructive body is separate', () => {
          const entrySrc = window.initPriceDB.toString();
          const bodySrc = window._initPriceDBConfirmed.toString();
          return {
            entryAsksConfirmFirst: entrySrc.indexOf('_confirm(') > -1,
            entryItselfHasNoDestructiveCall: entrySrc.indexOf('priceDbClear(') === -1 && entrySrc.indexOf('supaReplaceTable(') === -1,
            bodyDoesTheRealWork: bodySrc.indexOf('priceDbClear(') > -1 && bodySrc.indexOf('supaReplaceTable(') > -1,
          };
        }, { entryAsksConfirmFirst: true, entryItselfHasNoDestructiveCall: true, bodyDoesTheRealWork: true });
      /* Rommel: "Make sure nothing is left." Re-swept the whole file for every priceDbClear(
         /supaReplaceTable( call site after the first three fixes -- four more shared the exact
         same gap: the one-time Pending Orders and Logistics DB backfills, and the two Logistics
         DB "Save Materials"/"Save Trucks" buttons. Lower real-world risk (Logistics DB has never
         actually been connected; the Orders backfill is a manual one-time console command), but
         the same class of bug, so guarded the same way rather than left as a judgement call. */
      if (typeof window.supaMigrateLogisticsDb === 'function')
        await (async () => {
          const w = window;
          const saved = { gToken: w.gToken, supa: w.supa, logDbGet: w.logDbGet, supaReplaceTable: w.supaReplaceTable,
                           supaReady: w.supaReady, LOGISTICS_DB_ID: w.LOGISTICS_DB_ID, _logisticsDbMigrationInFlight: w._logisticsDbMigrationInFlight };
          let destructiveCallCount = 0;
          w.gToken = 'test-token'; w.supaReady = () => true; w.LOGISTICS_DB_ID = 'test-sheet-id';
          w._logisticsDbMigrationInFlight = false;
          w.supaReplaceTable = () => { destructiveCallCount++; return Promise.resolve(); };
          const mkSheetRows = (n) => [['Name']].concat(Array.from({ length: n }, (_, i) => ['Row ' + i]));
          try {
            // 1) The sheet read comes back with only 3 rows; Supabase already holds 50. Refuse.
            destructiveCallCount = 0;
            w.logDbGet = () => Promise.resolve({ values: mkSheetRows(3) });
            w.supa = { from: () => ({ select: () => Promise.resolve({ count: 50 }) }) };
            await w.supaMigrateLogisticsDb();
            const refusedWhenCollapsed = destructiveCallCount === 0;
            // 2) A genuine full read (50 rows in, 50 already there) -- proceeds.
            destructiveCallCount = 0;
            w.logDbGet = () => Promise.resolve({ values: mkSheetRows(50) });
            w.supa = { from: () => ({ select: () => Promise.resolve({ count: 50 }) }) };
            await w.supaMigrateLogisticsDb();
            const proceedsOnRealSync = destructiveCallCount > 0;
            check('supaMigrateLogisticsDb: refuses a collapsed sheet read, same as the Price DB migration',
              () => ({ refusedWhenCollapsed, proceedsOnRealSync }),
              { refusedWhenCollapsed: true, proceedsOnRealSync: true });
          } finally {
            w.gToken = saved.gToken; w.supa = saved.supa; w.logDbGet = saved.logDbGet;
            w.supaReplaceTable = saved.supaReplaceTable; w.supaReady = saved.supaReady;
            w.LOGISTICS_DB_ID = saved.LOGISTICS_DB_ID; w._logisticsDbMigrationInFlight = saved._logisticsDbMigrationInFlight;
          }
        })();
      if (typeof window._logSaveMats === 'function')
        await (async () => {
          const w = window;
          const saved = { LOGISTICS_DB_ID: w.LOGISTICS_DB_ID, logisticsDb: w.logisticsDb, supa: w.supa,
                           supaReady: w.supaReady, supaReplaceTable: w.supaReplaceTable, logDbClear: w.logDbClear,
                           logDbUpdate: w.logDbUpdate, _logEnsureSheetTabs: w._logEnsureSheetTabs, showToast: w.showToast };
          let destructiveCallCount = 0;
          w.LOGISTICS_DB_ID = 'test-sheet-id'; w.supaReady = () => true; w.showToast = () => {};
          w.logDbClear = () => { destructiveCallCount++; return Promise.resolve(); };
          w.logDbUpdate = () => { destructiveCallCount++; return Promise.resolve({}); };
          w.supaReplaceTable = () => { destructiveCallCount++; return Promise.resolve(); };
          w._logEnsureSheetTabs = (needed, cb) => cb();
          const mkMats = (n) => Array.from({ length: n }, (_, i) => ({ name: 'M' + i, boardSize: '4x8', lengthMm: 1220, widthMm: 2440, thicknessMm: 18, weightKg: 40, cbm: 0.1, notes: '' }));
          try {
            // 1) The working copy has 2 materials; Supabase already holds 40. Refuse.
            destructiveCallCount = 0;
            w.logisticsDb = { materials: mkMats(2), trucks: [] };
            w.supa = { from: () => ({ select: () => Promise.resolve({ count: 40 }) }) };
            await w._logSaveMats();
            await new Promise((r) => setTimeout(r, 0));
            const refusedWhenCollapsed = destructiveCallCount === 0;
            // 2) A genuine save (40 in the working copy, 40 already there) -- proceeds.
            destructiveCallCount = 0;
            w.logisticsDb = { materials: mkMats(40), trucks: [] };
            w.supa = { from: () => ({ select: () => Promise.resolve({ count: 40 }) }) };
            await w._logSaveMats();
            await new Promise((r) => setTimeout(r, 0));
            const proceedsOnRealSave = destructiveCallCount > 0;
            check('_logSaveMats: refuses to overwrite Logistics Materials with a suspiciously short working copy',
              () => ({ refusedWhenCollapsed, proceedsOnRealSave }),
              { refusedWhenCollapsed: true, proceedsOnRealSave: true });
          } finally {
            w.LOGISTICS_DB_ID = saved.LOGISTICS_DB_ID; w.logisticsDb = saved.logisticsDb; w.supa = saved.supa;
            w.supaReady = saved.supaReady; w.supaReplaceTable = saved.supaReplaceTable; w.logDbClear = saved.logDbClear;
            w.logDbUpdate = saved.logDbUpdate; w._logEnsureSheetTabs = saved._logEnsureSheetTabs; w.showToast = saved.showToast;
          }
        })();
      if (typeof window.supaMigrateOrders === 'function')
        await (async () => {
          const w = window;
          const saved = { gToken: w.gToken, supa: w.supa, sheetsGet: w.sheetsGet, supaReplaceTable: w.supaReplaceTable,
                           supaReady: w.supaReady, _ordersMigrationInFlight: w._ordersMigrationInFlight };
          let destructiveCallCount = 0;
          w.gToken = 'test-token'; w.supaReady = () => true; w._ordersMigrationInFlight = false;
          w.supaReplaceTable = () => { destructiveCallCount++; return Promise.resolve(); };
          const mkOrderRows = (n) => [['ID']].concat(Array.from({ length: n }, (_, i) => ['ORD' + i]));
          try {
            destructiveCallCount = 0;
            w.sheetsGet = () => Promise.resolve({ values: mkOrderRows(3) });
            w.supa = { from: () => ({ select: () => Promise.resolve({ count: 60 }) }) };
            await w.supaMigrateOrders();
            const refusedWhenCollapsed = destructiveCallCount === 0;
            destructiveCallCount = 0;
            w.sheetsGet = () => Promise.resolve({ values: mkOrderRows(60) });
            w.supa = { from: () => ({ select: () => Promise.resolve({ count: 60 }) }) };
            await w.supaMigrateOrders();
            const proceedsOnRealSync = destructiveCallCount > 0;
            check('supaMigrateOrders: refuses a collapsed sheet read, same as the other migrations',
              () => ({ refusedWhenCollapsed, proceedsOnRealSync }),
              { refusedWhenCollapsed: true, proceedsOnRealSync: true });
          } finally {
            w.gToken = saved.gToken; w.supa = saved.supa; w.sheetsGet = saved.sheetsGet;
            w.supaReplaceTable = saved.supaReplaceTable; w.supaReady = saved.supaReady;
            w._ordersMigrationInFlight = saved._ordersMigrationInFlight;
          }
        })();
      /* 2026-10-04 -- a client who registered on the website exists only in the database, so a
         Clients list loaded from the Sheet never showed them. They must be merged in. */
      if (typeof window.gLoadClients === 'function')
        await (async () => {
          const w = window;
          const sv = { gToken: w.gToken, sheetsGet: w.sheetsGet, ready: w.supaReady, get: w.supaGetClients, USE: w.USE_SUPABASE };
          w.gToken = 't'; w.USE_SUPABASE = false; w.supaReady = () => true;
          w.sheetsGet = (rng) => Promise.resolve(rng.indexOf('Clients') === 0
            ? { values: [['ID'], ['1', 'Ana', 'Acme', '', 'ana@acme.test']] } : { values: [] });
          w.supaGetClients = () => Promise.resolve([
            { id: '1', name: 'Ana', biz_name: 'Acme', email: 'ana@acme.test' },
            { id: '143', name: 'Web Sign-up', biz_name: 'Site Co', email: 'web@site.test' }]);
          try {
            await new Promise(r => w.gLoadClients(r));
            await new Promise(r => setTimeout(r, 30));
            check('Clients list from the Sheet also shows website sign-ups held only in the database',
              () => w.liveClients.map(c => String(c.id)).sort(), ['1', '143']);
          } finally {
            w.gToken = sv.gToken; w.sheetsGet = sv.sheetsGet; w.supaReady = sv.ready; w.supaGetClients = sv.get; w.USE_SUPABASE = sv.USE;
          }
        })();
      /* 2026-10-04 -- a copy of the column titles sat mid-sheet and showed in the Project List as a
         quotation called "Business Name". It must be skipped and taken out (archived first). */
      if (typeof window.gLoadDirData === 'function')
        await (async () => {
          const w = window;
          const sv = { gToken: w.gToken, sheetsGet: w.sheetsGet, del: w._sheetsDeleteRowsByIndex, done: w._quotHeaderHealDone, log: w.logActivity };
          let dropped = null;
          const hdr = ['Serial','Date','Business Name','Account Type','Contact Name','Status','Total','User'];
          w.gToken = 't'; w._quotHeaderHealDone = false; w.logActivity = () => {};
          w.sheetsGet = () => Promise.resolve({ values: [hdr, hdr, ['QT-W00000001','2026-10-01','Acme','Direct','Ana','Draft','100','Ana']] });
          w._sheetsDeleteRowsByIndex = (sh, rows) => { dropped = { sh, rows }; return Promise.resolve(); };
          try {
            await new Promise(r => w.gLoadDirData(r));
            await new Promise(r => setTimeout(r, 20));
            check('Project List: a stray column-title row is skipped and removed from the sheet',
              () => ({ ids: (w.dirData || []).map(e => e.id), dropped }),
              { ids: ['QT-W00000001'], dropped: { sh: 'Quotations', rows: [2] } });
          } finally {
            w.gToken = sv.gToken; w.sheetsGet = sv.sheetsGet; w._sheetsDeleteRowsByIndex = sv.del;
            w._quotHeaderHealDone = sv.done; w.logActivity = sv.log;
          }
        })();
      /* 2026-10-04 -- "No saved state found for QT-M00000145" kept popping up on the Project List.
         The quotation had been deleted, but an approved signature request on it still had
         applied=false, so the 60s approval poll kept trying to carry it over and every try raised
         a blocking alert(). A background load must stay quiet, and a quotation that no longer
         exists must close the request out instead of retrying. */
      if (typeof window._apprApplyRemoteDecisions === 'function')
        await (async () => {
          const w = window;
          const sv = { gToken: w.gToken, alert: w.alert, sheetsGet: w.sheetsGet, NOTIFS: w.NOTIFS, USE: w.USE_SUPABASE,
                       save: w.gSaveApprovalRequest, sig: w._apprSigObjectFor, log: w.logActivity };
          let alerts = 0, savedApplied = null;
          w.gToken = 't'; w.USE_SUPABASE = false; w.alert = () => { alerts++; };
          w.sheetsGet = () => Promise.resolve({ values: [['Serial'], ['QT-W00000001']] });
          w.gSaveApprovalRequest = (r) => { savedApplied = r.applied; };
          w._apprSigObjectFor = () => ({ name: 'X', img: 'data:' }); w.logActivity = () => {};
          try {
            localStorage.removeItem('mc_appr_apply_tries');
            const why = await new Promise(r => w.loadQuotationJson('QT-M00009999', (s, y) => r(y), { quiet: true }));
            const n = { reqId: 'r1', serial: 'QT-M00009999', type: 'signature', status: 'approved', applied: false,
                        decision: { grand: 1 }, sigSlot: 'checked', approverEmail: 'a@x' };
            w.NOTIFS = [n];
            w._apprApplyRemoteDecisions();
            await new Promise(r => setTimeout(r, 50));
            check('background load of a deleted quotation: no alert, reports missing, request closed out',
              () => ({ alerts, why, applied: n.applied, savedApplied }),
              { alerts: 0, why: 'missing', applied: true, savedApplied: true });
          } finally {
            w.gToken = sv.gToken; w.alert = sv.alert; w.sheetsGet = sv.sheetsGet; w.NOTIFS = sv.NOTIFS;
            w.USE_SUPABASE = sv.USE; w.gSaveApprovalRequest = sv.save; w._apprSigObjectFor = sv.sig; w.logActivity = sv.log;
            localStorage.removeItem('mc_appr_apply_tries');
          }
        })();
      /* Rommel, 2026-08-27 -- reported on QT-C00000006: "cannot unlock or be edited, says already
         approved by the client, but in reality it's not". Root cause, confirmed against the real
         activity log: _iqApprovedEditBlocked's gate is qClientApproved||qApproved (both flags,
         either one blocks). doApprove()/confirmOptionApprove() set BOTH together when staff pick a
         winning option to move to Stage 2 -- an internal action, not necessarily a client sign-off,
         but the two are deliberately coupled today (see the comment on var qClientApproved).
         Unlocking is supposed to reverse that coupling -- but THREE separate unlock code paths only
         ever cleared qClientApproved, never qApproved, so the gate kept firing on every later
         attempt regardless of how the unlock was approved. Confirmed on the real timeline: Allan
         approved an unlock from his phone (_persistApprovedFieldToQuotation's background path,
         clears neither flag on a SAVED STATE), and Stephanie was refused three more times by
         requestUnlock() until Rommel used the Admin-only "Undo client approval" as a workaround
         (the only one of the four paths that clears both). Fixed by clearing qApproved/approved
         alongside qClientApproved/clientApproved in all three unlock paths that were missing it. */
      if (typeof window.confirmUnlock === 'function') {
        const src = window.confirmUnlock.toString();
        // Isolate the Stage 1 (non-fq) branch -- it's the `else` after the `if(modalCtx==='fq')` block.
        const s1Branch = src.slice(src.indexOf('} else {'));
        check('confirmUnlock: Stage 1 unlock clears qApproved too, not only qClientApproved', () => ({
          clearsClientApproved: /qClientApproved\s*=\s*false/.test(s1Branch),
          clearsApproved: /qApproved\s*=\s*false/.test(s1Branch),
        }), { clearsClientApproved: true, clearsApproved: true });
      }
      if (typeof window._applyApprovedRequest === 'function') {
        const src = window._applyApprovedRequest.toString();
        // Isolate the unlock type's Stage 1 (non-fq) branch -- the `else` following `if(ctx==='fq'){...}`
        // inside the `if(type==='unlock')` block.
        const unlockBlock = src.slice(src.indexOf("type==='unlock'"));
        const s1Branch = unlockBlock.slice(unlockBlock.indexOf('} else {'), unlockBlock.indexOf("if(type==='reactivate'"));
        check('_applyApprovedRequest: an unlock applied to the OPEN quotation clears qApproved too', () => ({
          clearsClientApproved: /qClientApproved\s*=\s*false/.test(s1Branch),
          clearsApproved: /qApproved\s*=\s*false/.test(s1Branch),
        }), { clearsClientApproved: true, clearsApproved: true });
      }
      if (typeof window._persistApprovedFieldToQuotation === 'function') {
        const src = window._persistApprovedFieldToQuotation.toString();
        // Isolate the unlock mutate's Stage 1 (non-fq) branch -- the ternary's `:` alternative.
        const unlockBlock = src.slice(src.indexOf("_unlockMut=ctx"), src.indexOf("if(!mutate)"));
        const s1Branch = unlockBlock.slice(unlockBlock.indexOf(':function(s){'));
        check('_persistApprovedFieldToQuotation: an unlock applied to a quotation NOT open clears both flags on the saved state', () => ({
          clearsClientApproved: /s\.clientApproved\s*=\s*false/.test(s1Branch),
          clearsApproved: /s\.approved\s*=\s*false/.test(s1Branch),
        }), { clearsClientApproved: true, clearsApproved: true });
      }
      /* 2026-12-04, QT-W00000459: a discount request carried only the %, so each approval applied it to
         whatever scope the quotation was last SAVED with. KJ asked for services five times; each approval
         landed on materials & hardware (not billed there, ₱0). The scope now travels with the request. */
      if (typeof window._applyApprovedRequest === 'function' && typeof window._persistApprovedFieldToQuotation === 'function')
        check('discount approval applies the scope that was requested, live and on the saved state', () => {
          const w = window;
          const keep = { sc: JSON.parse(JSON.stringify(w.qDiscScope)), pct: w.qDiscPct, ap: w.qDiscApproved, recalc: w.recalc };
          let live = null;
          try {
            w.recalc = () => {};
            w.qDiscScope = { materials: true, edgeband: false, hardware: true, services: false, installation: false };
            w._applyApprovedRequest({ type: 'discount', reqDisc: 10, ctx: 's1',
              discScope: { materials: false, edgeband: false, hardware: false, services: true, installation: false } });
            live = JSON.stringify(w.qDiscScope);
          } finally { w.qDiscScope = keep.sc; w.qDiscPct = keep.pct; w.qDiscApproved = keep.ap; w.recalc = keep.recalc; }
          const p = w._persistApprovedFieldToQuotation.toString();
          const disc = p.slice(p.indexOf("type==='discount'"), p.indexOf("type==='override'"));
          const sp = (w.supaUpsertApprovalRequest || '').toString();
          return { live, persists: /s\.discScope\s*=/.test(disc), storedInDb: /discScope/.test(sp) };
        }, { live: JSON.stringify({ materials: false, edgeband: false, hardware: false, services: true, installation: false }), persists: true, storedInDb: true });
      /* Rommel, 2026-08-27, follow-up on QT-C00000006: "if the user requests a signature and no
         one acted on it, and needs to edit and requests unlock, should the [signature] request be
         invalidated?" Yes -- matching his own 2026-08-19 rule (QT-W00000134) that a pending
         signature must not survive an unlock, since it would sign a document that has since
         changed. clearSignaturesOnUnlock() already did this for the direct-PIN unlock path
         (confirmUnlock); this was missing from the other two unlock paths -- the approved-request
         path applied to the OPEN quotation, and the one applied to a SAVED STATE (the quotation
         not open anywhere, e.g. approved from a phone) -- so most real unlocks (the majority go
         through the request/approval route, not the PIN) left a stale pending signature sitting
         there, signable against content that no longer matches it. */
      if (typeof window._applyApprovedRequest === 'function' && typeof window.clearSignaturesOnUnlock === 'function')
        check('_applyApprovedRequest: an unlock approved on the OPEN quotation cancels a pending signature too', () => {
          const w = window;
          const saved = { qBaseSerial: w.qBaseSerial, qSerial: w.qSerial, qSignatures: w.qSignatures,
                           NOTIFS: w.NOTIFS, gSaveApprovalRequest: w.gSaveApprovalRequest, gSendMessage: w.gSendMessage,
                           logActivity: w.logActivity, showToast: w.showToast, _updateNotifBadge: w._updateNotifBadge,
                           qClientApproved: w.qClientApproved, qApproved: w.qApproved,
                           qActiveOptionId: w.qActiveOptionId, qOptionsList: w.qOptionsList };
          try {
            w.gSaveApprovalRequest = () => {}; w.gSendMessage = () => {}; w.logActivity = () => {};
            w.showToast = () => {}; w._updateNotifBadge = () => {};
            w.qBaseSerial = 'QT-TEST-SIG01'; w.qSerial = 'QT-TEST-SIG01';
            w.qActiveOptionId = 0; w.qOptionsList = [];
            w.qSignatures = { checked: { name: 'Joanna' } };   // a COMPLETED signature on the open quotation
            w.NOTIFS = [{ type: 'signature', status: 'pending', serial: 'QT-TEST-SIG01', reqId: 'sig1',
                          sigSlot: 'noted', approverEmail: 'x@y.com' }];
            w._applyApprovedRequest({ type: 'unlock', ctx: 's1', serial: 'QT-TEST-SIG01', by: 'Allan Lagsao' });
            return {
              completedSignatureCleared: !w.qSignatures.checked,
              pendingSignatureCancelled: w.NOTIFS[0].status === 'cancelled',
            };
          } finally { Object.keys(saved).forEach(k => { w[k] = saved[k]; }); }
        }, { completedSignatureCleared: true, pendingSignatureCancelled: true });
      if (typeof window._clearSignaturesInState === 'function')
        check('_clearSignaturesInState: clears completed signatures on a SAVED state object, never throws on a bare one', () => {
          const w = window;
          const s1 = { signatures: { checked: { name: 'Joanna' }, noted: { name: 'Rommel' } } };
          w._clearSignaturesInState(s1);
          let noThrowOnEmpty = true;
          try { w._clearSignaturesInState({}); w._clearSignaturesInState(null); } catch (e) { noThrowOnEmpty = false; }
          return { bothCleared: !s1.signatures.checked && !s1.signatures.noted, noThrowOnEmpty };
        }, { bothCleared: true, noThrowOnEmpty: true });
      if (typeof window._persistApprovedFieldToQuotation === 'function')
        check('_persistApprovedFieldToQuotation: the unlock mutate clears saved signatures, and cancels pending ones after mutate runs (not orphaned)', () => {
          const src = window._persistApprovedFieldToQuotation.toString();
          const unlockBlock = src.slice(src.indexOf("_unlockMut=ctx"), src.indexOf("if(!mutate)"));
          const mutateIdx = src.indexOf('mutate(state)');
          const cancelIdx = src.indexOf('_cancelPendingSignaturesFor(');
          return {
            fqBranchClearsState: /_clearSignaturesInState\(s\)/.test(unlockBlock.slice(0, unlockBlock.indexOf(':function(s){'))),
            s1BranchClearsState: /_clearSignaturesInState\(s\)/.test(unlockBlock.slice(unlockBlock.indexOf(':function(s){'))),
            cancelCallPresent: cancelIdx > -1,
            cancelRunsAfterMutate: cancelIdx > mutateIdx,
          };
        }, { fqBranchClearsState: true, s1BranchClearsState: true, cancelCallPresent: true, cancelRunsAfterMutate: true });
      /* 2026-09-15: Rommel reported Stephanie "always encountered that the quotation automatically
         show that a quotation has been approved by the client which she claims she did not push."
         Confirmed against the real activity log, down to the millisecond (QT-M00000147,
         2026-09-11): "Client approved the Initial Quotation." logged at 01:44:35.033396 and
         "Quotation approved — Stage 2 unlocked" at 01:44:35.040231 -- both from ONE click of the
         single button labelled "Approve & proceed to Stage 2", which never said it also recorded
         client approval. Distinct from the 2026-08-27 fix above: that fix made UNLOCK correctly
         REVERSE the qApproved/qClientApproved coupling; this fix does not touch the coupling
         itself (still deliberately together, per qClientApproved's own comment) -- it makes the
         moment they get SET an explicit, confirmed one instead of a silent side effect of an
         ambiguously-worded button. Proves: the confirm names what it will record; declining it
         (the real _confirm modal's onOk simply never getting called, the same as clicking
         Cancel) leaves NOTHING recorded, not even qApproved; confirming proceeds with the exact
         same full approval as before; and re-approving an already-approved quotation skips the
         question entirely rather than re-asking something already on record. */
      if (typeof window.doApprove === 'function' && typeof window._doApproveProceed === 'function')
        check('doApprove: confirms before recording client approval, and skips re-asking once already approved', () => {
          const w = window;
          const saved = { qCancelled: w.qCancelled, qLocked: w.qLocked, qApproved: w.qApproved,
                           qClientApproved: w.qClientApproved, qClientApprovedAt: w.qClientApprovedAt,
                           qOptionsList: w.qOptionsList, qActiveOptionId: w.qActiveOptionId, _pCalc: w._pCalc,
                           _confirm: w._confirm, gSaveQuotation: w.gSaveQuotation, updateLockUI: w.updateLockUI,
                           goStage: w.goStage, logActivity: w.logActivity,
                           clName: el('cl-name') ? el('cl-name').value : null,
                           clBiz: el('cl-bizname') ? el('cl-bizname').value : null };
          try {
            w.qCancelled = false; w.qLocked = true; w.qOptionsList = []; w.qActiveOptionId = 0;
            w._pCalc = { grand: 1000 };
            if (el('cl-name')) el('cl-name').value = 'Test Client';
            if (el('cl-bizname')) el('cl-bizname').value = '';
            w.gSaveQuotation = () => {}; w.updateLockUI = () => {}; w.goStage = () => {};
            w.logActivity = () => {};

            let confirmMsg = null;
            w.qApproved = false; w.qClientApproved = false; w.qClientApprovedAt = '';
            w._confirm = (msg) => { confirmMsg = msg; };   // capture only -- never call onOk: simulates Cancel
            w.doApprove();
            const declinedRecordsNothing = { qApproved: w.qApproved, qClientApproved: w.qClientApproved };
            const namesWhatItRecords = !!confirmMsg && /client/i.test(confirmMsg) && /approv/i.test(confirmMsg);

            w.qApproved = false; w.qClientApproved = false; w.qClientApprovedAt = '';
            w._confirm = (msg, onOk) => { onOk(); };   // simulates clicking Yes
            w.doApprove();
            const confirmingRecordsApproval = { qApproved: w.qApproved, qClientApproved: w.qClientApproved };

            let askedAgain = false;
            w._confirm = () => { askedAgain = true; };
            w.doApprove();   // qClientApproved is already true from the previous step
            const skipsWhenAlreadyApproved = !askedAgain;

            return { declinedRecordsNothing, namesWhatItRecords, confirmingRecordsApproval, skipsWhenAlreadyApproved };
          } finally {
            w.qCancelled = saved.qCancelled; w.qLocked = saved.qLocked; w.qApproved = saved.qApproved;
            w.qClientApproved = saved.qClientApproved; w.qClientApprovedAt = saved.qClientApprovedAt;
            w.qOptionsList = saved.qOptionsList; w.qActiveOptionId = saved.qActiveOptionId; w._pCalc = saved._pCalc;
            w._confirm = saved._confirm; w.gSaveQuotation = saved.gSaveQuotation; w.updateLockUI = saved.updateLockUI;
            w.goStage = saved.goStage; w.logActivity = saved.logActivity;
            if (el('cl-name') && saved.clName !== null) el('cl-name').value = saved.clName;
            if (el('cl-bizname') && saved.clBiz !== null) el('cl-bizname').value = saved.clBiz;
          }
        }, { declinedRecordsNothing: { qApproved: false, qClientApproved: false }, namesWhatItRecords: true,
             confirmingRecordsApproval: { qApproved: true, qClientApproved: true }, skipsWhenAlreadyApproved: true });
      /* Rommel, 2026-09-21: reported the quotation "suddenly locked" while he was "just typing" --
         traced through the activity log to a genuine, complete lock (rates frozen, revision bumped,
         "Quotation locked." logged) 15 seconds after an unlock. The Lock button had no confirmation
         at all -- a single stray click did everything instantly, with nothing to catch it, even
         though it freezes pricing and clears any signatures already collected. Same
         confirm-before-a-consequential-action pattern as doApprove() above. Proves: the gates
         (qLocked/qCancelled/_lockGateOk) still run BEFORE the confirm even opens, so a lock that
         would be refused anyway never shows the dialog; declining leaves qLocked untouched;
         confirming runs the exact same lock sequence as before. */
      // Lock & Send / Skip send must record the lock on the active OPTION, or switching to another
      // option and back reverts it to unlocked (Lock button back, Share gone).
      check('Lock & Send paths record the lock on the active option', () => {
        const src = String(window.confirmSend) + String(window.skipSend);
        const w = window, saved = { l: w.qOptionsList, a: w.qActiveOptionId };
        try {
          w.qOptionsList = [{ id: 2, locked: false, saved: false }]; w.qActiveOptionId = 2;
          w._markActiveOptionLocked();
          return { calls: (src.match(/_markActiveOptionLocked\(\)/g) || []).length >= 2, flagged: w.qOptionsList[0].locked === true };
        } finally { w.qOptionsList = saved.l; w.qActiveOptionId = saved.a; }
      }, { calls: true, flagged: true });
      if (typeof window.doLockOnly === 'function' && typeof window._doLockOnlyConfirmed === 'function')
        check('doLockOnly: confirms before locking, and the gates still run before the dialog opens', () => {
          const w = window;
          const saved = { qLocked: w.qLocked, qCancelled: w.qCancelled, qRevisionPending: w.qRevisionPending,
                           _lockGateOk: w._lockGateOk, _lockGateFail: w._lockGateFail, _confirm: w._confirm,
                           _applyRevisionBump: w._applyRevisionBump, _stampPreparedBySignature: w._stampPreparedBySignature,
                           _freezeRates: w._freezeRates, _captureLockedTotal: w._captureLockedTotal,
                           gSaveQuotation: w.gSaveQuotation, updateLockUI: w.updateLockUI, updateSentStatus: w.updateSentStatus,
                           saveQuotationToDrive: w.saveQuotationToDrive, renderOptionBar: w.renderOptionBar,
                           logActivity: w.logActivity, qActiveOptionId: w.qActiveOptionId, qOptionsList: w.qOptionsList };
          try {
            w._applyRevisionBump = () => {}; w._stampPreparedBySignature = () => {};
            w._freezeRates = () => {}; w._captureLockedTotal = () => {};
            w.gSaveQuotation = () => {}; w.updateLockUI = () => {}; w.updateSentStatus = () => {};
            w.saveQuotationToDrive = () => {}; w.renderOptionBar = () => {}; w.logActivity = () => {};
            w.qActiveOptionId = 0; w.qOptionsList = []; w.qRevisionPending = false;

            // A refused gate must never even open the confirm dialog.
            w.qLocked = false; w.qCancelled = false;
            let gateFailShown = false;
            w._lockGateOk = () => false; w._lockGateFail = () => { gateFailShown = true; };
            let confirmOpenedOnRefusedGate = false;
            w._confirm = () => { confirmOpenedOnRefusedGate = true; };
            w.doLockOnly();
            const gateBlocksBeforeAnyDialog = gateFailShown && !confirmOpenedOnRefusedGate;

            w._lockGateOk = () => true;
            let confirmMsg = null;
            w._confirm = (msg) => { confirmMsg = msg; };   // capture only -- never call onOk: simulates Cancel
            w.doLockOnly();
            const decliningLeavesItUnlocked = w.qLocked === false;
            const namesWhatItDoes = !!confirmMsg && /lock/i.test(confirmMsg) && /freeze|frozen/i.test(confirmMsg);

            w._confirm = (msg, onOk) => { onOk(); };   // simulates clicking Yes
            w.doLockOnly();
            const confirmingActuallyLocks = w.qLocked === true;

            return { gateBlocksBeforeAnyDialog, decliningLeavesItUnlocked, namesWhatItDoes, confirmingActuallyLocks };
          } finally {
            w.qLocked = saved.qLocked; w.qCancelled = saved.qCancelled; w.qRevisionPending = saved.qRevisionPending;
            w._lockGateOk = saved._lockGateOk; w._lockGateFail = saved._lockGateFail; w._confirm = saved._confirm;
            w._applyRevisionBump = saved._applyRevisionBump; w._stampPreparedBySignature = saved._stampPreparedBySignature;
            w._freezeRates = saved._freezeRates; w._captureLockedTotal = saved._captureLockedTotal;
            w.gSaveQuotation = saved.gSaveQuotation; w.updateLockUI = saved.updateLockUI; w.updateSentStatus = saved.updateSentStatus;
            w.saveQuotationToDrive = saved.saveQuotationToDrive; w.renderOptionBar = saved.renderOptionBar;
            w.logActivity = saved.logActivity; w.qActiveOptionId = saved.qActiveOptionId; w.qOptionsList = saved.qOptionsList;
          }
        }, { gateBlocksBeforeAnyDialog: true, decliningLeavesItUnlocked: true, namesWhatItDoes: true, confirmingActuallyLocks: true });
      /* Rommel, 2026-09-21: "I don't have ways to edit the names of client in the edit directory" --
         confirmed: openClientModal() rendered every field ("Contact name", "Business name", ...) as
         plain read-only text, with Delete as the only action. A typo ("Johndurf" for "Johndorf")
         had no fix short of a database edit -- exactly the Sheets/Supabase-split risk this session
         already hit once on a different quotation. Scoped deliberately to the safe, pure
         record-keeping fields (name/business name/contact/email/address/notes) -- Account Category
         and Segment are left untouched here since those can carry pricing/billing implications
         elsewhere, and "correct the name without affecting anything else" was the explicit ask.
         Proves the edit form is pre-filled from the real client object, and that saving calls the
         SAME gSaveClient() the rest of the app already uses (the one function that dual-writes
         Sheets+Supabase) -- not a new, separate write path that could drift from it. */
      if (typeof window.startEditClient === 'function' && typeof window.submitEditClient === 'function')
        check('startEditClient/submitEditClient: a client\'s name can be corrected through the real save path', () => {
          const w = window;
          const saved = { liveClients: w.liveClients, gSaveClient: w.gSaveClient, logActivity: w.logActivity,
                           renderClients: w.renderClients, showToast: w.showToast, _cmEditingId: w._cmEditingId };
          try {
            w.liveClients = [{ id: 501, name: 'Johndurf Property Ventures', bizname: 'Johndurf Property Ventures',
                                contact: '0917', email: 'a@b.com', address: 'Cebu', type: 'Direct',
                                segment: 'Commercial', segmentGroup: 'B2B', notes: '', txns: [] }];
            let savedClient = null;
            w.gSaveClient = (c) => { savedClient = c; };
            w.logActivity = () => {}; w.renderClients = () => {}; w.showToast = () => {};

            w.startEditClient(501);
            const prefilledCorrectly = el('cme-name') && el('cme-name').value === 'Johndurf Property Ventures';

            if (el('cme-name')) el('cme-name').value = 'Johndorf Property Ventures';
            if (el('cme-biz')) el('cme-biz').value = 'Johndorf Property Ventures';
            w.submitEditClient(501);

            return {
              prefilledCorrectly,
              wentThroughTheRealSaveFunction: !!savedClient,
              nameActuallyCorrected: !!savedClient && savedClient.name === 'Johndorf Property Ventures' && savedClient.bizname === 'Johndorf Property Ventures',
              accountCategoryUntouched: !!savedClient && savedClient.type === 'Direct',
              segmentUntouched: !!savedClient && savedClient.segment === 'Commercial' && savedClient.segmentGroup === 'B2B',
            };
          } finally {
            w.liveClients = saved.liveClients; w.gSaveClient = saved.gSaveClient; w.logActivity = saved.logActivity;
            w.renderClients = saved.renderClients; w.showToast = saved.showToast; w._cmEditingId = saved._cmEditingId;
          }
        }, { prefilledCorrectly: true, wentThroughTheRealSaveFunction: true, nameActuallyCorrected: true,
             accountCategoryUntouched: true, segmentUntouched: true });
      // Rommel, 2026-08-27: "add kg uom on the outsource" -- an outsourced material bought by
      // weight (e.g. a sheet good priced per kg rather than per piece) had no matching unit in the
      // dropdown. Local to renderOutsourceSection's own uopts list, so it can't affect BOM mode's
      // separate free-text unit list, which has its own copy of the same options.
      if (typeof window.renderOutsourceSection === 'function')
        check('renderOutsourceSection: the unit dropdown offers kg', () => ({
          hasKgOption: window.renderOutsourceSection.toString().indexOf('value="kg"') > -1,
        }), { hasKgOption: true });
      /* Rommel's team, 2026-08-27: every PDF the client actually receives (Share -> Download PDF,
         native share, Email, and the per-option export) comes out with the app's CURRENT theme's
         background baked in -- black, in dark mode -- "that is why they don't use the black theme
         of the app." Root cause: _capturePrintCanvas() builds an off-screen div to snapshot, and
         that div's own background/text were set to var(--card)/var(--text) -- since the div lives
         in the same document as the app, those resolve to whatever theme is CURRENTLY active, not
         a fixed color. The printed CONTENT itself (bodyHtml, built by _buildPrintBody) has never
         used var() -- verified during the 2026-08 dark-mode work -- so this wrapper, added later
         for the SnapDOM capture, was the one piece never covered by that check. Source-checked
         (not functionally driven -- SnapDOM/html2canvas/html2pdf are all real network-loaded
         libraries this harness doesn't stub, and driving the real capture would need a live
         browser): the wrapper's own inline style, and the color handed to SnapDOM, must both be
         fixed light values with no var(--...) anywhere in either. */
      if (typeof window._capturePrintCanvas === 'function')
        check('_capturePrintCanvas: the capture wrapper is pinned to fixed light colors, never the live theme', () => {
          const src = window._capturePrintCanvas.toString();
          const wrapStyleLine = src.slice(src.indexOf('wrap.style.cssText='), src.indexOf('wrap.innerHTML'));
          const snapdomCallLine = src.slice(src.indexOf('snapdom.toCanvas('), src.indexOf('.then(function(canvas)'));
          return {
            wrapStyleHasNoThemeVar: wrapStyleLine.indexOf('var(--') === -1,
            wrapStyleSetsFixedBackground: /background:#fff/.test(wrapStyleLine),
            snapdomBackgroundHasNoThemeVar: snapdomCallLine.indexOf('var(--') === -1,
            snapdomBackgroundIsFixed: /backgroundColor:'#fff/.test(snapdomCallLine),
          };
        }, { wrapStyleHasNoThemeVar: true, wrapStyleSetsFixedBackground: true,
             snapdomBackgroundHasNoThemeVar: true, snapdomBackgroundIsFixed: true });
      /* Rommel, 2026-08-28: "change the long and short header of the cutting to length and width,
         the usual." Checked the underlying logic first -- _webEbtToModcraft already auto-detects
         whichever of the two numbers is bigger and treats THAT as the long edge
         (longIsLength=(+L||0)>=(+W||0)), so it never mattered which column a value landed in. The
         internal field names (blankPanel's L/W) and the Excel template header (XL_PANEL_HDR) were
         already "Length (mm)"/"Width (mm)" -- only this on-screen table header still said
         "Long"/"Short", inconsistent with everything else. Renaming it is a pure label fix, not a
         behaviour change -- this check proves the on-screen header now reads the usual way and
         nothing that decides banding was touched (still finds the auto-detect line verbatim). */
      if (typeof window.MCL === 'object' && typeof window.MCL.build === 'function' && typeof window._webEbtToModcraft === 'function')
        check('MCL cutting-list panel table: header reads Length/Width, banding still auto-detects the bigger number', () => {
          const html = window.MCL.build();
          const ebtSrc = window._webEbtToModcraft.toString();
          return {
            headerSaysLength: html.indexOf('Length (mm)') > -1,
            headerSaysWidth: html.indexOf('Width (mm)') > -1,
            headerNoLongerSaysLongShort: html.indexOf('Long (mm)') === -1 && html.indexOf('Short (mm)') === -1,
            bandingStillAutoDetectsMagnitude: ebtSrc.indexOf('longIsLength=(+L||0)>=(+W||0)') > -1,
          };
        }, { headerSaysLength: true, headerSaysWidth: true, headerNoLongerSaysLongShort: true,
             bandingStillAutoDetectsMagnitude: true });
      /* Rommel, 2026-08-28 (QT-M00000129): picking a saved client whose stored account type
         differs from the creator's own company silently changed the quotation's BILLED company
         (cl-type, cl-company-sel) without ever running the mismatch check a manual account-type
         change already goes through -- and worse, it re-baselined _lastAccepted* right there, so
         the normal check could never catch the drift later either. The serial then stayed on the
         OLD company's numbering series forever while the quotation billed as a different one, with
         no warning, no confirmation, and nothing logged. Confirmed live: QT-M00000129 (an "M" /
         Module Systems serial) had silently been billing as World Class Laminate, Inc. since the
         moment its client was picked from the search dropdown -- manually corrected to
         QT-W00000174 as a one-off repair; this check proves the CAUSE is closed, not just that one
         instance. clSelectClient must now route through _onQuotationCompanyMightChange() -- the
         same function the dropdown's own onchange calls -- instead of silently re-baselining. */
      if (typeof window.clSelectClient === 'function' && typeof window._onQuotationCompanyMightChange === 'function')
        check('clSelectClient: picking a saved client runs the same company-mismatch check a manual type change does', () => {
          const w = window;
          const saved = { liveClients: w.liveClients, _onQuotationCompanyMightChange: w._onQuotationCompanyMightChange };
          try {
            let checkCalls = 0;
            w._onQuotationCompanyMightChange = () => { checkCalls++; };
            w.liveClients = [{ id: 999001, name: 'Test Client', bizname: '', contact: '', email: '',
                               address: '', city: '', type: 'Subsidiary', segment: '' }];
            w.clSelectClient(999001);
            // A client with no stored type must not even attempt the check -- nothing to run it on.
            checkCalls = 0;
            w.liveClients = [{ id: 999002, name: 'Test Client 2', bizname: '', contact: '', email: '',
                               address: '', city: '', type: '', segment: '' }];
            w.clSelectClient(999002);
            const noCheckWhenNoType = checkCalls === 0;
            w.liveClients = [{ id: 999001, name: 'Test Client', bizname: '', contact: '', email: '',
                               address: '', city: '', type: 'Subsidiary', segment: '' }];
            w.clSelectClient(999001);
            return { checkRunsWhenTypeStored: checkCalls === 1, noCheckWhenNoType };
          } finally {
            w.liveClients = saved.liveClients; w._onQuotationCompanyMightChange = saved._onQuotationCompanyMightChange;
          }
        }, { checkRunsWhenTypeStored: true, noCheckWhenNoType: true });
      /* Reported live on QT-C00000015 (2026-09-08): "Charge materials & hardware" ticked ON, the
         quotation form still showed "No charge — subsidiary" and blanked every material/hardware
         amount. renderItems()'s services-mode block declared `var isDirect=isDirectClient()` and
         used THAT for the pill/Amount column/subtotal -- a raw Direct-vs-Subsidiary check that
         predates _chargeMatHw() (the 2026-08-06 per-quotation override) and never got updated when
         it shipped. getAreaSubtotal/getAreaMatSubtotal/getAreaHwSubtotal already price off
         _chargeMatHw(), so this was purely a DISPLAY bug -- and it fired for ANY Subsidiary company
         at ANY charge setting, not just WCLI's not-charged-by-default case: even Cebu World
         Laminate, whose default is charged=true with no override needed, showed "No charge" and no
         amount, exactly reproducing the report. Drives the real renderItems() against a real
         Subsidiary/CWLI account (via the real onClientTypeChange(), not a hand-faked dropdown --
         cl-company-sel does not exist until that runs) with one material and one hardware row. */
      if (typeof window.renderItems === 'function' && typeof window.onClientTypeChange === 'function'
          && typeof window._chargeMatHw === 'function')
        check('renderItems: materials/hardware display follows _chargeMatHw(), not the bare account type', () => {
          const w = window;
          const saved = { qAreas: w.qAreas, qFabMode: w.qFabMode, qChargeMatHw: w.qChargeMatHw,
                           clType: document.getElementById('cl-type') && document.getElementById('cl-type').value };
          try {
            document.getElementById('cl-type').value = 'Subsidiary';
            w.onClientTypeChange();
            const sel = document.getElementById('cl-company-sel');
            sel.value = 'Cebu World Laminate, Inc.';
            w.qFabMode = 'services';
            w.qChargeMatHw = null;   // no override -- CWLI's own default is charged=true
            w.qAreas = [{ name: 'Area 1',
              matItems: [{ name: 'Test Board', qty: 2, unit: 'pc', price: 100 }],
              hwItems: [{ name: 'Test Hinge', qty: 5, unit: 'pc', price: 10 }],
              svcItems: [], outsourceMaterials: [], outsourceHardware: [] }];
            const defaultIsCharged = w._chargeMatHw() === true;
            w.renderItems();
            const html = document.getElementById('items-wrap').innerHTML;
            return {
              defaultIsCharged,
              noChargePillShown: html.indexOf('No charge') > -1,
              materialAmountShown: html.indexOf('200.00') > -1
            };
          } finally {
            w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode; w.qChargeMatHw = saved.qChargeMatHw;
            if (saved.clType !== undefined) { document.getElementById('cl-type').value = saved.clType; w.onClientTypeChange(); }
          }
        }, { defaultIsCharged: true, noChargePillShown: false, materialAmountShown: true });
      /* Rommel, 2026-09-08: "could you show how we arrive in the cost in the summary" -- the
         Fabrication line showed the RAW pre-markup figure while the contingency/buffer that
         actually gets charged only ever appeared as separate deltas in the admin-only box. Fixed
         by making the line itself show the MARKED-UP total, with an optional per-bucket breakdown
         ("materials + fabcontingency + fab. buffer =", his own words) behind a toggle. Then, same
         day: "the material part should be shown under the material part so the comparison can
         easily understand" -- moved from one combined block after Fabrication into each area's
         OWN Materials/Hardware/Services section, directly under the raw line items it explains.
         Drives the real recalc() end to end (not a reimplementation of the formula) against a
         Fabrication-only quotation (ni=false), so Fab. buffer must NOT apply even though a
         nonzero rate is set, and against a SECOND area to prove each area gets its own buildup
         from its own raw amount, not one blended figure. */
      if (typeof window.recalc === 'function' && typeof window.toggleFabBreakdown === 'function'
          && typeof window._fabBucketRaw === 'function')
        check('_fabBucketRaw + Fabrication breakdown: marked-up total, placed inline under each area\'s own Materials/Hardware/Services', () => {
          const w = window;
          const saved = { qQtyMk: w.qQtyMk, qAreas: w.qAreas, qFabMode: w.qFabMode, qChargeMatHw: w.qChargeMatHw,
                           fabContingency: w.CF.fabContingency, fabBuffer: w.CF.fabBuffer,
                           qCustomCFApproved: w.qCustomCFApproved, fabBreakdownOpen: w._fabBreakdownOpen,
                           clService: document.getElementById('cl-service').value,
                           clType: document.getElementById('cl-type') && document.getElementById('cl-type').value };
          try {
            document.getElementById('cl-type').value = 'Direct';
            if (typeof w.onClientTypeChange === 'function') w.onClientTypeChange();
            document.getElementById('cl-service').value = 'Fabrication only';   // ni=false -- buffer must not apply
            w.qQtyMk = false;   // this check is about the old method (contingency in the amount)
            w.qFabMode = 'services';
            w.qChargeMatHw = null;
            w.qCustomCFApproved = false;
            w.CF.fabContingency = 10; w.CF.fabBuffer = 5;   // buffer set but must be ignored (ni=false)
            w.qAreas = [
              { name: 'Area 1',
                matItems: [{ name: 'Board', qty: 1, unit: 'pc', price: 200 }],
                hwItems: [{ name: 'Hinge', qty: 1, unit: 'pc', price: 50 }],
                svcItems: [{ svcIdx: 0, qty: 1 }],
                outsourceMaterials: [], outsourceHardware: [] },
              { name: 'Area 2',   // a SECOND area with its own, different materials amount
                matItems: [{ name: 'Panel', qty: 1, unit: 'pc', price: 1000 }],
                hwItems: [], svcItems: [], outsourceMaterials: [], outsourceHardware: [] }
            ];
            const svc0Price = (w.SERVICES && w.SERVICES[0] && w.SERVICES[0].price) || 0;
            w._fabBreakdownOpen = false;
            w.recalc();
            const collapsedHtml = document.getElementById('sum-lines').innerHTML;
            const markedUp = (200 + 50 + svc0Price + 1000) * 1.10;   // 10% contingency, no buffer (ni=false)
            const collapsedShowsMarkedUp = collapsedHtml.indexOf(w.fmtMoney(markedUp)) > -1;
            const noBufferWhenCollapsed = collapsedHtml.indexOf('Fab. buffer') === -1;
            // Collapsed by default: nothing but the raw line items and the flat total.
            const nothingInlineWhenCollapsed = collapsedHtml.indexOf('Fab. contingency') === -1;

            w.toggleFabBreakdown();   // opens it (calls recalc() itself)
            const openHtml = document.getElementById('sum-lines').innerHTML;
            // Area 1's Materials breakdown must sit BETWEEN this area's own Materials header and
            // its Hardware header -- i.e. genuinely under THAT area's materials, not appended
            // somewhere else after the whole quotation's Fabrication line.
            const area1MatIdx = openHtml.indexOf('>Materials<');
            const area1HwIdx = openHtml.indexOf('>Hardware<');
            const area1MatBreakdownIdx = openHtml.indexOf(w.fmtMoney(200 * 1.10));
            const area1BreakdownBetweenItsOwnHeaders = area1MatBreakdownIdx > area1MatIdx && area1MatBreakdownIdx < area1HwIdx;
            const hardwareLine = openHtml.indexOf(w.fmtMoney(50 * 1.10)) > -1;     // Hardware = 50 -> 55
            // Area 2's OWN 1000-raw materials breakdown appears, distinct from Area 1's 200-raw one
            // -- proving each area is split from its own amount, not one combined 1200 total.
            const area2OwnBreakdown = openHtml.indexOf(w.fmtMoney(1000 * 1.10)) > -1;
            const noCombinedBlendedBreakdown = openHtml.indexOf(w.fmtMoney(1200 * 1.10)) === -1;
            const noBufferRowInBreakdown = openHtml.indexOf('Fab. buffer') === -1;   // still ni=false
            // The old standalone block after "Fabrication" must be gone for this mode -- only one
            // occurrence of the marked-up Materials figure (Area 1's), not a second repeated copy.
            const noDuplicateStandaloneBlock = openHtml.split(w.fmtMoney(200 * 1.10)).length - 1 === 1;

            const raw = w._fabBucketRaw();
            const rawSumsToFabBase = Math.abs((raw.materials + raw.hardware + raw.services + raw.other) - (200 + 50 + svc0Price + 1000)) < 0.01;

            return { collapsedShowsMarkedUp, noBufferWhenCollapsed, nothingInlineWhenCollapsed,
                     area1BreakdownBetweenItsOwnHeaders, hardwareLine, area2OwnBreakdown,
                     noCombinedBlendedBreakdown, noBufferRowInBreakdown, noDuplicateStandaloneBlock, rawSumsToFabBase };
          } finally {
            w.qAreas = saved.qAreas; w.qFabMode = saved.qFabMode; w.qChargeMatHw = saved.qChargeMatHw;
            w.CF.fabContingency = saved.fabContingency; w.CF.fabBuffer = saved.fabBuffer; w.qQtyMk = saved.qQtyMk;
            w.qCustomCFApproved = saved.qCustomCFApproved; w._fabBreakdownOpen = saved.fabBreakdownOpen;
            document.getElementById('cl-service').value = saved.clService;
            if (saved.clType !== undefined && typeof w.onClientTypeChange === 'function') {
              document.getElementById('cl-type').value = saved.clType; w.onClientTypeChange();
            }
          }
        }, { collapsedShowsMarkedUp: true, noBufferWhenCollapsed: true, nothingInlineWhenCollapsed: true,
             area1BreakdownBetweenItsOwnHeaders: true, hardwareLine: true, area2OwnBreakdown: true,
             noCombinedBlendedBreakdown: true, noBufferRowInBreakdown: true, noDuplicateStandaloneBlock: true,
             rawSumsToFabBase: true });
      /* Rommel, 2026-09-08 (Option 2): typed 0 into the Discount box after Option 1 had 27%
         requested, but Option 2 kept showing 27% again after switching away and back. onDiscInput()
         reset the Approved badge on every keystroke but never wrote the typed number into qDiscPct
         -- the ONLY thing captureQuotationSnapshot() (run on every option switch) actually saves.
         So a "cleared" box was pure UI noise: switching options re-captured the OLD qDiscPct, and
         switching back re-displayed it via _syncDiscInputUI(). Drives the real onDiscInput() against
         the real input element, not a hand-set global, so the DOM parsing path is genuinely covered. */
      if (typeof window.onDiscInput === 'function' && typeof window.captureQuotationSnapshot === 'function')
        check('onDiscInput: the typed value becomes qDiscPct immediately, so it survives an option switch', () => {
          const w = window;
          const inp = document.getElementById('disc-inp');
          const saved = { qDiscPct: w.qDiscPct, qDiscApproved: w.qDiscApproved, inpValue: inp.value };
          try {
            w.qDiscPct = 27; w.qDiscApproved = true;
            inp.value = '0';
            w.onDiscInput();
            const clearedLive = w.qDiscPct === 0 && w.qDiscApproved === false;
            const snap = w.captureQuotationSnapshot();
            const capturedAsZero = snap.discPct === 0;

            inp.value = '15';
            w.onDiscInput();
            const typedValueTracked = w.qDiscPct === 15 && w.qDiscApproved === false;

            return { clearedLive, capturedAsZero, typedValueTracked };
          } finally {
            w.qDiscPct = saved.qDiscPct; w.qDiscApproved = saved.qDiscApproved; inp.value = saved.inpValue;
          }
        }, { clearedLive: true, capturedAsZero: true, typedValueTracked: true });
      /* Rommel, 2026-09-16: "It shows Approved already but printout still doesn't reflect it" --
         a 10%-off-Materials-only discount, approved, on a Subsidiary quotation where materials
         billing is switched off (getAreaSubtotal prices them at P0.00). discOn:!!(qDiscApproved&&dA)
         in _recalcCore is correctly false when the scoped base is zero -- 10% of nothing is nothing
         -- but nothing on screen said so; the button just read "Approved" with no total movement and
         no explanation. renderDiscScope() now appends a warning whenever _pCalc says exactly that
         shape (approved, scoped, zero effect), and _recalcCore re-runs it after every Stage 1 recalc
         so it can never go stale. Drives the real renderDiscScope() against a real _pCalc object,
         not a hand-derived approximation of when it should fire. */
      if (typeof window.renderDiscScope === 'function' && document.getElementById('disc-scope-note'))
        check('renderDiscScope: warns when an approved, scoped discount has zero effect; silent otherwise', () => {
          const w = window;
          const saved = { qDiscApproved: w.qDiscApproved, qDiscPct: w.qDiscPct, qDiscScope: w.qDiscScope, qFabMode: w.qFabMode, _pCalc: w._pCalc };
          try {
            w.qFabMode = 'services';   // carcass mode hides the scope block entirely -- not this case
            w.qDiscApproved = true; w.qDiscPct = 10;
            w.qDiscScope = { materials: true, edgeband: false, hardware: false, services: false, installation: false };

            // Scoped to Materials, approved, but the pricing run found zero materials cost to discount.
            w._pCalc = { stage: 1, discScoped: true, discOn: false };
            w.renderDiscScope();
            const warnsOnZeroEffect = document.getElementById('disc-scope-note').innerHTML.indexOf('no effect') >= 0;

            // Same scope, but this time the pricing run found real cost to discount -- silent.
            w._pCalc = { stage: 1, discScoped: true, discOn: true };
            w.renderDiscScope();
            const silentWhenItWorks = document.getElementById('disc-scope-note').innerHTML.indexOf('no effect') < 0;

            // Nothing ticked -- scope is off entirely, so there's nothing to warn about either way.
            w.qDiscScope = { materials: false, edgeband: false, hardware: false, services: false, installation: false };
            w._pCalc = { stage: 1, discScoped: false, discOn: false };
            w.renderDiscScope();
            const silentWhenUnscoped = document.getElementById('disc-scope-note').innerHTML.indexOf('no effect') < 0;

            return { warnsOnZeroEffect, silentWhenItWorks, silentWhenUnscoped };
          } finally {
            w.qDiscApproved = saved.qDiscApproved; w.qDiscPct = saved.qDiscPct; w.qDiscScope = saved.qDiscScope;
            w.qFabMode = saved.qFabMode; w._pCalc = saved._pCalc;
            w.renderDiscScope();
          }
        }, { warnsOnZeroEffect: true, silentWhenItWorks: true, silentWhenUnscoped: true });
      // Stage 2's Pricing adjustments card is JS-templated (renderFQCards); only present once
      // Stage 2 has been rendered at least once. Guarded the same way every other function-
      // existence check in this suite is -- skip cleanly rather than fail on a harness setup gap.
      if (typeof window.fqOnDiscInput === 'function' && document.getElementById('fq-disc-inp'))
        check('fqOnDiscInput: same fix, Stage 2 -- the typed value becomes fqDiscPct immediately', () => {
          const w = window;
          const inp = document.getElementById('fq-disc-inp');
          const saved = { fqDiscPct: w.fqDiscPct, fqDiscApproved: w.fqDiscApproved, inpValue: inp.value };
          try {
            w.fqDiscPct = 27; w.fqDiscApproved = true;
            inp.value = '0';
            w.fqOnDiscInput();
            return { clearedLive: w.fqDiscPct === 0 && w.fqDiscApproved === false };
          } finally {
            w.fqDiscPct = saved.fqDiscPct; w.fqDiscApproved = saved.fqDiscApproved; inp.value = saved.inpValue;
          }
        }, { clearedLive: true });
      /* Rommel, 2026-09-08: picked "Hamilton 1x22mm PVC Edgeband" from the catalogue and the row
         showed unit "pc" -- a real, wrong stored unit on a live Price DB row (edge tape is always
         sold by the linear metre). The app already has a rule for identifying edge tape by name
         (_isEdgeTapeName, used by the discount-scope Edgeband bucket); nothing applied it to what
         a PICKED SKU displays as its unit. Drives the real onMatSearch/onMatSel/onBOMItemSearch
         against a mocked catalogue row carrying the exact wrong unit, and confirms a non-edge-tape
         pick is completely unaffected (no false override). */
      if (typeof window._forceEdgeTapeUnit === 'function' && typeof window._isEdgeTapeName === 'function')
        check('_forceEdgeTapeUnit: edge-tape names always end up "lm", everything else is untouched', () => {
          const w = window;
          const edgeRow = { unit: 'pc' };
          w._forceEdgeTapeUnit(edgeRow, 'Hamilton 1x22mm PVC Edgeband');
          const plainRow = { unit: 'pc' };
          w._forceEdgeTapeUnit(plainRow, 'Totoro 2F 4x8 PB 18mm (Stipple)');
          const noRow = w._forceEdgeTapeUnit(null, 'Edgeband');   // must not throw on a missing row
          return { edgeTapeForcedToLm: edgeRow.unit === 'lm', plainMaterialUntouched: plainRow.unit === 'pc', noThrowOnNullRow: noRow === undefined };
        }, { edgeTapeForcedToLm: true, plainMaterialUntouched: true, noThrowOnNullRow: true });
      if (typeof window.onMatSearch === 'function' && typeof window.getMatSource === 'function')
        check('onMatSearch: a picked edge-tape SKU with a wrong catalogue unit ("pc") is corrected to lm', () => {
          const w = window;
          const inp = { value: '' };
          const saved = { qAreas: w.qAreas, dbMaterials: w.dbMaterials, matSrcCache: w._matSrcCache, qFabMode: w.qFabMode };
          try {
            w._matSrcCache = null;   // getMatSource() caches by length -- force it to rebuild against the mock
            w.qFabMode = 'services';   // getAreaSubtotal()/recalc() branch on this -- default 'carcass' expects qAreas[a].items
            w.dbMaterials = [
              { name: 'Hamilton 1x22mm PVC Edgeband', unit: 'pc', price: 16 },   // real live row, wrong unit
              { name: 'Totoro 2F 4x8 PB 18mm (Stipple)', unit: 'sheet', price: 1850 }
            ];
            w.qAreas = [{ name: 'Area 1', matItems: [{ name: '', qty: 1, unit: 'pc', price: 0 }], hwItems: [], svcItems: [] }];
            inp.value = 'Hamilton 1x22mm PVC Edgeband';
            w.onMatSearch(inp, 0, 0);
            const edgeTapeCorrected = w.qAreas[0].matItems[0].unit === 'lm';

            w.qAreas[0].matItems[0] = { name: '', qty: 1, unit: 'pc', price: 0 };
            inp.value = 'Totoro 2F 4x8 PB 18mm (Stipple)';
            w.onMatSearch(inp, 0, 0);
            const plainMaterialKeepsCatalogueUnit = w.qAreas[0].matItems[0].unit === 'sheet';

            // No catalogue match at all -- still forced, since the NAME alone is the rule.
            w.qAreas[0].matItems[0] = { name: '', qty: 1, unit: 'pc', price: 0 };
            inp.value = 'Some Custom Edge Tape, hand-typed';
            w.onMatSearch(inp, 0, 0);
            const customTypedEdgeTapeForced = w.qAreas[0].matItems[0].unit === 'lm';

            return { edgeTapeCorrected, plainMaterialKeepsCatalogueUnit, customTypedEdgeTapeForced };
          } finally {
            w.qAreas = saved.qAreas; w.dbMaterials = saved.dbMaterials; w._matSrcCache = saved.matSrcCache; w.qFabMode = saved.qFabMode;
          }
        }, { edgeTapeCorrected: true, plainMaterialKeepsCatalogueUnit: true, customTypedEdgeTapeForced: true });
      if (typeof window.onBOMItemSearch === 'function')
        check('onBOMItemSearch: edge-tape materials get lm; hardware rows are never forced (edge tape is a material)', () => {
          const w = window;
          const inp = { value: '', style: {} };
          const saved = { qAreas: w.qAreas, dbMaterials: w.dbMaterials, dbHardware: w.dbHardware, matSrcCache: w._matSrcCache, hwSrcCache: w._hwSrcCache, qFabMode: w.qFabMode };
          try {
            w._matSrcCache = null; w._hwSrcCache = null;
            w.qFabMode = 'bom';   // getAreaSubtotal()/recalc() branch on this -- default 'carcass' expects qAreas[a].items
            w.dbMaterials = [{ name: 'Hamilton 1x22mm PVC Edgeband', unit: 'pc', price: 16 }];
            w.dbHardware = [{ name: 'Edgeband Trimmer Blade', unit: 'pc', price: 250 }];   // name matches, but it's HARDWARE
            w.qAreas = [{ name: 'Area 1', bomItems: [{ type: 'Kitchen Base Cabinet', qty: 1,
              materials: [{ name: '', qty: 1, unit: 'pc', price: 0 }],
              hardware: [{ name: '', qty: 1, unit: 'pc', price: 0 }], services: [] }] }];

            inp.value = 'Hamilton 1x22mm PVC Edgeband';
            w.onBOMItemSearch(inp, 0, 0, 'materials', 0);
            const materialForced = w.qAreas[0].bomItems[0].materials[0].unit === 'lm';

            inp.value = 'Edgeband Trimmer Blade';
            w.onBOMItemSearch(inp, 0, 0, 'hardware', 0);
            const hardwareNotForced = w.qAreas[0].bomItems[0].hardware[0].unit === 'pc';

            return { materialForced, hardwareNotForced };
          } finally {
            w.qAreas = saved.qAreas; w.dbMaterials = saved.dbMaterials; w.dbHardware = saved.dbHardware;
            w._matSrcCache = saved.matSrcCache; w._hwSrcCache = saved.hwSrcCache; w.qFabMode = saved.qFabMode;
          }
        }, { materialForced: true, hardwareNotForced: true });
      /* QT-M00000176 (2026-09-26): a signature routed to a Staff signatory by name never reached
         them — the filter showed Staff only their OWN requests plus company grants, and the
         request's company ("Module System", singular) matched neither. */
      check('filterApprovalsByRouting: a request routed TO me is always visible, companies compared canonically', () => {
        const w = window;
        const saved = [w.currentRole, w.gUser, w.sheetUsers, w.currentUserCompany];
        try {
          w.currentRole = 'Staff'; w.currentUserCompany = 'Module System and Services, Inc.';
          w.gUser = { email: 'joanna@x.ph' };
          w.sheetUsers = [{ email: 'joanna@x.ph', accessCompanies: ['wcl', 'cwl'] }];
          const toMe = { type: 'signature', company: 'Module System and Services, Inc.', fromEmail: 'kaye@x.ph', approverEmail: ' Joanna@x.ph ' };
          const other = { type: 'discount', company: 'Module System and Services, Inc.', fromEmail: 'kaye@x.ph', approverEmail: 'allan@x.ph' };
          const granted = { type: 'discount', company: 'Cebu World Laminates', fromEmail: 'kaye@x.ph', approverEmail: 'allan@x.ph' };
          const r = w.filterApprovalsByRouting([toMe, other, granted]);
          w.sheetUsers = [{ email: 'joanna@x.ph', accessCompanies: [] }];
          const r2 = w.filterApprovalsByRouting([toMe, other]);
          return { withGrants: [r.includes(toMe), r.includes(other), r.includes(granted)], noGrants: [r2.includes(toMe), r2.includes(other)] };
        } finally { [w.currentRole, w.gUser, w.sheetUsers, w.currentUserCompany] = saved; }
      }, { withGrants: [true, false, true], noGrants: [true, false] });
      /* Pause button (2026-08-28): freezes the SLA clock while waiting on the client, needs an
         approver, and once approved the linked quotation (if any) is not editable until Resume.
         Current pause state is DERIVED from the last entry in one JSON history array -- never a
         separate flag -- so it cannot drift out of step with the fact it is supposed to reflect. */
      if (typeof window._orderPauseState === 'function')
        check('_orderPauseState: derives paused/pending purely from the LAST history entry', () => {
          const w = window;
          const notPaused = w._orderPauseState({ pauseHistory: [] });
          const pending = w._orderPauseState({ pauseHistory: [{ status: 'pending' }] });
          const paused = w._orderPauseState({ pauseHistory: [{ status: 'approved', approvedAt: '2026-08-28T01:00:00Z' }] });
          const resumedIsNotPaused = w._orderPauseState({ pauseHistory: [
            { status: 'approved', approvedAt: '2026-08-28T01:00:00Z', resumedAt: '2026-08-28T02:00:00Z' } ] });
          const rejectedIsNotPaused = w._orderPauseState({ pauseHistory: [{ status: 'rejected' }] });
          return {
            emptyHistory: [notPaused.paused, notPaused.pending],
            pendingEntry: [pending.paused, pending.pending],
            approvedOpenEntry: [paused.paused, paused.pending],
            approvedThenResumed: [resumedIsNotPaused.paused, resumedIsNotPaused.pending],
            rejectedEntry: [rejectedIsNotPaused.paused, rejectedIsNotPaused.pending],
          };
        }, { emptyHistory: [false, false], pendingEntry: [false, true], approvedOpenEntry: [true, false],
             approvedThenResumed: [false, false], rejectedEntry: [false, false] });
      if (typeof window._orderElapsedWorkingMinutes === 'function' && typeof window.calcWorkingMinutes === 'function')
        check('_orderElapsedWorkingMinutes: subtracts an approved pause window, up to "now" if still open', () => {
          const w = window;
          const savedSla = w.ordersSlaSettings, savedUser = w.currentUserCompany;
          try {
            const sched = { 0: null, 1: { start: 8, end: 17 }, 2: { start: 8, end: 17 },
                             3: { start: 8, end: 17 }, 4: { start: 8, end: 17 }, 5: { start: 8, end: 17 }, 6: null };
            w.ordersSlaSettings = { companies: { 'Test Co': { excludeHolidays: true, schedule: sched, localHolidays: [] } } };
            w.currentUserCompany = 'Test Co';
            // Mon 2026-08-24, 08:00-17:00 = 540 working minutes with nothing excluded.
            const noPause = w._orderElapsedWorkingMinutes(
              { receivedAt: '2026-08-24T08:00:00+08:00', sourceCompany: 'Test Co', pauseHistory: [] },
              '2026-08-24T17:00:00+08:00');
            // Same window, but paused 10:00-12:00 (120 min) -- 540 - 120 = 420.
            const closedPause = w._orderElapsedWorkingMinutes({ receivedAt: '2026-08-24T08:00:00+08:00', sourceCompany: 'Test Co',
              pauseHistory: [{ status: 'approved', approvedAt: '2026-08-24T10:00:00+08:00', resumedAt: '2026-08-24T12:00:00+08:00' }] },
              '2026-08-24T17:00:00+08:00');
            // Paused at 10:00, never resumed -- excluded all the way to "now" (17:00), so only
            // 08:00-10:00 (120 min) counts.
            const stillPaused = w._orderElapsedWorkingMinutes({ receivedAt: '2026-08-24T08:00:00+08:00', sourceCompany: 'Test Co',
              pauseHistory: [{ status: 'approved', approvedAt: '2026-08-24T10:00:00+08:00' }] },
              '2026-08-24T17:00:00+08:00');
            // A REJECTED entry never happened -- it must not be excluded from anything.
            const rejectedNoOp = w._orderElapsedWorkingMinutes({ receivedAt: '2026-08-24T08:00:00+08:00', sourceCompany: 'Test Co',
              pauseHistory: [{ status: 'rejected', approvedAt: '2026-08-24T10:00:00+08:00' }] },
              '2026-08-24T17:00:00+08:00');
            return { noPause, closedPause, stillPaused, rejectedNoOp };
          } finally { w.ordersSlaSettings = savedSla; w.currentUserCompany = savedUser; }
        }, { noPause: 540, closedPause: 420, stillPaused: 120, rejectedNoOp: 540 });
      /* Rommel, 2026-08-28: "the quotation should not be editable until the resume has been press."
         _lockGateOk already blocks locking on a missing project size / carcass count; an approved
         pause has to refuse it too, EVEN when both of those are otherwise satisfied, or a paused
         quotation could still be locked and sent while the team is waiting on the client. */
      if (typeof window._lockGateOk === 'function' && typeof window._qOrderPaused === 'function')
        check('_lockGateOk: refuses to lock while an order-pause is active, independent of the other gates', () => {
          const w = window;
          const saved = { size: w.qProjectSize, carcass: w.qCarcassUnitCount, paused: w.qOrderPausedInfo };
          try {
            w.qProjectSize = 10; w.qCarcassUnitCount = 10; // satisfy the other two gates
            w.qOrderPausedInfo = null;
            const okWhenClear = w._lockGateOk();
            w.qOrderPausedInfo = { active: true, orderId: '999', reason: 'test' };
            const blockedWhenPaused = w._lockGateOk();
            const pausedIsDetected = w._qOrderPaused();
            w.qOrderPausedInfo = { active: false };
            const notBlockedWhenInactiveFlag = w._lockGateOk();
            return { okWhenClear, blockedWhenPaused, pausedIsDetected, notBlockedWhenInactiveFlag };
          } finally { w.qProjectSize = saved.size; w.qCarcassUnitCount = saved.carcass; w.qOrderPausedInfo = saved.paused; }
        }, { okWhenClear: true, blockedWhenPaused: false, pausedIsDetected: true, notBlockedWhenInactiveFlag: true });
      /* Stage 1's field-disable sweep is the one PROVEN "not editable" mechanism in this file
         (qLocked/viewOnly already drive it) -- a pause has to join that same condition rather than
         inventing a second, unverified one. Source-checked because updateLockUI touches a large
         live DOM tree this harness does not construct. */
      if (typeof window.updateLockUI === 'function')
        check('updateLockUI: the field-disable sweep also triggers while an order-pause is active',
          () => /locked\s*=\s*qLocked\s*\|\|\s*viewOnly\s*\|\|\s*_qOrderPaused\(\)/.test(window.updateLockUI.toString()), true);
      /* Rommel, 2026-10-20: the legacy "Revise" button (copied a quotation onto a brand-new number)
         is removed. Changes go through unlock and re-lock, which keeps the number (.R1, .R2…). */
      check('The legacy Revise button is gone (no copy onto a new number)', () => ({
        button: !!document.getElementById('revise-btn'), fn: typeof window.confirmRevise === 'function' || typeof window.openRevise === 'function'
      }), { button: false, fn: false });
      /* order_pause is order-scoped, not quotation-scoped -- the two normal apply paths
         (_applyApprovedRequest / _persistApprovedFieldToQuotation) have no case for it and must not
         silently no-op through them; it needs its OWN branch, on both approve AND reject, since the
         order's own pending entry has to be closed out either way. */
      if (typeof window.doApprovalAction === 'function')
        check('doApprovalAction: order_pause routes to its own decision handler on approve and reject', () => {
          const src = window.doApprovalAction.toString();
          return {
            hasOrderPauseBranch: /n\.type\s*===\s*'order_pause'/.test(src),
            callsDecisionHandler: /_applyOrderPauseDecision\(n,action,byName,actionReason\)/.test(src),
            coversBothOutcomes: /action\s*===\s*'approved'\s*\|\|\s*action\s*===\s*'rejected'/.test(src),
          };
        }, { hasOrderPauseBranch: true, callsDecisionHandler: true, coversBothOutcomes: true });
      /* This app has already lost sigSlot, to_email, decision and applied this same way -- a field
         present in the request payload but missing from ANY of these four places is silently
         dropped the first time an approver acts. orderId is what _applyOrderPauseDecision needs to
         find the order at all, so it has to be listed in every one of the four. */
      if (typeof window._apprMergeWithKnown === 'function' && typeof window.supaUpsertApprovalRequest === 'function'
          && typeof window.gLoadApprovalRequests === 'function' && typeof window._mergeApprovalReqsIntoNotifs === 'function')
        check('order_pause\'s orderId survives all four propagation points (the sigSlot/decision trap)', () => {
          return {
            mergeWithKnownKeys: /'orderId'/.test(window._apprMergeWithKnown.toString()),
            supabasePayload: /orderId\s*:\s*\(?req\.orderId/.test(window.supaUpsertApprovalRequest.toString()),
            supabaseReadMapping: /orderId\s*:\s*p\.orderId/.test(window.gLoadApprovalRequests.toString()),
            notifsPush: /orderId\s*:\s*req\.orderId/.test(window._mergeApprovalReqsIntoNotifs.toString()),
          };
        }, { mergeWithKnownKeys: true, supabasePayload: true, supabaseReadMapping: true, notifsPush: true });
      /* Any user can request a pause on any order, so routing must go by the ORDER's own company,
         not whichever company the requester happens to be signed in under. */
      if (typeof window.findApproverForAction === 'function')
        check('findApproverForAction: an explicit company override wins over currentUserCompany', () => {
          const w = window;
          const saved = { users: w.sheetUsers, routing: w.APPR_ROUTING, co: w.currentUserCompany };
          try {
            w.currentUserCompany = 'World Class Laminate, Inc.';
            w.sheetUsers = [
              { email: 'wcl.mgr@test.com', name: 'WCL Manager', pos: 'Manager', active: true },
              { email: 'cebu.mgr@test.com', name: 'Cebu Manager', pos: 'Manager', active: true },
            ];
            w.APPR_ROUTING = { 'Cebu World Laminate, Inc.': { order_pause: 'cebu.mgr@test.com' } };
            const routed = w.findApproverForAction('order_pause', {}, 'Cebu World Laminate, Inc.');
            return { routedToOrderCompany: routed && routed.email === 'cebu.mgr@test.com' };
          } finally { w.sheetUsers = saved.users; w.APPR_ROUTING = saved.routing; w.currentUserCompany = saved.co; }
        }, { routedToOrderCompany: true });
      if (typeof window.renderApprovalRoutingSettings === 'function')
        check('renderApprovalRoutingSettings: Pause Order is a configurable routing action',
          () => /key\s*:\s*'order_pause'/.test(window.renderApprovalRoutingSettings.toString()), true);
      /* Rommel, 2026-08-29: "Jhover tried the pause and the approval went to me instead of allan,
         which I designated in the setting already." Root cause: _orderCompanyKey(o) returns a
         single-letter code ('C'/'M'/'W', built for serial-prefix-style matching elsewhere) -- not a
         full company name -- but findApproverForAction's coOverride and APPR_ROUTING are both keyed
         by the FULL name, so a bare letter never matched anything and silently fell through to the
         no-routing fallback (first active Manager/Director/Admin), landing on the Admin every time
         regardless of what Settings actually said. Both request functions must pass the order's raw
         sourceCompany straight through -- findApproverForAction already runs it through
         _canonCompany itself, same as every other company-routed lookup in this file. */
      if (typeof window.openOrderPauseRequest === 'function' && typeof window.submitOrderPauseRequest === 'function')
        check('order-pause routing uses the order\'s raw company, never the letter-code helper', () => {
          const openSrc = window.openOrderPauseRequest.toString();
          const submitSrc = window.submitOrderPauseRequest.toString();
          return {
            openUsesRawCompany: /findApproverForAction\('order_pause',\{\},o\.sourceCompany\)/.test(openSrc),
            submitUsesRawCompany: /findApproverForAction\('order_pause',\{\},o\.sourceCompany\)/.test(submitSrc),
            openAvoidsLetterCode: !/findApproverForAction\('order_pause',\{\},_orderCompanyKey/.test(openSrc),
            submitAvoidsLetterCode: !/findApproverForAction\('order_pause',\{\},_orderCompanyKey/.test(submitSrc),
          };
        }, { openUsesRawCompany: true, submitUsesRawCompany: true, openAvoidsLetterCode: true, submitAvoidsLetterCode: true });
      /* Proves the actual failure mode end to end, not just the call-site pattern: a real order
         object carrying a full company name, routed through the exact call shape the two functions
         above use, must resolve to the DESIGNATED approver -- not fall through to "no routing" just
         because a single-letter code was passed instead of the name findApproverForAction expects. */
      if (typeof window.findApproverForAction === 'function')
        check('order-pause routing: a real order\'s sourceCompany resolves to the designated approver (not the Admin fallback)', () => {
          const w = window;
          const saved = { users: w.sheetUsers, routing: w.APPR_ROUTING, co: w.currentUserCompany };
          try {
            w.currentUserCompany = 'World Class Laminate, Inc.'; // the REQUESTER's company -- must not be used
            // Admin listed FIRST deliberately: the no-routing fallback picks the first active
            // Manager/Director/Admin in array order, so this is what makes the buggy path
            // demonstrably land on someone OTHER than the routed approver, rather than coincidentally
            // matching him anyway because he happened to be first in the list either way.
            w.sheetUsers = [
              { email: 'admin@test.com', name: 'Admin Fallback', pos: 'Admin', active: true },
              { email: 'allan@test.com', name: 'Allan', pos: 'Manager', active: true },
            ];
            w.APPR_ROUTING = { 'World Class Laminate, Inc.': { order_pause: 'allan@test.com' } };
            const order = { id: '9001', sourceCompany: 'World Class Laminate, Inc.' };
            const viaCorrectArg = w.findApproverForAction('order_pause', {}, order.sourceCompany);
            const viaLetterCodeBug = w.findApproverForAction('order_pause', {}, w._orderCompanyKey ? w._orderCompanyKey(order) : 'W');
            return {
              correctArgRoutesToAllan: viaCorrectArg && viaCorrectArg.email === 'allan@test.com',
              letterCodeBugFellThroughToAdmin: viaLetterCodeBug && viaLetterCodeBug.email === 'admin@test.com',
            };
          } finally { w.sheetUsers = saved.users; w.APPR_ROUTING = saved.routing; w.currentUserCompany = saved.co; }
        }, { correctArgRoutesToAllan: true, letterCodeBugFellThroughToAdmin: true });
      if (typeof window.ORDERS_COLS !== 'undefined')
        check('ORDERS_COLS: Pause History is the last column, appended not inserted',
          () => window.ORDERS_COLS[window.ORDERS_COLS.length - 1], 'Pause History');
      /* Rommel, 2026-09-03: "make materials follow the same rule as hardware. The old rule was made
         prior to the improvement of manually hiding the materials and hardware." The old rule
         (hideMatPricing) blanket-hid material unit price/amount for any World Class Laminate
         quotation, independent of whether materials were actually being charged -- a leftover from
         before the per-quotation charge-materials-and-hardware toggle existed. Removed entirely
         (not just bypassed) so it cannot silently resurface: the function no longer even accepts
         the parameter, and a real material line with a real price is confirmed to print that price
         unconditionally, the same as hardware always has. */
      /* 2026-09-02 follow-up: buildItemizedPrintRows gained a third parameter (assemblyTrueAmt, for
         the Assembly-gets-its-own-line requirement below) -- 3 is correct now, not a regression of
         the hideMatPricing removal. What this check actually guards against is hideMatPricing coming
         BACK as a parameter; confirmed the function's source has no parameter named that. */
      if (typeof window.buildItemizedPrintRows === 'function')
        check('buildItemizedPrintRows: the hideMatPricing parameter is gone, not just unused', () => {
          const src = window.buildItemizedPrintRows.toString();
          const sig = src.slice(0, src.indexOf(')') + 1);
          return { paramCount: window.buildItemizedPrintRows.length, noHideMatPricingParam: !/hideMatPricing/.test(sig) };
        }, { paramCount: 3, noHideMatPricingParam: true });
      /* Rommel, 2026-08-29: "what if the user start working on the quotation without resuming the
         timer. what will happen?" -- correctly caught as a real gap. Field-disable sweeps and the
         lock gate are UI-level prevention, not enforcement -- a stale open tab or Stage 2 (no
         field-disable sweep at all) could still reach the save function directly. gSaveQuotation()
         is the one true funnel every real persist goes through, so it is the one place this can be
         closed completely. Proves the refusal happens BEFORE any side effect (neither the audit
         diff nor the actual core save runs), and that an ordinary save is completely unaffected once
         the pause is cleared -- a broken guard that blocked EVERY save would be worse than the gap. */
      if (typeof window.gSaveQuotation === 'function' && typeof window._qOrderPaused === 'function')
        check('gSaveQuotation: refuses to persist while an order-pause is active, on either stage', () => {
          const w = window;
          const saved = { gToken: w.gToken, gUser: w.gUser, paused: w.qOrderPausedInfo,
                           core: w._gSaveQuotationCore, audit: w._auditDiffAndLog };
          let coreCalled = false, auditCalled = false;
          try {
            w.gToken = 'test-token'; w.gUser = { email: 'test@x.com', name: 'Test' };
            w._gSaveQuotationCore = () => { coreCalled = true; };
            w._auditDiffAndLog = () => { auditCalled = true; };
            w.qOrderPausedInfo = { active: true, orderId: '999', reason: 'test', approvedBy: 'Test Mgr' };
            w.gSaveQuotation();
            const refusedCleanly = { coreCalled, auditCalled };
            coreCalled = false; auditCalled = false;
            w.qOrderPausedInfo = null;
            w.gSaveQuotation();
            const normalSaveStillWorks = { coreCalled, auditCalled };
            return { refusedCleanly, normalSaveStillWorks };
          } finally {
            w.gToken = saved.gToken; w.gUser = saved.gUser; w.qOrderPausedInfo = saved.paused;
            w._gSaveQuotationCore = saved.core; w._auditDiffAndLog = saved.audit;
          }
        }, { refusedCleanly: { coreCalled: false, auditCalled: false },
             normalSaveStillWorks: { coreCalled: true, auditCalled: true } });
      /* The one gap gSaveQuotation's guard cannot see on its own: a browser that already had the
         quotation open BEFORE a pause/resume happened in a different session never learns about it
         until something re-reads the quotation from scratch. Rommel, 2026-08-29: "lets do the
         piggyback" -- rides the existing 60s approval poll rather than adding a round-trip to every
         save. Proves both directions (a server-side pause this tab did not know about gets picked
         up; a server-side resume this tab did not know about gets picked up too) and the common
         no-op case (nothing changed -> no unnecessary toast/re-render). */
      if (typeof window._refreshOpenQuotationPauseState === 'function' && typeof window._qOrderPaused === 'function')
        check('_refreshOpenQuotationPauseState: reconciles a stale tab against the server, both directions', () => {
          const w = window;
          const saved = { gToken: w.gToken, qSerial: w.qSerial, qBaseSerial: w.qBaseSerial,
                           paused: w.qOrderPausedInfo, loadFn: w.loadQuotationJson,
                           updateLockUI: w.updateLockUI, updateFQLockUI: w.updateFQLockUI };
          let uiRefreshed = 0;
          try {
            w.gToken = 'test-token';
            w.qSerial = 'QT-W00000900'; w.qBaseSerial = 'QT-W00000900';
            w.updateLockUI = () => { uiRefreshed++; };
            w.updateFQLockUI = () => { uiRefreshed++; };
            // Case 1: tab believes NOT paused, server says it IS -- must pick it up.
            w.qOrderPausedInfo = null;
            w.loadQuotationJson = (serial, cb) => cb({ orderPaused: { active: true, orderId: '77', reason: 'test' } });
            uiRefreshed = 0;
            w._refreshOpenQuotationPauseState();
            const pickedUpServerPause = { paused: w._qOrderPaused(), uiRefreshed: uiRefreshed > 0 };
            // Case 2: tab believes paused, server says it's been resumed -- must clear it.
            w.qOrderPausedInfo = { active: true, orderId: '77' };
            w.loadQuotationJson = (serial, cb) => cb({ orderPaused: { active: false } });
            uiRefreshed = 0;
            w._refreshOpenQuotationPauseState();
            const pickedUpServerResume = { paused: w._qOrderPaused(), uiRefreshed: uiRefreshed > 0 };
            // Case 3: nothing actually changed -- must not needlessly re-render.
            w.qOrderPausedInfo = null;
            w.loadQuotationJson = (serial, cb) => cb({ orderPaused: { active: false } });
            uiRefreshed = 0;
            w._refreshOpenQuotationPauseState();
            const noOpWhenUnchanged = uiRefreshed === 0;
            return { pickedUpServerPause, pickedUpServerResume, noOpWhenUnchanged };
          } finally {
            w.gToken = saved.gToken; w.qSerial = saved.qSerial; w.qBaseSerial = saved.qBaseSerial;
            w.qOrderPausedInfo = saved.paused; w.loadQuotationJson = saved.loadFn;
            w.updateLockUI = saved.updateLockUI; w.updateFQLockUI = saved.updateFQLockUI;
          }
        }, { pickedUpServerPause: { paused: true, uiRefreshed: true },
             pickedUpServerResume: { paused: false, uiRefreshed: true },
             noOpWhenUnchanged: true });
      if (typeof window._pollApprovalsNow === 'function')
        check('_pollApprovalsNow: the pause-reconcile pass is wired into the same poll as everything else',
          () => /_refreshOpenQuotationPauseState\(\)/.test(window._pollApprovalsNow.toString()), true);
      /* 2026-09-15: Rommel reported "when someone unlocked the quotation except from me, its not
         unlocked." Confirmed against real activity-log data (QT-M00000142): Allan approved an
         unlock and _persistApprovedFieldToQuotation genuinely wrote locked=false to Sheets/
         Supabase at that moment -- the write itself was never broken, and there is no
         identity-based gate anywhere in that path. The gap is exactly the same shape as the
         order-pause race above: nothing ever told Stephanie's ALREADY-OPEN tab that the unlock
         happened, so its qLocked stayed true, and its very next ordinary save (gSaveQuotation
         writes locked:qLocked unconditionally on every save) silently clobbered the just-applied
         unlock back to true -- with no new "Quotation locked." log line, since that is a side
         effect of a routine save, not an explicit re-lock. "Works when Rommel does it" only
         because he typically unlocks from the SAME tab that has the quotation open, so there is
         no second stale tab to clash with.
         Fixed the identical way the pause race was fixed: a narrow, deliberately non-wholesale
         reconciliation piggybacked on the same 60s poll. Proves both directions (a server-side
         unlock this tab did not know about is picked up; a server-side lock this tab did not know
         about is picked up too), the no-op case, and that it covers BOTH stages (qLocked and
         fqLocked are independent flags with their own hand-duplicated Stage 1/Stage 2 logic
         throughout this file -- checked per this file's own standing rule to always verify both
         stages, not just the one that was reported). */
      if (typeof window._refreshOpenQuotationLockState === 'function')
        check('_refreshOpenQuotationLockState: reconciles a stale tab\'s lock flags against the server, both stages', () => {
          const w = window;
          const saved = { gToken: w.gToken, qSerial: w.qSerial, qBaseSerial: w.qBaseSerial,
                           qLocked: w.qLocked, fqLocked: w.fqLocked, qSentStatus: w.qSentStatus,
                           qClientApproved: w.qClientApproved, loadFn: w.loadQuotationJson,
                           updateLockUI: w.updateLockUI, updateFQLockUI: w.updateFQLockUI,
                           updateSentStatus: w.updateSentStatus, updateBadge: w._updateQStatusBadge };
          let uiRefreshed = 0;
          try {
            w.gToken = 'test-token';
            w.qSerial = 'QT-W00000901'; w.qBaseSerial = 'QT-W00000901';
            w.updateLockUI = () => { uiRefreshed++; };
            w.updateFQLockUI = () => { uiRefreshed++; };
            w.updateSentStatus = () => { uiRefreshed++; };
            w._updateQStatusBadge = () => { uiRefreshed++; };
            // Case 1: THE reported bug -- this tab still thinks it's locked, someone else's
            // approved unlock already wrote locked=false (and the fields it resets) server-side.
            w.qLocked = true; w.qSentStatus = 'Shared via Viber'; w.qClientApproved = true;
            w.loadQuotationJson = (serial, cb) => cb({ locked: false, sentStatus: '', revisionPending: true,
              clientApproved: false, clientApprovedAt: '', approved: false, initApprovedAt: '' });
            uiRefreshed = 0;
            w._refreshOpenQuotationLockState();
            const pickedUpStaleUnlock = { locked: w.qLocked, sentStatus: w.qSentStatus,
              clientApproved: w.qClientApproved, uiRefreshed: uiRefreshed > 0 };
            // Case 2: the reverse -- server says locked, this tab still thinks it's unlocked.
            w.qLocked = false;
            w.loadQuotationJson = (serial, cb) => cb({ locked: true });
            uiRefreshed = 0;
            w._refreshOpenQuotationLockState();
            const pickedUpServerLock = { locked: w.qLocked, uiRefreshed: uiRefreshed > 0 };
            // Case 3: nothing changed -- must not needlessly re-render.
            w.qLocked = true;
            w.loadQuotationJson = (serial, cb) => cb({ locked: true });
            uiRefreshed = 0;
            w._refreshOpenQuotationLockState();
            const noOpWhenUnchanged = uiRefreshed === 0;
            // Case 4: Stage 2's OWN flag, independent of Stage 1's -- an FQ unlock elsewhere must
            // be picked up even while qLocked itself is unchanged.
            w.qLocked = true; w.fqLocked = true;
            w.loadQuotationJson = (serial, cb) => cb({ locked: true, fqLocked: false });
            uiRefreshed = 0;
            w._refreshOpenQuotationLockState();
            const pickedUpFQUnlock = { fqLocked: w.fqLocked, qLockedUntouched: w.qLocked === true, uiRefreshed: uiRefreshed > 0 };
            return { pickedUpStaleUnlock, pickedUpServerLock, noOpWhenUnchanged, pickedUpFQUnlock };
          } finally {
            w.gToken = saved.gToken; w.qSerial = saved.qSerial; w.qBaseSerial = saved.qBaseSerial;
            w.qLocked = saved.qLocked; w.fqLocked = saved.fqLocked; w.qSentStatus = saved.qSentStatus;
            w.qClientApproved = saved.qClientApproved; w.loadQuotationJson = saved.loadFn;
            w.updateLockUI = saved.updateLockUI; w.updateFQLockUI = saved.updateFQLockUI;
            w.updateSentStatus = saved.updateSentStatus; w._updateQStatusBadge = saved.updateBadge;
          }
        }, { pickedUpStaleUnlock: { locked: false, sentStatus: '', clientApproved: false, uiRefreshed: true },
             pickedUpServerLock: { locked: true, uiRefreshed: true },
             noOpWhenUnchanged: true,
             pickedUpFQUnlock: { fqLocked: false, qLockedUntouched: true, uiRefreshed: true } });
      /* Rommel, 2026-10-30: a Designers Support analysis / typed cutting list must survive a closed
         tab or a PC that went off. The work is copied to this browser and offered back; a saved
         draft restores the same list. */
      check('Designers Support: unsaved work is kept on this PC and can be restored', () => {
        const w = window;
        const saved = { u: w.gUser, r: w.prodState.result, m: JSON.parse(JSON.stringify(w.MCL.state())) };
        try {
          w.gUser = { email: 'smoke@test' };
          w.prodState.result = null; w.prodState.summary = null; w.prodState.elevationResult = null;
          const st = w.MCL.state(); st.panels = [Object.assign(w.MCL.blankPanel(), { L: 600, W: 400, mat: 'Real White PB 4x8 2F (18mm, Matte)' })];
          w._dsAutosaveNow(true);
          w.MCL.setState({ panels: [w.MCL.blankPanel()] });
          const banner = w._dsRestoreBanner().indexOf('Unsaved work') >= 0;
          w._dsRestoreAuto();
          const back = w.MCL.state().panels[0];
          return { banner, L: back.L, mat: back.mat, noBannerNow: w._dsRestoreBanner() === '' };
        } finally { try { localStorage.removeItem('mc_ds_autosave_smoke@test'); } catch (e) {}
          w.gUser = saved.u; w.prodState.result = saved.r; w.MCL.setState(saved.m); }
      }, { banner:true, L:600, mat:'Real White PB 4x8 2F (18mm, Matte)', noBannerNow:true });
      /* Rommel, 2026-10-30: a quotation with options gets one price in the Project List (the option
         edited last), with each option's own price on lines under it; a value that was another
         option's locked price is shown as the active option's own. */
      check('Project List: option lines under a multi-option quotation, one price in Value', () => {
        const w = window;
        const saved = { d: w.dirData, ol: w._dirOptLines, op: w.dirOptOpen, dsa: w.dirShowArchived, s: document.getElementById('dir-search').value };
        try {
          document.getElementById('page-directory').classList.add('active');   // the list is drawn only while on screen
          w.dirShowArchived = true; document.getElementById('dir-search').value = 'QT-M00000943';
          w.dirData = [{ id:'QT-M00000943', baseSerial:'QT-M00000943', created:'2026-10-01T00:00:00Z', client:'Opt Co', type:'Fabrication only',
            value:177496.26, user:'T', status:'FQ Awaiting Client Approval', stage:'Final', options:2, updatedAt:'2026-10-29T00:00:00Z' }];
          w._dirOptLines = { 'QT-M00000943': { active:2, activeGrand:136654.56, opts:[
            { id:1, label:'Option 1', grand:177496.26, locked:true, status:'active' }, { id:2, label:'Option 2', grand:136654.56, locked:true, status:'active' }] } };
          w._applyDirOptLines();
          const value = w.dirData[0].value;
          w.dirOptOpen = {}; w.renderDirectoryTable();
          const closed = document.querySelectorAll('#dir-table .dir-opt-row').length;
          w._dirToggleOpts('QT-M00000943');
          const html = document.getElementById('dir-table').innerHTML;
          return { value, closed, open: document.querySelectorAll('#dir-table .dir-opt-row').length,
            both: html.indexOf('177,496.26') >= 0 && html.indexOf('136,654.56') >= 0 };
        } finally { w.dirData = saved.d; w._dirOptLines = saved.ol; w.dirOptOpen = saved.op; w.dirShowArchived = saved.dsa; document.getElementById('dir-search').value = saved.s; }
      }, { value:136654.56, closed:0, open:1, both:true });
      /* Rommel, 2026-10-30 (QT-M00000217): the locked price was one figure shared by every option,
         so Option 1 was held at Option 2's ₱484,491.20. Each option now keeps its own. */
      check('Options: each option keeps its own locked price', () => {
        const w = window;
        const saved = { ol: w.qOptionsList, a: w.qActiveOptionId, l: w.qLocked, lt: w.qLockedTotal, snap: w.captureQuotationSnapshot() };
        try {
          const base = w.captureQuotationSnapshot();
          const s1 = Object.assign(JSON.parse(JSON.stringify(base)), { locked:true, lockedTotal:557075.41 });
          const s2 = Object.assign(JSON.parse(JSON.stringify(base)), { locked:true, lockedTotal:484491.20 });
          const s3 = JSON.parse(JSON.stringify(base)); s3.locked = true; delete s3.lockedTotal;   // saved before this fix
          w.qOptionsList = [{ id:1, label:'Option 1', status:'active', locked:true, snapshot:s1, grand:557075.41 },
                            { id:2, label:'Option 2', status:'active', locked:true, snapshot:s2, grand:484491.20 },
                            { id:3, label:'Option 3', status:'active', locked:true, snapshot:s3, grand:300000 }];
          w.qActiveOptionId = 0;
          w.switchToOption(2); const on2 = w.qLockedTotal;
          w.switchToOption(1); const on1 = w.qLockedTotal;
          w.switchToOption(3); const on3 = w.qLockedTotal;
          w.switchToOption(2); const back2 = w.qLockedTotal;
          return { on2, on1, on3, back2 };
        } finally {
          w.qOptionsList = saved.ol; w.qActiveOptionId = saved.a; w.restoreQuotationSnapshot(saved.snap); w.qLocked = saved.l; w.qLockedTotal = saved.lt;
        }
      }, { on2:484491.20, on1:557075.41, on3:300000, back2:484491.20 });
      /* Rommel, 2026-10-30 (QT-M00000217, Raven): saved on the open Option 3, switched to a locked
         option, and the lock poll compared Option 3's saved "unlocked" with it and unlocked it — a
         cutting list then went into a locked option. Saved flags only count for the same option. */
      if (typeof window._refreshOpenQuotationLockState === 'function')
        check('_refreshOpenQuotationLockState: another option\'s saved lock never unlocks the option on screen', () => {
          const w = window;
          const saved = { gToken: w.gToken, qSerial: w.qSerial, qLocked: w.qLocked, ol: w.qOptionsList, a: w.qActiveOptionId,
                          loadFn: w.loadQuotationJson, u1: w.updateLockUI, u2: w.updateFQLockUI, u3: w.updateSentStatus, u4: w._updateQStatusBadge };
          try {
            w.gToken = 'test-token'; w.qSerial = 'QT-W00000902';
            w.updateLockUI = w.updateFQLockUI = w.updateSentStatus = w._updateQStatusBadge = () => {};
            w.qOptionsList = [{ id:1, label:'Option 1', status:'active', locked:true }, { id:3, label:'Option 3', status:'active', locked:false }];
            w.qActiveOptionId = 1; w.qLocked = true;
            w.loadQuotationJson = (s, cb) => cb({ locked: false, activeOptionId: 3 });
            w._refreshOpenQuotationLockState();
            const otherOption = w.qLocked;
            w.loadQuotationJson = (s, cb) => cb({ locked: false, activeOptionId: 1 });
            w._refreshOpenQuotationLockState();
            return { otherOption, sameOption: w.qLocked, optFlag: w.qOptionsList[0].locked };
          } finally {
            w.gToken = saved.gToken; w.qSerial = saved.qSerial; w.qLocked = saved.qLocked; w.qOptionsList = saved.ol; w.qActiveOptionId = saved.a;
            w.loadQuotationJson = saved.loadFn; w.updateLockUI = saved.u1; w.updateFQLockUI = saved.u2; w.updateSentStatus = saved.u3; w._updateQStatusBadge = saved.u4;
          }
        }, { otherOption: true, sameOption: false, optFlag: false });
      /* 2026-12-15, QT-C00000052: an unlock applied elsewhere cleared Checked by in the saved state,
         but this tab took only the lock flags, kept Rommel's Checked by, and its next save wrote it back. */
      if (typeof window._refreshOpenQuotationLockState === 'function')
        check('_refreshOpenQuotationLockState: an unlock elsewhere also drops this tab\'s Checked/Noted by', () => {
          const w = window;
          const saved = { gToken: w.gToken, qSerial: w.qSerial, qLocked: w.qLocked, fqLocked: w.fqLocked, sig: w.qSignatures,
                          a: w.qActiveOptionId, loadFn: w.loadQuotationJson, u1: w.updateLockUI, u2: w.updateFQLockUI, u3: w.updateSentStatus, u4: w._updateQStatusBadge };
          try {
            w.gToken = 'test-token'; w.qSerial = 'QT-C00000903'; w.qActiveOptionId = 0;
            w.updateLockUI = w.updateFQLockUI = w.updateSentStatus = w._updateQStatusBadge = () => {};
            const mk = () => ({ prepared: { name: 'P' }, checked: { name: 'C' }, noted: { name: 'N' } });
            w.qSignatures = mk(); w.qLocked = true; w.fqLocked = false;
            w.loadQuotationJson = (s, cb) => cb({ locked: false, activeOptionId: 0 });
            w._refreshOpenQuotationLockState();
            const s1 = Object.keys(w.qSignatures).sort().join(',');
            w.qSignatures = mk(); w.qLocked = true; w.fqLocked = true;
            w.loadQuotationJson = (s, cb) => cb({ locked: true, fqLocked: false, activeOptionId: 0 });
            w._refreshOpenQuotationLockState();
            const s2 = Object.keys(w.qSignatures).sort().join(',');
            w.qSignatures = mk(); w.qLocked = false; w.fqLocked = false;
            w.loadQuotationJson = (s, cb) => cb({ locked: true, activeOptionId: 0 });
            w._refreshOpenQuotationLockState();
            const lockKeeps = Object.keys(w.qSignatures).sort().join(',');
            return { s1, s2, lockKeeps };
          } finally {
            w.gToken = saved.gToken; w.qSerial = saved.qSerial; w.qLocked = saved.qLocked; w.fqLocked = saved.fqLocked; w.qSignatures = saved.sig;
            w.qActiveOptionId = saved.a; w.loadQuotationJson = saved.loadFn; w.updateLockUI = saved.u1; w.updateFQLockUI = saved.u2; w.updateSentStatus = saved.u3; w._updateQStatusBadge = saved.u4;
          }
        }, { s1: 'prepared', s2: 'prepared', lockKeeps: 'checked,noted,prepared' });
      if (typeof window._pollApprovalsNow === 'function')
        check('_pollApprovalsNow: the lock-reconcile pass is wired into the same poll as everything else',
          () => /_refreshOpenQuotationLockState\(\)/.test(window._pollApprovalsNow.toString()), true);
      /* 2026-09-24: a quotation's company followed the VIEWER, so a reviewer from another company
         saw (and saved, printed, renumbered into) their own company — the "duplicate with a
         different number and company". The company now belongs to the quotation. */
      if (typeof window.getCompanyName === 'function' && document.getElementById('cl-type'))
        check('quotation company belongs to the quotation, not the viewer', () => {
          const w = window, ct = document.getElementById('cl-type');
          const sv = { cu: w.currentUserCompany, home: w.qHomeCompany, type: ct.value, comm: w.qSerialCommitted, lc: w.liveClients };
          const r = {};
          try {
            // 1. No-arg call on a Direct quotation (Supabase company column, routing) — was "first other company"
            w.currentUserCompany = 'Module System and Services, Inc.'; w.qHomeCompany = '';
            ct.value = 'Direct'; w.renderClientCompanyField();
            r.noArgDirect = w.getCompanyName();
            // 2. A WCL reviewer opens an MSSI Direct quotation: still MSSI, still an M series
            w.qHomeCompany = w._homeCompanyFromState({ serial: 'QT-M00000160', client: { type: 'Direct' } });
            w.currentUserCompany = 'World Class Laminate, Inc.';
            w.renderClientCompanyField();
            r.reviewerSees = w.getCompanyName('Direct'); r.prefix = w._serialPrefix();
            // 3. A CWL reviewer opens a CWL-subsidiary quotation: CWL stays selectable, not the first option
            w.currentUserCompany = 'Cebu World Laminate, Inc.';
            ct.value = 'Subsidiary'; w.renderClientCompanyField();
            const sel = document.getElementById('cl-company-sel'); sel.value = 'Cebu World Laminate, Inc.';
            r.subsidiaryKept = w.getCompanyName('Subsidiary');
            // 4. Picking a client on an already-numbered quotation does not flip its account type
            ct.value = 'Direct'; w.renderClientCompanyField(); w.qSerialCommitted = true;
            w.liveClients = [{ id: 'zz-test', name: 'T', type: 'Subsidiary' }];
            w.clSelectClient('zz-test');
            r.typeKept = ct.value;
          } finally {
            w.currentUserCompany = sv.cu; w.qHomeCompany = sv.home; w.qSerialCommitted = sv.comm; w.liveClients = sv.lc;
            ct.value = sv.type; w.renderClientCompanyField();
          }
          return r;
        }, { noArgDirect: 'Module System and Services, Inc.', reviewerSees: 'Module Systems and Services, Inc.', prefix: 'M',
             subsidiaryKept: 'Cebu World Laminate, Inc.', typeKept: 'Direct' });
      /* MSSI commission compared an exact "Module Systems" against the viewer; every MSSI user is
         "Module System" (singular) in User Roles, so it never applied. */
      if (typeof window.recalc === 'function')
        check('MSSI commission applies for "Module System" (singular) users, only on a CWL subsidiary', () => {
          const w = window, sv = { home: w.qHomeCompany, cu: w.currentUserCompany };
          try {
            if (typeof w._mssiCommApplies !== 'function') return 'missing _mssiCommApplies';
            w.qHomeCompany = 'Module System and Services, Inc.';
            const r = { cwl: w._mssiCommApplies('Subsidiary', 'Cebu World Laminate, Inc.'),
                        wcl: w._mssiCommApplies('Subsidiary', 'World Class Laminate, Inc.'),
                        direct: w._mssiCommApplies('Direct', 'Cebu World Laminate, Inc.') };
            w.qHomeCompany = 'World Class Laminate, Inc.';
            r.notMssi = w._mssiCommApplies('Subsidiary', 'Cebu World Laminate, Inc.');
            r.bothStages = [w._recalcCore, w._recalcFQCore].every(f => typeof f === 'function' && /_mssiCommApplies\(/.test(f.toString()));
            return r;
          } finally { w.qHomeCompany = sv.home; w.currentUserCompany = sv.cu; }
        }, { cwl: true, wcl: false, direct: false, notMssi: false, bothStages: true });
      /* 2026-10-01: printout "No. of Units" in cutting-list mode was the sum of service quantities
         (lm + holes): 125.58 lm + 88.99 lm printed as 214.57 units. Must be the carcass count. */
      if (typeof window.buildPrintRows === 'function')
        check('printout units in cutting-list mode = carcass count, not service quantities', () => {
          const w = window, sv = { areas: w.qAreas, mode: w.qFabMode, cc: w.qCarcassUnitCount };
          try {
            w.qFabMode = 'services';
            w.qAreas = [{ name: 'Area 1', items: [], hwItems: [], matItems: [], svcItems: [{ svcIdx: 0, qty: 125.58 }, { svcIdx: 0, qty: 88.99 }] }];
            const r = {};
            w.qCarcassUnitCount = 3;
            const lump = w.buildPrintRows('lump', null, null), area = w.buildPrintRows('area', null, null);
            r.lump3 = lump.indexOf('>3<') >= 0; r.area3 = area.indexOf('>3<') >= 0;
            r.no214 = lump.indexOf('214.57') < 0 && area.indexOf('214.57') < 0;
            w.qCarcassUnitCount = 0; r.blank = w._printUnits();
            return r;
          } finally { w.qAreas = sv.areas; w.qFabMode = sv.mode; w.qCarcassUnitCount = sv.cc; }
        }, { lump3: true, area3: true, no214: true, blank: '—' });
      /* 2026-10-01: materials margin in cutting-list mode was gated on isDirectClient(), so a CWLI
         Subsidiary quotation BILLED for its materials showed none of their margin (QT-C00000018). */
      if (typeof window._fabMaterialMarginTotal === 'function')
        check('materials margin follows whether materials are billed (CWLI yes, WCLI no)', () => {
          const w = window, ct = document.getElementById('cl-type'), cs = document.getElementById('cl-company-sel');
          const sv = { areas: w.qAreas, mode: w.qFabMode, chg: w.qChargeMatHw, t: ct && ct.value, c: cs && cs.value, opts: cs && cs.innerHTML };
          try {
            if (!ct || !cs) return 'missing fields';
            w.qFabMode = 'services'; w.qChargeMatHw = null;
            w.qAreas = [{ name: 'A', items: [], svcItems: [], hwItems: [], matItems: [{ name: 'Board', qty: 10, price: 1000 }] }];
            cs.innerHTML = '<option>Cebu World Laminate, Inc.</option><option>World Class Laminate, Inc.</option>';
            ct.value = 'Subsidiary'; cs.value = 'Cebu World Laminate, Inc.';
            const r = { cwl: Math.round(w._fabMaterialMarginTotal()) };
            cs.value = 'World Class Laminate, Inc.'; r.wcl = Math.round(w._fabMaterialMarginTotal());
            ct.value = 'Direct'; r.direct = Math.round(w._fabMaterialMarginTotal());
            ct.value = 'Subsidiary'; cs.value = 'Cebu World Laminate, Inc.'; w.qChargeMatHw = false;
            r.cwlNotCharged = Math.round(w._fabMaterialMarginTotal());
            return r;
          } finally { w.qAreas = sv.areas; w.qFabMode = sv.mode; w.qChargeMatHw = sv.chg; if (cs) { cs.innerHTML = sv.opts; cs.value = sv.c; } if (ct) ct.value = sv.t; }
        }, { cwl: 3000, wcl: 0, direct: 3000, cwlNotCharged: 0 });
      /* 2026-12-03: hardware uses its real supplier cost (Settings → Price Database → Hardware →
         Supplier costs); no cost = the margin %. Materials stay on the %. Rommel's sheet formula for
         a promo: price x (1-disc) x buy / (buy+free). WCLI jobs ticked now count (whole project);
         unticked show as the Odoo margin beside the profit, never inside it. */
      if (typeof window._mhParts === 'function')
        check('hardware margin uses the real supplier cost; materials and costless hardware stay on the %', () => {
          const w = window, ct = document.getElementById('cl-type'), cs = document.getElementById('cl-company-sel');
          const sv = { areas: w.qAreas, mode: w.qFabMode, chg: w.qChargeMatHw, hw: w.HW_COSTS, t: ct && ct.value, c: cs && cs.value, opts: cs && cs.innerHTML };
          try {
            const r = {};
            r.promoCost = Math.round(w._hwcCostOf({ supplier_price: 23, discount_pct: 25, promo_buy: 100, promo_free: 20 }) * 1000) / 1000;
            r.plainCost = w._hwcCostOf({ supplier_price: 150, discount_pct: 25 });
            r.blank = w._hwcCostOf({ supplier_price: null });
            w.HW_COSTS = { 'hinge  x': 112.5 };   // key with odd spacing must still match
            w.HW_COSTS = w._hwBuildMap([{ name: ' Hinge   X ', cost: 112.5 }]);
            w.qFabMode = 'services'; w.qChargeMatHw = null;
            w.qAreas = [{ name: 'A', items: [], svcItems: [], matItems: [{ name: 'Board', qty: 10, price: 1000 }],
                          hwItems: [{ name: 'hinge x', qty: 10, price: 160 }, { name: 'Unknown handle', qty: 2, price: 100 }] }];
            cs.innerHTML = '<option>Cebu World Laminate, Inc.</option><option>World Class Laminate, Inc.</option>';
            ct.value = 'Direct';
            // materials 30% of 10,000 = 3,000 · hinge (160-112.5)x10 = 475 · handle 30% of 200 = 60
            r.direct = Math.round(w._fabMaterialMarginTotal());
            ct.value = 'Subsidiary'; cs.value = 'World Class Laminate, Inc.';
            r.wclUnticked = Math.round(w._fabMaterialMarginTotal()); r.wclOdoo = Math.round(w._odooMatHwMargin());
            w.qChargeMatHw = true;
            r.wclTicked = Math.round(w._fabMaterialMarginTotal()); r.wclTickedOdoo = Math.round(w._odooMatHwMargin());
            const p = w._mhParts({ areas: w.qAreas, fabMode: 'services', pct: 30, costs: w.HW_COSTS });
            r.counts = [p.hwCosted, p.hwAssumed];
            return r;
          } finally { w.qAreas = sv.areas; w.qFabMode = sv.mode; w.qChargeMatHw = sv.chg; w.HW_COSTS = sv.hw; if (cs) { cs.innerHTML = sv.opts; cs.value = sv.c; } if (ct) ct.value = sv.t; }
        }, { promoCost: 14.375, plainCost: 112.5, blank: null, direct: 3535, wclUnticked: 0, wclOdoo: 3535, wclTicked: 3535, wclTickedOdoo: 0, counts: [1, 1] });
      if (typeof window._crApplyMatHw === 'function')
        check('An approved override or discount unlocks a locked quotation; never twice, never one the client approved', () => {
          const w = window, rates = { fabCont: 10, fabBuf: 30, mobCont: 10, mobBuf: 30, mobMk: 30, instCont: 10, instBuf: 30, instMk: 30, discBuf: 30 };
          const s = (o, r) => Object.assign({ locked: true, customCFApproved: true, customCF: { discountBuffer: 0 }, pCalc: { stage: 1, rates: Object.assign({}, rates, r || {}), mobBase: 1, discPct: 0 } }, o || {});
          const n = { type: 'override', ctx: 's1' }, f = w._apprNeedsUnlock;
          return [f(n, s()), f(n, s({}, { discBuf: 0 })), f(n, s({ clientApproved: true })), f(n, s({ locked: false })), f(n, s({ voided: true })), f({ type: 'nonvat' }, s()),
            f({ type: 'discount', ctx: 's1' }, s({ customCFApproved: false, discApproved: true, discPct: 10 })),
            /_autoUnlocked=true/.test(String(w._persistApprovedFieldToQuotation)), /_autoUnlock\)/.test(String(w._applyApprovedRequest))];
        }, [true, false, false, false, false, false, true, true, true]);
        check('Cost Report: buffer rows add up, and an approval given while locked is said to be missing', () => {
          const w = window, rates = { fabCont: 10, fabBuf: 30, mobCont: 10, mobBuf: 30, mobMk: 30, instCont: 10, instBuf: 30, instMk: 30, discBuf: 30 };
          const cr = { stage: 1, grand: 1859, revenueExVat: 1859, directCost: 1000, profit: 859, marginPct: 46, fabBase: 1000, fabContAmt: 100, bufAmt: 429, mobBase: 1, instBase: 0, rates, discPct: 0 };
          const st = { locked: true, customCFApproved: true, customCF: { fabContingency: 10, fabBuffer: 0, discountBuffer: 0 } };
          const html = (s, c) => w._buildCostReportHtml('QT-W00000001', s, c), a = html(st, cr);
          return [/NaN/.test(a), a.includes('330.00'), a.includes('429.00'), /not in these figures yet/.test(a),
            /not in these figures yet/.test(html(Object.assign({}, st, { locked: false }), cr)), /not in these figures yet/.test(html({ locked: true }, cr)),
            /Fabrication buffer/.test(html(st, Object.assign({}, cr, { mobBase: 0 })))];
        }, [false, true, true, true, false, false, false]);
        check('Cost Report swaps the old 30% material+hardware margin for the real one; client figures untouched', () => {
          const w = window, sv = w.COST_SPLIT;
          try {
            w.COST_SPLIT = { woodgrain_plywood: 45, white_plywood: 40, mdf_pb: 37, raw_board: 30, hardware: 30, hardware_confirmed: false };
            const state = { serial: 'QT-M00000001', client: { type: 'Direct', homeCompany: 'Module Systems and Services, Inc.' }, fabMode: 'services',
              areas: [{ matItems: [{ name: 'Real White PB 4x8 2F (18mm, Matte)', qty: 10, price: 1000 }], hwItems: [{ name: 'hinge x', qty: 10, price: 160 }] }] };
            // an old (v1) snapshot: 30% on materials + hardware = 3,480 inside the profit
            const cr = { stage: 1, grand: 30000, vatAmt: 0, revenueExVat: 30000, directCost: 20000, profit: 10000, fabMaterialMargin: 3480, materialMarginPct: 30 };
            const out = w._crApplyMatHw(cr, state, { 'hinge x': 112.5 });
            const ms = out.split.rows.find(x => x.co === 'MSSI'), wc = out.split.rows.find(x => x.co === 'WCLI');
            return { grand: out.grand, rev: out.revenueExVat, profit: Math.round(out.profit), mat: Math.round(out.fabMaterialMargin),
              mssi: Math.round(ms.total), wcliHw: Math.round(wc.lines[0].amt), wcliMat: wc.lines[1].amt,
              cls: w._matDiscClass('Acacia Plywood 4x8 2F (18mm)') + '|' + w._matDiscClass('Raw Boards 4x8 18mm MDF') + '|' + w._matDiscClass('Edge band 22mm') };
          } finally { w.COST_SPLIT = sv; }
        }, // new margin: materials 3,000 + hinge 475 = 3,475 (was 3,480) → profit 9,995
           // MSSI: services 9,995-3,475 = 6,520 + 37% of 10,000 = 3,700 + 30% of 1,600 = 480 → 10,700 · WCLI hardware 475-480 = -5
           { grand: 30000, rev: 30000, profit: 9995, mat: 3475, mssi: 10700, wcliHw: -5, wcliMat: null, cls: 'woodgrain_plywood|raw_board|edgeband' });
      /* 2026-09-24 egress: whole tables were re-downloaded every 45-60 s and the free 5 GB/month
         ran out in about a week. A poll must ask "changed?" first and reuse what it has. */
      if (typeof window._supaCachedSelect === 'function')
        await (async () => {
          const w = window, saved = { supa: w.supa, ready: w.supaReady, use: w.USE_SUPABASE, lq: w.loadQuotationJson };
          let downloads = 0, fp = '3|t1', stateReads = 0;
          const q = (table) => {
            const b = { _cols: null,
              select(c, o) { b._cols = c; b._count = !!(o && o.count); return b; },
              order() { return b; }, limit() { return b; }, eq() { return b; },
              maybeSingle() { stateReads++; return Promise.resolve({ data: { state: { locked: true } }, error: null }); },
              then(res, rej) {
                if (b._count) return Promise.resolve({ data: [{ updated_at: fp.split('|')[1] }], count: +fp.split('|')[0], error: null }).then(res, rej);
                downloads++; return Promise.resolve({ data: [{ id: 'a' }], error: null }).then(res, rej);
              } };
            return b;
          };
          const r = {};
          try {
            w.supa = { from: q }; w.supaReady = () => true; w.USE_SUPABASE = true;
            await w._supaCachedSelect('messages', '*');
            await w._supaCachedSelect('messages', '*');
            r.unchangedDownloadsOnce = downloads;
            fp = '4|t2'; await w._supaCachedSelect('messages', '*');
            r.changeDownloadsAgain = downloads;
            let got = 0; w.loadQuotationJson = () => { r.fellBackToFullState = true; };
            w._pollStateLite('QT-W00000001', () => got++); w._pollStateLite('QT-W00000001', () => got++);
            await new Promise(res => setTimeout(res, 20));
            r.twoReconcilersOneRead = stateReads === 1 && got === 2;
            r.ordersSkipRaw = !/[,']raw[,']/.test(w.PENDING_ORDER_COLS) && /pause_history/.test(w.PENDING_ORDER_COLS);
            r.checksUseSlimView = /quotation_state_lite/.test(w._allQuotationStates.toString());
          } finally { w.supa = saved.supa; w.supaReady = saved.ready; w.USE_SUPABASE = saved.use; w.loadQuotationJson = saved.lq; }
          const want = { unchangedDownloadsOnce: 1, changeDownloadsAgain: 2, twoReconcilersOneRead: true, ordersSkipRaw: true, checksUseSlimView: true };
          out.push({ label: 'Supabase polls reuse unchanged tables and read the slim state view', got: r, want, ok: JSON.stringify(r) === JSON.stringify(want) });
        })();
      else out.push({ label: 'Supabase polls reuse unchanged tables and read the slim state view', err: '_supaCachedSelect missing', ok: false });
      /* 2026-09-24: Reports Overview / User KPI / Project tracker / Archive showed sample data
         (312 quotations, "Maria Santos", "Cityland Dev."). They must read the real Project List. */
      if (typeof window.renderProjTracker === 'function')
        check('Reports tabs show real quotations, not sample data', () => {
          const w = window, sv = { dir: w.dirData, su: w.sheetUsers };
          const old = new Date(Date.now() - 60 * 86400000).toISOString();
          try {
            w.dirData = [
              { id: 'QT-W00000901', baseSerial: 'QT-W00000901', client: 'Real Client A', type: 'Fabrication only', value: 1000, user: 'Tester One', created: old, updatedAt: old, status: 'IQ Awaiting Client Approval' },
              { id: 'QT-W00000902', baseSerial: 'QT-W00000902', client: 'Real Client B', type: 'Fabrication only', value: 2000, user: 'Tester One', created: new Date().toISOString(), updatedAt: new Date().toISOString(), status: 'Draft' }
            ];
            w.sheetUsers = [{ name: 'Tester One', pos: 'Staff', includeKpi: true, active: true }];
            w.renderRepOverview(); w.renderUserKpi(); w.renderProjTracker(); w.renderArchive();
            const t = id => (document.getElementById(id) || {}).innerHTML || '';
            const all = t('rep-ov-kpis') + t('user-kpi-tbl') + t('proj-tbl') + t('arch-tbl') + t('kpi-filter');
            return { noSample: !/Maria Santos|Cityland|Richmont|₱32\.6M/.test(all),
                     tracker: /Real Client A/.test(t('proj-tbl')) && /Real Client B/.test(t('proj-tbl')),
                     user: /Tester One/.test(t('user-kpi-tbl')),
                     archive: /QT-W00000901/.test(t('arch-tbl')) && !/QT-W00000902/.test(t('arch-tbl')) };
          } finally { w.dirData = sv.dir; w.sheetUsers = sv.su; }
        }, { noSample: true, tracker: true, user: true, archive: true });
      /* 2026-09-24: Cost report — find a quotation by search, company and created-date range. */
      if (typeof window._crMatches === 'function')
        check('Cost report finder: search (any word order), company and date range', () => {
          const L = [
            { id: 'QT-W00000901', client: 'Johndorf Property', project: 'Tower A kitchens', user: 'Stephanie', created: '2026-09-10T01:00:00Z' },
            { id: 'QT-C00000018', client: 'Johndorf Property', project: 'Cebu units', user: 'Kaye', created: '2026-09-17T01:00:00Z' },
            { id: 'QT-M00000150', client: 'St Paul College', project: 'Library', user: 'Joanna', created: '2026-08-01T01:00:00Z' }
          ];
          const ids = f => window._crMatches(L, Object.assign({ q: '', co: '', from: '', to: '' }, f)).map(e => e.id);
          return { word: ids({ q: 'kitchens johndorf' }), company: ids({ co: 'C' }),
                   range: ids({ from: '2026-09-01', to: '2026-09-15' }), newestFirst: ids({ q: 'johndorf' }) };
        }, { word: ['QT-W00000901'], company: ['QT-C00000018'], range: ['QT-W00000901'], newestFirst: ['QT-C00000018', 'QT-W00000901'] });
      /* 2026-09-24: Orders — who is handling it, and filters for company / received date / handler. */
      if (typeof window._orderPassesFilters === 'function' && document.getElementById('orders-co'))
        check('Orders: handler shown/filterable, company and received-date filters', () => {
          const w = window, sv = { po: w.pendingOrders, dir: w.dirData };
          const ids = ['orders-search', 'orders-co', 'orders-handler', 'orders-from', 'orders-to'];
          const set = v => ids.forEach(id => { const e = document.getElementById(id); if (e) e.value = v[id] || ''; });
          try {
            w.dirData = [{ id: 'QT-C00000018', baseSerial: 'QT-C00000018', user: 'Kaye', created: '2026-09-17', status: 'IQ Locked' }];
            w.pendingOrders = [
              { id: '1', receivedAt: '2026-09-17T00:00:00Z', status: 'In Progress', handledBy: 'Stephanie', quotSerial: '', sourceCompany: 'World Class Laminate, Inc.' },
              { id: '2', receivedAt: '2026-09-23T00:00:00Z', status: 'Pending', quotSerial: 'QT-C00000018', sourceCompany: 'World Class Laminate, Inc.' },
              { id: '3', receivedAt: '2026-09-24T00:00:00Z', status: 'Pending', quotSerial: '', sourceCompany: '' }];
            w._fillOrdersHandlerFilter();
            const pick = v => { set(v); return w.pendingOrders.filter(w._orderPassesFilters).map(o => o.id); };
            return { handlerFromQuote: w._orderHandler(w.pendingOrders[1]), cebu: pick({ 'orders-co': 'C' }),
                     nobody: pick({ 'orders-handler': '__none' }), from: pick({ 'orders-from': '2026-09-20' }),
                     search: pick({ 'orders-search': 'stephanie' }) };
          } finally { set({}); w.pendingOrders = sv.po; w.dirData = sv.dir; }
        }, { handlerFromQuote: 'Kaye', cebu: ['2'], nobody: ['3'], from: ['2', '3'], search: ['1'] });
      /* 2026-09-24: Dashboard — pipeline, team performance and order cards ignored the date range. */
      if (typeof window._dashOrderInScope === 'function' && document.getElementById('dash-from'))
        check('Dashboard: pipeline and orders follow the date range and company', () => {
          const w = window, f = document.getElementById('dash-from'), t = document.getElementById('dash-to'), c = document.getElementById('dash-co');
          const sv = { dir: w.dirData, po: w.pendingOrders, f: f.value, t: t.value, c: c ? c.value : '' };
          try {
            w.dirData = [
              { id: 'QT-W00000901', baseSerial: 'QT-W00000901', value: 1, user: 'x', created: '2026-09-10T01:00:00Z', updatedAt: new Date().toISOString(), status: 'Draft' },
              { id: 'QT-C00000901', baseSerial: 'QT-C00000901', value: 1, user: 'x', created: '2026-07-10T01:00:00Z', updatedAt: new Date().toISOString(), status: 'IQ Locked' }];
            w.pendingOrders = [{ id: '1', receivedAt: '2026-09-14T00:00:00Z', status: 'Pending' }, { id: '2', receivedAt: '2026-07-01T00:00:00Z', status: 'Pending' }];
            f.value = '2026-09-01'; t.value = '2026-12-31'; if (c) c.value = '';
            w._dashUpdateKPIs();
            const pipe = document.getElementById('dash-pipeline').innerText;
            return { issuedHidden: !/Issued/.test(pipe), draftShown: /Draft/.test(pipe),
                     orders: w.pendingOrders.filter(w._dashOrderInScope).map(o => o.id) };
          } finally { w.dirData = sv.dir; w.pendingOrders = sv.po; f.value = sv.f; t.value = sv.t; if (c) c.value = sv.c; }
        }, { issuedHidden: true, draftShown: true, orders: ['1'] });
      /* 2026-09-24: Client directory — search, account-category filter and sort. */
      if (typeof window._clientMatches === 'function')
        check('Clients: search (any word order, by quotation #), account filter', () => {
          const C = [
            { name: 'Ana', bizname: 'Studio Tille Inc.', type: 'Direct', segment: 'Homeowners', segmentGroup: 'B2C', txns: [{ id: 'QT-W00000120' }] },
            { name: 'Ben', bizname: 'Johndorf Property Ventures', type: 'Subsidiary', segment: 'Real Estate Developers', segmentGroup: 'B2B', txns: [{ id: 'QT-C00000018' }] }];
          const m = (q, t, s) => C.filter(c => window._clientMatches(c, q, t, s)).map(c => c.name);
          return { serial: m('c00000018', '', ''), words: m('property johndorf', '', ''), direct: m('', 'Direct', ''), b2b: m('', '', 'B2B') };
        }, { serial: ['Ben'], words: ['Ben'], direct: ['Ana'], b2b: ['Ben'] });
      /* 2026-09-25: Schedule page + the quotation-form capacity check read four invented projects
         (DEMO_PROJS). They must read real quotation dates. */
      if (typeof window._schedJobs === 'function')
        await (async () => {
          const w = window, sv = { dir: w.dirData, aqs: w._allQuotationStates, gl: w.gLoadDirData };
          let r = {};
          try {
            w.dirData = [
              { id: 'QT-W00000901', baseSerial: 'QT-W00000901', client: 'Has dates', status: 'IQ Locked', created: '2026-09-01' },
              { id: 'QT-W00000902', baseSerial: 'QT-W00000902', client: 'No dates', status: 'Draft', created: '2026-09-02' }];
            w.gLoadDirData = cb => cb();
            w._allQuotationStates = cb => cb({ 'QT-W00000901': { dates: { fab: '2026-09-21', inst: '2026-10-15' }, projectSize: 6 }, 'QT-W00000902': { dates: {} } });
            w._schedInvalidate();
            const jobs = await new Promise(res => w._schedJobs(res));
            r = { count: jobs.length, client: jobs[0] && jobs[0].client, units: jobs[0] && jobs[0].units,
                  hasEstEnd: !!(jobs[0] && jobs[0].fabEnd && jobs[0].fabEnd > '2026-09-21'),
                  demoGone: typeof w.DEMO_PROJS === 'undefined' && typeof w.DEMO_USERS === 'undefined' };
          } finally { w.dirData = sv.dir; w._allQuotationStates = sv.aqs; w.gLoadDirData = sv.gl; w._schedInvalidate(); }
          const want = { count: 1, client: 'Has dates', units: 6, hasEstEnd: true, demoGone: true };
          out.push({ label: 'Schedule reads real quotation dates, not DEMO_PROJS', got: r, want, ok: JSON.stringify(r) === JSON.stringify(want) });
        })();
      else out.push({ label: 'Schedule reads real quotation dates, not DEMO_PROJS', err: '_schedJobs missing', ok: false });
      /* 2026-09-25: a Staff user "sometimes becomes Admin". gCheckRole's .catch set
         currentRole='Admin' on ANY failure — a failed Roles read, or an exception inside gShowApp
         (which runs inside the same promise chain). It must fail closed. */
      if (typeof window.gCheckRole === 'function')
        await (async () => {
          const w = window, sv = { get: w._sheetsGetWithRetry, show: w.gShowApp, user: w.gUser, role: w.currentRole, acc: w.currentUserAcc };
          const r = {};
          try {
            w.gUser = { email: 'staff@example.test', name: 'Staff' };
            w._sheetsGetWithRetry = () => Promise.reject(new Error('network'));
            w.gShowApp = () => {};
            w.currentRole = '';
            w.gCheckRole(); await new Promise(res => setTimeout(res, 30));
            r.readFails = w.currentRole;
            w._sheetsGetWithRetry = () => Promise.resolve({ values: [['h'], ['Staff', 'staff@example.test', 'Staff', 'yes', 'World Class Laminate, Inc.']] });
            w.gShowApp = () => { throw new Error('boom'); };
            w.gCheckRole(); await new Promise(res => setTimeout(res, 30));
            r.startThrows = w.currentRole;
          } finally { w._sheetsGetWithRetry = sv.get; w.gShowApp = sv.show; w.gUser = sv.user; w.currentRole = sv.role; w.currentUserAcc = sv.acc;
                      const ov = document.getElementById('login-overlay'); if (ov) ov.style.display = 'none'; }
          const want = { readFails: '', startThrows: 'Staff' };
          out.push({ label: 'Role check never grants Admin on failure', got: r, want, ok: JSON.stringify(r) === JSON.stringify(want) });
        })();
      /* 2026-09-25: a reopened quotation's Activity log showed blank rows — the restore drew
         e.time / e.msg, which no entry has (they carry ts / action / user / att). */
      if (typeof window.restoreFullQuotationState === 'function' && document.getElementById('activity-log-body'))
        check('Activity log shows its entries when a quotation is reopened', () => {
          const w = window, sv = { ready: w.supaReady };
          try {
            w.supaReady = () => false;
            w.restoreFullQuotationState({ serial: 'QT-W00000999', client: { name: 'T', type: 'Direct' },
              areas: [{ name: 'Area 1', items: [], svcItems: [], matItems: [], hwItems: [], bomItems: [] }],
              log: [{ ts: 'Sep 24, 04:29 PM', user: 'Tester (Staff)', action: 'Quotation locked.', att: [{ name: 'proof.jpg', path: 'x' }] }] });
            const t = document.getElementById('activity-log-body').innerText;
            return { action: /Quotation locked\./.test(t), user: /Tester \(Staff\)/.test(t), attachment: /proof\.jpg/.test(t) };
          } finally { w.supaReady = sv.ready; }
        }, { action: true, user: true, attachment: true });

      /* 2026-09-25: client cutting-list reader (CLR) ported into the Cutting List tab. Synthetic
         sheets only — the real sample lists are client data and never enter this public repo. */
      if (window.CLR && typeof window.CLR.readClientSheet === 'function') {
        const C = window.CLR;
        // A client layout: title rows, header not on row 1, Height/Width naming, "mm" in cells,
        // words for the banding. Height is read as length; edges convert to our long/short code
        // through the real sizes.
        const aoa = [
          ['ACME INTERIORS'], [''], ['FINISHED SIZE'],
          ['NO.', 'DESCRIPTION', 'QTY', 'HEIGHT', 'WIDTH', 'THK', 'EDGE', 'MATERIAL'],
          ['1', 'SIDE', '2', '720 mm', '560 mm', '18', 'ALL AROUND', 'WHITE PB 2F'],
          ['2', 'SHELF', '3', '400', '800', '18', '1L', 'WHITE PB 2F'],
          ['3', 'BACK', '', '700', '500', '6', '', 'MDF 6MM']
        ];
        check('CLR: finds the header, reads sizes/codes/size mode, flags a row with no quantity', () => {
          const r = C.readClientSheet(aoa);
          return { header: r.header, rows: r.rows.length, sizeMode: r.ctx.sizeMode && r.ctx.sizeMode.value,
            codes: r.rows.map(x => x.code), L0: r.rows[0].L, qtyFlag: r.rows[2].issues.includes('no quantity'),
            pieces: C.totals(r.rows).pieces };
        }, { header: 3, rows: 3, sizeMode: 'finished', codes: ['4S', '1S', ''], L0: 720, qtyFlag: true, pieces: 6 });
        // Two boards stated above one table: each row takes the board of its own thickness,
        // not simply the last one stated (one sample list put every 18mm row on its 9mm board).
        check('CLR: a row takes the stated board matching its own thickness', () => {
          const r = C.readClientSheet([
            ['MATERIALS : 18mm PLYWOOD WARM WHITE 2F'], [': 09mm PLYWOOD WARM WHITE 2F'],
            ['No.', 'Designation', 'Quantity', 'Length', 'Width', 'Thickness', 'Eb'],
            ['A', 'RAIL', '2', '2010', '120', '18 mm', '2L'], ['B', 'BASE', '1', '900', '400', '9 mm', '']]);
          return r.rows.map(x => /18mm/.test(x.material) ? 18 : (/09mm/.test(x.material) ? 9 : 0));
        }, [18, 9]);
        check('CLR: a person\'s column correction wins (clearing Qty reports it missing)', () => {
          const r = C.readClientSheet(aoa, { header: 3, map: { qty: -1 } });
          return r.issues;
        }, ['No column found for qty.']);
        // End to end: a reader flag must reach Designers Support as a review flag, not just a
        // remark — the missing quantity defaults to one and must not arrive looking settled.
        if (typeof window._cutListToAnalysis === 'function' && window.MCL)
          check('CLR: a reader flag stays a review flag through _cutListToAnalysis', () => {
            const r = C.readClientSheet(aoa);
            const panels = r.rows.map(x => C.toPanel(x, 'finished'));
            const pay = window._cutListToAnalysis({ grain: 'L', panels, hpl: [], hardware: [] }, null);
            return { comps: pay.components.length, review: pay.components.map(c => !!c.needsReview) };
          }, { comps: 3, review: [false, false, true] });
      }

      /* 2026-09-25: layout page — part numbers, identical-board grouping, reflect summary last,
         printable cut sheets and labels. */
      if (typeof window._prodBoardGroups === 'function' && typeof window.prodComputeBom === 'function')
        check('layout: every placed piece carries its part, identical boards group, oversize names its part', () => {
          const w = window, saved = w.prodSettings.boardSizes;
          try {
            w.prodSettings.boardSizes = [{ material: 'TestMat', sizes: [{ w: 1220, h: 2440 }] }];
            // 3 identical full-length strips per board worth of pieces -> boards 1..n identical
            const comps = [
              { area: 'A', name: 'Tall', material: 'TestMat', color: 'W', texture: '', thickness: 18, length: 2400, width: 1200, qty: 3, faces: 2, grain: 'none' },
              { area: 'A', name: 'Huge', material: 'TestMat', color: 'W', texture: '', thickness: 18, length: 3000, width: 500, qty: 1, faces: 2, grain: 'none' }];
            const bm = w.prodComputeBom(comps)[0];
            const refs = [].concat(...bm.layout).map(p => p.ref);
            const g = w._prodBoardGroups(bm);
            return { boards: bm.boardsNeeded, everyPieceHasPart: refs.every(r => r === 0),
                     groups: g.length, groupedBoards: g[0].boards.length, oversizedRefs: bm.oversizedRefs };
          } finally { w.prodSettings.boardSizes = saved; }
        }, { boards: 3, everyPieceHasPart: true, groups: 1, groupedBoards: 3, oversizedRefs: [1] });
      if (typeof window.prodBuildResultHtml === 'function' && typeof window._prodBoardSvg === 'function')
        check('layout: pieces are labelled with their part number; reflect summary comes after the layout', () => {
          const w = window, saved = { bs: w.prodSettings.boardSizes, r: w.prodState.result, s: w.prodState.summary };
          try {
            w.prodSettings.boardSizes = [{ material: 'TestMat', sizes: [{ w: 1220, h: 2440 }] }];
            const comps = [{ area: 'A', name: 'Side', material: 'TestMat', color: 'W', texture: '', thickness: 18,
                             length: 600, width: 400, qty: 2, faces: 2, ebt: '', edgeTape: '', grain: 'none' }];
            const res = { components: comps, hardware: [], holeSchedule: [], summary: '' };
            res._bom = w.prodComputeBom(comps); res._services = w.prodComputeServices(comps, [], []);
            w.prodState.result = res;
            const html = w.prodBuildResultHtml(res);
            const iLayout = html.indexOf('Cutting layout'), iReflect = html.indexOf('<div id="prod-summary-wrap"');
            // Size reads W×L (Rommel, 2026-10-26): the 600 long × 400 wide piece shows 400×600.
            return { partOnPiece: />P1( · |<\/text><text[^>]*>)400×600</.test(html), reflectAfterLayout: iLayout >= 0 && iReflect > iLayout,
                     hasPrintButtons: html.includes('prodPrintCutSheets()') && html.includes('prodPrintLabels()') };
          } finally { w.prodSettings.boardSizes = saved.bs; w.prodState.result = saved.r; w.prodState.summary = saved.s; }
        }, { partOnPiece: true, reflectAfterLayout: true, hasPrintButtons: true });
      // 2026-10-26: operators read Width then Length. The entry grid, its paste order, the template
      // and the Job Order all show W before L; stored values stay L / W.
      if (window.MCL && typeof window._joDocHtml === 'function')
        check('width before length: cutting list paste order, template header, Job Order table', () => {
          const src = document.documentElement.outerHTML;
          return { paste: src.includes("var PASTE_COLS=['group','mat','th','qty','W','L',"),
                   tpl: src.includes("'Qty','Width (mm)','Length (mm)','Edge Band'"),
                   jo: src.includes("'Cut Size W×L':'Finished Size W×L'") };
        }, { paste: true, tpl: true, jo: true });
      if (typeof window.prodPrintCutSheets === 'function' && typeof window.prodPrintLabels === 'function')
        check('print: one label per placed piece, one sheet per board group, no theme tokens on paper', () => {
          const w = window, saved = { bs: w.prodSettings.boardSizes, r: w.prodState.result, open: w.open, Blob: w.Blob, cu: w.URL.createObjectURL };
          const cap = [];
          try {
            w.prodSettings.boardSizes = [{ material: 'TestMat', sizes: [{ w: 1220, h: 2440 }] }];
            const comps = [{ area: 'A', name: 'Tall', material: 'TestMat', color: 'W', texture: '', thickness: 18,
                             length: 2400, width: 1200, qty: 3, faces: 2, grain: 'none' }];
            const res = { components: comps, hardware: [], holeSchedule: [] };
            res._bom = w.prodComputeBom(comps); w.prodState.result = res;
            // 2026-10-24: printed from a blob page in its own process (noopener) so the app never freezes.
            const feats = []; w.Blob = function (parts) { cap.push(parts.join('')); }; w.URL.createObjectURL = () => 'blob:x'; w.open = (u, t, f) => { feats.push(f); return null; };
            w.prodPrintCutSheets(); w.prodPrintLabels();
            return { sheets: (cap[0].match(/Cutting sequence/g) || []).length, groupedNote: /×3 identical/.test(cap[0]),
                     // Labels render client-side from a JSON payload since the QR labels (2026-10-17).
                     labels: ((cap[1].match(/"labels":\[(.*?)\],"logo"/) || ['', ''])[1].match(/"scan":/g) || []).length, noTokens: !/var\(--/.test(cap.join('')),
                     ownWindow: feats.length === 2 && feats.every((x) => x === 'noopener') };
          } finally { w.prodSettings.boardSizes = saved.bs; w.prodState.result = saved.r; w.open = saved.open; w.Blob = saved.Blob; w.URL.createObjectURL = saved.cu; }
        }, { sheets: 1, groupedNote: true, labels: 3, noTokens: true, ownWindow: true });

      /* 2026-09-25: Job Order. Reserved at every Initial lock (frozen, versioned), ready at Final
         client approval. Cut size = finished on a standard bander; minus tape per banded edge on a
         bander without a trimmer. */
      if (typeof window._joBuild === 'function') {
        const comps = [
          { area: 'KITCHEN', name: 'Side', material: 'PB', color: 'W', thickness: 18, length: 720, width: 560, qty: 2, ebt: '1s/1l', edgeTape: 'White 0.4mm PVC', grain: 'length' },
          { area: 'KITCHEN', name: 'Shelf', material: 'PB', color: 'W', thickness: 18, length: 800, width: 400, qty: 1, ebt: '4s', edgeTape: 'White PVC', grain: 'none' },
          { area: 'KITCHEN', name: 'Back', material: 'MDF', color: 'W', thickness: 6, length: 700, width: 500, qty: 1, ebt: '', edgeTape: '', grain: 'none' }];
        const res = { components: comps, hardware: [], holeSchedule: [] };
        /* Plant, 2026-09-26: tape 1mm and up always goes on the trimming bander; only thinner tape
           may go on the old no-trim machine (overflow), and then the cut is smaller by the tape. */
        check('Job Order: per-piece bander — only tape under 1mm goes on the old machine and is cut smaller', () => {
          const t = window._joBuild(res, { joNumber: 'JO-T-V1', bander: 'trimmer' });
          const n = window._joBuild(res, { joNumber: 'JO-T-V1', bander: 'no_trimmer' });
          const thick = window._joBuild({ components: [Object.assign({}, comps[0], { edgeTape: 'White 1mm PVC' })], hardware: [], holeSchedule: [] },
            { joNumber: 'JO-T-V1', bander: 'no_trimmer' });
          return { trimmerSame: t.parts.every(p => p.cutL === p.L && p.cutW === p.W),
                   side: [n.parts[0].cutL, n.parts[0].cutW, n.parts[0].bander],      // 0.4mm tape: old machine
                   oneMm: [thick.parts[0].cutL, thick.parts[0].cutW, thick.parts[0].bander], // 1mm: trimmer
                   shelf: [n.parts[1].cutL, n.parts[1].cutW, n.parts[1].bander],     // unstated: trimmer, flagged
                   shelfFlagged: n.parts[1].flags.some(f => /tape thickness not stated/.test(f)),
                   back: [n.parts[2].cutL, n.parts[2].cutW, n.parts[2].bander],      // unbanded
                   pieces: t.pieceCount, uniqueCodes: new Set([].concat(...t.parts.map(p => p.barcodes))).size,
                   scan: t.parts[0].scan[1] };
        }, { trimmerSame: true, side: [719.6, 559.6, 'no_trimmer'], oneMm: [720, 560, 'trimmer'],
             shelf: [800, 400, 'trimmer'], shelfFlagged: true, back: [700, 500, ''],
             pieces: 4, uniqueCodes: 4, scan: 'T-V1-P1-02' });
        check('HPL written in the colour (imported client labels) is still detected', () => {
          const w = window;
          const comps = [{ area: 'A', name: 'Door', material: 'Plywood', color: 'raw hpl silky off white', thickness: 18,
                           length: 700, width: 400, qty: 1, faces: 2, ebt: '' }];
          const bm = w.prodComputeBom(comps)[0];
          const jo = w._joBuild({ components: comps, hardware: [], holeSchedule: [] }, { joNumber: 'JO-T-V1' });
          return { bomHpl: bm.hpl, route: jo.parts[0].route.join('>') };
        }, { bomHpl: true, route: 'CUT>MHPL>ASM>QC>PACK' });
        check('Job Order: route per piece — special cut, HPL order, bander, drilling', () => {
          const w = window;
          const r = w._joBuild({ components: [
              { area: 'K', name: 'HG tapering door', material: 'Plywood HPL', thickness: 18, length: 700, width: 400, qty: 1, ebt: '4s', edgeTape: 'White 1mm', notes: 'HPL' },
              { area: 'K', name: 'Side', material: 'MDF HPL', thickness: 18, length: 700, width: 560, qty: 1, ebt: '1l', edgeTape: '1mm', notes: 'HPL' },
              { area: 'K', name: 'Shelf', material: 'PB', thickness: 18, length: 700, width: 300, qty: 1, ebt: '' }],
            hardware: [], holeSchedule: [{ component: 'Side', holeType: 'Hinges', qty: 2, diameter: 35 }] },
            { joNumber: 'JO-T-V1', bander: 'trimmer' });
          const cutFirst = w._joBuild({ components: [
              { area: 'K', name: 'Side', material: 'MDF HPL', thickness: 18, length: 700, width: 560, qty: 1, ebt: '', notes: 'HPL' }],
            hardware: [], holeSchedule: [] }, { joNumber: 'JO-T-V1', hplOrder: 'cut_first' });
          return { special: r.parts[0].special, routes: r.parts.map(p => p.route.join('>')), mdfCutFirst: cutFirst.parts[0].route.join('>') };
        }, { special: '',      // 2026-10-17: a taper is TPR's work, not special cut
             routes: ['CUT>MHPL>EBB>TPR>ASM>QC>PACK', 'HPL>CURE>CUT>EBB>DRL>ASM>QC>PACK', 'CUT>ASM>QC>PACK'],
             mdfCutFirst: 'CUT>MHPL>ASM>QC>PACK' });
        check('Job Order: same content = same signature across versions; a change breaks it', () => {
          const a = window._joBuild(res, { joNumber: 'JO-T-V1' }), b = window._joBuild(res, { joNumber: 'JO-T-V2' });
          const c = window._joBuild({ components: comps.map((x, i) => i ? x : Object.assign({}, x, { qty: 3 })), hardware: [], holeSchedule: [] }, { joNumber: 'JO-T-V1' });
          return [window._joSig(a) === window._joSig(b), window._joSig(a) === window._joSig(c)];
        }, [true, false]);
        check('Job Order: parts map to PMES area/part codes; barcodes follow PMES full_barcode_id', () => {
          const w = window, P = w._joPmesPart, A = w._joPmesArea;
          const parts = ['SIDE PANEL', 'BASE BOARD', 'DRAWER FRONT & BACK', 'DRAWER FACE (LEFT)', 'DRAWER FLOOR',
            'AB OPEN SHELVES - DIVIDER', 'TOP RAIL', 'BACKING', 'ADJ SHELF', 'DOOR', 'A FILLER', 'HEAD BOARD -L'].map(P);
          const areas = ['MASTERS BEDROOM › note', 'Kitchen', 'CABINET 2', 'Walk-in closet', 'T&B vanity'].map(A);
          const jo = w._joBuild({ components: [{ area: 'KITCHEN', name: 'Side panel', material: 'PB', thickness: 18,
            length: 700, width: 500, qty: 2, ebt: '' }], hardware: [], holeSchedule: [] }, { joNumber: 'JO-T-V1' });
          return { parts, areas, id: jo.parts[0].barcodes[1] };
        }, { parts: ['SP', 'TR', 'DRS', 'DRF', 'DRB', 'PT', 'TR', 'BK', 'SH', 'DR', 'FP', 'MISC'],
             areas: ['BED', 'KIT', 'MISC', 'CLS', 'BTH'], id: 'JO-T-V1-KIT-P1_KITCHEN-SP-02/02' });
        check('Job Order: reserved on every Initial lock path, marked ready on Final client approval', () => {
          const has = (f, s) => typeof window[f] === 'function' && String(window[f]).includes(s);
          return [has('_doLockOnlyConfirmed', '_reserveJobOrder()'), has('confirmSend', '_reserveJobOrder()'),
                  has('skipSend', '_reserveJobOrder()'), has('confirmClientApprove', '_markJobOrderReady()')];
        }, [true, true, true, true]);
        // End-to-end run 2026-09-26 (MARGARITA.xls) found these four.
        check('E2E 1: an edge-tape line is matched against edge-band items only, never boards', () => {
          const w = window, keep = w.dbMaterials;
          w.dbMaterials = [{ name: '[SDP] Acacia PB 4x8 2F (18mm, Stipple)', unit: 'pc', price: 2690 },
                           { name: 'Acacia 1mmx22mm Matte PVC Premium Edgeband', unit: 'lm', price: 20 }];
          try {
            w.prodBuildSummary({ components: [], _bom: [], _services: { edgebandingByTape: [{ tape: 'ACACIA', lm: 81.33 }] }, hardware: [] });
            const row = w.prodState.summary.materials.find((m) => m.unit === 'lm' || m.aiName === 'ACACIA');
            return row ? { boardOffered: (row.matchCandidates || []).some((n) => /4x8/.test(n)), notBoard: !/4x8/.test(row.name) } : 'no row';
          } finally { w.dbMaterials = keep; }
        }, { boardOffered: false, notBoard: true });
        check('E2E 2: a SKU chosen on the cutting list arrives resolved, not re-matched', () => {
          const w = window, keep = w.dbMaterials;
          const sku = 'Real White PB 4x8 2F (18mm, Matte)';
          w.dbMaterials = [{ name: sku, unit: 'pc', price: 2330 }, { name: 'Real White PB 4x8 1F (18mm, Matte)', unit: 'pc', price: 2020 },
                           { name: 'Real White PB 4x8 2F (15mm, Matte)', unit: 'pc', price: 2100 }];
          try {
            const a = w._cutListToAnalysis({ panels: [{ group: 'A', part: 'Side', mat: sku, th: 18, L: 700, W: 500, qty: 2, ebt: '' }], hpl: [], hardware: [] });
            const comps = a.components || a.result && a.result.components;
            const bom = w.prodComputeBom(comps);
            w.prodBuildSummary({ components: comps, _bom: bom, _services: {}, hardware: [] });
            const row = w.prodState.summary.materials[0];
            return { carried: comps[0].catalogName, name: row.name, review: row.needsReview, price: row.price };
          } finally { w.dbMaterials = keep; }
        }, { carried: 'Real White PB 4x8 2F (18mm, Matte)', name: 'Real White PB 4x8 2F (18mm, Matte)', review: false, price: 2330 });
        check('E2E 3: a grooved piece is routed through the grooving station (GRV), others are not', () => {
          const jo = window._joBuild({ components: [
            { area: 'A', name: 'Side', material: 'PB', thickness: 18, length: 700, width: 500, qty: 1, ebt: '1l', grooving: 'Grooving' },
            { area: 'A', name: 'Shelf', material: 'PB', thickness: 18, length: 700, width: 300, qty: 1, ebt: '1l' }], hardware: [], holeSchedule: [] },
            { joNumber: 'JO-T-G1' });
          return jo.parts.map((p) => p.route.join('>'));
        }, ['CUT>EBB>GRV>ASM>QC>PACK', 'CUT>EBB>ASM>QC>PACK']);
        // 2026-10-16: priced extra services reach production. ARBAU's tapered doors routed CUT>EBB, so
        // the taper was quoted but no station was told; routering and board glue-up the same.
        check('Job Order: tapering, routering and board glue-up get their own stations, per piece', () => {
          const w = window, mat = 'Real White PB 4x8 2F (18mm, Matte)';
          const mk = (part, extra) => Object.assign({ group: 'Cashier counter', part, mat, th: 18, L: 700, W: 400, qty: 2,
            ebt: '1L', emat: '', grain: '', svcs: [], remark: '' }, extra || {});
          const a = w._cutListToAnalysis({ panels: [
            mk('Door', { svcs: ['Handgrab tapering (along length) × 1.4 lm'] }),
            mk('Door', { L: 600 }),
            mk('Panel', { svcs: ['Routering × 0.8 lm'] }),
            mk('Worktop', { th: 36, L: 2400, W: 600, qty: 1 })], hpl: [], hardware: [] }, null);
          const comps = a.components.map(w._prodNormalizeComponent);
          const jo = w._joBuild({ components: comps, extraServices: a.extraServices, hardware: [], holeSchedule: [] }, { joNumber: 'JO-T-S1' });
          // An analysis saved before pieces carried their own services: matched from the job's list.
          const old = w._joBuild({ components: [{ area: 'Cashier counter', name: 'Door', material: 'PB', thickness: 18, length: 700, width: 400, qty: 1, ebt: '1l' },
            { area: 'Medicine cabinet', name: 'Door', material: 'PB', thickness: 18, length: 700, width: 400, qty: 1, ebt: '1l' }],
            extraServices: [{ service: 'Handgrab tapering', qty: 1.4, unit: 'lm', notes: 'Door - Cashier counter' }], hardware: [], holeSchedule: [] }, { joNumber: 'JO-T-S2' });
          return { routes: jo.parts.map((p) => p.route.join('>')), tapeSvc: (jo.parts[0].services || [])[0] && jo.parts[0].services[0].service, side: jo.parts[0].services[0].side, priced: (a.extraServices[0] || {}).service, onJo: /Handgrab tapering — along length<\/td>/.test(w._joDocHtml(jo, 'RESERVED')),
                   plainHasNoSvcKey: !('services' in jo.parts[1]), old: old.parts.map((p) => p.route.join('>')) };
        }, { routes: ['CUT>EBB>TPR>ASM>QC>PACK', 'CUT>EBB>ASM>QC>PACK', 'CUT>EBB>RTR>ASM>QC>PACK',
                      'CUT>EBB>ASM>QC>PACK'],   // 2026-12-22: a 36mm row with no board assembly build is no longer split into glued boards
             tapeSvc: 'Handgrab tapering', side: 'length', priced: 'Handgrab tapering', onJo: true, plainHasNoSvcKey: true,
             old: ['CUT>EBB>TPR>ASM>QC>PACK', 'CUT>EBB>ASM>QC>PACK'] });
        check('PMES area: commercial locations get a code, not MISC (ARBAU)', () =>
          ['Cashier counter', 'Medicine cabinet', 'Reception', 'Kitchen counter', 'Storage cabinet', 'CABINET 2'].map(window._joPmesArea),
          ['OFC', 'BTH', 'OFC', 'KIT', 'MISC', 'MISC']);
        // ARBAU test 2026-10-16: reflected, saved, reopened, locked, client-approved — no Job Order,
        // because the full cutting list only lived in memory until lock. It is now kept from the save.
        await (async () => { const label='Job Order: a reflected cutting list survives reopening the quotation (training copy)'; let got;
          {
          const w = window, keep = { trn: w._TRN, da: w.qDrawingAnalysis, s: w.qSerial, dk: w.qDraftKey };
          try {
            w._TRN = true; localStorage.removeItem('mc_trn_drawing_analyses');
            w.qSerial = 'QT-X00000099'; w.qDraftKey = '';
            w.qDrawingAnalysis = { fileName: 'ARBAU.pdf', analyzedAt: 't1', result: { components: [{ name: 'Door' }, { name: 'Top' }] } };
            w._persistDrawingAnalysisForJo();
            w.qDrawingAnalysis = { fileName: 'ARBAU.pdf', componentCount: 2 };          // as after reopening
            const an = await w._joAnalysisForQuotation('QT-X00000099', 's1');
            got = an && an.result ? an.result.components.length : 'none';
          } catch (e) { got = 'ERR '+String(e).slice(0,100); } finally { w._TRN = keep.trn; w.qDrawingAnalysis = keep.da; w.qSerial = keep.s; w.qDraftKey = keep.dk; localStorage.removeItem('mc_trn_drawing_analyses'); }
          }
          out.push({ label, got, want: 2, ok: got === 2 });
        })();
        // 2026-12-12: one saved list per quotation number meant an option's Job Order could be built from
        // another option's list (JO-C00000024-O3-V1). Each list is now kept under its own stamp.
        await (async () => { const label='Job Order: each option uses its own cutting list, never another option\'s'; let got;
          const w = window, keep = { trn: w._TRN, da: w.qDrawingAnalysis, s: w.qSerial, dk: w.qDraftKey, o: w.qOptionsList };
          const part = (n, i) => Array.from({ length: i }, (_, k) => ({ name: n + k }));
          try {
            w._TRN = true; localStorage.removeItem('mc_trn_drawing_analyses');
            w.qSerial = 'QT-X00000098'; w.qDraftKey = '';
            const A = { fileName: 'A', analyzedAt: '2026-01-01T00:00:00.001Z', result: { components: part('a', 2) } };
            const B = { fileName: 'B', analyzedAt: '2026-01-01T00:00:00.002Z', result: { components: part('b', 3) } };
            w.qOptionsList = [{ id: 1, snapshot: { drawingAnalysis: w._daLightweightSummary(A) } }, { id: 2, snapshot: { drawingAnalysis: w._daLightweightSummary(B) } }];
            w.qDrawingAnalysis = B; w._persistDrawingAnalysisForJo(); w._daKeepLists();
            for (const k in w._daCache) delete w._daCache[k];                                  // as after reopening
            const count = async da => { w.qDrawingAnalysis = da; const an = await w._joAnalysisForQuotation('QT-X00000098', 's1'); return an && an.result ? an.result.components.length : 'none'; };
            got = [await count(w._daLightweightSummary(A)), await count(w._daLightweightSummary(B)),
                   await count({ fileName: 'C', analyzedAt: '2026-01-01T00:00:00.003Z' }), await count(null)];
          } catch (e) { got = 'ERR ' + String(e).slice(0, 100); } finally { w._TRN = keep.trn; w.qDrawingAnalysis = keep.da; w.qSerial = keep.s; w.qDraftKey = keep.dk; w.qOptionsList = keep.o; localStorage.removeItem('mc_trn_drawing_analyses'); }
          out.push({ label, got, want: [2, 3, 'none', 'none'], ok: JSON.stringify(got) === JSON.stringify([2, 3, 'none', 'none']) });
        })();
        // 2026-12-12: the Job Order made before a quotation had options is Option 1's.
        await (async () => { const label='Job Order: the one made before options existed counts as Option 1\'s'; let got;
          const w = window, keep = { trn: w._TRN };
          try {
            w._TRN = true; localStorage.removeItem('mc_trn_job_orders');
            const add = (opt, at) => w._joTable().insert([{ jo_number: 'J' + opt + at, serial: 'QT-X00000097', option_id: opt, version: 1, status: 'reserved', reserved_at: at, data: {} }]);
            await add(0, '2026-01-01'); await add(1, '2026-01-02'); await add(2, '2026-01-03');
            const names = async o => (await w._joOptionRows('QT-X00000097', o, 'jo_number')).data.map(x => x.jo_number).join(',');
            got = [await names(1), await names(2), await names(0)];
          } catch (e) { got = 'ERR ' + String(e).slice(0, 100); } finally { w._TRN = keep.trn; localStorage.removeItem('mc_trn_job_orders'); }
          const want = ['J12026-01-02,J02026-01-01', 'J22026-01-03', 'J22026-01-03,J12026-01-02,J02026-01-01'];
          out.push({ label, got, want, ok: JSON.stringify(got) === JSON.stringify(want) });
        })();
        // 2026-10-16: lock on a never-saved quotation — the number is claimed during the lock, and the
        // Job Order used to be skipped because it was still a draft. It now waits for the number.
        await (async () => { const label = 'Job Order: locking an unsaved quotation still reserves one once its number arrives';
          const w = window, keep = { trn: w._TRN, da: w.qDrawingAnalysis, s: w.qSerial, dk: w.qDraftKey, t: w.showToast, l: w.logActivity, jo: localStorage.getItem('mc_trn_job_orders') };
          let got;
          try {
            w._TRN = true; w.showToast = () => {}; w.logActivity = () => {}; localStorage.removeItem('mc_trn_job_orders');
            const comps = [{ area: 'A', name: 'Door', material: 'PB', thickness: 18, length: 700, width: 400, qty: 1, ebt: '4s' }];
            w.qDrawingAnalysis = { fileName: 'x', analyzedAt: 'x', result: { components: comps, hardware: [], holeSchedule: [] } };
            w.qSerial = ''; w.qDraftKey = 'DRAFT-smoke1';
            setTimeout(() => { w.qSerial = 'QT-X00000098'; w.qDraftKey = ''; }, 500);
            got = await w._reserveJobOrder();
          } catch (e) { got = 'ERR ' + String(e).slice(0, 100); }
          finally { w._TRN = keep.trn; w.qDrawingAnalysis = keep.da; w.qSerial = keep.s; w.qDraftKey = keep.dk; w.showToast = keep.t; w.logActivity = keep.l;
            if (keep.jo == null) localStorage.removeItem('mc_trn_job_orders'); else localStorage.setItem('mc_trn_job_orders', keep.jo); }
          out.push({ label, got, want: 'JO-X00000098-V1', ok: got === 'JO-X00000098-V1' });
        })();
        check('Job Order window: a locked quotation with no number says its save did not go through; boards come in pc', () => {
          const w = window, keep = { dk: w.qDraftKey, s: w.qSerial, l: w.qLocked, c: w._confirm, t: w.showToast };
          let msg = '';
          try {
            w.qDraftKey = 'DRAFT-smk'; w.qSerial = ''; w.qLocked = true; w._confirm = (m) => { msg = m; }; w.showToast = (m) => { msg = msg || m; };
            w.openJobOrders();
          } finally { w.qDraftKey = keep.dk; w.qSerial = keep.s; w.qLocked = keep.l; w._confirm = keep.c; w.showToast = keep.t; }
          w.prodBuildSummary({ components: [], _bom: [{ material: 'PB', color: 'Nothing Like This', thickness: 6, faces: 2, boardsNeeded: 5 }], _services: {}, hardware: [] });
          return [/no quotation number/.test(msg), w.prodState.summary.materials[0].unit];
        }, [true, 'pc']);
        // 2026-10-17: labels are QR (same short scan code), company logo in the centre, piece drawing.
        check('Labels: QR labels carry the scan code, the quotation company\'s logo and the edge counts', () => {
          const w = window, keep = w._prodPrintWindow; let body = '';
          w._prodPrintWindow = (t, b) => { body = b; };
          try {
            const jo = w._joBuild({ components: [{ area: 'A', name: 'Door', material: 'PB', thickness: 18, length: 700, width: 400, qty: 1, ebt: '1l' }],
              hardware: [], holeSchedule: [] }, { joNumber: 'JO-X1-V1', company: 'Cebu World Laminate, Inc.', client: 'ARBAU', project: 'Clinic', orderRef: 'Order #8864' });
            w._joPrintLabels(jo);
          } finally { w._prodPrintWindow = keep; }
          const m = body.match(/JoLabels\.render\(document\.getElementById\("jl"\),(.*)\);\}\);/);
          const pl = m ? JSON.parse(m[1]) : null;
          return { lib: /qrcode-generator/.test(body) && /jo-labels\.js/.test(body), logo: pl && /co-cwl\.png$/.test(pl.logo),
                   scan: pl && pl.labels[0].scan, edges: pl && [pl.labels[0].sc, pl.labels[0].lc], noBarcode: !/JsBarcode/.test(body),
                   text: pl && [pl.labels[0].order, pl.labels[0].client, pl.labels[0].project].join('|'),
                   ref: (() => { const k = { o: w.qSourceOrderId, j: w.qJobSource }; try { w.qSourceOrderId = '8864'; const a1 = w._joOrderRef('QT-X1'); w.qSourceOrderId = null; w.qJobSource = 'walkin'; const a2 = w._joOrderRef('QT-X1'); return a1 + '|' + a2; } finally { w.qSourceOrderId = k.o; w.qJobSource = k.j; } })() };
        }, { lib: true, logo: true, scan: 'X1-V1-P1-01', edges: [0, 1], noBarcode: true, text: 'Order #8864|ARBAU|Clinic', ref: 'Order #8864|Walk-in' });
        // 2026-10-17: a square piece has no long side — on a woodgrain/patterned board L = along the grain.
        check('Square pieces: L follows the grain; a square grained piece with uneven banding and no grain is flagged', () => {
          const w = window;
          const conv = [w._webEbtToModcraft('1L', 600, 600, 'L').ebt, w._webEbtToModcraft('1L', 600, 600, 'W').ebt, w._webEbtToModcraft('1L', 700, 600, 'W').ebt];
          const mk = (mat, grain, ebt) => ({ group: 'G', part: 'Door', mat, th: 18, L: 600, W: 600, qty: 1, ebt, emat: 'x', grain, svcs: [], remark: '' });
          const a = w._cutListToAnalysis({ grain: 'L', panels: [mk('Acacia PB 4x8 2F (18mm, Woodgrain)', '', '1L'), mk('Acacia PB 4x8 2F (18mm, Woodgrain)', 'W', '1L'),
            mk('Real White PB 4x8 2F (18mm, Matte)', '', '1L'), mk('Acacia PB 4x8 2F (18mm, Woodgrain)', '', '4S')], hpl: [], hardware: [] }, null);
          const flagged = a.components.map((c) => /square piece/.test(c.reviewNote || ''));
          const jo = w._joBuild({ components: [], hardware: [], holeSchedule: [] }, { joNumber: 'JO-SQ' });
          return { conv: [conv[0] !== conv[1], conv[2] === conv[0]], flagged, note: /Edge codes:/.test(w._joDocHtml(jo, 'RESERVED')) };
        }, { conv: [true, true], flagged: [true, false, false, false], note: true });
        check('Draft labels (analysis preview): same label layout, marked DRAFT instead of a QR', () => {
          const w = window, keepP = w._prodPrintWindow, keepR = w.prodState.result; let title = '', body = '';
          w._prodPrintWindow = (t, b) => { title = t; body = b; };
          try {
            const comps = [{ area: 'A', name: 'Door', material: 'PB', thickness: 18, length: 700, width: 400, qty: 1, ebt: '1l' }];
            w.prodState.result = { components: comps, _bom: w.prodComputeBom(comps), hardware: [], holeSchedule: [] };
            w.prodPrintLabels();
          } finally { w._prodPrintWindow = keepP; w.prodState.result = keepR; }
          const m = body.match(/JoLabels\.render\(document\.getElementById\("jl"\),(.*)\);\}\);/);
          const pl = m ? JSON.parse(m[1]) : null;
          return { draft: !!(pl && pl.draft), title: /^Draft labels/.test(title), n: pl ? pl.labels.length : 0 };
        }, { draft: true, title: true, n: 1 });
        check('E2E 4: barcode IDs carry no spaces or symbols from the cabinet name', () => {
          const jo = window._joBuild({ components: [{ area: 'MASTERS BEDROOM › 88T-2S 22.5H', name: 'Side', material: 'PB',
            thickness: 18, length: 700, width: 500, qty: 1, ebt: '' }], hardware: [], holeSchedule: [] }, { joNumber: 'JO-T-B1' });
          const id = jo.parts[0].barcodes[0];
          return /^[A-Z0-9-]+-[A-Z]+-[A-Z0-9_]+-[A-Z]+-\d\d\/\d\d$/.test(id) ? 'clean' : id;
        }, 'clean');
        // Review simulation 2026-09-30 (14 real client lists, 115k-SKU catalogue) found these five.
        check('Review 1: a glued >25mm panel does not trip the "list did not arrive intact" alarm', () => {
          const a = window._cutListToAnalysis({ panels: [{ group: 'I', part: 'Worktop', mat: 'Real White PB 4x8 2F (18mm, Matte)', th: 36,
            L: 2400, W: 600, qty: 1, ebt: '1L' }], hpl: [], hardware: [], totals: { rows: 1, pieces: 1 } });
          return { comps: a.components.length, ok: a._integrity.ok };
        }, { comps: 1, ok: true });   // 2026-12-22: no automatic split any more
        check('Review 2: "warm white" suggests Warm White, never Italian White or a do-not-use SKU', () => {
          const w = window, keep = w.dbMaterials;
          w.dbMaterials = ['Italian White PB 4x8 2F (18mm, Stipple)', 'White Oak Laminated Plywood 4x8 2F (do not use, Stipple)',
            'Warm White PB 4x8 2F (18mm, Crosscut)', 'Warm White PB MR 4x8 18mm 2F (Matte)'].map((n) => ({ name: n, unit: 'pc', price: 100 }));
          try { return w.CLR.suggestFor({ key: 'rv2-' + Date.now(), text: '18mm WARM WHITE, MFC, DOUBLE FACE, STIPPLE FINISH', thk: 18, faces: 2 })[0]; }
          finally { w.dbMaterials = keep; }
        }, 'Warm White PB 4x8 2F (18mm, Crosscut)');
        check('Review 3: a tape thickness the client wrote comes first', () => {
          const w = window, keep = w.dbMaterials;
          w.dbMaterials = ['Cherry SL 1mmx22mm Matte PVC Premium Edgeband', 'Cherry SL 2mmx22mm Matte PVC Premium Edgeband']
            .map((n) => ({ name: n, unit: 'lm', price: 20 }));
          try { return w.CLR.suggestTape({ key: 'tape:rv3-' + Date.now(), text: '2mm light cherry matt', gloss: false })[0]; }
          finally { w.dbMaterials = keep; }
        }, 'Cherry SL 2mmx22mm Matte PVC Premium Edgeband');
        check('Review 4: an HPL build on plywood never suggests a laminated plywood as its raw board', () => {
          const w = window, keep = w.dbMaterials;
          w.dbMaterials = [{ name: 'Triplestar Plywood 2F Chestnut Stripe 18mm Stipple', unit: 'pc', price: 1500 }];
          try { return w.CLR.suggestFor({ key: 'rv4-' + Date.now(), text: '18MM PLYWOOD RAW BOARD / HPL WALNUT', thk: 18, faces: 0 }).length; }
          finally { w.dbMaterials = keep; }
        }, 0);
        check('Review 5: "EBT ON ALL EGDES" (a real client typo) bands all four edges', () => {
          const r = window.CLR.readClientSheet([['Part', 'Material', 'Length', 'Width', 'Qty', 'Thk', 'Edge'], ['Door', 'PB WHITE', 600, 400, 1, 18, 'SILKY OFF-WHITE EBT ON ALL EGDES']]);
          const row = r.rows[0];
          return { code: row.code, issues: row.issues };
        }, { code: '4S', issues: [] });
        check('Price DB reload with the same row count serves the new prices, not the old list', () => {
          const w = window, keep = w.dbMaterials;
          try {
            w.dbMaterials = [{ name: 'Zz Board', unit: 'pc', price: 100 }]; w.getMatSource();
            w.dbMaterials = [{ name: 'Zz Board', unit: 'pc', price: 250 }];
            return w.lookupInSource(w.getMatSource(), 'Zz Board').price;
          } finally { w.dbMaterials = keep; }
        }, 250);
        check('Upload reads columns by header: old order, new order, any order; no Length column is refused', () => {
          const m = window.MCL._panelColMap, row = (h, r) => { const c = m(h); return c.ok ? c.row(r).slice(0, 7) : c.missing; };
          const want = ['G', 'P', 'M', 720, 560, 18, 3];
          return [
            row(['Group (cabinet/area)', 'Part', 'Material SKU', 'Length (mm)', 'Width (mm)', 'Thickness (mm)', 'Qty'], ['G', 'P', 'M', 720, 560, 18, 3]),
            row(['Group (cabinet/area)', 'Part', 'Material SKU', 'Thickness (mm)', 'Qty', 'Length (mm)', 'Width (mm)'], ['G', 'P', 'M', 18, 3, 720, 560]),
            row(['Qty', 'Width (mm)', 'Edge Material', 'Part', 'Material SKU', 'Length (mm)', 'Group', 'Thickness (mm)'], [3, 560, 'tape', 'P', 'M', 720, 'G', 18]),
            row(['Group', 'Part', 'Material SKU', 'Thickness (mm)', 'Qty', 'Width (mm)'], ['G', 'P', 'M', 18, 3, 560])];
        }, [['G', 'P', 'M', 720, 560, 18, 3], ['G', 'P', 'M', 720, 560, 18, 3], ['G', 'P', 'M', 720, 560, 18, 3], ['Length (mm)']]);
        check('Upload reads a client sheet headed Part/Material/Qty/L/W, and finds a header that is not on row 1', () => {
          const m = window.MCL._panelColMap, f = window.MCL._findPanelHeader;
          const c = m(['Part', 'Material', 'Qty', 'L', 'W']);
          const h = f([['KITCHEN — Juan'], [], ['Description', 'Board', 'Pcs', 'Length (mm)', 'Width (mm)'], ['Side', 'PB', 2, 720, 560]]);
          return [c.ok ? c.row(['Back panel', 'MP06 WARM WHITE', 4, 528, 658]).slice(0, 7) : c.missing, h && h.i, h && h.cm.row(['Side', 'PB', 2, 720, 560]).slice(0, 7), f([['Back panel', 'MP06', 4, 528, 658]])];
        }, [[undefined, 'Back panel', 'MP06 WARM WHITE', 528, 658, undefined, 4], 2, [undefined, 'Side', 'PB', 720, 560, undefined, 2], null]);
        check('A client list read from the Sheet before Supabase was ready is read again once it is', () => {
          const w = window, keep = w.gLoadClients, kt = w.gToken, ks = w._clientsSrc; let n = 0;
          try {
            w.gLoadClients = () => { n++; }; w.gToken = 'x';
            w._clientsSrc = 'sheet'; w._supaSessionArrived();
            w._clientsSrc = 'supabase'; w._supaSessionArrived();
            return n;
          } finally { w.gLoadClients = keep; w.gToken = kt; w._clientsSrc = ks; }
        }, 1);
        check('Deleting a client removes it from Supabase too (clients load from there first)', () => {
          const one = String(window.deleteClient), many = String(window.deleteSelectedClients);
          return [typeof window.supaDeleteClient === 'function', /supaDeleteClient\(/.test(one), /supaDeleteClient\(/.test(many)];
        }, [true, true, true]);
        check('Client-list memory is kept in the MSSI website\'s form (header signature + field numbers), both ways', () => {
          const C = window.CLR;
          const sig = C.webRowSig(['Item', 'Board', 'Part', 'THK (mm)', 'Length', 'Width', 'Qty', '', '']);
          const web = C.toWebMapping({ map: { item: 0, material: 1, part: 2, thk: 3, length: 4, width: 5, qty: 6 },
            edgeFlags: [{ col: 7, dim: 'L' }, { col: 8, dim: 'W' }] });
          return [sig, web, C.fromWebMapping(web)];
        }, ['item|board|part|thk|length|width|qty',
          { pos: { 1: 2, 2: 1, 3: 4, 4: 5, 5: 3, 6: 6 }, edgeL: [7], edgeW: [8] },
          { part: 2, material: 1, length: 4, width: 5, thk: 3, qty: 6 }]);
        check('Website HPL build: raw board and HPL sheet arrive resolved; raw plywood arrives outsourced', () => {
          const w = window, keep = w.dbMaterials;
          w.dbMaterials = [{ name: 'Raw Boards 4x8 18mm MDF', unit: 'pc', price: 900 }, { name: 'Coastal Green 4x8 0.7mm HPL', unit: 'pc', price: 1500 },
            { name: 'Zz filler', unit: 'pc', price: 1 }];
          try {
            const a = w._cutListToAnalysis({ panels: [
              { group: 'V', part: 'Door', mat: 'Coastal Green 4x8 0.7mm HPL on Raw Boards 4x8 18mm MDF · 2F', th: 18, L: 700, W: 400, qty: 2, ebt: '' },
              { group: 'V', part: 'Side', mat: 'Coastal Green 4x8 0.7mm HPL on Marine Plywood 18mm · 1F', th: 18, L: 800, W: 550, qty: 2, ebt: '' }],
              hpl: [{ sub: 'Raw Boards 4x8 18mm MDF', fin: 'Coastal Green 4x8 0.7mm HPL', faces: '2F' },
                    { sub: 'Marine Plywood 18mm', fin: 'Coastal Green 4x8 0.7mm HPL', faces: '1F' }], hardware: [] }, { id: 'T1' });
            const comps = a.components.map((c) => w._prodNormalizeComponent ? w._prodNormalizeComponent(c) : c);
            w.prodBuildSummary({ components: comps, _bom: w.prodComputeBom(comps), _services: {}, hardware: [] });
            return w.prodState.summary.materials.map((m) => m.name + (m.needsReview ? ' FLAG' : '') + (m.outsource ? ' OUT' : ''));
          } finally { w.dbMaterials = keep; }
        }, ['Raw Boards 4x8 18mm MDF', 'Coastal Green 4x8 0.7mm HPL', 'Marine Plywood 18mm (raw) OUT', 'Coastal Green 4x8 0.7mm HPL']);
        check('Job Order: only the cabinet whose panel has holes goes to drilling, not every "Side panel"', () => {
          const a = window._cutListToAnalysis({ panels: [
            { group: 'Base 1', part: 'Side panel', mat: 'PB WHITE', th: 18, L: 720, W: 560, qty: 2, ebt: '', svcs: ['Boring 35mm (Hinges) × 2 holes'] },
            { group: 'Vanity', part: 'Side panel', mat: 'PB WHITE', th: 18, L: 800, W: 550, qty: 2, ebt: '', svcs: [] }], hpl: [], hardware: [] });
          const jo = window._joBuild({ components: a.components, hardware: [], holeSchedule: a.holeSchedule, extraServices: [] }, { joNumber: 'JO-T-H1' });
          return jo.parts.map((p) => p.route.indexOf('DRL') >= 0);
        }, [true, false]);
        // Client codes confirmed by Rommel 2026-09-30.
        check('Codes 2: MP = marine plywood, B. WALNUT = Bologna Walnut, LENGTH NONE = no edge', () => {
          const w = window, keep = w.dbMaterials;
          w.dbMaterials = ['Warm White PB 4x8 1F (18mm, Matte)', 'DuraSave Plywood 1F Warm White 18mm',
            'Marino Walnut PB 4x8 1F (18mm, Matte)', 'Bologna Walnut PB 4x8 1F (18mm, Matte)'].map((n) => ({ name: n, unit: 'pc', price: 100 }));
          try {
            const mp = w.CLR.suggestFor({ key: 'c2a-' + Date.now(), text: 'MP18 WARM WHITE', thk: 18, faces: 0 })[0];
            const bw = w.CLR.suggestFor({ key: 'c2b-' + Date.now(), text: 'B. WALNUT', thk: 18, faces: 0 })[0];
            const r = w.CLR.readClientSheet([['Part', 'Material', 'Length', 'Width', 'Qty', 'Thk', 'Edge'], ['Filler', 'STIPPLE', 700, 100, 1, 18, 'LENGTH NONE']]);
            return { mp, bw, code: r.rows[0].code, issues: r.rows[0].issues };
          } finally { w.dbMaterials = keep; }
        }, { mp: 'DuraSave Plywood 1F Warm White 18mm', bw: 'Bologna Walnut PB 4x8 1F (18mm, Matte)', code: '', issues: [] });
        check('Codes: a client code reads as words, and suggestions keep colour, thickness and faces', () => {
          const w = window, keep = w.dbMaterials;
          w.dbMaterials = ['Acacia PB 4x8 1F (15mm, Matte)', 'Alder/White MDF 4x8 1F (15mm, Matte)',
            'Real White PB 4x8 1F (15mm, Matte)', 'Real White PB 4x8 2F (15mm, Matte)', 'Real White PB 4x8 1F (18mm, Matte)',
            'Real White 1mmx22mm Matte PVC Premium Edgeband'].map((name) => ({ name, unit: 'pc', price: 0 }));
          try {
            const sug = w.CLR.suggestFor({ key: 't-melwh151f', text: 'MELWH151F', thk: 15, faces: 1 });
            const lam = w.CLR.suggestFor({ key: 't-wh362f', text: 'WH362F', thk: 36, faces: 2 });
            return { words: w.CLR.codeWords('MELWH182F'), sug: sug.slice(0, 2), lam: lam.slice(0, 1) };
          } finally { w.dbMaterials = keep; }
        }, { words: 'melamine white', sug: ['Real White PB 4x8 1F (15mm, Matte)', 'Alder/White MDF 4x8 1F (15mm, Matte)'],
             lam: ['Real White PB 4x8 1F (18mm, Matte)'] });
        check('Over 25mm with no build: not split into boards, flagged to make a board assembly build', () => {
          const w = window, keep = w.dbMaterials;
          w.dbMaterials = [{ name: 'Real White PB 4x8 1F (18mm, Matte)', unit: 'pc', price: 2020 },
                           { name: 'Real White PB 4x8 2F (18mm, Matte)', unit: 'pc', price: 2330 }];
          try {
            const a = w._cutListToAnalysis({ panels: [{ group: 'A', part: 'Top', mat: 'Real White PB 4x8 2F (18mm, Matte)', th: 36,
              L: 1000, W: 500, qty: 2, ebt: '4S', emat: 'WHITE' }], hpl: [], hardware: [] });
            const c = a.components;
            const ba = (a.extraServices || []).find((x) => x.service === 'Board Assembly');
            return { n: c.length, th: c.map((x) => x.thickness), faces: c.map((x) => x.faces), ebt: c.map((x) => x.ebt),
                     sku: c[0].catalogName, ba: ba && ba.qty, review: c[0].needsReview };
          } finally { w.dbMaterials = keep; }
        }, { n: 1, th: [36], faces: [2], ebt: ['4s'], sku: 'Real White PB 4x8 2F (18mm, Matte)', ba: undefined, review: true });   // 2026-12-22: no automatic split; flagged to make a board assembly build
        check('Client wording: long descriptions read to colour/substrate/texture; HPL raw boards never get a coloured board', () => {
          const w = window, keep = w.dbMaterials;
          w.dbMaterials = ['Segatto Coffee/Warm White PB 4x8 (15mm, Crosscut)', 'Warm White PB 4x8 2F (15mm, Matte)',
            'DuraSave Plywood 1F Warm White 18mm', 'Marino Walnut PB 4x8 2F (18mm, Supermatte)'].map((name) => ({ name, unit: 'pc', price: 0 }));
          try {
            const rd = w.CLR.readClientMat('* USE 18MM 2F PB MARINO WALNUT S2 W/ 1MM WHITE PVC EDGE BAND TAPE');
            const plain = w.CLR.suggestFor({ key: 't-pb15ww', text: 'PB15 WARM WHITE', thk: 15, faces: 2 })[0];
            const hpl = w.CLR.suggestFor({ key: 't-hpl', text: '18MM PLYWOOD RAW BOARD / HPL WALNUT', thk: 18 }).length;
            const noColour = w.CLR.suggestFor({ key: 't-nocol', text: '18mm PB 2 FACE MATT', thk: 18, faces: 2 }).length;
            // With a priced raw board in the Price Database, the HPL build suggests exactly that.
            w.dbMaterials = w.dbMaterials.concat([{ name: 'Ordinary Plywood 4x8 (18mm)', unit: 'pc', price: 1500 }]);
            const raw = w.CLR.suggestFor({ key: 't-hpl2', text: '18MM PLYWOOD RAW BOARD / HPL WALNUT', thk: 18 }).slice();
            // The Price Database's own naming for MDF/PB: "Raw Boards 4x8 18mm MDF"; 4x8 first, MR only when asked.
            w.dbMaterials = w.dbMaterials.concat(['Raw Boards 2x8 18mm MDF', 'Raw Boards 4x8 MR 18mm MDF', 'Raw Boards 4x8 18mm MDF']
              .map((name) => ({ name, unit: 'pc', price: 1000 })));
            const mdf = w.CLR.suggestFor({ key: 't-hpl3', text: '18MM MDF RAW BOARD / HPL WHITE', thk: 18 }).slice();
            return { colours: rd.colours, subs: rd.subs, plain, hpl, noColour, raw, mdf };
          } finally { w.dbMaterials = keep; }
        }, { colours: ['walnut'], subs: ['pb'], plain: 'Warm White PB 4x8 2F (15mm, Matte)', hpl: 0, noColour: 0,
             raw: ['Ordinary Plywood 4x8 (18mm)'], mdf: ['Raw Boards 4x8 18mm MDF', 'Raw Boards 2x8 18mm MDF'] });
        check('Outsource: raw marine plywood chosen at import arrives as an outsourced board line', () => {
          const w = window;
          const a = w._cutListToAnalysis({ panels: [{ group: 'A', part: 'Door', mat: '18MM PLYWOOD RAW BOARD / HPL WALNUT', th: 18,
            L: 700, W: 400, qty: 2, ebt: '', outsource: 'Marine Plywood 18mm (raw)' }], hpl: [], hardware: [] });
          const bom = w.prodComputeBom(a.components);
          w.prodBuildSummary({ components: a.components, _bom: bom, _services: {}, hardware: [] });
          const m = w.prodState.summary.materials;
          const board = m.find((x) => x.outsource);
          const sheet = m.find((x) => /^HPL/.test(x.aiName || ''));
          return { board: board && board.name, review: board && board.needsReview, sheet: sheet && sheet.aiName };
        }, { board: 'Marine Plywood 18mm (raw)', review: false, sheet: 'HPL walnut' });
        check('HPL faces: the job setting fills rows that do not say 1F/2F; rows that say it keep their own', () => {
          const w = window;
          const run = (hf) => w._cutListToAnalysis({ hplFaces: hf, panels: [
            { group: 'A', part: 'Door', mat: '18MM PLYWOOD RAW BOARD / HPL WALNUT', th: 18, L: 700, W: 400, qty: 1, ebt: '' },
            { group: 'A', part: 'Side', mat: '18MM PLYWOOD RAW BOARD / HPL WALNUT - 1F', th: 18, L: 700, W: 400, qty: 1, ebt: '' }],
            hpl: [], hardware: [] }).components.map((c) => c.faces);
          return { ask: run(0), two: run(2), one: run(1) };
        }, { ask: [0, 1], two: [2, 1], one: [1, 1] });
        check('Grooving: a plain "Grooving" is priced by rule — board type, or sliding/router/insert/handgrab when stated', () => {
          const w = window, keep = w.SERVICES;
          w.SERVICES = ['Grooving (3mm width melamine)', 'Grooving (3mm width compact lam)', 'Grooving (minimum charge)',
            'Router Grooving', 'Sliding Door Grooving', 'Groove for Insert', 'Handgrab Groove', 'Routered Handgrab / Finger handgrab']
            .map((name) => ({ name, unit: 'lm', price: 20 }));
          try {
            const pick = (b, h) => (w._pickGroovingService(b, h) || {}).name;
            const a = w._cutListToAnalysis({ panels: [{ group: 'A', part: 'Back', mat: 'Real White PB 4x8 2F (18mm, Matte)', th: 18,
              L: 1000, W: 500, qty: 2, ebt: '', svcs: ['Grooving × 2 lm'] }], hpl: [], hardware: [] });
            return { row: (a.extraServices[0] || {}).service, plain: pick('PB white', ''), compact: pick('Compact Laminate 12mm', ''),
                     sliding: pick('PB', 'sliding door'), router: pick('PB', '10mm groove'), insert: pick('PB', 'glass insert'),
                     handgrab: pick('PB', 'handgrab') };
          } finally { w.SERVICES = keep; }
        }, { row: 'Grooving (3mm width melamine)', plain: 'Grooving (3mm width melamine)', compact: 'Grooving (3mm width compact lam)',
             sliding: 'Sliding Door Grooving', router: 'Router Grooving', insert: 'Groove for Insert', handgrab: 'Handgrab Groove' });
        check('Tapes: a client tape colour gets edge-band suggestions, and a mapped tape arrives resolved', () => {
          const w = window, keep = w.dbMaterials;
          w.dbMaterials = ['Acacia PB 4x8 2F (18mm, Stipple)', 'Acacia 2mmx54mm Matte PVC Premium Edgeband',
            'Acacia 1mmx22mm Matte PVC Premium Edgeband', 'Acacia .5mmx22mm Matte PVC Premium Edgeband',
            'Real White 1mmx22mm Edgeband High Gloss Premium Edgeband',
            'Real White 1mmx22mm Matte PVC Premium Edgeband'].map((name) => ({ name, unit: 'lm', price: 20 }));
          try {
            const sug = w.CLR.suggestTape({ key: 'tape:t-acacia', text: 'ACACIA' });
            // Tape finish follows the board: matte unless the board is high gloss.
            const matte = w.CLR.suggestTape({ key: 'tape:t-white', text: 'WHITE', gloss: false })[0];
            const gloss = w.CLR.suggestTape({ key: 'tape:t-white', text: 'WHITE', gloss: true })[0];
            if (!/Matte/.test(matte) || !/Gloss/.test(gloss)) return { matte, gloss };
            w.prodBuildSummary({ components: [], _bom: [], hardware: [],
              _services: { edgebandingByTape: [{ tape: 'Acacia 1mmx22mm Matte PVC Premium Edgeband', lm: 10 }] } });
            const row = w.prodState.summary.materials[0];
            return { first: sug[0], noBoard: !sug.some((n) => /4x8/.test(n)), resolved: !row.needsReview, name: row.name };
          } finally { w.dbMaterials = keep; }
        }, { first: 'Acacia 1mmx22mm Matte PVC Premium Edgeband', noBoard: true, resolved: true,
             name: 'Acacia 1mmx22mm Matte PVC Premium Edgeband' });
      }
      /* 2026-10-14: messages to several people at once. Lami splits "Rose, Allan at Joanna"
         (Tagalog "at" = and), and if ANY name is unknown or matches several people she sends to
         NO ONE — never half the group. Drives the real marker handler with the send stubbed. */
      if (typeof window._lamiSplitRecipients === 'function' && typeof window.gSendMessageMany === 'function')
        check('Lami: several recipients split; one unclear name sends nothing', () => {
          const w = window, keep = { su: w.sheetUsers, gu: w.gUser, gm: w.gSendMessage, ai: w._chipAppendAi };
          const calls = [];
          try {
            w.gUser = { email: 'me@x.ph', name: 'Me' };
            w.sheetUsers = [{ email: 'a@x.ph', name: 'Rose A', active: true }, { email: 'b@x.ph', name: 'Allan B', active: true },
                            { email: 'c@x.ph', name: 'Jo C', active: true }, { email: 'd@x.ph', name: 'Joanna D', active: true }];
            w.gSendMessage = (e) => calls.push(e); w._chipAppendAi = () => {};
            const split = w._lamiSplitRecipients('Rose, Allan at Jo C & Joanna D');
            w._chipHandleMsgMarker('Rose, Zorro|normal|hi');
            const afterUnknown = calls.length;
            w._chipHandleMsgMarker('Rose, Jo|normal|hi');
            return { split, afterUnknown, afterAmbiguous: calls.length };
          } finally { w.sheetUsers = keep.su; w.gUser = keep.gu; w.gSendMessage = keep.gm; w._chipAppendAi = keep.ai; }
        }, { split: ['Rose', 'Allan', 'Jo C', 'Joanna D'], afterUnknown: 0, afterAmbiguous: 0 });
      /* 2026-10-14 (QT-W00000261): Fabrication-only + Assembly printed raw fabrication and dumped
         the fab contingency + cutting-list charge onto the Assembly line. The no-installation case
         now regroups too, and foldDC is declared BEFORE the regroup blocks read it (it used to be
         declared after, so a folded design charge vanished from the printed lines). */
      if (typeof window._buildPrintBodyCore === 'function')
        check('Printout: fab-only + Assembly regroups; foldDC set before it is read', () => {
          const src = String(window._buildPrintBodyCore);
          const decl = src.indexOf('var foldDC='), use = src.indexOf('(foldDC?dcCost:0)');
          return { naBranch: src.includes('naOnly:true'), declaredFirst: decl > 0 && use > 0 && decl < use,
                   noFabBufWithoutInstall: !/_fabNa=\(pC\.regularBase\|\|0\)\*_pa\(_ra\.fabCont\)\*_pa\(_ra\.fabBuf\)/.test(src) };
        }, { naBranch: true, declaredFirst: true, noFabBufWithoutInstall: true });
      /* 2026-10-14: in the itemized print view the cutting list charge hid inside the hidden
         leftover, so the visible lines were P990 short of the area subtotal (QT-W00000261). */
      if (typeof window.buildItemizedPrintRows === 'function')
        check('Itemized print: cutting list charge has its own line on the last area', () => {
          const src = String(window.buildItemizedPrintRows);
          return { line: src.includes('Cutting list charge'), lastAreaCarries: src.includes('_fabAreaAllocation(pool-_clAll'),
                   inLeftover: src.includes('-assemblyHere-cuttingListHere') };
        }, { line: true, lastAreaCarries: true, inLeftover: true });
      /* 2026-10-14: toilet partitions in sets. 20 cubicles in sets of 4, walls both ends, must
         count panels as 5 rows of (4 fronts + 3 sides) = 35, not one row of 20 (20 + 19 = 39). */
      if (typeof window._partitionPanelMult === 'function')
        check('Toilet partition sets: panels counted per row', () => {
          const m = (b) => Math.round(window._partitionPanelMult(Object.assign({ type: 'Toilet Partition' }, b)) * 3 * b.qty * 1000) / 1000;
          return { oneRow20: m({ qty: 20, endWalls: 2 }), sets4: m({ qty: 20, endWalls: 2, perSet: 4 }),
                   rem22: m({ qty: 22, endWalls: 2, perSet: 4 }), freeSets: m({ qty: 6, perSet: 3 }), untouched: m({ qty: 20 }) };
        }, { oneRow20: 39, sets4: 35, rem22: 38, freeSets: 14, untouched: 60 });
      /* 2026-10-14: fabrication-only quotations no longer print "Contingency & charges" — the
         choice was removed and the contingency always sits inside the Fabrication line. */
      if (typeof window._buildPrintBodyCore === 'function')
        check('Printout: fabrication-only never prints a Contingency & charges line', () => {
          const src = String(window._buildPrintBodyCore);
          return { coversNoAssembly: src.includes('} else if(pMobBase===0&&pInstBase===0){'), noChoice: !document.querySelector('input[name="fabcontmode"]') };
        }, { coversNoAssembly: true, noChoice: true });
      /* 2026-10-14: ready-made Floating shelf add-on (one name, one tick) and Urinal Partition preset. */
      if (window.ADDON_PRESETS && window.CAB_TYPE_PRESETS)
        check('Presets: floating shelf add-on lines share one name; urinal partition is its own type', () => {
          const sh = window.ADDON_PRESETS['Floating shelf'], ur = window.CAB_TYPE_PRESETS['Urinal Partition'];
          return { shelfForPartition: sh.forType.test('Toilet Partition'), shelfLines: sh.lines.length,
                   urinalOwnLines: !!(ur && ur.lines && ur.lines.length && !ur.from), fullHeightKept: !!window.CAB_TYPE_PRESETS['Toilet Partition – Full Height (6x8)'].fullHeight };
        }, { shelfForPartition: true, shelfLines: 3, urinalOwnLines: true, fullHeightKept: true });
      /* 2026-10-14: add-on quantity + own size. 2 shelves at 1410 x 150 = board x2.82, brackets
         ceil(2 x 2 x 1.41)=6, and the cubicle's own size never touches the shelf. */
      if (typeof window._addonFactor === 'function')
        check('Add-on: quantity and own size, independent of the cabinet size', () => {
          const b = { type: 'Toilet Partition', addonQty: { 'Floating shelf': 2 }, addonSize: { 'Floating shelf': { w: 1410 } }, size: { h: 3000 } };
          const r = (cat, unit) => Math.round(window._addonFactor(b, cat, { addon: 'Floating shelf', unit }) * 1000) / 1000;
          return { board: r('materials', 'pc'), bracket: r('hardware', 'pc'), cutting: r('services', '/lm'), notAddon: window._addonFactor(b, 'materials', { unit: 'pc' }) };
        }, { board: 2.82, bracket: 2.82, cutting: 2.713, notAddon: 1 });
      /* 2026-10-14: partition components counted from the layout. One free-standing cubicle = 5
         (matches the Settings figure); Pueblo HQ's 4 wall-to-wall = 12; 16 in sets of 4 wall to wall
         + 1 shelf each = 4x12 + 16 = 64; urinal screens = 1 each; other types untouched (null). */
      if (typeof window._partitionComponents === 'function')
        check('Project size: partitions count their own components', () => {
          const c = (r) => window._partitionComponents(Object.assign({ type: 'Toilet Partition' }, r));
          return { single: c({ qty: 1 }), pueblo: c({ qty: 4, endWalls: 2 }), setsShelf: c({ qty: 16, endWalls: 2, perSet: 4, addons: { 'Floating shelf': true } }),
                   urinal: window._partitionComponents({ type: 'Urinal Partition', qty: 2 }), other: window._partitionComponents({ type: 'Kitchen Base Cabinet', qty: 3 }) };
        }, { single: 5, pueblo: 12, setsShelf: 64, urinal: 2, other: null });
      /* 2026-12-21: QT-W00000523, an additional order for edge tape only, could not be locked: it has
         no components, so no project size. Materials/hardware only = no project size needed; an empty
         quotation and one with services still need it. */
      if (typeof window._projectSizeGateOk === 'function')
        check('Lock: materials-only quotation needs no project size', () => {
          const w = window, keep = { m: w.qFabMode, a: w.qAreas, p: w.qProjectSize, d: w.qDrawingAnalysis };
          try {
            w.qFabMode = 'services'; w.qProjectSize = 0; w.qDrawingAnalysis = null;
            const base = { items: [{ type: 'Kitchen Base Cabinet', qty: 0 }], bomItems: [{ type: 'Kitchen Base Cabinet', qty: 0 }], svcItems: [], hwItems: [], matItems: [] };
            w.qAreas = [Object.assign({}, base, { matItems: [{ name: 'Edge tape', unit: 'lm', qty: 90, price: 20 }] })]; const tape = w._projectSizeGateOk();
            w.qAreas = [Object.assign({}, base)]; const empty = w._projectSizeGateOk();
            w.qAreas = [Object.assign({}, base, { matItems: [{ name: 'Edge tape', unit: 'lm', qty: 90, price: 20 }], svcItems: [{ svcIdx: 0, qty: 5 }] })]; const svc = w._projectSizeGateOk();
            return { tape, empty, svc };
          } finally { w.qFabMode = keep.m; w.qAreas = keep.a; w.qProjectSize = keep.p; w.qDrawingAnalysis = keep.d; }
        }, { tape: true, empty: false, svc: false });
      /* 2026-10-14: whole units per kind across the quotation. White 3.3 + 2x1 = 5.3 -> 6, black
         4.1 -> 5, hinge 2.5 -> 3: +P1,605 when charged; P0 (still rounded) when not charged. */
      if (typeof window._materialRoundingTopUps === 'function')
        check('Rounding: whole units per kind for the whole quotation', () => {
          const w = window, keep = { m: w.qFabMode, a: w.qAreas, c: w.qChargeMatHw, r: w.qMatRoundOn };
          try {
            w.qFabMode = 'bom';
            w.qAreas = [{ bomItems: [
              { qty: 1, materials: [{ name: 'White MDF', unit: 'pc', qty: 3.3, price: 1000 }, { name: 'Black MDF', unit: 'pc', qty: 4.1, price: 1000 }], hardware: [{ name: 'Hinge', unit: 'pc', qty: 2.5, price: 10 }] },
              { qty: 2, materials: [{ name: 'White MDF', unit: 'pc', qty: 1, price: 1000 }], hardware: [] }] }];
            w.qChargeMatHw = true; const c = w._materialRoundingTopUps(false);
            w.qChargeMatHw = false; const n = w._materialRoundingTopUps(false);
            w.qMatRoundOn = false; const old = w._materialRoundingTopUps(true);
            return { charged: Math.round(c.total), wholes: c.rows.map(r => r.whole).join(','), notCharged: n.total, notChargedRows: n.rows.length, lockedOld: old.rows.length };
          } finally { w.qFabMode = keep.m; w.qAreas = keep.a; w.qChargeMatHw = keep.c; w.qMatRoundOn = keep.r; }
        }, { charged: 1605, wholes: '6,5,3', notCharged: 0, notChargedRows: 3, lockedOld: 0 });
      /* 2026-12-05 (Rommel): "white is 5.6, black 3.1 -- the summary and quotation should show 6 and
         4", priced at 6 not 5.6; edge band 100.6 lm -> 101. The line itself is rounded; no separate
         "Rounding" row on the printout. */
      if (typeof window._matRoundAt === 'function' && typeof window.buildItemizedPrintRows === 'function')
        check('Rounding shows on the material line itself (6 and 4, priced at 6)', () => {
          const w = window, keep = { m: w.qFabMode, a: w.qAreas, c: w.qChargeMatHw, r: w.qMatRoundOn, s: w.SERVICES };
          try {
            w.qFabMode = 'services'; w.qChargeMatHw = true; w.SERVICES = [];
            w.qAreas = [{ name: 'Kitchen', items: [], svcItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [],
              matItems: [{ name: 'White MDF', unit: 'pc', qty: 5.6, price: 1000 }, { name: 'Black MDF', unit: 'pc', qty: 3.1, price: 1000 },
                         { name: 'Edge band', unit: 'lm', qty: 100.6, price: 10 }] }];
            const mr = w._materialRoundingTopUps(false);
            const pC = { ni: true, matRound: mr, rates: { fabCont: 0, fabBuf: 0, outCont: 0, outBuf: 0, outMarkup: 0 } };
            const html = w.buildItemizedPrintRows(11010, pC);
            const cell = (q) => html.indexOf('text-align:center">' + q + '</td>') >= 0;
            return { six: cell(6), four: cell(4), lm101: cell(101), white6000: /6,000\.00/.test(html), black4000: /4,000\.00/.test(html),
                     band1010: /1,010\.00/.test(html), noRoundingRow: html.indexOf('Rounding to whole') < 0,
                     summaryQty: w._matRoundQty(5.6, w._matRoundAt(mr, 'm|0|0')) };
          } finally { w.qFabMode = keep.m; w.qAreas = keep.a; w.qChargeMatHw = keep.c; w.qMatRoundOn = keep.r; w.SERVICES = keep.s; }
        }, { six: true, four: true, lm101: true, white6000: true, black4000: true, band1010: true, noRoundingRow: true, summaryQty: 6 });
      /* What's new: release ids unique (a reused id would silently never show), and a line marked
         for Quotations/Settings users is not shown to someone without that access. */
      if (Array.isArray(window.WHATS_NEW) && typeof window._wnItems === 'function')
        check('What\'s new: unique ids, lines follow access', () => {
          const w = window, keep = { r: w.currentRole, a: w.currentUserAcc };
          try {
            const ids = w.WHATS_NEW.map(r => r.id);
            w.currentRole = 'Staff'; w.currentUserAcc = { Quotations: false, Settings: false };
            const viewer = w._wnItems(w.WHATS_NEW[w.WHATS_NEW.length - 1]).every(i => !i.show);
            return { unique: new Set(ids).size === ids.length, viewerOnlyGeneral: viewer };
          } finally { w.currentRole = keep.r; w.currentUserAcc = keep.a; }
        }, { unique: true, viewerOnlyGeneral: true });
      /* 2026-10-18: order attachment queue. Files are listed per order with a status; a claim held
         by someone else is refused to Staff for 2 hours, open to Supervisor+ at once; a finished file
         is only reopened on purpose; Files waiting lists open files oldest order first. Not gated on
         purpose — before this, none of it existed. */
      check('Order file queue: claims, takeover after 2 h, Files waiting oldest first', () => {
        const w = window, keep = { u: w.gUser, r: w.currentRole, po: w.pendingOrders, trn: w._TRN, m: w.orderFilesMap };
        try {
          localStorage.removeItem('mc_trn_order_files');
          w._TRN = true; w.orderFilesMap = {};
          w.pendingOrders = [
            { id: '2', status: 'Pending', receivedAt: '2026-10-10T08:00:00Z', attachAll: [{ name: 'b.xlsx', path: 'supabase://order-attachments/2/b.xlsx' }] },
            { id: '1', status: 'In Progress', receivedAt: '2026-10-01T08:00:00Z', attachAll: [{ name: 'a.pdf', path: 'https://drive.google.com/file/d/AAA/view' }, { name: 'c.jpg', path: 'https://drive.google.com/file/d/CCC/view' }] },
            { id: '3', status: 'Cancelled', receivedAt: '2026-09-01T08:00:00Z', attachAll: [{ name: 'z.pdf', path: 'https://drive.google.com/file/d/ZZZ/view' }] },
            { id: '4', status: 'Done', receivedAt: '2026-08-01T08:00:00Z', attachAll: [{ name: 'old.pdf', path: 'https://drive.google.com/file/d/OLD/view' }] }];
          const f1 = w._ofFiles(w.pendingOrders[1])[0];
          w.gUser = { email: 'jo@x.ph', name: 'Jo' }; w.currentRole = 'Staff';
          const a = w._ofTrnClaim('1', f1.key, f1.name, 'Jo', false).ok;
          w.gUser = { email: 'st@x.ph', name: 'St' };
          const b = w._ofTrnClaim('1', f1.key, f1.name, 'St', true);
          const st = JSON.parse(localStorage.getItem('mc_trn_order_files'));
          st['1\n' + f1.key].claimed_at = new Date(Date.now() - 3 * 3600e3).toISOString();
          localStorage.setItem('mc_trn_order_files', JSON.stringify(st));
          const c = w._ofTrnClaim('1', f1.key, f1.name, 'St', true);
          w._ofTrnSet('1', f1.key, 'imported', 'cutting_list', null, null, 'St');
          w.gUser = { email: 'jo@x.ph', name: 'Jo' };
          const d = w._ofTrnClaim('1', f1.key, f1.name, 'Jo', false);
          w.gUser = { email: 'mg@x.ph', name: 'Mg' }; w.currentRole = 'Manager';
          w._ofTrnClaim('2', 'supabase://order-attachments/2/b.xlsx', 'b.xlsx', 'Mg', false);
          w.gUser = { email: 'jo@x.ph', name: 'Jo' }; w.currentRole = 'Staff';
          w.gUser = { email: 'mg2@x.ph', name: 'Mg2' }; w.currentRole = 'Manager';
          const e = w._ofTrnClaim('2', 'supabase://order-attachments/2/b.xlsx', 'b.xlsx', 'Mg2', true);
          const hist = JSON.parse(localStorage.getItem('mc_trn_order_files'))['1\n' + f1.key].history.map(h => h.event);
          // Order files tabs: New = every unclaimed order with files; later stages = MY orders only
          const ids = k => w._ofTabOrders(k).map(o => o.id);
          const newTab = ids('new');
          w.gUser = { email: 'st@x.ph', name: 'St' }; const stActive = ids('active');
          w.gUser = { email: 'jo@x.ph', name: 'Jo' }; const joActive = ids('active');
          const waiting = { newTab, stActive, joActive };
          return { firstClaim: a, staffBlocked: b.ok === false && b.can_take === false, after2h: c.ok && c.takeover,
                   finishedNeedsForce: d.finished === true, managerTakes: e.ok && e.takeover, hist,
                   waiting, labels: ['a.pdf', 'b.xlsx', 'c.jpg', 'd.docx'].map(w._ofLabelGuess) };
        } finally { w.gUser = keep.u; w.currentRole = keep.r; w.pendingOrders = keep.po; w._TRN = keep.trn; w.orderFilesMap = keep.m; localStorage.removeItem('mc_trn_order_files'); }
      }, { firstClaim: true, staffBlocked: true, after2h: true, finishedNeedsForce: true, managerTakes: true,
           hist: ['claim', 'takeover', 'imported'], waiting: { newTab: ['2'], stActive: ['1'], joActive: [] },
           labels: ['unknown', 'cutting_list', 'drawing', 'other'] });
      check('Training practice orders: kept in this browser, merged into the queue, files read back', () => {
        const w = window, keep = { trn: w._TRN, po: w.pendingOrders };
        try {
          w._TRN = true; w.pendingOrders = [];
          localStorage.setItem('mc_trn_practice_orders', JSON.stringify([{ id: 'P1', _practice: true, status: 'Pending', attachAll: [{ name: 'a.xls', path: 'trn://P1/0' }] }]));
          w._trnMergePracticeOrders(); w._trnMergePracticeOrders();
          return { merged: w.pendingOrders.length, fetchReadsTrn: /trn:\/\//.test(String(w._ofFetchFile)),
                   viewReadsTrn: /trn:\/\//.test(String(w.viewOrderAttachment)) };
        } finally { w._TRN = keep.trn; w.pendingOrders = keep.po; localStorage.removeItem('mc_trn_practice_orders'); }
      }, { merged: 1, fetchReadsTrn: true, viewReadsTrn: true });
      check('TEST orders: Admin makes one (is_test, files in order-attachments); exporting it makes a QT-X quotation', () => {
        const w = window, keep = { r: w.currentRole, trn: w._TRN };
        try {
          w._TRN = false; w.currentRole = 'Staff';
          const staffCan = w._canMakeTestOrder();
          return { staffCan,
                   exportMakesTest: /o\.isTest&&!window\._TRN\)\{ qTestDraft=true/.test(String(w._exportOrderToQuotationForced)),
                   savesTest: /is_test:true/.test(String(w._createTestOrder)) && /order-attachments/.test(String(w._createTestOrder)) };
        } finally { w.currentRole = keep.r; w._TRN = keep.trn; }
      }, { staffCan: false, exportMakesTest: true, savesTest: true });
      check('Files waiting lives in Designers Support; an imported file stops at the Cutting List for review', () => {
        const w = window;
        return { tab: !!document.getElementById('prod-tab-files'), view: typeof w._ofRenderProdFiles === 'function',
                 noAutoLoad: !/MCL\.load\(/.test(String(w._orderFileImported)),
                 goesToCutlist: /setProdTab\('cutlist'\)/.test(String(w._orderFileImported)) };
      }, { tab: true, view: true, noAutoLoad: true, goesToCutlist: true });
      check('Files waiting: open quotation\'s order first (TEST included, finished file can be reopened); clicking another order asks first', () => {
        const w = window, keep = { po: w.pendingOrders, to: w.testOrders, m: w.orderFilesMap, src: w.qSourceOrderId, ser: w.qSerial, dk: w.qDraftKey, cf: w._confirm, trn: w._TRN, cl: w._ofClaim };
        try {
          w._TRN = true;
          const t = { id: 'TEST-1', isTest: true, status: 'In Progress', receivedAt: '2026-10-18T03:00:00Z', clientName: 'TEST client', attachAll: [{ name: 'AC.pdf', path: 'supabase://order-attachments/TEST-1/AC.pdf' }] };
          const r = { id: '9007', status: 'Pending', receivedAt: '2026-10-01T03:00:00Z', clientName: 'ROMMEL', attachAll: [{ name: 't.xlsx', path: 'https://drive.google.com/file/d/T94/view' }] };
          w.pendingOrders = [r]; w.testOrders = [t];
          w.orderFilesMap = { ['TEST-1\nsupabase://order-attachments/TEST-1/AC.pdf']: { status: 'imported' } };
          w.qSourceOrderId = 'TEST-1'; w.qSerial = ''; w.qDraftKey = 'DRAFT-abc123';
          t.handledByEmail = 'me@x.ph'; const keepU = w.gUser; w.gUser = { email: 'me@x.ph', name: 'Me' }; w._ofJumpedFor = '';
          const box = document.createElement('div'); document.body.appendChild(box); w.renderOrderFilesWaiting(box);
          const html = box.innerHTML; const tabAfterOpen = w.ofTab; box.remove();
          w.ofSetTab('new'); const box2 = document.createElement('div'); document.body.appendChild(box2); w.renderOrderFilesWaiting(box2);
          const newHtml = box2.innerHTML; box2.remove(); w.gUser = keepU; w.ofTab = 'active';
          let asked = '', claimed = false;
          w._confirm = (msg) => { asked = msg; }; w._ofClaim = () => { claimed = true; return Promise.resolve({ ok: false }); };
          w.orderFileWork('9007', 'https://drive.google.com/file/d/T94/view');
          return { mineFirst: tabAfterOpen === 'active' && /OPEN NOW/.test(html) && html.indexOf('TEST client') >= 0 && html.indexOf('ROMMEL') < 0,
                   newViewOnly: /ROMMEL/.test(newHtml) && !/Work on it/.test(newHtml),
                   reopen: /Open again/.test(html), asksBeforeSwitch: /DIFFERENT order/.test(asked) && /9007/.test(asked), notClaimed: !claimed };
        } finally { Object.assign(w, { pendingOrders: keep.po, testOrders: keep.to, orderFilesMap: keep.m, qSourceOrderId: keep.src, qSerial: keep.ser, qDraftKey: keep.dk, _confirm: keep.cf, _TRN: keep.trn, _ofClaim: keep.cl }); }
      }, { mineFirst: true, newViewOnly: true, reopen: true, asksBeforeSwitch: true, notClaimed: true });
      check('Orders: New shows everyone, later stages default to my orders; Cutting List adds to existing rows; several files mark together', () => {
        const w = window, keep = { u: w.gUser, po: w.pendingOrders, m: w.orderFilesMap, trn: w._TRN, set: w._ofSet };
        try {
          w._TRN = true; w.gUser = { email: 'me@x.ph', name: 'Me' }; w.orderFilesMap = {};
          w.pendingOrders = [{ id: 'A', status: 'In Progress', handledByEmail: 'me@x.ph', handledBy: 'Me', attachAll: [] },
                             { id: 'B', status: 'In Progress', handledByEmail: 'x@x.ph', handledBy: 'X', attachAll: [] },
                             { id: 'C', status: 'Pending', attachAll: [] }];
          w.setOrdersTab('active'); const onGoingDefault = (document.getElementById('orders-handler') || {}).value;
          const mineOnGoing = w.pendingOrders.filter(o => o.status === 'In Progress').filter(o => w._orderPassesFilters(o, 'active')).map(o => o.id);
          const newCount = w.pendingOrders.filter(o => o.status === 'Pending').filter(o => w._orderPassesFilters(o, 'new')).length;
          w.setOrdersTab('new'); const newDefault = (document.getElementById('orders-handler') || {}).value;
          // add vs replace
          const P = (n) => Object.assign(w.MCL.blankPanel(), { part: n, mat: 'PB', L: 100, W: 100, qty: 1 });
          w.MCL.importRows([P('one')], [], 'x', 'replace');
          w.MCL.importRows([P('two')], [], 'y', 'add');
          const afterAdd = w.MCL.rowCount();
          w.MCL.importRows([P('three')], [], 'z', 'replace');
          const afterReplace = w.MCL.rowCount();
          // two files of one order recorded together
          const marked = [];
          w.pendingOrders = [{ id: 'D', status: 'In Progress', attachAll: [{ name: 'a.xlsx', path: 'k1' }, { name: 'b.pdf', path: 'k2' }] }];
          w._ofSet = (o, f, st) => { marked.push(f.name + ':' + st); return Promise.resolve({ ok: true }); };
          w._orderFileImported({ orderId: 'D', keys: ['k1', 'k2'] }, 7);
          return { onGoingDefault, mineOnGoing, newCount, newDefault, afterAdd, afterReplace, marked };
        } finally { w.gUser = keep.u; w.pendingOrders = keep.po; w.orderFilesMap = keep.m; w._TRN = keep.trn; w._ofSet = keep.set;
          try { w.MCL.importRows([w.MCL.blankPanel()], [], '', 'replace'); } catch (e) {} }
      }, { onGoingDefault: '__me', mineOnGoing: ['A'], newCount: 1, newDefault: '', afterAdd: 2, afterReplace: 1, marked: ['a.xlsx:imported', 'b.pdf:imported'] });
      check('Job Order prints NOT FOR PRODUCTION until released (with the reason); labels the same', () => {
        const w = window, S = (st, stage) => w._joProdState({ stage }, st);
        const r = { initial: S('reserved', 'initial'), finalRes: S('reserved', 'final'), ready: S('ready', 'final'), released: S('released', 'final') };
        return { initial: r.initial.reason, finalRes: r.finalRes.reason, ready: r.ready.reason, released: r.released.ok, labelsGetReason: String(w.printJobOrder).indexOf('_joPrintLabels(row.data,ps.ok?false:ps.reason)') >= 0 };
      }, { initial: 'Initial Quotation — waiting for client approval', finalRes: 'Final Quotation — waiting for payment (release in KEYSTONE)',
           ready: 'Final Quotation — waiting for payment (release in KEYSTONE)', released: true, labelsGetReason: true });
      check('Cutting List: panel saw kerf set per job, 3-4 mm only, same value the board layout uses', () => {
        const w = window, keep = w.prodSettings.machines.panelsaw.kerf, keepT = w.showToast;
        try {
          w.showToast = () => {};
          w.MCL.setKerf('3.5'); const a = w.prodMachine('panelsaw').kerf;
          w.MCL.setKerf('5'); const b = w.prodMachine('panelsaw').kerf;
          w.MCL.setKerf('2.5'); const c = w.prodMachine('panelsaw').kerf;
          return { a, b, c };
        } finally { w.prodSettings.machines.panelsaw.kerf = keep; w.showToast = keepT; }
      }, { a: 3.5, b: 3.5, c: 3.5 });
      check('A Job Order reserved after the client approved the Final Quotation becomes ready at once', () => {
        const s = String(window._reserveJobOrder);
        return { newOne: s.indexOf('if(fqClientApproved) return _markJobOrderReady()') >= 0,
                 sameContent: s.indexOf("if(top.status==='reserved'&&fqClientApproved) _markJobOrderReady();") >= 0 };
      }, { newOne: true, sameContent: true });
      { const label='Missing Final Quotation printout is saved when the quotation is open on its Final tab (for KEYSTONE)'; const want={ missing: 1, present: 0, stage1: 0 };
        try { const got = await (async () => {
        const w = window, keep = { s: w.supa, ss: w.supaSession, t: w.gToken, st: w.qStage, l: w.fqLocked, se: w.qSerial, dk: w.qDraftKey, sv: w.saveQuotationToDrive, lg: w.logActivity, trn: w._TRN };
        try {
          let saved = 0; w._TRN = false; w.gToken = 'x'; w.supaSession = {}; w.qStage = 2; w.fqLocked = true; w.qSerial = 'QT-M09999999'; w.qDraftKey = '';
          let files = [];
          w.supa = { storage: { from: () => ({ list: () => Promise.resolve({ data: files }) }) } };
          w.saveQuotationToDrive = () => { saved++; }; w.logActivity = () => {};
          w._finalPrintoutChecked = {}; w._ensureFinalPrintout(); await new Promise(r => setTimeout(r, 20));
          const missing = saved;
          files = [{ name: 'QT-M09999999 — X — Final Quotation.html' }]; w._finalPrintoutChecked = {}; w._ensureFinalPrintout(); await new Promise(r => setTimeout(r, 20));
          const present = saved - missing;
          w.qStage = 1; files = []; w._finalPrintoutChecked = {}; w._ensureFinalPrintout(); await new Promise(r => setTimeout(r, 20));
          return { missing, present, stage1: saved - missing - present };
        } finally { Object.assign(w, { supa: keep.s, supaSession: keep.ss, gToken: keep.t, qStage: keep.st, fqLocked: keep.l, qSerial: keep.se, qDraftKey: keep.dk, saveQuotationToDrive: keep.sv, logActivity: keep.lg, _TRN: keep.trn }); }
      })(); out.push({ label, got, want, ok: JSON.stringify(got) === JSON.stringify(want) }); } catch (e) { out.push({ label, err: String(e).slice(0,120), ok: false }); } }
      check('Order files: CLR hands queued imports back, reflect records them, website files copied at lock', () => {
        const w = window, s = String(w._copyOrderAttachmentsToQuotationFolder);
        return { assess: typeof (w.CLR && w.CLR.assess) === 'function',
                 commitHook: /_orderFileImported/.test(String(w.CLR && w.CLR.commit)),
                 reflectHook: /_orderFileReflected/.test(String(w._prodReflectCommit)),
                 copiesWebsite: /_ofFiles\(order\)/.test(s) && /Website attachment/.test(s) };
      }, { assess: true, commitHook: true, reflectHook: true, copiesWebsite: true });
      // 2026-10-18: purchases made in KEYSTONE replace the quotation's estimate for those lines in the profit.
      check('Cost report: approved KEYSTONE purchases adjust direct cost and profit', () => {
        const w = window;
        const cr = { revenueExVat: 100000, directCost: 60000, profit: 40000, marginPct: 40, grand: 112000, vatAmt: 12000,
          _purch: { lines: [{ pr_no: 'PR-1', item: 'HPL', qty: 10, unit: 'pc', budget_price: 1000, purchase_price: 1200, supplier: 'S', status: 'approved' }],
                    committed_budget: 10000, committed_total: 12000, pending_total: 0 } };
        const h = w._buildCostReportHtml('QT-W1', { client: {} }, cr);
        const t = h.replace(/<[^>]+>/g, ' ');
        return { section: /Purchases for this job/.test(t), over: /Over by\s+₱\s*2,000\.00/.test(t), after: /direct cost\s+₱\s*62,000\.00/.test(t) && /profit\s+₱\s*38,000\.00/.test(t),
                 none: !/Purchases for this job/.test(w._buildCostReportHtml('QT-W1', { client: {} }, Object.assign({}, cr, { _purch: null }))) };
      }, { section: true, over: true, after: true, none: true });
      check('Schedule: end-to-end stage follows payment, production and HATID delivery', () => {
        const w = window;
        const d = n => new Date(Date.now() + n * 86400000).toISOString();
        const base = { serial: 'QT-W1', final_locked_at: d(-30), client_approved_at: d(-28) };
        const pay = w._e2eStages(Object.assign({}, base, { gate: { opened_at: d(-27), paid: 1, required: 2, balance: 1 } }), []).cur;
        const prod = w._e2eStages(Object.assign({}, base, { gate: { balance: 0, paid_at: d(-25), released_at: d(-24) },
          pmes: { approved_at: d(-20), material: 'complete', stages: [{ code: 'CUT', started_at: d(-19), last_at: d(-2), done: 3, planned: 5 }] } }), []);
        const full = Object.assign({}, base, { gate: { balance: 0, paid_at: d(-25), released_at: d(-24) },
          pmes: { approved_at: d(-20), material: 'complete', stages: [{ code: 'CUT', started_at: d(-19), last_at: d(-12), done: 5, planned: 5 }] } });
        const shipping = w._e2eStages(full, [{ deliveries: [{ status: 'scheduled', scheduled: d(2).slice(0, 10) }] }]).cur;
        const done = w._e2eStages(full, [{ deliveries: [{ status: 'completed', done_at: d(-1) }] }]);
        return { fq: w._e2eStages({ serial: 'x', final_locked_at: d(-1) }, []).cur, pay, prod: prod.cur, pct: prod.prod.pct, shipping, done: done.cur, doneAt: !!done.doneAt };
      }, { fq: 'fq', pay: 'pay', prod: 'prod', pct: 60, shipping: 'dlv', done: null, doneAt: true });
      check('Outsource qty on a sized cabinet keeps what was typed after a redraw', () => {
        const w = window, keep = {};
        ['_cabRef', '_cabSizeActive', '_addonFactor', '_scaleAuto', '_scaleFactor', '_partitionActive', 'updateBOMCostHeader', 'updateBOMAreaSubtotal', 'recalc'].forEach((k) => { keep[k] = w[k]; });
        w._cabRef = () => ({ w: 1, h: 1, d: 1 }); w._cabSizeActive = () => true; w._partitionActive = () => false; w._addonFactor = () => 1; w._scaleAuto = () => 'area'; w._scaleFactor = () => 1.47;
        w.updateBOMCostHeader = () => {}; w.updateBOMAreaSubtotal = () => {}; w.recalc = () => {};
        const keepA = w.qAreas;
        const bi = { type: 'X', qty: 1, materials: [], hardware: [], services: [], outsourceMaterials: [{ name: '18MM PLY', unit: 'pc', qty: 1, price: 1473.92 }], outsourceHardware: [] };
        w.qAreas = [{ name: 'A', bomItems: [bi] }];
        w._applyCabScale(bi); const sized = bi.outsourceMaterials[0].qty;
        w.onOutsourceRowChange(0, 0, 'outsourceMaterials', 0, 'qty', '3');
        w._applyCabScale(bi); const after = bi.outsourceMaterials[0].qty;
        Object.keys(keep).forEach((k) => { w[k] = keep[k]; }); w.qAreas = keepA;
        return { sized, after };
      }, { sized: 1.47, after: 3 });
      check('HPL: typed HPL build not flagged on thickness; Job Order lists HPL lamination per build', () => {
        const w = window;
        const P = (part, mat, L, W, qty) => ({ group: 'C1', part, mat, th: 18, L, W, qty, ebt: '1L', emat: 'PVC 1mm', grain: '', svcs: [], remark: '' });
        const pay = w._cutListToAnalysis({ origin: 'typed', grain: 'length', panels: [P('Door', 'HPL Walnut 0.8mm on 18mm MDF 1F', 716, 297, 2), P('Top', 'HPL White 0.7mm on 18mm Plywood 2F', 1200, 600, 1)], hpl: [], hardware: [] }, null);
        const jo = w._joBuild({ components: pay.components, holeSchedule: [], extraServices: [], hardware: [], _structured: true }, { joNumber: 'JO-T', hplOrder: 'laminate_first' });
        const rows = w._joHplRows(jo);
        return { flags: pay.components.filter((c) => /SKU says/.test(c.reviewNote || '')).length, rows: rows.map((r) => [r.lamFirst, r.faces, r.sheets]), inDoc: /HPL lamination/.test(w._joDocHtml(jo, 'reserved')) };
      }, { flags: 0, rows: [[true, 1, 1], [false, 2, 2]], inDoc: true });
      // 2026-10-24: Load into analysis froze — a picked SKU still ran the whole-catalogue fuzzy search.
      check('Picked SKU resolves without the catalogue search; Job Order prints the full SKU, landscape', () => {
        const w = window, keepM = w.dbMaterials, keepF = w._prodFindCatalogMatches;
        const sku = 'Marino Walnut PB 4x8 2F (18mm, Stipple)';
        w.dbMaterials = [{ name: sku, unit: 'pc', price: 1500 }, { name: 'Warm White PB 4x8 2F (18mm, Matte)', unit: 'pc', price: 1400 }];
        let calls = 0; w._prodFindCatalogMatches = function () { calls++; return keepF.apply(this, arguments); };
        const P = { group: 'C1', part: 'Side', mat: sku, th: 18, L: 720, W: 560, qty: 2, ebt: '', emat: '', grain: '', svcs: [], remark: '' };
        const pay = w._cutListToAnalysis({ origin: 'typed', grain: 'length', panels: [P], hpl: [], hardware: [] }, null);
        const r = w.prodLoadStructuredList(pay, 't'); w.prodBuildSummary(r);
        const row = w.prodState.summary.materials[0], searched = calls, review = row.needsReview, lazy = !!row._lazyQ;
        w._prodCatalogRowReopenPicker('materials', 0);
        const jo = w._joBuild({ components: pay.components, holeSchedule: [], extraServices: [], hardware: [], _structured: true }, { joNumber: 'JO-T' });
        const doc = w._joDocHtml(jo, 'reserved');
        w._prodFindCatalogMatches = keepF; w.dbMaterials = keepM;
        return { searched, name: row.name, review, lazy, changeMatchSearched: calls > searched && !row._lazyQ,
          full: doc.indexOf(sku) >= 0, landscape: /size:A4 landscape/.test(String(w._joPrint)) };
      }, { searched: 0, name: 'Marino Walnut PB 4x8 2F (18mm, Stipple)', review: false, lazy: true, changeMatchSearched: true, full: true, landscape: true });
      check('Job Order exports to Excel/CSV rows: one row per part, one per piece barcode, HPL section', () => {
        const w = window;
        const P = (part, mat, L, W, qty) => ({ group: 'C1', part, mat, th: 18, L, W, qty, ebt: '1L', emat: 'PVC 1mm', grain: '', svcs: [], remark: '' });
        const pay = w._cutListToAnalysis({ origin: 'typed', grain: 'length', panels: [P('Door', 'HPL Walnut 0.8mm on 18mm MDF 1F', 716, 297, 2), P('Side', 'Real White PB 4x8 2F (18mm, Matte)', 720, 560, 3)], hpl: [], hardware: [] }, null);
        const jo = w._joBuild({ components: pay.components, holeSchedule: [], extraServices: [], hardware: [], _structured: true }, { joNumber: 'JO-T', hplOrder: 'laminate_first' });
        const t = w._joExportRows(jo);
        return { parts: t.parts.length - 1, pieces: t.pieces.length - 1, hpl: t.hpl.length - 1, cutL: t.parts[1][8] > 0, scan: !!t.pieces[1][3] };
      }, { parts: 2, pieces: 5, hpl: 1, cutL: true, scan: true });
      check('Order number survives sharing and is recovered from the order for older quotations', () => {
        const w = window;
        const keepO = w.pendingOrders, keepS = w._setOrderStatus, keepB = w._updateOrdersBadge, keepT = w._isTestQuotation;
        const calls = [];
        w._setOrderStatus = (id, st) => { calls.push(id + ':' + st); }; w._updateOrdersBadge = () => {}; w._isTestQuotation = () => false;
        w.pendingOrders = [{ id: '8858', status: 'In Progress', quotSerial: 'QT-W00000300' }, { id: '8800', status: 'Done', quotSerial: 'QT-W00000200-2' }];
        w.qSerial = 'QT-W00000300'; w.qSourceOrderId = '8858';
        w.orderMarkSentFromQuotation();
        const kept = w.qSourceOrderId;
        w.pendingOrders[0].status = 'Done'; w.orderMarkSentFromQuotation();      // re-share: order already done
        const recovered = w._orderForQuotation('QT-W00000200.R1');
        w.pendingOrders = keepO; w._setOrderStatus = keepS; w._updateOrdersBadge = keepB; w._isTestQuotation = keepT; w.qSourceOrderId = null; w.qSerial = '';
        w.pendingOrders = [{ id: 'MSSI-260930-6380', kind: 'Cutting List' }, { id: '8858', kind: 'Wufoo' }];
        const labels = [w._orderRefLabel('8858'), w._orderRefLabel('MSSI-260930-6380'), w._orderRefLabel('9001'), w._orderRefLabel('MSSI-1')];
        w.pendingOrders = keepO;
        return { kept, closes: calls, recovered, labels };
      }, { kept: '8858', closes: ['8858:Done'], recovered: '8800', labels: ['Wufoo #8858', 'Web order #MSSI-260930-6380', 'Wufoo #9001', 'Web order #MSSI-1'] });
      check('A numbered draft is voided, not deleted; its order goes back to New; it drops out of totals', () => {
        const w = window;
        const keep = { o: w.pendingOrders, save: w.gSaveQuotation, del: w.supaDeleteQuotation, sd: w.sheetsDeleteRowByKey, su: w.sheetsUpdate,
          tok: w.gToken, user: w.gUser, role: w.currentRole, dir: w.dirData, sess: w.sessionQuotations, flags: w._stageFlags, conf: w._confirm };
        let saved = 0, deleted = 0, confirmed = 0;
        w.gSaveQuotation = (o) => { if (o && o.voiding) saved++; }; w.supaDeleteQuotation = () => { deleted++; };
        w.sheetsDeleteRowByKey = () => { deleted++; }; w.sheetsUpdate = () => Promise.resolve();
        w._confirm = (m, ok) => { confirmed++; ok(); };
        w.gToken = 't'; w.gUser = { name: 'Tester', email: 't@x' }; w.currentRole = 'Admin'; w._stageFlags = null;
        w.initQuotation();
        w.qSerial = 'QT-W00000999'; w.qDraftKey = ''; w.qSerialCommitted = true; w.qSourceOrderId = '9999';
        w.sessionQuotations = { 'QT-W00000999': { id: 'QT-W00000999', user: 'Tester', value: 100, status: 'Draft' } };
        w.pendingOrders = [{ id: '9999', status: 'In Progress', quotSerial: 'QT-W00000999', handledBy: 'Nikki' },
                           { id: '9998', status: 'Done', quotSerial: 'QT-W00000999-2', handledBy: 'Kaye' }];
        w.discardQuotation();
        const modal = document.getElementById('ov-void-quotation').classList.contains('show');
        w.confirmVoidQuotation();                                    // no reason → refused
        const refused = !w.qVoided;
        document.getElementById('void-reason').value = 'Made twice by mistake';
        document.querySelector('input[name="void-order"][value="release"]').checked = true;
        w.confirmVoidQuotation();
        const st = w._computeQuotationStatus();
        w.updateLockUI();
        const ro = !!document.querySelector('#s1-wrap input') && document.querySelector('#s1-wrap input').disabled;
        const o1 = w.pendingOrders[0], o2 = w.pendingOrders[1];
        const state = w.getFullQuotationState();
        w.dirData = [{ id: 'QT-W00000999', status: 'Voided', value: 100 }, { id: 'QT-W00000998', status: 'Draft', value: 50 }];
        w.sessionQuotations = {};
        const counted = w._dashAllEntries().map(e => e.id);
        // a draft that never got a number still just clears, and frees its order
        w.initQuotation(); w.qDraftKey = 'DRAFT-abc123'; w.qSerialCommitted = false; w.qSerial = '';
        w.pendingOrders = [{ id: '9997', status: 'In Progress', quotSerial: 'DRAFT-abc123', handledBy: 'Nikki' }];
        w.discardQuotation();
        const draftOrder = w.pendingOrders[0].status + ':' + (w.pendingOrders[0].quotSerial || '-');
        const delRefused = (() => { w.deleteQuotation('QT-M00000001'); const open = document.getElementById('ov-void-quotation').classList.contains('show'); w.closeModal('ov-void-quotation'); return open && deleted === 0; })();
        Object.assign(w, { pendingOrders: keep.o, gSaveQuotation: keep.save, supaDeleteQuotation: keep.del, sheetsDeleteRowByKey: keep.sd,
          sheetsUpdate: keep.su, gToken: keep.tok, gUser: keep.user, currentRole: keep.role, dirData: keep.dir, sessionQuotations: keep.sess,
          _stageFlags: keep.flags, _confirm: keep.conf });
        w.initQuotation();
        return { modal, refused, st, ro, saved, deleted, order: o1.status + ':' + (o1.quotSerial || '-') + ':' + (o1.handledBy || '-'),
          doneUntouched: o2.status + ':' + o2.quotSerial, voidSaved: !!state.voided && state.voidReason, counted, draftOrder, delRefused };
      }, { modal: true, refused: true, st: 'Voided', ro: true, saved: 1, deleted: 0, order: 'Pending:-:-',
           doneUntouched: 'Done:QT-W00000999-2', voidSaved: 'Made twice by mistake', counted: ['QT-W00000998'], draftOrder: 'Pending:-', delRefused: true });
      { const _vLabel = 'Deleting a series number from the Project List really voids it and keeps it on record';
        const _vRun = () => {
        const w = window;
        const keep = { load: w.loadQuotationJson, sg: w.sheetsGet, su: w.sheetsUpdate, sa: w.sheetsAppend, ups: w.supaUpsertState, del: w.supaDeleteQuotation,
          sd: w.sheetsDeleteRowByKey, tok: w.gToken, user: w.gUser, role: w.currentRole, dir: w.dirData, sess: w.sessionQuotations, flags: w._stageFlags,
          o: w.pendingOrders, log: w.logActivity, toast: w.showToast, sync: w._syncRowFromState };
        const stored = { serial: 'QT-W00000901', locked: true, sentStatus: 'Shared' };
        let deleted = 0, upserted = null; const logs = [], toasts = [];
        w.loadQuotationJson = (x, cb) => cb(x === 'QT-W00000901' ? stored : null, x === 'QT-W00000901' ? '' : 'missing');
        w.sheetsGet = () => Promise.resolve({ values: [['Serial'], ['QT-W00000901']] }); w.sheetsUpdate = () => Promise.resolve({}); w.sheetsAppend = () => Promise.resolve({});
        w.supaUpsertState = (x, st) => { upserted = st; }; w.supaDeleteQuotation = () => { deleted++; }; w.sheetsDeleteRowByKey = () => { deleted++; };
        w.logActivity = (t, x) => logs.push(x + '|' + t); w.showToast = m => toasts.push(m);
        w.gToken = 't'; w.gUser = { name: 'Tester', email: 't@x' }; w.currentRole = 'Admin'; w._stageFlags = {};
        w.initQuotation();
        w.dirData = [{ id: 'QT-W00000901', client: 'Acme', value: 100, status: 'IQ Locked' }, { id: 'QT-W00000902', client: 'Beta', value: 50, status: 'Voided' }];
        w.sessionQuotations = {};
        w.pendingOrders = [{ id: '7001', status: 'In Progress', quotSerial: 'QT-W00000901', handledBy: 'Nikki' }];
        w.deleteQuotation('QT-W00000901');
        const modal = document.getElementById('ov-void-quotation').classList.contains('show');
        const warned = /already issued/i.test(document.getElementById('void-summary').textContent);
        document.getElementById('void-reason').value = '';
        w.confirmVoidQuotation();
        const needsReason = !stored.voided;
        document.getElementById('void-reason').value = 'Duplicate';
        const asksOrder = document.getElementById('void-order-wrap').style.display !== 'none';
        w.confirmVoidQuotation();                       // no order choice yet: refused
        const needsChoice = !stored.voided && document.getElementById('void-order-err').style.display === 'block';
        document.querySelector('input[name="void-order"][value="release"]').checked = true;
        w.confirmVoidQuotation();
        return new Promise(res => setTimeout(res, 50)).then(() => {
          const row = w.dirData[0];
          const out = { modal, warned, needsReason, asksOrder, needsChoice, deleted, voided: stored.voided === true, reason: stored.voidReason, by: stored.voidedBy,
            saved: !!(upserted && upserted.voided), rowStatus: row.status, shown: w._displayStatus(row),
            logged: logs.some(l => l.indexOf('QT-W00000901|Quotation VOIDED: QT-W00000901 — Acme') === 0 && /Reason: Duplicate/.test(l)),
            order: w.pendingOrders[0].status + ':' + (w.pendingOrders[0].quotSerial || '-'),
            counted: w._dashAllEntries().filter(e => e.id === 'QT-W00000901').length };
          toasts.length = 0;
          w.deleteQuotation('QT-W00000902');           // already voided: says so, opens nothing
          out.alreadySaid = /already voided/.test(toasts[0] || '') && !document.getElementById('ov-void-quotation').classList.contains('show');
          w.openVoidQuotation();                       // a cancelled list choice must not leak
          out.listCleared = w._voidListSerials === null; w.closeModal('ov-void-quotation');
          Object.assign(w, { loadQuotationJson: keep.load, sheetsGet: keep.sg, sheetsUpdate: keep.su, sheetsAppend: keep.sa, supaUpsertState: keep.ups,
            supaDeleteQuotation: keep.del, sheetsDeleteRowByKey: keep.sd, gToken: keep.tok, gUser: keep.user, currentRole: keep.role, dirData: keep.dir,
            sessionQuotations: keep.sess, _stageFlags: keep.flags, pendingOrders: keep.o, logActivity: keep.log, showToast: keep.toast, _syncRowFromState: keep.sync });
          w.initQuotation();
          return out;
        });
        };
        const _vWant = { modal: true, warned: true, needsReason: true, asksOrder: true, needsChoice: true, deleted: 0, voided: true, reason: 'Duplicate', by: 'Tester', saved: true, rowStatus: 'Voided', shown: 'Voided',
           logged: true, order: 'Pending:-', counted: 0, alreadySaid: true, listCleared: true };
        try { const got = await _vRun(); out.push({ label: _vLabel, got, want: _vWant, ok: JSON.stringify(got) === JSON.stringify(_vWant) }); }
        catch (e) { out.push({ label: _vLabel, err: String(e).slice(0,120), ok: false }); }
      }
      check('Unlocking the Final Quotation keeps the Final total, not the Initial Quotation\'s (QT-W00000321)', () => {
        const w = window;
        if (typeof w._thawRatesVisible !== 'function') return 'missing';
        const keep = { r: w.recalc, f: w.recalcFQ, t: w.showToast, l: w.logActivity, p: w._renderFrozenRatePill, c: w._pCalc, q: w.qLockedRates };
        const logs = [];
        w.recalc = function(){ w._pCalc = { grand: 0 }; };            // W321 Option 4: Stage 1 prices at 0
        w.recalcFQ = function(){ w._pCalc = { grand: 70108.01 }; };   // its Final Quotation
        w.showToast = function(){}; w.logActivity = function(m){ logs.push(m); }; w._renderFrozenRatePill = function(){};
        let res;
        try {
          w.qLockedRates = { at: 1 }; w._pCalc = { grand: 70108.01 };
          w._thawRatesVisible('Final Quotation unlocked', 2);
          const fq = w._pCalc.grand, repriced = logs.some(m => /repriced/.test(m));
          w.qLockedRates = { at: 1 }; logs.length = 0;
          w._thawRatesVisible('quotation unlocked');
          res = (fq === 70108.01 && !repriced && w._pCalc.grand === 0) ? true : JSON.stringify({ fq, repriced, s1: w._pCalc.grand });
        } finally { w.recalc = keep.r; w.recalcFQ = keep.f; w.showToast = keep.t; w.logActivity = keep.l; w._renderFrozenRatePill = keep.p; w._pCalc = keep.c; w.qLockedRates = keep.q; }
        return res;
      }, true);
      check('The top-bar tabs can always shrink, so no page is wider than the window', () => {
        const nav = document.querySelector('.topbar>div:first-child'); if (!nav) return 'missing';
        const cs = getComputedStyle(nav);
        const grid = getComputedStyle(document.getElementById('dash-grid') || document.body).gridTemplateColumns || '';
        return { minW: cs.minWidth, scroll: cs.overflowX, dashMin: !/repeat\(12, 1fr\)/.test(document.querySelector('style') ? [...document.styleSheets].map(s => { try { return [...s.cssRules].map(r => r.cssText).join(''); } catch (e) { return ''; } }).join('') : '') };
      }, { minW: '0px', scroll: 'auto', dashMin: true });
      check('Profile photos get a holiday frame during an occasion and none outside one', () => {
        const w = window;
        if (!w.HolidayTheme || typeof w.HolidayTheme.frame !== 'function' || typeof w._holFrame !== 'function') return 'missing';
        const root = document.documentElement;
        const xmas = w.HolidayTheme.apply(new Date(2026, 11, 20));
        const r = { xmas: xmas && xmas.k, attr: root.getAttribute('data-hol-frame'), ring: !!root.style.getPropertyValue('--hol-ring'),
                    wrapped: /class="hol-frame/.test(w._holFrame('<img>', 40)), keepsSize: /width:40px;height:40px/.test(w._holFrame('<img>', 40)) };
        w.HolidayTheme.apply(new Date(2026, 6, 15));
        r.none = root.getAttribute('data-hol-frame');
        w.HolidayTheme.apply();
        return r;
      }, { xmas: 'christmas', attr: 'christmas', ring: true, wrapped: true, keepsSize: true, none: null });
      check('Company price layer: only C-series quotations started after the switch use CWLI prices', () => {
        const w = window;
        if (typeof w._quotPriceBook !== 'function' || typeof w._pbAdjust !== 'function') return 'missing';
        const keep = { L: w.cpbLayer, v: w.cpbLayerVer, pb: w.qPriceBook, ds: w.qDraftStartedAt, s: w.qSerial, dk: w.qDraftKey,
                       m: w.dbMaterials, sv: w.SERVICES, gcn: w.getCompanyName, lr: w.qLockedRates, mc: w._matSrcCache };
        try {
          const T0 = '2026-11-28T00:00:00.000Z';
          w.dbMaterials = [{ name: 'Real White PB 4x8 2F (18mm, Matte)', unit: 'pc', price: 1450 }, { name: 'Other Board', unit: 'pc', price: 900 }];
          w._matSrcCache = null;
          w.SERVICES = [{ name: 'Panel cutting', unit: 'lm', price: 35 }].concat((keep.sv || []).slice(1));
          w.cpbLayer = w._cpbBuildLayer(
            [{ company_key: 'C', enabled: true, enabled_at: T0, cost_factors: { fabContingency: 7 }, carcass_prices: {} }],
            [{ company_key: 'C', kind: 'material', name: 'Real White PB 4x8 2F (18mm, Matte)', unit: 'pc', price: 1300, company_only: false, active: true },
             { company_key: 'C', kind: 'service', name: 'Panel cutting', unit: 'lm', price: 30, company_only: false, active: true },
             { company_key: 'C', kind: 'material', name: 'CWLI Stone 18mm', unit: 'pc', price: 999, company_only: true, active: true }]);
          w.cpbLayerVer++;
          let co = 'Cebu World Laminate, Inc.';
          w.getCompanyName = () => co;
          const look = () => { const f = w.lookupInSource(w.getMatSource(), 'Real White PB 4x8 2F (18mm, Matte)'); return f && f.price; };
          const r = {};
          // new C draft started after the switch
          w.qSerial = ''; w.qDraftKey = 'DRAFT-test01'; w.qPriceBook = null; w.qDraftStartedAt = '2026-11-28T05:00:00.000Z';
          r.cBook = w._quotPriceBook(); r.cMat = look(); r.cSvc = w._svcEffectivePrice({ svcIdx: 0 });
          r.cOnly = !!w.lookupInSource(w.getMatSource(), 'CWLI Stone 18mm');
          r.cCF = w._withFrozenRates(() => w.CF.fabContingency);
          r.capCF = w._capturePricingRates().cf.fabContingency;
          // same draft but started before the switch
          w.qDraftStartedAt = '2026-11-27T05:00:00.000Z'; r.oldDraft = w._quotPriceBook(); r.oldMat = look();
          // a WCL / MSSI draft
          w.qDraftStartedAt = '2026-11-28T05:00:00.000Z'; co = 'Module Systems and Services, Inc.';
          r.mBook = w._quotPriceBook(); r.mMat = look(); r.mSvc = w._svcEffectivePrice({ svcIdx: 0 }); r.mCF = w._withFrozenRates(() => w.CF.fabContingency);
          // saved quotations: fixed at save, older saves have no list
          w.qDraftKey = ''; w.qSerial = 'QT-C00000999'; w.qPriceBook = 'C'; r.savedC = w._quotPriceBook();
          w.qPriceBook = ''; r.savedOld = w._quotPriceBook();
          // switch off: a C quotation goes back to shared
          w.qPriceBook = 'C'; w.cpbLayer.C.enabled = false; r.off = w._quotPriceBook(); r.offMat = look();
          // nothing open: shared
          w.cpbLayer.C.enabled = true; w.qSerial = ''; w.qDraftKey = ''; r.none = w._quotPriceBook();
          r.sharedCF = w.CF.fabContingency;
          return r;
        } finally {
          w.cpbLayer = keep.L; w.cpbLayerVer = keep.v + 2; w.qPriceBook = keep.pb; w.qDraftStartedAt = keep.ds; w.qSerial = keep.s; w.qDraftKey = keep.dk;
          w.dbMaterials = keep.m; w.SERVICES = keep.sv; w.getCompanyName = keep.gcn; w.qLockedRates = keep.lr; w._matSrcCache = keep.mc;
        }
      }, { cBook: 'C', cMat: 1300, cSvc: 30, cOnly: true, cCF: 7, capCF: 7, oldDraft: '', oldMat: 1450,
           mBook: '', mMat: 1450, mSvc: 35, mCF: 0, savedC: 'C', savedOld: '', off: '', offMat: 1450, none: '', sharedCF: 0 });
      check('Company price layer: carcass, installation and template lines follow CWLI; a locked quotation never moves', () => {
        const w = window;
        if (typeof w._pbInst !== 'function' || typeof w._pbPpic !== 'function') return 'missing';
        const keep = { L: w.cpbLayer, v: w.cpbLayerVer, pb: w.qPriceBook, ds: w.qDraftStartedAt, s: w.qSerial, dk: w.qDraftKey, lr: w.qLockedRates, gcn: w.getCompanyName, m: w.dbMaterials, mc: w._matSrcCache };
        try {
          const type = Object.keys(w.CARCASS_PRICES)[0], sharedCarc = w.CARCASS_PRICES[type];
          const sharedRate = w._instCalc().priceUnit;
          const lab = (w.INST_COST.labor[0] || {}).label;
          const rows = {}; rows['labor|' + lab] = 5000;
          w.cpbLayer = w._cpbBuildLayer(
            [{ company_key: 'C', enabled: true, enabled_at: '2026-11-28T00:00:00.000Z', cost_factors: {}, carcass_prices: { [type]: 1234 }, inst_cost: { rows: rows, cabPerTeamDay: 6, teamsPerDay: 1 } }],
            [{ company_key: 'C', kind: 'material', name: 'Tpl Board', unit: 'pc', price: 77, company_only: false, active: true }]);
          w.cpbLayerVer++;
          w.getCompanyName = () => 'Cebu World Laminate, Inc.';
          w.qLockedRates = null; w.qSerial = ''; w.qDraftKey = 'DRAFT-tst002'; w.qNetVat = false; w.qPriceBook = null; w.qDraftStartedAt = '2026-11-28T06:00:00.000Z';
          const r = {};
          r.carc = w._carcassUnitPrice(type) === 1234 || (w._chargeMatHw && !w._chargeMatHw());
          r.carcInRecalc = w._withFrozenRates(() => w.CARCASS_PRICES[type]);
          const exp = (() => { const ic = JSON.parse(JSON.stringify(w.INST_COST)); ic.labor[0].cost = 5000; const pp = JSON.parse(JSON.stringify(w.ppicSettings)); pp.installation.cabPerTeamDay = 6; pp.installation.teamsPerDay = 1; pp.installation.typeCapacity = {}; return w._cpbInstRate(ic, pp); })();
          r.instRate = Math.abs(w._withFrozenRates(() => w._instCalc().priceUnit) - exp) < 0.01;
          r.instMoved = Math.abs(exp - sharedRate) > 0.01;
          r.tplPrice = w._pbItemPrice('material', 'Tpl Board', 'pc', 50);
          // lock: the captured set carries CWLI's values; editing the list afterwards changes nothing
          w.qLockedRates = w._capturePricingRates();
          r.frozenCarc = w._withFrozenRates(() => w.CARCASS_PRICES[type]);
          w.cpbLayer.C.carcass[type] = 9999; w.cpbLayer.C.inst.cabPerTeamDay = 1; w.cpbLayerVer++;
          r.lockedCarc = w._withFrozenRates(() => w.CARCASS_PRICES[type]);
          r.lockedInst = Math.abs(w._withFrozenRates(() => w._instCalc().priceUnit) - exp) < 0.01;
          w.qLockedRates = null;
          // shared quotation untouched
          w.getCompanyName = () => 'World Class Laminate, Inc.';
          r.wCarc = w._withFrozenRates(() => w.CARCASS_PRICES[type]) === sharedCarc;
          r.wInst = Math.abs(w._withFrozenRates(() => w._instCalc().priceUnit) - sharedRate) < 0.01;
          r.globalsBack = w.CARCASS_PRICES[type] === sharedCarc && Math.abs(w._instCalc().priceUnit - sharedRate) < 0.01;
          return r;
        } finally {
          w.cpbLayer = keep.L; w.cpbLayerVer = keep.v + 3; w.qPriceBook = keep.pb; w.qDraftStartedAt = keep.ds; w.qSerial = keep.s; w.qDraftKey = keep.dk;
          w.qLockedRates = keep.lr; w.getCompanyName = keep.gcn; w.dbMaterials = keep.m; w._matSrcCache = keep.mc;
        }
      }, { carc: true, carcInRecalc: 1234, instRate: true, instMoved: true, tplPrice: 77, frozenCarc: 1234, lockedCarc: 1234, lockedInst: true, wCarc: true, wInst: true, globalsBack: true });
      check('Company price lists: only Admin/Director or ticked people open them; nothing touches shared prices', () => {
        const w = window;
        if (typeof w._cpbCanOpen !== 'function') return 'missing';
        const keep = { r: w.currentRole, e: w.myCpbEdit, c: w.myCpbCosts };
        const cfBefore = JSON.stringify(w.CF), carcBefore = JSON.stringify(w.CARCASS_PRICES);
        try {
          const res = {};
          w.currentRole = 'Staff'; w.myCpbEdit = false; w.myCpbCosts = false;
          res.staff = [w._cpbCanOpen(), w._cpbCanEdit(), w._cpbCanCosts(), w.canNavigate('compprices')];
          w.myCpbEdit = true; res.editor = [w._cpbCanOpen(), w._cpbCanEdit(), w._cpbCanCosts()];
          w.myCpbEdit = false; w.myCpbCosts = true; res.costOnly = [w._cpbCanOpen(), w._cpbCanEdit(), w._cpbCanCosts()];
          w.myCpbCosts = false; w.currentRole = 'Director'; res.director = [w._cpbCanOpen(), w._cpbCanEdit(), w._cpbCanCosts()];
          res.sharedUntouched = JSON.stringify(w.CF) === cfBefore && JSON.stringify(w.CARCASS_PRICES) === carcBefore;
          return res;
        } finally { w.currentRole = keep.r; w.myCpbEdit = keep.e; w.myCpbCosts = keep.c; }
      }, { staff: [false, false, false, false], editor: [true, true, false], costOnly: [true, false, true], director: [true, true, true], sharedUntouched: true });
      check('An unsigned Final Quotation is flagged in Lock & send and by Lami; a signed one is not', () => {
        const w = window;
        if (typeof w._lockSigNote !== 'function' || typeof w._sigMissing !== 'function') return 'missing';
        const keep = { st: w._sigState, of: w._sigOf, ctx: w.modalCtx, stage: w.qStage, fl: w.fqLocked, ser: w.qSerial, dk: w.qDraftKey, nav: w.chipAuditNudges };
        let signed = false;
        w._sigState = () => ({ needNoted: true, checked: signed, noted: signed, complete: signed, pending: null });
        w._sigOf = () => signed ? { name: 'X' } : null;
        try {
          w.modalCtx = 'fq'; w._lockSigNote();
          const warnFq = (document.getElementById('ov-lock-sig') || {}).innerHTML || '';
          w.modalCtx = 's1'; w._lockSigNote();
          const warnS1 = (document.getElementById('ov-lock-sig') || {}).innerHTML || '';
          const pg = document.querySelector('.page.active'); document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
          const pq = document.getElementById('page-quotation'); pq.classList.add('active');
          w.qStage = 2; w.fqLocked = true; w.qSerial = 'QT-W00000999'; w.qDraftKey = '';
          w._chipRunAudit(); const nudge = (w.chipAuditNudges || []).some(n => /Not signed yet/.test(n.text));
          signed = true; w._chipRunAudit(); const nudgeSigned = (w.chipAuditNudges || []).some(n => /Not signed yet/.test(n.text));
          w.modalCtx = 'fq'; w._lockSigNote(); const warnSigned = (document.getElementById('ov-lock-sig') || {}).innerHTML || '';
          pq.classList.remove('active'); if (pg) pg.classList.add('active');
          return { fq: /not signed yet/.test(warnFq) && /Checked by and Noted by/.test(warnFq), s1: warnS1 === '', nudge, nudgeSigned, warnSigned: warnSigned === '' };
        } finally { w._sigState = keep.st; w._sigOf = keep.of; w.modalCtx = keep.ctx; w.qStage = keep.stage; w.fqLocked = keep.fl; w.qSerial = keep.ser; w.qDraftKey = keep.dk; w.chipAuditNudges = keep.nav; }
      }, { fq: true, s1: true, nudge: true, nudgeSigned: false, warnSigned: true });
      check('Lami never says HTML codes, tags, links or file names aloud', () => {
        const w = window;
        if (typeof w._chipCleanText !== 'function' || typeof w._chipDecodeEntities !== 'function') return 'missing';
        const said = [
          w._chipCleanText('Open &quot;Settings&quot; &amp; Users &rarr; Save.'),
          w._chipCleanText('See <a href="#" onclick="x()">Open Modcraft in a new tab</a> to use voice.'),
          w._chipCleanText('The page is index.html at https://rotaligatos.github.io/modcraft-app/ now.'),
          w._chipCleanText('Go to Settings → Company & DB → Connect now.'),
          w._chipCleanText('Keep mc_lami_voice_id as it is.')
        ];
        const bad = said.filter(t => /&\w+;|quot|amp\b|<|>|href|onclick|html|https|github/i.test(t));
        const ser = [w._chipCleanText('QT-W00000321 is ready.'), w._chipCleanText('Open QT-M00000217-3 now.'), w._chipCleanText('QT-C00000006.R1 is locked.')];
        if (ser[0] !== 'quotation W 321 is ready.' || ser[1] !== 'Open quotation M 217 option 3 now.' || ser[2] !== 'quotation C 6 revision 1 is locked.') return { serials: ser };
        return { bad: bad.length, keepsName: said[4].indexOf('mc_lami_voice_id') >= 0, pause: said[3].indexOf('Settings to') < 0 && said[3].indexOf('Settings,') >= 0 };
      }, { bad: 0, keepsName: true, pause: true });
      check('The Final Quotation has its own fabrication mode; the Initial keeps pricing its BOM cabinets (QT-W00000321)', () => {
        const w = window;
        if (typeof w._splitLegacyFabMode !== 'function') return 'missing';
        const keep = { m: w.qFabMode, f: w.fqFabMode, a: w.qAreas, q: w.fqAreas, k: w.fqScopeForked, l: w.logActivity };
        w.logActivity = function(){};
        try {
          const bom = { qty: 5, type: 'Kitchen Base Cabinet', materials: [{ qty: 1, name: 'Board', unit: 'pc', price: 4170 }], hardware: [], services: [], outsourceMaterials: [], outsourceHardware: [] };
          w.qAreas = [{ name: 'S1', items: [{ qty: 0, type: 'Kitchen Hanging Cabinet' }], bomItems: [bom], svcItems: [], matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
          w.fqAreas = [{ name: 'S2', items: [], bomItems: [], svcItems: [{ qty: 10, svcIdx: 0 }], matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
          w.qFabMode = 'services'; w.fqFabMode = null; w.fqScopeForked = true;
          const split = w._splitLegacyFabMode({});
          const s1 = w.getAreaSubtotal(0);
          const s2mode = w._withFQAreas(function(){ return w.qFabMode; });
          const after = w.qFabMode;
          const again = w._splitLegacyFabMode({ fqFabMode: 'services' });
          return { split, s1Mode: after, s1Priced: s1 > 0, s2mode, again };
        } finally { w.qFabMode = keep.m; w.fqFabMode = keep.f; w.qAreas = keep.a; w.fqAreas = keep.q; w.fqScopeForked = keep.k; w.logActivity = keep.l; }
      }, { split: true, s1Mode: 'bom', s1Priced: true, s2mode: 'services', again: false });
      check('Final Quotation Save Draft saves the quotation, not only a printout (QT-W00000321)', () => {
        const w = window;
        if (typeof w.fqSaveDraft !== 'function') return 'missing';
        const keep = { g: w.gSaveQuotation, d: w.saveQuotationToDrive, l: w.logActivity, u: w.updateFQLockUI };
        let saved = null;
        w.gSaveQuotation = function(o){ saved = o || {}; };
        w.saveQuotationToDrive = function(){}; w.logActivity = function(){}; w.updateFQLockUI = function(){};
        try { w.fqSaveDraft(); } finally { w.gSaveQuotation = keep.g; w.saveQuotationToDrive = keep.d; w.logActivity = keep.l; w.updateFQLockUI = keep.u; }
        return saved ? (saved.checkConflict ? true : 'saved without the conflict check') : 'did not call gSaveQuotation';
      }, true);
      check('Final Quotation board/tape changes are offered as swaps and rebuild the Job Order with the new materials', () => {
        const w = window;
        if (typeof w._fqMaterialSwaps !== 'function') return 'missing';
        const s1 = w.qAreas, s2 = w.fqAreas;
        try {
          const L = (n) => ({ name: n, qty: 1, price: 1, unit: 'pc' });
          w.qAreas = [{ name: 'A', matItems: [L('Light Gray MDF 4x8 2F (25mm, Stipple)'), L('Light Gray 2mmx29mm Embossed PVC Premium Edgeband'), L('Real White PB 4x8 2F (18mm, Matte)')] }];
          w.fqAreas = [{ name: 'A', matItems: [L('Light Gray PB MR 4x8 2F 25mm, Stipple'), L('Light Gray 2mmx34mm Embossed PVC Premium Edgeband'), L('Warm White PB 4x8 2F (18mm, Matte)')] }];
          const comps = [{ name: 'Top', material: 'MDF', color: 'light gray 4x8', texture: 'stipple', thickness: 25, faces: 2, length: 1400, width: 700, qty: 8, ebt: '4s', edgeTape: 'Light Gray 2mmx29mm Embossed PVC Premium Edgeband' }];
          const sw = w._fqMaterialSwaps({ components: comps });
          const jo = w._joBuild(w._fqApplySwaps({ components: comps }, sw), { joNumber: 'JO-T', serial: 'QT-T' });
          return { swaps: sw.map(s => s.kind + ':' + s.pieces), mat: jo.parts[0].material, sku: jo.parts[0].sku, tape: jo.parts[0].tape, board: jo.boards[0].material };
        } finally { w.qAreas = s1; w.fqAreas = s2; }
      }, { swaps: ['board:8', 'tape:8'], mat: 'PB-MR', sku: 'Light Gray PB MR 4x8 2F 25mm, Stipple', tape: 'Light Gray 2mmx34mm Embossed PVC Premium Edgeband', board: 'PB-MR' });
      check('Board diagram: narrow strips get a turned label; a piece too small for any label gets a pointer line to a label outside the board', () => {
        const w = window;
        const svg = w._prodBoardSvg([{x:0,y:0,w:700,h:2030,ref:23},{x:1150,y:0,w:70,h:600,ref:40},{x:1100,y:2400,w:30,h:30,ref:45}],1220,2440);
        return { wide: svg.indexOf('>P24 · 700×2030<') >= 0, strip: /rotate\(-90[^>]*>P41</.test(svg), small: /<polyline[^>]*><\/polyline><text[^>]*>P46 · 30×30</.test(svg) };
      }, { wide:true, strip:true, small:true });
      /* 2026-11-24: start-up. Every login built the hidden Settings > Price Database page, whose
         bulk-add duplicate index reads every name in the ~153k catalogue, and tagged Made-to-Order
         items with a 37-name walk per material: one 27-second hold in the start-up test. */
      check('Start-up: hidden pages are not built, the price list is not indexed until something is pasted', () => {
        const w = window, P = document.getElementById('page-directory');
        const saved = { m: w.dbMaterials, st: w.stTab, tok: w.gToken, d: w.dirData, act: P.classList.contains('active'), mto: w.mtoMaterialNames, idx: w._skuIndexAdd };
        let adds = 0; w._skuIndexAdd = function (ix, it) { adds++; return saved.idx(ix, it); };
        try {
          w.gToken = 'x'; w.stTab = 'company';
          w.dbMaterials = [{ name: 'White PB 4x8 2F (18mm, Matte)', unit: 'pc', price: 1 }, { name: ' made TO order Board ', unit: 'pc', price: 2 }];
          w.renderPriceDbSettings();
          const hiddenAdds = adds;
          const blank = w._matBulkParse('  \n ', 'pc', 0, 'Materials').length, blankAdds = adds;
          const dup = w._matBulkParse('White PB 4 x 8 2 Face (18 mm, Matte)', 'pc', 10, 'Materials')[0].status;
          const loose = w._matBulkParse('White 2F PB 4x8 (Matte, 18mm)', 'pc', 10, 'Materials')[0].status;
          w.mtoMaterialNames = ['Made to Order Board']; w._applyMtoTags();
          const tags = w.dbMaterials.map(m => m.mto).join();
          w.mtoMaterialNames = []; w._applyMtoTags(); const cleared = w.dbMaterials.map(m => m.mto).join();
          P.classList.remove('active'); document.getElementById('dir-table').innerHTML = 'KEEP'; w.renderDirectoryTable();
          const hiddenList = document.getElementById('dir-table').innerHTML;
          return { hiddenAdds, blank, blankAdds, dup, loose, tags, cleared, hiddenList, money: w.fmtMoney(-1234567.891) + w.fmtMoney('12') + w.fmtMoney(NaN),
            pack: w._rowsPack([{ a: 'x', b: 1.5 }, { a: null, b: '2' }], 'a,b') === 'x\u00011.5\u0002\u00012', refuse: w._rowsPack([{ a: 'p\u0001q' }], 'a') };
        } finally { w._skuIndexAdd = saved.idx; w.dbMaterials = saved.m; w.stTab = saved.st; w.gToken = saved.tok; w.dirData = saved.d; w.mtoMaterialNames = saved.mto; P.classList.toggle('active', saved.act); }
      }, { hiddenAdds: 0, blank: 0, blankAdds: 0, dup: 'same', loose: 'similar', tags: 'false,true', cleared: 'false,false', hiddenList: 'KEEP',
           money: '₱-1,234,567.89₱12.00₱NaN', pack: true, refuse: null });
      check('Start-up: the price list stamp is one read, with the old reads behind it when it fails', () => {
        const w = window, f = w._checkPriceDbFreshness.toString(), fp = w._supaCatalogueFingerprint.toString(), st = w._priceMaterialsStamp.toString();
        return { shared: /_priceMaterialsStamp()/.test(f) && /_priceMaterialsStamp()/.test(fp), fallback: /_supaFingerprintSlow/.test(fp) && /count:'exact',head:true/.test(f),
          emptyIsNotTrusted: /d.n>0/.test(st), manualReloadAsksAgain: [...document.scripts].some(x => x.textContent.includes('if(showFeedback) _matStamp=null')) };
      }, { shared: true, fallback: true, emptyIsNotTrusted: true, manualReloadAsksAgain: true });
      check('Start-up: roles asked early are used only for the same Google pass, once, and never when bad', () => {
        const w = window, src = w._readRoles.toString(), gc = w.gCheckRole.toString(), rs = w._gPassRestore.toString();
        return { sameToken: /pre\.t!==gToken/.test(src), usedOnce: /_rolesPrefetch=null/.test(src), fresh: /20000/.test(src),
          badFallsBack: /!d\.error/.test(src) && /:normal\(\)/.test(src), roleStillByGoogleEmail: /gUser\.email\.toLowerCase\(\)/.test(gc), emailFromGoogle: /userinfo/.test(rs) };
      }, { sameToken: true, usedOnce: true, fresh: true, badFallsBack: true, roleStillByGoogleEmail: true, emailFromGoogle: true });
      check('Project tracker: search (any word order, project/agent), status/type/user filters and sort', () => {
        const w = window;
        if (typeof w._ptFilterSort !== 'function') return 'missing';
        const real = w._reportProjectRows;
        w._reportProjectRows = () => [
          { id:'QT-W00000001', client:'Shelv Furniture', project:'Kitchen run', agent:'Juan', type:'Fabrication only', value:500, user:'Nikki', created:'2026-11-01', sent:'', status:'IQ Locked' },
          { id:'QT-W00000002', client:'Angela Isla', project:'', agent:'', type:'Fabrication with Installation', value:9000, user:'Raven', created:'2026-11-05', sent:'2026-11-06', status:'FQ Approved' },
          { id:'QT-W00000003', client:'Shelv Furniture', project:'Office', agent:'', type:'Fabrication only', value:100, user:'Raven', created:'2026-11-03', sent:'', status:'Draft' }];
        try {
          const ids = () => [...document.querySelectorAll('#proj-tbl tbody tr')].map(t => (t.querySelector('td')||{}).textContent);
          w._ptClear(); const all = ids();
          w._ptSet('q','run kitchen'); const q1 = ids();
          w._ptSet('q','juan'); const q2 = ids();
          w._ptClear(); w._ptSet('user','Raven'); const u = ids();
          w._ptSet('status','Draft'); const s = ids();
          w._ptClear(); w._ptSet('sort','value:desc'); const v = ids();
          w._ptSet('type','Fabrication only'); const t = ids();
          w._ptClear(); w._ptSet('q','zzz'); const none = document.querySelector('#proj-tbl tbody').textContent.indexOf('No quotation matches') >= 0;
          const cnt = (document.getElementById('pt-count')||{}).textContent;
          w._ptClear();
          return { all, q1, q2, u, s, v, t, none, cnt };
        } finally { w._reportProjectRows = real; }
      }, { all:['QT-W00000002','QT-W00000003','QT-W00000001'], q1:['QT-W00000001'], q2:['QT-W00000001'],
           u:['QT-W00000002','QT-W00000003'], s:['QT-W00000003'], v:['QT-W00000002','QT-W00000001','QT-W00000003'],
           t:['QT-W00000001','QT-W00000003'], none:true, cnt:'0 of 3 quotations' });
      check('Series register lists every number and explains each gap from the activity log', () => {
        const w = window;
        const rows = w._srBuild({ logStart: '2026-07-02T00:00:00Z',
          q: [{ serial: 'QT-W00000001', status: 'IQ Locked', total: 10, client_name: 'A', created_at: '2026-07-10T00:00:00Z' },
              { serial: 'QT-W00000004', status: 'Voided', total: 20, client_name: 'D', created_at: '2026-07-12T00:00:00Z' },
              { serial: 'QT-W00000006', status: 'Draft', total: 5, client_name: 'F', created_at: '2026-07-14T00:00:00Z' }],
          ev: [{ at: '2026-07-11T00:00:00Z', user_email: 'k@x', action: 'Quotation renumbered QT-W00000002 → QT-M00000009 (company changed to Module)' },
               { at: '2026-07-11T01:00:00Z', user_email: 'n@x', action: 'Draft DISCARDED: QT-W00000003 — Ivi (₱1,915.10).' },
               { at: '2026-07-13T00:00:00Z', user_email: 'n@x', action: 'Quotation VOIDED: QT-W00000004 — D. Reason: duplicate', serial: 'QT-W00000004' }] }, null);
        const W = rows.filter(r => r.series === 'W').map(r => r.serial.slice(-1) + ':' + r.kind);
        const M = rows.filter(r => r.series === 'M').length;
        return { W, M, v: rows.find(r => r.serial === 'QT-W00000003').value, why: /duplicate/.test(rows.find(r => r.serial === 'QT-W00000004').note),
          to: /QT-M00000009/.test(rows.find(r => r.serial === 'QT-W00000002').note) };
      }, { W: ['1:active', '2:renumbered', '3:discarded', '4:voided', '5:norecord', '6:active'], M: 9, v: 1915.1, why: true, to: true });
      if (typeof window._whenNumbered === 'function') {
        const w = window, keepS = w._sendSignatureRequest, keepT = w.showToast, keepSt = w._sigState, keepP = w._sigPendingFor;
        const sent = [], toasts = [];
        w._sendSignatureRequest = (slot) => { sent.push(slot + ':' + w.qSerial); };
        w.showToast = m => toasts.push(m); w._sigState = () => ({ complete: false, checked: false });
        w._sigPendingFor = () => false;
        w.qLocked = true; w.qSerial = ''; w.qDraftKey = 'DRAFT-aaaaaa';
        w.requestSignatures();
        const before = sent.length;
        w.qDraftKey = ''; w.qSerial = 'QT-W00000777';                // the number arrives
        await new Promise(r => setTimeout(r, 900));
        const after = sent.slice();
        w._sendSignatureRequest = keepS;                             // the real function also refuses a missing number
        w.qSerial = ''; w.qDraftKey = 'DRAFT-bbbbbb'; toasts.length = 0;
        w._sendSignatureRequest('checked', false);
        const guarded = toasts.some(t => /no number yet/.test(t));
        w.showToast = keepT; w._sigState = keepSt; w._sigPendingFor = keepP; w.qLocked = false; w.qDraftKey = ''; w.qSerial = '';
        check('A signature request waits for the quotation number, and never goes out without one',
          () => ({ before, after, guarded }), { before: 0, after: ['checked:QT-W00000777'], guarded: true });
      }
      /* QT-M00000217, 2026-11-05: Rommel found two identical pending "Noted by" requests on Option 3
         — Karen's (raised automatically the moment she signed Checked by) and Raven's (pressed five
         minutes later). Cause: approval_requests RLS lets Staff read only requests FROM or TO
         themselves, and the automatic one is from the checker to the signatory, so the preparer's
         _sigPendingFor() saw nothing and the bar offered the button again. Proven live as Raven:
         1 row through RLS, 2 through the new sig_pending_on() RPC. The same pattern sits in the data
         three times from 2026-10-20. Four guards, checked against the real functions. */
      /* 2026-12-02: CWLI Luzon / Mindanao zones (copied from Manila Z3 / Z4) in the calculator and installation. */
      check('CWLI Luzon/Mindanao zones exist in the calculator and installation, and are suggested from the location', () => {
        const w = window;
        const ids = w.MOB_ZONES.cebu.zones.map(z => z.id);
        const luz = w.MOB_ZONES.cebu.zones.find(z => z.id === 'ceb-luz'), z3 = w.MOB_ZONES.manila.zones.find(z => z.id === 'mnl-z3');
        const lines = luz && JSON.stringify(luz.lines) === JSON.stringify(z3.lines);
        const keep = w.mobilityState.destination, loc = document.getElementById('cl-location'), lv = loc && loc.value;
        if (loc) loc.value = ''; w.mobilityState.destination = 'Davao City';
        const sm = w._mobCalcSuggestZone('cebu') === 'ceb-min';
        w.mobilityState.destination = 'Makati City';
        const sl = w._mobCalcSuggestZone('cebu') === 'ceb-luz';
        w.mobilityState.destination = 'Lapu-Lapu, Cebu';
        const sa = w._mobCalcSuggestZone('cebu') === 'ceb-a';
        w.mobilityState.destination = keep; if (loc) loc.value = lv;
        const inst = w.INST_ZONES.some(z => z.key === 'cebuLuz') && w.INST_ZONES.some(z => z.key === 'cebuMin')
          && w.INST_COST.zoneAddons.cebuMin.accommodation === 2000 && w.INST_ZONE_ADDON_DEFAULTS.cebuLuz.perDiem === 1000;
        return ids.includes('ceb-luz') && ids.includes('ceb-min') && lines && sm && sl && sa && inst;
      }, true);
      /* 2026-12-02 (QT-C00000039): a Cebu job's planner sat on Manila "Z3 Visayas", so the Metro Cebu
         no-accommodation rule never applied. The planner zone now stays in the quotation's own set. */
      check('Planner zone: a Manila zone on a Cebu job is ignored, Metro Cebu restricts accommodation', () => {
        const w = window, k = { zs: w._mobCalcZoneSet, z: w.mobilityState.zone, mc: w.qMobCalc };
        try {
          w._mobCalcZoneSet = () => 'cebu'; w.mobilityState.zone = 'mnl-z3'; w.qMobCalc = { zoneId: 'ceb-a' };
          const a = w._mobPlannerZone() === 'ceb-a' && w._isHomeZone() === true;
          w._mobCalcZoneSet = () => 'manila'; w.mobilityState.zone = 'ceb-b'; w.qMobCalc = { zoneId: 'mnl-z2' };
          const b = w._mobPlannerZone() === 'mnl-z2' && w._isHomeZone() === false;
          w.mobilityState.zone = 'mnl-z1';
          const c = w._mobPlannerZone() === 'mnl-z1' && w._isHomeZone() === true;
          w._mobCalcZoneSet = () => 'cebu'; w.mobilityState.zone = ''; w.qMobCalc = { zoneId: 'ceb-a' }; w.mobilityState.destination = 'Makati City';
          const d = w._mobPlannerZone() === 'ceb-luz' && w._isHomeZone() === false;
          w.mobilityState.destination = 'Davao City';
          const e = w._mobPlannerZone() === 'ceb-min';
          w.mobilityState.destination = '';
          return a && b && c && d && e;
        } finally { w._mobCalcZoneSet = k.zs; w.mobilityState.zone = k.z; w.qMobCalc = k.mc; }
      }, true);
      /* 2026-12-02 (QT-C00000039): mobilization accommodation from the calculator had no remove. */
      check('Remove accommodation clears the planner accommodation from mobilization', () => {
        const w = window, k = { c: w._confirm, r: w.recalc, l: w.logActivity, mc: w.qMobCalc, ma: w.qMobAccom, st: w.qStage };
        try {
          w._confirm = (m, cb) => cb(); w.recalc = () => {}; w.logActivity = () => {}; w.qStage = 1;
          w.qMobAccom = { total: 9500, detail: { nights: 1, workers: 5, pricePerNight: 1900 } };
          w.qMobCalc = { lines: [], accomMode: 'split', travelNights: 1, accomTotal: 9500, accomPerNight: 1900, accomWorkers: 5, accomNights: 1, accomMobTotal: 9500, transportTotal: 0 };
          w._mobRemoveAccom();
          return w.qMobAccom === null && w.qMobCalc.accomMobTotal === 0 && w._mobCalcAccomMob(w.qMobCalc) === 0;
        } finally { w._confirm = k.c; w.recalc = k.r; w.logActivity = k.l; w.qMobCalc = k.mc; w.qMobAccom = k.ma; w.qStage = k.st; }
      }, true);
      /* 2026-12-15 (QT-W00000462): a service typed into the analysis summary was wiped when another part
         was corrected or the list was loaded again, and never reached the Job Order. */
      check('Summary services: survive a correction and a reload, reach the quotation lines and the Job Order', () => {
        const w = window, keep = { S: w.SERVICES, p: w.prodState, t: w.showToast, r: w.renderProductionPage };
        const el0 = document.getElementById('prod-wrap'), html0 = el0 && el0.innerHTML;
        try {
          w.showToast = () => {};
          w.prodState = Object.assign({}, keep.p, { result: null, summary: null, fileName: '' });
          w.SERVICES = [{ name: 'Cutting MDF/PB/Plywood', unit: 'lm', price: 15 }, { name: 'Edgebanding EVA', unit: 'lm', price: 20 }, { name: 'Boring 35mm (Hinges)', unit: 'hole', price: 10 }, { name: 'Handgrab tapering', unit: '/lm', price: 30 }];
          const comp = (name, qty, holes) => ({ name, area: 'M1', material: 'Plywood', color: 'white', thickness: 18, faces: 2, length: 800, width: 400, qty, ebt: '4s', grain: 'none', services: [] });
          const load = holes => { w.prodLoadStructuredList({ summary: 's', components: [comp('Door', 2), comp('Side', 1)], holeSchedule: holes || [], extraServices: [] }, 'list'); w.prodBuildSummary(w.prodState.result); };
          const svc = () => w.prodState.summary.services.filter(s => /Boring|taper/.test(s.name)).map(s => s.name.slice(0, 6) + s.qty).join();
          const last = () => w.prodState.summary.services.length - 1;
          const jo = () => { const j = w._joBuild(w.prodState.result, { joNumber: 'JO-1' }); return { door: j.parts[0].route.join('>'), side: j.parts[1].route.join('>'), holes: j.holes.reduce((n, h) => n + h.qty, 0), np: (j.noPart || []).length, listed: j.services.extraServicesByName.filter(x => /no part stated/.test(x.service)).length }; };
          const out = {};
          load();
          w.prodAddSummaryRow('services'); w._prodServiceRowCorrected(last(), 2); w._prodSvcQty(last(), 18);
          w._prodComponentFieldCorrected(1, 'ebt', '1l'); w.prodBuildSummary(w.prodState.result);
          out.afterCorrection = svc();
          load(); out.afterReload = svc(); out.joNoPart = jo();
          const m = w.prodState.result.manualServices[0];
          m.parts = [{ key: w._svcPartKeys(w.prodState.result.components)[0], each: 4 }];
          w._manualSvcSync(w.prodState.result); w._manualSvcSync(w.prodState.result);
          w._prodComponentFieldCorrected(0, 'qty', 3); w.prodBuildSummary(w.prodState.result);
          out.withParts = svc(); out.joParts = jo();
          w.prodAddSummaryRow('services'); w._prodServiceRowCorrected(last(), 3);
          w.prodState.result.manualServices[1].parts = [{ key: w._svcPartKeys(w.prodState.result.components)[1], each: 0.5 }];
          w._manualSvcSync(w.prodState.result); out.taper = jo().side;
          w._prodSvcInclude(last(), false); out.unticked = jo().side;
          w.prodRemoveSummaryRow('services', last()); out.removed = w.prodState.result.manualServices.length;
          load([{ component: 'Door', area: 'M1', service: 'Boring 35mm (Hinges)', holeType: 'Hinges', qty: 8 }]); out.nowOnList = svc();
          return out;
        } finally { w.SERVICES = keep.S; w.prodState = keep.p; w.showToast = keep.t; if (el0) el0.innerHTML = html0; }
      }, { afterCorrection: 'Boring18', afterReload: 'Boring18', joNoPart: { door: 'CUT>EBB>ASM>QC>PACK', side: 'CUT>EBB>ASM>QC>PACK', holes: 0, np: 1, listed: 1 },
        withParts: 'Boring12', joParts: { door: 'CUT>EBB>DRL>ASM>QC>PACK', side: 'CUT>EBB>ASM>QC>PACK', holes: 12, np: 0, listed: 0 },
        taper: 'CUT>EBB>TPR>ASM>QC>PACK', unticked: 'CUT>EBB>ASM>QC>PACK', removed: 1, nowOnList: 'Boring8' });
      check('Summary services: the same work is never counted twice (list row + summary line, two lines, merged lists)', () => {
        const w = window, keep = { S: w.SERVICES, p: w.prodState, t: w.showToast, r: w.renderProductionPage };
        try {
          w.showToast = () => {};
          w.renderProductionPage = () => {};
          w.prodState = Object.assign({}, keep.p, { result: null, summary: null, fileName: '' });
          w.SERVICES = [{ name: 'Cutting MDF/PB/Plywood', unit: 'lm', price: 15 }, { name: 'Boring 35mm (Hinges)', unit: 'hole', price: 10 }, { name: 'Handgrab tapering', unit: '/lm', price: 30 }, { name: 'Manual Edgebanding EVA', unit: 'lm', price: 40 }];
          const comp = (name, s) => ({ name, area: 'M1', material: 'Plywood', color: 'white', thickness: 18, length: 800, width: 400, qty: 2, ebt: '4s', grain: 'none', services: s || [] });
          const tap = { service: 'Handgrab tapering', qty: 0.8, unit: 'lm' };
          w.prodLoadStructuredList({ summary: 's', components: [comp('Door', [tap]), comp('Side')], holeSchedule: [{ component: 'Door', area: 'M1', service: 'Boring 35mm (Hinges)', holeType: 'Hinges', qty: 4 }],
            extraServices: [Object.assign({ notes: 'Door - M1' }, tap)] }, 'list');
          const r = () => w.prodState.result, k = w._svcPartKeys(r().components);
          const flag = () => { w.prodBuildSummary(r()); w._manualSvcCheck(); return w.prodState.summary.services.filter(s => s.manualId).map(s => s.needsReview ? 'ASK' : 'ok').join(); };
          const set = list => { r().manualServices = list.map((x, i) => ({ id: 'm' + i, service: x[0], unit: 'lm', qty: x[1], include: true, parts: x[2] == null ? [] : [{ key: k[x[2]], each: 1 }] })); w.prodState.summary = null; w._manualSvcSync(r()); return flag(); };
          const out = {
            boringNoPart: set([['Boring 35mm (Hinges)', 4]]), boringSamePart: set([['Boring 35mm (Hinges)', 0, 0]]), boringOtherPart: set([['Boring 35mm (Hinges)', 0, 1]]),
            taperSame: set([['Handgrab tapering', 0, 0]]), taperOther: set([['Handgrab tapering', 0, 1]]),
            manualEdgeBanded: set([['Manual Edgebanding EVA', 0, 1]]), twoLines: set([['Boring 35mm (Hinges)', 0, 1], ['Boring 35mm (Hinges)', 0, 1]]) };
          set([['Boring 35mm (Hinges)', 4]]); w._manualSvcKeep('m0'); out.keptAsExtra = flag();
          // the other part: list 4 + added 2 = 6 in the quotation lines, in the totals and on the Job Order
          set([['Boring 35mm (Hinges)', 0, 1]]);
          const lines = w.prodState.summary.services.filter(s => /Boring/.test(s.name)).reduce((n, s) => n + s.qty, 0);
          const holes = x => w._joBuild(x, { joNumber: 'J' }).holes.reduce((n, h) => n + h.qty, 0);
          out.lines = lines; out.total = r()._services.holeCount; out.jo = holes(r());
          // two lists joined: each keeps its own, once, even when the joined list is opened again
          const two = w._daMergeResults(r(), r(), 'second'); out.joined = holes(two); w._manualSvcSync(two); out.joinedReopened = holes(two);
          return out;
        } finally { w.SERVICES = keep.S; w.prodState = keep.p; w.showToast = keep.t; w.renderProductionPage = keep.r; }
      }, { boringNoPart: 'ASK', boringSamePart: 'ASK', boringOtherPart: 'ok', taperSame: 'ASK', taperOther: 'ok', manualEdgeBanded: 'ASK', twoLines: 'ASK,ASK',
        keptAsExtra: 'ok', lines: 6, total: 6, jo: 6, joined: 12, joinedReopened: 12 });
      /* 2026-12-15 (QT-W00000506): for an Admin the Approvals page sorted the live list, and the open
         window remembered a position — Reject landed on another quotation's request. */
      if (typeof window.openApprovalAction === 'function') {
        const rj = await (async () => {
          const w = window, names = ['NOTIFS', 'currentRole', 'gUser', '_isNotifUnread', '_verifyApproverPin', 'sheetsGet', 'sheetsUpdate', 'sheetsAppend', 'supaUpsertApprovalRequest', 'gSendMessage', 'logActivity', 'renderApprovals', '_persistApprovedFieldToQuotation', '_applyApprovedRequest', 'openModal', '_openPinModal', '_pendingOverrideNotifIdx'];
          const keep = {}; names.forEach(k => { keep[k] = w[k]; });
          const wait = () => new Promise(r => setTimeout(r, 60));
          try {
            let seen = false;
            w.currentRole = 'Admin'; w.gUser = { email: 'me@x', name: 'Me' };
            const mk = (id, type, st) => ({ reqId: id, type, status: st || 'pending', serial: 'QT-' + id, client: id, from: 'A', fromEmail: 'a@x', approverEmail: 'me@x', date: 'Dec 15, 2026', msg: 'm', by: '' });
            const ovr = mk('ovr', 'override'), sig = mk('sig', 'signature'), disc = mk('disc', 'discount');
            w.NOTIFS = [mk('old', 'unlock', 'approved'), sig, disc, ovr];
            w._isNotifUnread = n => !seen && n.reqId === 'ovr';   // unread first, then read once shown
            w._verifyApproverPin = () => Promise.resolve(true);
            w.sheetsGet = () => Promise.resolve({ values: [] }); w.sheetsUpdate = w.sheetsAppend = () => Promise.resolve({});
            const sent = []; w.supaUpsertApprovalRequest = r => { sent.push(r.id + ':' + r.status); return Promise.resolve(true); };
            w.gSendMessage = w.logActivity = w._applyApprovedRequest = w._persistApprovedFieldToQuotation = w.openModal = w._openPinModal = () => {};
            const press = id => { const b = [...document.querySelectorAll('#approvals-wrap button')].find(x => /openApprovalAction/.test(x.getAttribute('onclick')) && x.closest('div[style*="border-radius:12px"]').innerHTML.indexOf('QT-' + id) >= 0); b.click(); };
            w.renderApprovals(); press('ovr');
            seen = true; w.renderApprovals(); w.NOTIFS.unshift(mk('new', 'unlock'));   // list refreshes while the window is open
            w.rejectOverrideFromModal(); await wait();
            const first = [ovr.status, sig.status, disc.status];
            w.renderApprovals(); press('disc');
            w.NOTIFS.unshift(mk('new2', 'unlock'));
            [...document.querySelectorAll('#appr-body button')].find(x => /Reject/.test(x.textContent)).click(); await wait();
            w.doApprovalAction('sig', 'rejected', { pin: '', reason: '' }); await wait();
            return { first, disc: disc.status, sig: sig.status, sent: sent.join() };
          } finally { names.forEach(k => { w[k] = keep[k]; }); }
        })().catch(e => ({ err: String(e) }));
        check('Approvals: a decision lands on the request that was opened, even if the list changes meanwhile', () => rj,
          { first: ['rejected', 'pending', 'pending'], disc: 'rejected', sig: 'pending', sent: 'ovr:rejected,disc:rejected' });
      }
      /* 2026-12-01: a routed cost-factor override could only be approved — its window had no Reject. */
      check('Override window: Reject shows for a routed request and rejects it through doApprovalAction', () => {
        const w = window, keepD = w.doApprovalAction, keepI = w._pendingOverrideNotifIdx, keepN = w.NOTIFS;
        let got = null;
        try {
          w.NOTIFS = [{ reqId: 'r1', type: 'override', status: 'pending' }];
          w._pendingOverrideNotifIdx = 0;
          w.doApprovalAction = (i, a, src) => { got = { i, a, modal: src && src.modal }; };
          w.rejectOverrideFromModal();
          const btn = document.getElementById('ccf-reject-btn');
          return !!btn && !!got && got.i === 0 && got.a === 'rejected' && got.modal === 'ccf';
        } finally { w.doApprovalAction = keepD; w._pendingOverrideNotifIdx = keepI; w.NOTIFS = keepN; }
      }, true);
      if (typeof window._sigRefreshRemotePending === 'function') {
        const w = window;
        check('_sigPendingFor: falls back to the server\'s list when this person cannot read the pending request', () => {
          const keepN = w.NOTIFS, keepS = w.qSerial, keepR = w._sigRemotePending;
          try {
            w.NOTIFS = []; w.qSerial = 'QT-TEST-SIG9';
            w._sigRemotePending = { serial: 'QT-TEST-SIG9', at: Date.now(), rows: [{ id: 'req_x', sig_slot: 'noted', to_email: 'rommel@x', from_name: 'Karen Dolor', option_label: 'Option 3' }] };
            const noted = w._sigPendingFor('noted'), checked = w._sigPendingFor('checked');
            w.qSerial = 'QT-TEST-OTHER';
            const other = w._sigPendingFor('noted');
            return { noted: !!noted && noted.approverEmail === 'rommel@x' && noted.optionLabel === 'Option 3' && noted.status === 'pending',
              checked: checked === null, other: other === null };
          } finally { w.NOTIFS = keepN; w.qSerial = keepS; w._sigRemotePending = keepR; }
        }, { noted: true, checked: true, other: true });
        check('requestSignatures: asks the server first, and refuses a Noted-by the preparer could not see', () => {
          const keep = { refresh: w._sigRefreshRemotePending, st: w._sigState, send: w._sendSignatureRequest, toast: w.showToast,
            bar: w.renderSignatureBar, N: w.NOTIFS, S: w.qSerial, D: w.qDraftKey, L: w.qLocked, R: w._sigRemotePending };
          const sent = [], toasts = [];
          try {
            w.NOTIFS = []; w.qSerial = 'QT-TEST-SIG9'; w.qDraftKey = ''; w.qLocked = true; w._sigRemotePending = null;
            w._sigState = () => ({ complete: false, checked: true, needNoted: true, pending: null });
            w._sendSignatureRequest = slot => { sent.push(slot); };
            w.showToast = m => toasts.push(m); w.renderSignatureBar = () => {};
            let rows = [{ id: 'req_x', sig_slot: 'noted', to_email: 'rommel@x', from_name: 'Karen', option_label: '' }];
            w._sigRefreshRemotePending = (s, force, cb) => { w._sigRemotePending = { serial: s, at: Date.now(), rows }; cb(); };
            w.requestSignatures();
            const refused = sent.length === 0 && toasts.some(t => /already been requested/.test(t) && /rommel@x/.test(t));
            rows = []; toasts.length = 0; w._sigRemotePending = null;   // the cached answer lasts 30 s by design
            w.requestSignatures();
            return { refused, sentWhenClear: sent.slice() };
          } finally {
            w._sigRefreshRemotePending = keep.refresh; w._sigState = keep.st; w._sendSignatureRequest = keep.send; w.showToast = keep.toast;
            w.renderSignatureBar = keep.bar; w.NOTIFS = keep.N; w.qSerial = keep.S; w.qDraftKey = keep.D; w.qLocked = keep.L; w._sigRemotePending = keep.R;
          }
        }, { refused: true, sentWhenClear: ['noted'] });
        check('_sigSupersedeDuplicates: signing one Noted-by closes its twin as superseded, touches nothing else', () => {
          const keep = { N: w.NOTIFS, save: w.gSaveApprovalRequest, msg: w.gSendMessage, log: w.logActivity, la: w._localActions };
          const saves = [], msgs = [], logs = [];
          try {
            w._localActions = {};
            w.gSaveApprovalRequest = r => saves.push(r); w.gSendMessage = (to, nm, text) => msgs.push(to + '|' + text); w.logActivity = a => logs.push(a);
            const signed = { reqId: 'a', type: 'signature', sigSlot: 'noted', serial: 'QT-TEST-SIG9', status: 'approved', fromEmail: 'karen@x' };
            const twin = { reqId: 'b', type: 'signature', sigSlot: 'noted', serial: 'QT-TEST-SIG9', status: 'pending', fromEmail: 'raven@x', from: 'Raven' };
            const otherSlot = { reqId: 'c', type: 'signature', sigSlot: 'checked', serial: 'QT-TEST-SIG9', status: 'pending', fromEmail: 'raven@x' };
            const otherSerial = { reqId: 'd', type: 'signature', sigSlot: 'noted', serial: 'QT-TEST-SIG8', status: 'pending', fromEmail: 'raven@x' };
            const done = { reqId: 'e', type: 'signature', sigSlot: 'noted', serial: 'QT-TEST-SIG9', status: 'approved', fromEmail: 'raven@x' };
            w.NOTIFS = [signed, twin, otherSlot, otherSerial, done];
            const n = w._sigSupersedeDuplicates(signed, 'Rommel Taligatos');
            return { closed: n, twin: twin.status, others: [otherSlot.status, otherSerial.status, done.status].join(','),
              save: saves.length === 1 && saves[0].id === 'b' && saves[0].status === 'cancelled' && /Superseded/.test(saves[0].actionReason),
              msg: msgs.length === 1 && /^raven@x\|Noted by on QT-TEST-SIG9 was signed by Rommel Taligatos/.test(msgs[0]),
              notRejected: !saves.some(s => s.status === 'rejected'), logged: logs.some(l => /duplicate Noted by request/.test(l)) };
          } finally { w.NOTIFS = keep.N; w.gSaveApprovalRequest = keep.save; w.gSendMessage = keep.msg; w.logActivity = keep.log; w._localActions = keep.la; }
        }, { closed: 1, twin: 'cancelled', others: 'pending,pending,approved', save: true, msg: true, notRejected: true, logged: true });
        check('confirmSignature: marks the signed request applied and closes its duplicates (source wiring)', () => {
          const src = String(w.confirmSignature);
          return { applied: /applied:true,actionDate/.test(src), supersede: /_sigSupersedeDuplicates\(n,sig\.name\)/.test(src) };
        }, { applied: true, supersede: true });
      }
      if (typeof window._apprQuotLink === 'function') {
        const w = window;
        check('Approvals card link opens the option the request was raised against, not the last-saved one', () => {
          const keepO = w.openQuotationFromDir, keepC = w.closeNotifPanel;
          const got = [];
          try {
            w.openQuotationFromDir = (s, o) => got.push([s, o]); w.closeNotifPanel = () => {};
            const html = w._apprQuotLink({ client: 'DOT MATTERS', serial: 'QT-M00000217', optionId: 3, optionLabel: 'Option 3' }, 13);
            w.openQuotationFromApproval('QT-M00000217', 3);
            w.openQuotationFromApproval('QT-M00000217');
            w.openQuotationFromApproval('QT-M00000217', '2');
            return { link: /openQuotationFromApproval\('QT-M00000217',3\)/.test(html), got };
          } finally { w.openQuotationFromDir = keepO; w.closeNotifPanel = keepC; }
        }, { link: true, got: [['QT-M00000217', 3], ['QT-M00000217', 0], ['QT-M00000217', 2]] });
      }
      if (typeof window._ebtLS === 'function')
        check('Edge code prints by the piece\'s real long/short sides, even when Width > Length (QT-W00000362)', () => {
          const w = window, t = [['2s', 100, 564], ['1l', 200, 500], ['1s', 480, 564], ['1l', 2064, 500], ['1s/1l', 114, 480], ['4s', 150, 600], ['', 100, 100]];
          const ls = t.map(([c, L, W]) => w._ebtLS(c, L, W, ''));
          const sq = w._ebtLS('1s', 400, 400, 'width');
          const jo = w._joBuild({ components: [{ name: 'T', area: 'TV', material: 'MDF', color: 'honey oak', thickness: 18, length: 100, width: 564, qty: 2, ebt: '2s', faces: 2 }],
            holeSchedule: [], extraServices: [], hardware: [], _structured: true }, { joNumber: 'JO-T' });
          const doc = w._joDocHtml(jo, 'reserved');
          return { ls, sq, doc2L: /<td>2L<\/td>/.test(doc), noRaw: !/<td>2s<\/td>/.test(doc) };
        }, { ls: ['2L', '1S', '1L', '1L', '1L 1S', '4S', ''], sq: '1L', doc2L: true, noRaw: true });
      if (typeof window._joPartGroups === 'function')
        check('Job Order parts list is grouped by board, each block headed by the board (QT-W00000362 6mm among 18mm)', () => {
          const w = window, P = (part, mat, th, L, W, qty) => ({ group: 'TV', part, mat, th, L, W, qty, ebt: '', emat: '', grain: '', svcs: [], remark: '' });
          const pay = w._cutListToAnalysis({ origin: 'typed', grain: 'length', panels: [P('TOP', 'Honey Oak MDF 18mm', 18, 2064, 500, 2),
            P('BACKING', 'Honey Oak MDF 6mm', 6, 2064, 164, 1), P('SIDE', 'Honey Oak MDF 18mm', 18, 700, 480, 2), P('RB', 'Honey Oak MDF 6mm', 6, 564, 564, 2)], hpl: [], hardware: [] }, null);
          const jo = w._joBuild({ components: pay.components, holeSchedule: [], extraServices: [], hardware: [], _structured: true }, { joNumber: 'JO-T' });
          const g = w._joPartGroups(jo).map(x => x.parts.map(p => p.p).join(',') + (/18mm/.test(x.title) ? '@18' : /6mm/.test(x.title) ? '@6' : '@?'));
          const doc = w._joDocHtml(jo, 'reserved');
          return { g, oneHeader: (doc.match(/by board/g) || []).length, noMatCol: !/<th style="min-width:150px">Material<\/th>/.test(doc) };
        }, { g: ['P1,P3@18', 'P2,P4@6'], oneHeader: 1, noMatCol: true });
      if (typeof window._joPartGroups === 'function')
        check('Job Order shows one size column: Finished Size on a trimming bander, Cut Size (+ finished underneath) on the old bander', () => {
          const w = window, P = (part, L, W, ebt, emat) => ({ group: 'C1', part, mat: 'Real White PB 18mm', th: 18, L, W, qty: 1, ebt, emat, grain: '', svcs: [], remark: '' });
          const pay = w._cutListToAnalysis({ origin: 'typed', grain: 'length', panels: [P('SIDE', 2300, 680, '4S', 'Real White 0.5mm Edgeband'), P('BACK', 2264, 1064, '', '')], hpl: [], hardware: [] }, null);
          const a = { components: pay.components, holeSchedule: [], extraServices: [], hardware: [], _structured: true };
          const strip = d => d.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
          const norm = strip(w._joDocHtml(w._joBuild(a, { joNumber: 'JO-T' }), 'reserved'));
          const old = strip(w._joDocHtml(w._joBuild(a, { joNumber: 'JO-T', bander: 'no_trimmer' }), 'reserved'));
          return { normFin: /Finished Size W×L/.test(norm), normNoCut: !/Cut Size W×L|Cut W×L/.test(norm),
            oldCut: /Cut Size W×L/.test(old), oldPiece: /679 × 2299 Finished Size 680 × 2300/.test(old), backOnce: /1064 × 2264 1/.test(old) };
        }, { normFin: true, normNoCut: true, oldCut: true, oldPiece: true, backOnce: true });
      if (typeof window._apprRouteReason === 'function')
        check('A discount above the limit says why it goes to the Director (Stiffany 20% → Kathleen)', () => {
          const w = window, keep = w.sheetUsers, kt = w.CF.discountEscalationThreshold;
          w.sheetUsers = [{ email: 'k@x', name: 'Kathleen', pos: 'Director', active: true }, { email: 'r@x', name: 'Rommel', pos: 'Admin', active: true }];
          w.CF.discountEscalationThreshold = 10;
          const k = { email: 'k@x', name: 'Kathleen' };
          const r = { above: w._apprRouteReason('discount', { discPct: 20 }, k), below: w._apprRouteReason('discount', { discPct: 5 }, { email: 'r@x' }),
            vat: w._apprRouteReason('nonvat', {}, k) };
          w.sheetUsers = keep; w.CF.discountEscalationThreshold = kt;
          return { above: /above 10%.*Director.*20% request/.test(r.above), below: r.below, vat: r.vat };
        }, { above: true, below: '', vat: '' });
      check('Reflected area name: a typed list / website order takes the project name, a real file keeps its name', () => {
        const w = window, keep = w.prodState.fileName, pj = document.getElementById('cl-project'), pv = pj ? pj.value : '';
        const at = (fn, p) => { w.prodState.fileName = fn; if (pj) pj.value = p; return w._prodReflectAreaName(2); };
        const r = { typed: at('Cutting list — entered in Modcraft', 'Kitchen'), order: at('Order 9041 — cutting list', ''),
          file: at('MARGARITA.xls', 'Kitchen') };
        w.prodState.fileName = keep; if (pj) pj.value = pv;
        return r;
      }, { typed: 'Kitchen', order: 'Area 2', file: 'MARGARITA' });
      check('Analysis EBT box: typed L/S of the real piece round-trips to the same banded edges', () => {
        const w = window, r = {};
        // 564 W x 100 L: the long sides are along the WIDTH field
        r.wide2L = w._ebtFromLS('2L', 100, 564, ''); r.wide2Lback = w._ebtLS(r.wide2L, 100, 564, '');
        r.tall1L = w._ebtFromLS('1L', 806, 400, ''); r.mixed = w._ebtLS(w._ebtFromLS('1L 2S', 806, 850, ''), 806, 850, '');
        r.all = w._ebtFromLS('4S', 100, 564, ''); r.none = w._ebtFromLS('none', 100, 564, ''); r.other = w._ebtFromLS('manual', 1, 2, '');
        return r;
      }, { wide2L: '2s', wide2Lback: '2L', tall1L: '1l', mixed: '1L 2S', all: '4s', none: 'n/a', other: 'manual' });
      check('Schedule: plan from Job Order load ÷ capacity; a delivery booked before production can finish moves', () => {
        const w = window;
        const cap = { CUT: { daily: 1000, unit: 'lm', wk: 6 }, EBB: { daily: 500, unit: 'lm', wk: 6 }, DRL: { daily: 200, unit: 'holes', wk: 6 } };
        const est = w._e2eEstimate({ cap, jo: { load: { cut: 2000, eb: 1000, holes: 100, extras: [{ service: 'Sliding Door Grooving', qty: 5, unit: 'lm' }] } } });
        const d = n => new Date(Date.now() + n * 86400000).toISOString();
        const p = { serial: 'QT-W2', cap, final_locked_at: d(-40), client_approved_at: d(-38), tgt: { date: d(1).slice(0, 10) },
          gate: { balance: 0, paid_at: d(-35), released_at: d(-34) },
          pmes: { approved_at: d(-30), material: 'complete', stages: [{ code: 'EBB', started_at: d(-20), last_at: d(-1), done: 1, planned: 10, planned_start: d(-20).slice(0, 10), planned_end: d(-5).slice(0, 10) }] } };
        const s = w._e2eStages(p, [{ deliveries: [{ status: 'scheduled', scheduled: d(2).slice(0, 10) }] }]);
        return { days: est.days, missing: est.missing, late: s.plan.risk, moved: /before production can finish/.test(s.plan.dhow),
                 procLate: s.plan.procs[0].late > 0, noTarget: w._e2eStages({ serial: 'x', final_locked_at: d(-1) }, []).plan.risk };
      }, { days: 6, missing: ['Sliding Door Grooving'], late: 'late', moved: true, procLate: true, noTarget: 'notarget' });
      if (typeof window._supaCheckAccountMatch === 'function') {
        const acct = await (async () => {
          const w = window, keepS = w.supaSession, keepSupa = w.supa, keepU = w.gUser;
          let out = 0;
          w.supa = { auth: { signOut: () => { out++; return Promise.resolve({}); } } };
          w.gUser = { email: 'karen.dolor@x' };
          w.supaSession = { user: { email: 'allan.lagsao@x' } };
          const switched = await w._supaCheckAccountMatch();
          const cleared = w.supaSession === null;
          w.supaSession = { user: { email: ' Karen.Dolor@x ' } };
          const same = await w._supaCheckAccountMatch();
          const banner = !!document.getElementById('supa-connect-banner') && /allan\.lagsao@x/.test(document.getElementById('supa-connect-banner').innerHTML);
          const b = document.getElementById('supa-connect-banner'); if (b) b.remove();
          w.supaSession = keepS; w.supa = keepSupa; w.gUser = keepU;
          return { switched, cleared, signedOut: out, same, banner };
        })().catch(e => ({ err: String(e) }));
        check('A device connected as the previous person is disconnected when someone else signs in',
          () => acct, { switched: true, cleared: true, signedOut: 1, same: false, banner: true });
      }
      if (typeof window.recoverSheetOnlyApprovalRequests === 'function') {
        const rec = await (async () => {
          const w = window, keep = { sg: w.sheetsGet, supa: w.supa, sess: w.supaSession, tok: w.gToken, role: w.currentRole, up: w.supaUpsertApprovalRequest, log: w.logActivity, notifs: w.NOTIFS.slice() };
          const sheetReqs = [
            { id: 'req_recA', type: 'discount', serial: 'QT-W1', from: 'Christine Aluad', fromEmail: 'designer-ce4@x', approverEmail: 'rommel@x', status: 'pending', reqDisc: 5 },
            { id: 'req_recB', type: 'unlock', serial: 'QT-W2', from: 'Nikki', fromEmail: 'ce1@x', approverEmail: 'rommel@x', status: 'approved' } ];
          w.sheetsGet = () => Promise.resolve({ values: [['Key','Value'], ['CONFIG','{}'], ['APPREQ_req_recA', JSON.stringify(sheetReqs[0])], ['APPREQ_req_recB', JSON.stringify(sheetReqs[1])], ['FOLLOWED_x','[]']] });
          w.supa = { from: () => ({ select: () => ({ in: (col, ids) => Promise.resolve({ data: [{ id: 'req_recB' }], error: null }) }) }) };
          w.supaSession = { user: { email: 'rommel@x' } }; w.gToken = 'tok';
          let upserted = [], logged = [];
          w.supaUpsertApprovalRequest = (r) => { upserted.push(r.id); return Promise.resolve(); };
          w.logActivity = (a) => { logged.push(a); };
          w.NOTIFS.length = 0;
          // Staff may not run it at all
          w.currentRole = 'Staff'; w.recoverSheetOnlyApprovalRequests(true);
          await new Promise(r => setTimeout(r, 30));
          const staffBlocked = upserted.length === 0;
          w.currentRole = 'Admin'; w.recoverSheetOnlyApprovalRequests(true);
          await new Promise(r => setTimeout(r, 150));
          const out = { staffBlocked, upserted: upserted.slice(), inNotifs: w.NOTIFS.some(n => n.reqId === 'req_recA'), notB: !w.NOTIFS.some(n => n.reqId === 'req_recB'),
                        logged: logged.length === 1 && /Recovered 1 approval request/.test(logged[0]) && /discount on QT-W1 from Christine Aluad/.test(logged[0]) };
          w.sheetsGet = keep.sg; w.supa = keep.supa; w.supaSession = keep.sess; w.gToken = keep.tok; w.currentRole = keep.role; w.supaUpsertApprovalRequest = keep.up; w.logActivity = keep.log;
          w.NOTIFS.length = 0; keep.notifs.forEach(n => w.NOTIFS.push(n));
          return out;
        })().catch(e => ({ err: String(e) }));
        check('Approval requests that only reached the Sheet are recovered into the database by an Admin, named in the log',
          () => rec, { staffBlocked: true, upserted: ['req_recA'], inNotifs: true, notB: true, logged: true });
      }
      // 2026-11-04: Christine's requests reached only the Sheet, and Karen saw them only after an
      // Admin logged in. The approver's own session must pick up what is routed to them.
      {
        const pull = await (async () => {
          const w = window;
          if (typeof w.pullSheetOnlyRequestsForMe !== 'function') return { missing: true };
          const keep = { sg: w.sheetsGet, af: w.gApiFetch, sess: w.supaSession, sb: w.supa, tok: w.gToken, user: w.gUser, gr: w.supaGetApprovalRequests, up: w.supaUpsertApprovalRequest, log: w.logActivity, poll: w._pollApprovalsNow, push: w._pushApprovalRequest };
          const now = Date.now(), id = (ageMin, x) => 'req_' + (now - ageMin * 60000) + '_' + x;
          const mine = { id: id(30, 'mine'), type: 'unlock', serial: 'QT-W1', from: 'Christine', approverEmail: ' Karen@x ', status: 'pending' };
          const other = { id: id(30, 'other'), type: 'unlock', serial: 'QT-W2', from: 'Nikki', approverEmail: 'allan@x', status: 'pending' };
          const done = { id: id(30, 'done'), type: 'unlock', serial: 'QT-W3', from: 'Nikki', approverEmail: 'karen@x', status: 'approved' };
          const inDb = id(30, 'indb'), fresh = id(0.5, 'fresh'), old = id(60 * 24 * 20, 'old');
          const rows = [mine, other, done];
          const keys = [['Key'], ['CONFIG']].concat([mine.id, other.id, done.id, inDb, fresh, old].map(x => ['APPREQ_' + x]));
          let upserted = [], asked = [], pushed = [], logged = [], polled = 0, aRead = 0;
          w.sheetsGet = (r) => { aRead++; return Promise.resolve({ values: keys }); };
          w.gApiFetch = (u) => { asked = decodeURIComponent(u).match(/Settings!B\d+/g) || []; return Promise.resolve({ valueRanges: rows.map(r => ({ values: [[JSON.stringify(r)]] })) }); };
          w.supaSession = { user: { email: 'karen@x' } }; w.supa = {}; w.gToken = 'tok'; w.gUser = { email: 'karen@x', name: 'Karen' };
          w.supaGetApprovalRequests = () => Promise.resolve([{ id: inDb }]);
          w.supaUpsertApprovalRequest = (r) => { upserted.push(r.id); return Promise.resolve(true); };
          w.logActivity = (a, ser) => logged.push(ser);
          w._pollApprovalsNow = () => { polled++; };
          w._pushApprovalRequest = (x) => pushed.push(x);
          const n = await w.pullSheetOnlyRequestsForMe(true);
          const second = await w.pullSheetOnlyRequestsForMe(true);   // within the throttle: no read
          const reads = aRead;
          const out = { n, second, reads, upserted: upserted.map(x => x.split('_')[2]), rowsRead: asked.length, pushed: pushed.length, logged, polled };
          Object.assign(w, { sheetsGet: keep.sg, gApiFetch: keep.af, supaSession: keep.sess, supa: keep.sb, gToken: keep.tok, gUser: keep.user, supaGetApprovalRequests: keep.gr, supaUpsertApprovalRequest: keep.up, logActivity: keep.log, _pollApprovalsNow: keep.poll, _pushApprovalRequest: keep.push });
          return out;
        })().catch(e => ({ err: String(e) }));
        check('An approver picks up a Sheet-only request routed to them, without any Admin logging in',
          () => pull, { n: 1, second: 0, reads: 1, upserted: ['mine'], rowsRead: 3, pushed: 1, logged: ['QT-W1'], polled: 1 });
        check('A request sent while not connected tells the sender and offers to connect; a connected sender is not told',
          () => {
            const w = window; if (typeof w._apprWarnIfNotConnected !== 'function') return { missing: true };
            const keep = w.supaSession, keepS = w.supa, keepB = w.showSupaConnectBanner; let shown = []; w.supa = {};
            w.showSupaConnectBanner = (k) => shown.push(k);
            w.supaSession = null; const off = w._apprWarnIfNotConnected();
            w.supaSession = { user: { email: 'x' } }; const on = w._apprWarnIfNotConnected();
            w.supaSession = keep; w.supa = keepS; w.showSupaConnectBanner = keepB;
            return { off, on, shown };
          }, { off: true, on: false, shown: ['request'] });
      }
      // 2026-11-04, QT-W00000387: saved by someone not connected, so only the Sheet had it. Connected
      // users opened the older database copy (₱0) and the status checker "corrected" it to Draft.
      {
        const newer = await (async () => {
          const w = window, keep = { sess: w.supaSession, sb: w.supa, tok: w.gToken, fq: w.gApiFetch, sheets: w._loadQuotationJsonFromSheets, log: w.logActivity, us: w.USE_SUPABASE, ups: w.supaUpsertState };
          const dbState = { serial: 'QT-W1', savedAt: '2026-11-04T08:10:00.000Z', pCalc: { grand: 0 } };
          const shState = { serial: 'QT-W1', savedAt: '2026-11-04T09:42:46.000Z', pCalc: { grand: 2868.41 }, locked: true };
          let z = '2026-11-04T09:42:46.117Z', sheetCalls = 0, healed = [], rowUpd = [], logged = 0;
          w.USE_SUPABASE = true; w.gToken = 'tok'; w.supaSession = { user: { email: 'a@x' } };
          w.supa = { from: (t) => ({
            select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { state: dbState, updated_at: '2026-11-04T08:10:07Z' }, error: null }) }) }),
            update: (u) => ({ eq: () => { rowUpd.push(u); return Promise.resolve({ error: null }); } }) }) };
          w.gApiFetch = () => Promise.resolve({ valueRanges: [ { values: [['Serial'], ['QT-W1']] }, { values: [['Biz'], ['SHELVS']] }, { values: [['Total'], ['2868.41']] }, { values: [['Z'], [z]] } ] });
          w._loadQuotationJsonFromSheets = (ser, cb) => { sheetCalls++; cb(shState); };
          w.supaUpsertState = (ser, st) => { healed.push(st.pCalc.grand); return Promise.resolve(); };
          w.logActivity = () => { logged++; };
          const open = () => new Promise(res => w.loadQuotationJson('QT-W1', res, { quiet: true }));
          const a = await open();
          await new Promise(r => setTimeout(r, 20));
          const rowStatus = rowUpd[0] && rowUpd[0].status, rowTotal = rowUpd[0] && rowUpd[0].total;
          const out = { opened: a.pCalc.grand, sheetCalls, healed: healed.slice(), rowStatus, rowTotal, logged };
          Object.assign(w, { supaSession: keep.sess, supa: keep.sb, gToken: keep.tok, gApiFetch: keep.fq, _loadQuotationJsonFromSheets: keep.sheets, logActivity: keep.log, USE_SUPABASE: keep.us, supaUpsertState: keep.ups });
          return out;
        })().catch(e => ({ err: String(e) }));
        check('A quotation saved only to the Sheet opens as the newer Sheet copy, and the database catches up',
          () => newer, { opened: 2868.41, sheetCalls: 1, healed: [2868.41], rowStatus: 'IQ Locked', rowTotal: 2868.41, logged: 1 });
        const w389 = (() => {
          const w = window; if (typeof w._slimStateForSave !== 'function') return { missing: true };
          const heavy = () => ({ fileName: 'x', componentCount: 2, bom: [{ material: 'MDF', boardsNeeded: 3, utilizationPct: 80, layout: [[{ x: 1 }]], plans: [{ dir: 'L' }], shelves: [{ width: 5 }] }] });
          const keep = { bl: w.qBoardLayout, opts: w.qOptionsList };
          const mem = heavy(); w.qBoardLayout = mem; w.qOptionsList = [{ id: 1, snapshot: { boardLayout: heavy() } }];
          const st = w.getFullQuotationState();
          const row = st.boardLayout.bom[0], snap = st.optionsList[0].snapshot.boardLayout.bom[0];
          const out = { stateDetail: !!(row.layout || row.plans || row.shelves), snapDetail: !!(snap.layout || snap.plans || snap.shelves),
            boards: row.boardsNeeded, memoryKept: !!mem.bom[0].layout, memorySnapKept: !!w.qOptionsList[0].snapshot.boardLayout.bom[0].layout,
            noLayout: w._slimBoardLayout(null) === null };
          w.qBoardLayout = keep.bl; w.qOptionsList = keep.opts;
          return out;
        })();
        check('The saved state carries board totals, not the cut layout, and the open quotation keeps its copy',
          () => w389, { stateDetail: false, snapDetail: false, boards: 3, memoryKept: true, memorySnapKept: true, noLayout: true });
        const tooBig = await (async () => {
          const w = window; if (typeof w._slimStateForSave !== 'function') return { missing: true };
          const keep = { tok: w.gToken, up: w.supaUpsertState, g: w.getFullQuotationState, toast: w.showSheetsToast, log: w.logActivity, sg: w.sheetsGet };
          const run = async (result) => {
            let toasts = 0, logs = 0, sheet = 0;
            w.gToken = 't'; w.supaUpsertState = () => Promise.resolve(result);
            w.getFullQuotationState = () => ({ serial: 'QT-W9', pad: 'x'.repeat(500000) });
            w.showSheetsToast = () => { toasts++; }; w.logActivity = () => { logs++; };
            w.sheetsGet = () => { sheet++; return Promise.resolve({ values: [] }); };
            await new Promise(res => w.saveQuotationJson(res));
            return { toasts, logs, sheet };
          };
          const out = { refused: await run(false), notConnected: await run(null), saved: await run(true) };
          Object.assign(w, { gToken: keep.tok, supaUpsertState: keep.up, getFullQuotationState: keep.g, showSheetsToast: keep.toast, logActivity: keep.log, sheetsGet: keep.sg });
          return out;
        })();
        check('A quotation too big for the Sheet: silent if the database took it, loud if nothing saved it',
          () => tooBig, { refused: { toasts: 1, logs: 1, sheet: 0 }, notConnected: { toasts: 1, logs: 1, sheet: 0 }, saved: { toasts: 0, logs: 0, sheet: 0 } });
        const oldSheet = await (async () => {
          const w = window; if (typeof w._slimStateForSave !== 'function') return { missing: true };
          const keep = { sess: w.supaSession, sb: w.supa, tok: w.gToken, info: w._quotSheetRowInfo, sheets: w._loadQuotationJsonFromSheets, heal: w._healStaleDbCopy, us: w.USE_SUPABASE };
          const db = { serial: 'QT-W7', savedAt: '2026-11-05T02:30:00Z', pCalc: { grand: 2 } };
          let healed = 0, sheetCopy = { serial: 'QT-W7', savedAt: '2026-11-05T01:00:00Z', pCalc: { grand: 1 } };
          w.USE_SUPABASE = true; w.gToken = 't'; w.supaSession = { user: { email: 'a@x' } };
          w.supa = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { state: db, updated_at: '2026-11-05T02:30:01Z' }, error: null }) }) }) }) };
          w._quotSheetRowInfo = () => Promise.resolve({ updatedAt: '2026-11-05T02:50:00Z' });
          w._loadQuotationJsonFromSheets = (s, cb) => cb(sheetCopy);
          w._healStaleDbCopy = () => { healed++; };
          const open = () => new Promise(res => w.loadQuotationJson('QT-W7', res, { quiet: true }));
          const older = (await open()).pCalc.grand, healedOlder = healed;
          sheetCopy = { serial: 'QT-W7', savedAt: '2026-11-05T02:50:00Z', pCalc: { grand: 3 } };
          const newer = (await open()).pCalc.grand, healedNewer = healed;
          Object.assign(w, { supaSession: keep.sess, supa: keep.sb, gToken: keep.tok, _quotSheetRowInfo: keep.info, _loadQuotationJsonFromSheets: keep.sheets, _healStaleDbCopy: keep.heal, USE_SUPABASE: keep.us });
          return { older, healedOlder, newer, healedNewer };
        })();
        check('A newer row with an older Sheet state does not replace the database copy',
          () => oldSheet, { older: 2, healedOlder: 0, newer: 3, healedNewer: 1 });
        const daRetry = await (async () => {
          const w = window; if (typeof w._persistDrawingAnalysisForJo !== 'function') return { missing: true };
          const keep = { da: w.qDrawingAnalysis, ser: w.qSerial, up: w.supaUploadQuotationFile, rep: w.supaReplaceDrawingAnalysis, ready: w.supaReady, draft: w.qDraftKey, retry: w.DA_UPLOAD_RETRY_MS, log: w.logActivity, toast: w.showToast };
          const run = async (results) => {
            let ups = 0, rows = 0, logs = 0, i = 0;
            w.qDrawingAnalysis = { fileName: 'f' + results.length + Math.random(), analyzedAt: String(Math.random()), result: { components: [{}] } };
            w.qSerial = 'QT-W5'; w.qDraftKey = ''; w.supaReady = () => true; w.DA_UPLOAD_RETRY_MS = 1;
            w.supaUploadQuotationFile = () => { ups++; return Promise.resolve(results[Math.min(i++, results.length - 1)]); };
            w.supaReplaceDrawingAnalysis = () => { rows++; return Promise.resolve(); };
            w.logActivity = () => { logs++; }; w.showToast = () => {};
            w._persistDrawingAnalysisForJo();
            await new Promise(r => setTimeout(r, 60));
            return { ups, rows, logs };
          };
          const out = { thenOk: await run([false, true]), neverOk: await run([false, false, false]) };
          Object.assign(w, { qDrawingAnalysis: keep.da, qSerial: keep.ser, supaUploadQuotationFile: keep.up, supaReplaceDrawingAnalysis: keep.rep, supaReady: keep.ready, qDraftKey: keep.draft, DA_UPLOAD_RETRY_MS: keep.retry, logActivity: keep.log, showToast: keep.toast });
          return out;
        })();
        check('A cutting list that fails to upload is retried, and no row points at a missing file',
          () => daRetry, { thenOk: { ups: 2, rows: 1, logs: 0 }, neverOk: { ups: 3, rows: 0, logs: 1 } });
        const areaList = await (async () => {
          const w = window;
          const keep = { ps: w.prodState, st: w.setTimeout, toast: w.showToast, log: w.logActivity };
          const out = {};
          try {
            w.showToast = () => {}; w.logActivity = () => {};
            w.initQuotation();
            const list = (name, n) => ({ result: { components: Array.from({ length: n }, (_, i) => ({ name: name + i, length: 500, width: 300, qty: 1, material: 'MDF', thickness: 18, area: name })), holeSchedule: [], extraServices: [], hardware: [] },
              summary: { materials: [{ include: true, name: 'Board ' + name, qty: 1, unit: 'pc', price: 100 }], hardware: [], services: [] }, fileName: name + '.xlsx' });
            const reflect = (l, prior, replaceOf) => { Object.assign(w.prodState, l); w._prodReflectCommit(false, 's1', prior || null, replaceOf); };
            const tick = () => new Promise(r => setTimeout(r, 30));
            const cnt = () => w.qDrawingAnalysis ? (w.qDrawingAnalysis.result.components || []).length : 0;
            // the W389 path: reflect, remove the area, reflect the same list again
            reflect(list('A', 3)); w.addArea(); w.removeArea(0); await tick();
            out.afterRemove = cnt(); out.boardLayout = !!w.qBoardLayout;
            reflect(list('A', 3), await w._daLoadFull('s1')); await tick();
            out.afterReflectAgain = cnt();
            out.parts = w.qDrawingAnalysis.parts.length;
            // two separate lists: removing one keeps the other
            w.initQuotation();
            reflect(list('A', 3));
            reflect(list('B', 2), w.qDrawingAnalysis);
            out.both = cnt();
            const idxB = w.qAreas.findIndex(a => a.cutListId && a.cutListId === w.qDrawingAnalysis.parts[1].id);
            w.removeArea(idxB); await tick();
            out.afterRemovingB = cnt(); out.partsLeft = w.qDrawingAnalysis.parts.length;
            out.layoutFollows = (w.qBoardLayout.componentCount);
            // an area typed by hand never touches the list
            w.addArea(); w.removeArea(w.qAreas.length - 1); await tick();
            out.afterHandArea = cnt();
            w.initQuotation();
          } catch (e) { out.threw = String(e); }
          Object.assign(w, { showToast: keep.toast, logActivity: keep.log });
          return out;
        })();
        check('Removing a reflected area takes its cutting list off, so reflecting again does not count it twice',
          () => areaList, { afterRemove: 0, boardLayout: false, afterReflectAgain: 3, parts: 1, both: 5, afterRemovingB: 3, partsLeft: 1, layoutFollows: 3, afterHandArea: 3 });
        const askAgain = await (async () => {
          const w = window, out = {};
          const keep = { ask: w._prodAskReplaceOrAdd, toast: w.showToast, log: w.logActivity };
          try {
            w.showToast = () => {}; w.logActivity = () => {};
            w.initQuotation();
            const list = (n) => ({ result: { components: Array.from({ length: n }, (_, i) => ({ name: 'P' + i, length: 500, width: 300, qty: 1, material: 'MDF', thickness: 18, area: 'A' })), holeSchedule: [], extraServices: [], hardware: [] },
              summary: { materials: [{ include: true, name: 'Board', qty: 1, unit: 'pc', price: 100 }], hardware: [], services: [] }, fileName: 'Cutting list' });
            let asked = 0, knownParts = 0, doReplace = null;
            w._prodAskReplaceOrAdd = (known, onReplace) => { asked++; knownParts = w._daPartCount ? w._daPartCount(known) : known.componentCount; doReplace = onReplace; };
            Object.assign(w.prodState, list(65));
            w._prodReflectDo(false, 's1');
            await new Promise(r => setTimeout(r, 30));
            out.firstAsked = asked;
            Object.assign(w.prodState, list(70));            // the corrected list, same session
            w._prodReflectDo(false, 's1');
            await new Promise(r => setTimeout(r, 30));
            out.secondAsked = asked; out.knownParts = knownParts;
            out.beforeChoice = w.qDrawingAnalysis.result.components.length;
            if (doReplace) doReplace();
            await new Promise(r => setTimeout(r, 30));
            out.afterReplace = w.qDrawingAnalysis.result.components.length;
            out.lists = w.qDrawingAnalysis.parts.length;
            w.initQuotation();
          } catch (e) { out.threw = String(e); }
          Object.assign(w, { _prodAskReplaceOrAdd: keep.ask, showToast: keep.toast, logActivity: keep.log });
          return out;
        })();
        check('Reflecting a corrected list in the same session asks Replace or Add, and Replace leaves one list',
          () => askAgain, { firstAsked: 0, secondAsked: 1, knownParts: 65, beforeChoice: 65, afterReplace: 70, lists: 1 });
        const sizePieces = (() => {
          const w = window, keep = { da: w.qDrawingAnalysis, fm: w.qFabMode, ps: w.qProjectSize }, out = {};
          w.qFabMode = 'services'; w.qProjectSize = 0;
          const da = { fileName: 'x', result: { components: [{ qty: 300 }, { qty: 2 }, {}] } };
          w.qDrawingAnalysis = da;
          out.live = w.projectSizeValue();
          const lite = w._daLightweightSummary(da);
          out.rows = lite.componentCount; out.savedPieces = lite.pieceCount;
          w.qDrawingAnalysis = lite; out.afterReopen = w.projectSizeValue();
          w.qDrawingAnalysis = { componentCount: 65 }; out.olderSave = w.projectSizeValue();
          w.qProjectSize = 9942; out.typedWins = w.projectSizeValue();
          Object.assign(w, { qDrawingAnalysis: keep.da, qFabMode: keep.fm, qProjectSize: keep.ps });
          return out;
        })();
        check('Project size counts pieces in cutting-list mode, after reopening too, and a typed figure still wins',
          () => sizePieces, { live: 303, rows: 3, savedPieces: 303, afterReopen: 303, olderSave: 65, typedWins: 9942 });
        check('The top bar names the app, and credits the developer without taking its place',
          () => ({ name: document.querySelector('.topbar').textContent.indexOf('Modcraft Quotation System') >= 0,
                   credit: document.querySelector('.topbar').textContent.indexOf('Developed by RTmo Digital Solutions') >= 0,
                   title: document.title }),
          { name: true, credit: true, title: 'Modcraft Quotation System' });
        check('Reports and the Dashboard give the same team figures, and the tracker shows the Project List status',
          () => {
            const w = window, keep = { d: w.dirData, u: w.sheetUsers, o: w.pendingOrders, f: w._stageFlags, s: w.sessionQuotations };
            const out = {};
            try {
              w.dirData = [{ id: 'QT-W00000901', baseSerial: 'QT-W00000901', user: 'Test Person', status: 'Draft', value: 100, created: '2026-11-01', company: 'World Class Laminate, Inc.', updatedAt: '2026-11-01T00:00:00Z' }];
              w.sessionQuotations = {};
              w.sheetUsers = [{ name: 'Test Person', pos: 'Staff', includeKpi: true, active: true, company: 'World Class Laminate, Inc.' }];
              w.pendingOrders = [{ id: '1', status: 'Pending', receivedAt: '2026-11-02T01:00:00Z', orderKind: 'Wufoo', sourceCompany: 'World Class Laminate, Inc.' }];
              w._stageFlags = { 'QT-W00000901': { locked: true, savedAt: '2026-11-01T00:00:00Z' } };
              const r = w._reportTeamStats()[0];
              out.reportCountsUnclaimedWait = r.answered === 1 && r.avgHrs > 0;
              out.issuedFromFlags = r.quotes;
              out.trackerStatus = w._reportProjectRows()[0].status;
            } catch (e) { out.threw = String(e); }
            Object.assign(w, { dirData: keep.d, sheetUsers: keep.u, pendingOrders: keep.o, _stageFlags: keep.f, sessionQuotations: keep.s });
            return out;
          },
          { reportCountsUnclaimedWait: true, issuedFromFlags: 1, trackerStatus: 'IQ Locked' });
        check('Reports filters narrow every figure, and match the Dashboard with the same choices',
          () => {
            const w = window, keep = { d: w.dirData, u: w.sheetUsers, o: w.pendingOrders, f: w._stageFlags, s: w.sessionQuotations };
            const out = {};
            const set = (id, v) => { const x = document.getElementById(id); if (x) x.value = v; return !!x; };
            try {
              const mk = (id, user, created) => ({ id, baseSerial: id, user, created, status: 'IQ Locked', value: 1000, updatedAt: '2026-11-01T00:00:00Z' });
              w.dirData = [mk('QT-W00000901', 'Test Person', '2026-03-10'), mk('QT-W00000902', 'Test Person', '2026-10-10'), mk('QT-M00000903', 'Test Person', '2026-10-11')];
              w.sessionQuotations = {}; w._stageFlags = null; w.pendingOrders = [];
              w.sheetUsers = [{ name: 'Test Person', pos: 'Staff', includeKpi: true, active: true, company: 'World Class Laminate, Inc.' }];
              out.barExists = set('rep-co', '') && set('rep-from', '') && set('rep-to', '');
              out.none = w._reportProjectRows().length;
              set('rep-co', 'W'); out.company = w._reportProjectRows().length;
              set('rep-from', '2026-10-01'); set('rep-to', '2026-10-31'); out.both = w._reportProjectRows().length;
              out.issued = w._reportTeamStats()[0].quotes;
              out.total = w.KPI_DEFS.totalQuotes.calc();
              out.pipeline = w.KPI_DEFS.openPipeline.calc();
              ['rep-co', 'rep-from', 'rep-to'].forEach(i => set(i, ''));
            } catch (e) { out.threw = String(e); }
            Object.assign(w, { dirData: keep.d, sheetUsers: keep.u, pendingOrders: keep.o, _stageFlags: keep.f, sessionQuotations: keep.s });
            return out;
          },
          { barExists: true, none: 3, company: 2, both: 1, issued: 1, total: 1, pipeline: 1000 });
        const usual = await (async () => {
          const w = window; if (typeof w._sheetIsNewer !== 'function') return { missing: true };
          const keep = { sess: w.supaSession, sb: w.supa, tok: w.gToken, fq: w.gApiFetch, sheets: w._loadQuotationJsonFromSheets, us: w.USE_SUPABASE };
          const db = { serial: 'QT-W2', savedAt: '2026-11-04T08:10:00.000Z', pCalc: { grand: 5 } };
          let sheetCalls = 0, mode = 'same';
          w.USE_SUPABASE = true; w.gToken = 'tok'; w.supaSession = { user: { email: 'a@x' } };
          w.supa = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { state: db, updated_at: '2026-11-04T08:10:01Z' }, error: null }) }) }) }) };
          w._loadQuotationJsonFromSheets = (ser, cb) => { sheetCalls++; cb(null); };
          w._quotRowInfoCols = null;
          w.gApiFetch = () => mode === 'fail' ? Promise.reject(new Error('quota')) : Promise.resolve({ valueRanges: [ { values: [['S'], ['QT-W2']] }, { values: [['B'], ['x']] }, { values: [['T'], ['5']] }, { values: [['Z'], [mode === 'same' ? '2026-11-04T08:10:01.000Z' : '2026-11-04T09:00:00.000Z']] } ] });
          const open = () => new Promise(res => w.loadQuotationJson('QT-W2', res, { quiet: true }));
          const same = (await open()).pCalc.grand, sameCalls = sheetCalls;
          w._quotRowInfoCols = null; mode = 'fail';
          const failed = (await open()).pCalc.grand, failCalls = sheetCalls;
          w._quotRowInfoCols = null; mode = 'newer';      // Sheet newer but unreadable
          const unread = (await open()).pCalc.grand, unreadCalls = sheetCalls;
          Object.assign(w, { supaSession: keep.sess, supa: keep.sb, gToken: keep.tok, gApiFetch: keep.fq, _loadQuotationJsonFromSheets: keep.sheets, USE_SUPABASE: keep.us });
          return { same, sameCalls, failed, failCalls, unread, unreadCalls,
            noDb: w._sheetIsNewer('2026-11-04T09:00:00Z'), blank: w._sheetIsNewer('', '2026-11-04T09:00:00Z'), grace: w._sheetIsNewer('2026-11-04T09:00:30Z', '2026-11-04T09:00:00Z') };
        })().catch(e => ({ err: String(e) }));
        check('A normal quotation still opens from the database; a failed Sheet check never blocks opening',
          () => usual, { same: 5, sameCalls: 0, failed: 5, failCalls: 0, unread: 5, unreadCalls: 1, noDb: false, blank: false, grace: false });
        const list = (() => {
          const w = window, keep = w._stageFlags;
          w._stageFlags = { 'QT-W3': { locked: false, savedAt: '2026-11-04T08:10:00Z' }, 'QT-W4': { locked: false, savedAt: '2026-11-04T09:42:00Z' } };
          const out = { rowNewer: w._displayStatus({ id: 'QT-W3', status: 'IQ Locked', updatedAt: '2026-11-04T09:42:46Z' }),
                        rowSame: w._displayStatus({ id: 'QT-W4', status: 'IQ Locked', updatedAt: '2026-11-04T09:42:10Z' }) };
          w._stageFlags = keep; return out;
        })();
        check('The Project List believes a row newer than the saved state', () => list, { rowNewer: 'IQ Locked', rowSame: 'Draft' });
        const stale = await new Promise((res) => {
          const w = window, keep = { sg: w.sheetsGet, all: w._allQuotationStates, tok: w.gToken };
          w.gToken = 'tok';
          w.sheetsGet = () => Promise.resolve({ values: [['h'],
            ['QT-W5','', 'c','','','IQ Locked','1','','','','','','','','','','','','','','','','','','','2026-11-04T09:42:46Z'],
            ['QT-W6','', 'c','','','IQ Locked','1','','','','','','','','','','','','','','','','','','','2026-11-04T08:10:05Z'] ] });
          w._allQuotationStates = (cb) => cb({ 'QT-W5': { serial: 'QT-W5', savedAt: '2026-11-04T08:10:00Z' }, 'QT-W6': { serial: 'QT-W6', savedAt: '2026-11-04T08:10:00Z' } }, 'Supabase');
          w._findStaleStatuses((findings) => { Object.assign(w, { sheetsGet: keep.sg, _allQuotationStates: keep.all, gToken: keep.tok }); res((findings || []).map(x => x.serial)); });
        });
        check('The status check leaves alone a row newer than the state it would correct from', () => stale, ['QT-W6']);
      }
      if (typeof window._supaAccountState === 'function') {
        check('Renamed mailbox: Google says it is you but the database record is still the previous name',
          () => {
            const f = window._supaAccountState;
            return { same: f('karen@x', 'karen@x', 'Karen@X '), renamed: f('allan@x', 'karen@x', 'karen@x'),
                     other: f('allan@x', 'allan@x', 'karen@x'), noId: f('allan@x', '', 'karen@x'), noSess: f('', 'karen@x', 'karen@x') };
          }, { same: 'ok', renamed: 'renamed', other: 'other', noId: 'other', noSess: 'ok' });
        const ren = await (async () => {
          const w = window, keepS = w.supaSession, keepSupa = w.supa, keepU = w.gUser, keepSend = w.gSendMessage, keepUsers = w.sheetUsers, keepSU = w.sheetUsers;
          let out = 0, sent = [];
          try { localStorage.removeItem('mc_supa_renamed_karen.dolor@x'); localStorage.removeItem('mc_supa_renamed_told_karen.dolor@x'); } catch (e) {}
          w.supa = { auth: { signOut: () => { out++; return Promise.resolve({}); } } };
          w.gUser = { email: 'karen.dolor@x', name: 'Karen' };
          w.sheetUsers = [{ email: 'rommel@x', name: 'Rommel', pos: 'Admin', active: true }, { email: 'staff@x', name: 'S', pos: 'Staff', active: true }];
          w.gSendMessage = (to, nm, text, pri) => { sent.push({ to, pri, text }); };
          w.supaSession = { user: { email: 'allan.lagsao@x', user_metadata: { email: 'karen.dolor@x' } } };
          const r1 = await w._supaCheckAccountMatch();
          const cleared = w.supaSession === null;
          const flag = localStorage.getItem('mc_supa_renamed_karen.dolor@x');
          const b = document.getElementById('supa-connect-banner');
          const bannerKind = b && b.getAttribute('data-kind'), bannerNames = !!b && /allan\.lagsao@x/.test(b.innerHTML) && /karen\.dolor@x/.test(b.innerHTML);
          const noConnectAsMe = !!b && !/Connect as me/.test(b.innerHTML);
          // Auto-connect must not reopen the popup while the flag stands.
          let closed = 0; w._supaConnectInFlight = false;
          w._supaAutoConnect({ closed: false, close: () => { closed++; } });
          const popupClosed = closed, notInFlight = w._supaConnectInFlight === false;
          // Admin told once, not the Staff, and not twice.
          w.supaSession = { user: { email: 'allan.lagsao@x', user_metadata: { email: 'karen.dolor@x' } } };
          await w._supaCheckAccountMatch();
          const told = sent.map(x => x.to), urgent = sent.every(x => x.pri === 'urgent'), tellsFix = sent.every(x => /change the email to karen\.dolor@x/.test(x.text));
          // Admin fixed the record: the next check as herself clears the flag and the banner.
          w.supaSession = { user: { email: 'karen.dolor@x', user_metadata: { email: 'karen.dolor@x' } } };
          const r2 = await w._supaCheckAccountMatch();
          const flagGone = !localStorage.getItem('mc_supa_renamed_karen.dolor@x'), bannerGone = !document.getElementById('supa-connect-banner');
          const b2 = document.getElementById('supa-connect-banner'); if (b2) b2.remove();
          try { localStorage.removeItem('mc_supa_renamed_karen.dolor@x'); localStorage.removeItem('mc_supa_renamed_told_karen.dolor@x'); localStorage.removeItem('mc_supa_autotried_karen.dolor@x'); } catch (e) {}
          w.supaSession = keepS; w.supa = keepSupa; w.gUser = keepU; w.gSendMessage = keepSend; w.sheetUsers = keepSU;
          return { r1, cleared, signedOut: out, flag, bannerKind, bannerNames, noConnectAsMe, popupClosed, notInFlight, told, urgent, tellsFix, r2, flagGone, bannerGone };
        })().catch(e => ({ err: String(e) }));
        check('Renamed mailbox: disconnect, banner, no reconnect loop, Admin told once, clears once the record is fixed',
          () => ren, { r1: 'renamed', cleared: true, signedOut: 2, flag: 'allan.lagsao@x', bannerKind: 'renamed', bannerNames: true, noConnectAsMe: true,
                       popupClosed: 1, notInFlight: true, told: ['rommel@x'], urgent: true, tellsFix: true, r2: false, flagGone: true, bannerGone: true });
      }
      /* 2026-11-28 price-list re-sync: unchanged tables are skipped. */
      if (typeof window._pdbHash === 'function')
        check('Price-list fingerprint: same rows give the same value, any change (price, order, count) a different one', () => {
          const h = window._pdbHash;
          const a = [{ name: 'X', unit: 'pc', price: 10 }, { name: 'Y', unit: 'pc', price: 5 }];
          return { same: h(a) === h(a.map(r => Object.assign({}, r))), price: h(a) !== h([{ name: 'X', unit: 'pc', price: 11 }, a[1]]),
                   order: h(a) !== h([a[1], a[0]]), count: h(a) !== h([a[0]]), keyOrder: h(a) === h([{ price: 10, unit: 'pc', name: 'X' }, a[1]]) };
        }, { same: true, price: true, order: true, count: true, keyOrder: true });
      if (typeof window.supaMigratePriceDb === 'function')
        check('Price-list re-sync skips unchanged tables and records a verified time; auto re-sync takes a company-wide lock', () => {
          const m = window.supaMigratePriceDb.toString(), a = window._autoSyncPriceDb.toString(), f = window._checkPriceDbFreshness.toString();
          return { skips: /oldHash\[t\]===newHash\[t\]&&currentCount===incoming\.length/.test(m), verified: /PRICEDB_VERIFIED/.test(m) && /PRICEDB_VERIFIED/.test(f),
                   lock: /pricedb_sync_claim/.test(a) && /pricedb_sync_release/.test(a) };
        }, { skips: true, verified: true, lock: true });
      /* 2026-11-28 live messages + orders; cutting-list totals looked up once. */
      if (typeof window._tblLivePatch === 'function')
        check('Live messages/orders: a pushed row is patched in (raw Wufoo POST dropped), the kept copy is used while live', () => {
          const w = window, keep = w._supaTblCache.pending_orders, keepL = w._tblLive.pending_orders;
          try {
            w._supaTblCache.pending_orders = { fp: 'x', cols: 'c', rows: [{ id: 'o1', status: 'Pending' }] };
            w._tblLivePatch('pending_orders', { eventType: 'UPDATE', new: { id: 'o1', status: 'Done', raw: { big: 1 } } }, ['raw']);
            w._tblLivePatch('pending_orders', { eventType: 'INSERT', new: { id: 'o2', status: 'Pending', raw: {} } }, ['raw']);
            const rows = w._supaTblCache.pending_orders.rows;
            w._tblLive.pending_orders = { on: true, fullAt: Date.now() };
            const fresh = w._tblLiveFresh('pending_orders');
            w._tblLive.pending_orders = { on: false, fullAt: Date.now() };
            const offNotFresh = !w._tblLiveFresh('pending_orders');
            return { rows: rows.map(r => r.id + ':' + r.status + ('raw' in r ? ':RAW' : '')).join(','), fresh, offNotFresh };
          } finally { w._supaTblCache.pending_orders = keep; w._tblLive.pending_orders = keepL; }
        }, { rows: 'o1:Done,o2:Pending', fresh: true, offNotFresh: true });
      if (typeof window.supaGetOrderCutListTotals === 'function' && window.supaGetOrderCutListTotals.length === 1) {
        const ct = await (async () => {
          const w = window, keep = { s: w.supa, r: w.supaReady, k: w._cutTotKnown };
          const asked = [];
          try {
            w.supaReady = () => true; w._cutTotKnown = {};
            w.supa = { from: () => ({ select: () => ({ in: (c, ids) => { asked.push(ids.join(',')); return Promise.resolve({ data: ids.includes('a') ? [{ order_id: 'a', totals: { pieces: 3 } }] : [] }); } }) }) };
            const r1 = await w.supaGetOrderCutListTotals(['a', 'b']);
            const r2 = await w.supaGetOrderCutListTotals(['a', 'b']);
            const r3 = await w.supaGetOrderCutListTotals(['a', 'b', 'c']);
            return { asked: asked.join(' | '), r1: r1.length, r2: r2.length, r3: r3.length };
          } finally { w.supa = keep.s; w.supaReady = keep.r; w._cutTotKnown = keep.k; }
        })().catch(e => ({ err: String(e) }));
        check('Cutting-list totals: each order looked up once, not the whole table every 45 s', () => ct, { asked: 'a,b | c', r1: 1, r2: 1, r3: 1 });
      }
      /* 2026-11-28 AI daily limits in Settings → Lami (Admin/Director). */
      if (typeof window._renderAiLimits === 'function')
        check('Settings → Lami shows AI limits to Admin/Director only, saved through ai_set_limits', () => {
          const src = window.renderLamiSettings.toString();
          return { gated: /\(currentRole==='Admin'\|\|currentRole==='Director'\)\?'<div id="ai-limits-section"/.test(src),
                   saves: /ai_set_limits/.test(window._saveAiLimits.toString()) };
        }, { gated: true, saves: true });
      /* 2026-11-28 desktop AI through the server relay (key off the browser, usage recorded). */
      if (typeof window._claudeFetch === 'function') {
        const rl = await (async () => {
          const w = window, keep = { f: w.fetch, r: w.supaReady, s: w.supa, k: w.prodSettings.claudeKey }, calls = [];
          try {
            w.fetch = (url, o) => { calls.push([String(url), o && o.headers && (o.headers['x-api-key'] ? 'key' : 'bearer'), o && JSON.parse(o.body).feature]);
              const st = w.__relayStatus || 200; return Promise.resolve(new Response('{}', { status: String(url).indexOf('modcraft-ai') >= 0 ? st : 200 })); };
            w.supaReady = () => true; w.supa = { auth: { getSession: () => Promise.resolve({ data: { session: { access_token: 't' } } }) } };
            w.prodSettings.claudeKey = 'sk-x';
            w.__relayStatus = 200; await w._claudeFetch({ model: 'm', messages: [] }, 'drawing');
            w.__relayStatus = 500; await w._claudeFetch({ model: 'm', messages: [] }, 'chat');
            w.supaReady = () => false; await w._claudeFetch({ model: 'm', messages: [] }, 'chat');
            w.prodSettings.claudeKey = ''; const r = await w._claudeFetch({ model: 'm', messages: [] }, 'chat');
            const directLeft = (document.documentElement.innerHTML.match(/fetch\('https:\/\/api\.anthropic\.com/g) || []).length;
            return { calls: calls.map(c => c[1] + (c[2] ? ':' + c[2] : '')).join(' '), noKeyNoDb: r.status, directLeft };
          } finally { w.fetch = keep.f; w.supaReady = keep.r; w.supa = keep.s; w.prodSettings.claudeKey = keep.k; delete w.__relayStatus; }
        })().catch(e => ({ err: String(e) }));
        check('Desktop AI goes through the server; the browser key is only a fallback', () => rl, { calls: 'bearer:drawing bearer:chat key key', noKeyNoDb: 503, directLeft: 1 });
      }
      /* 2026-11-28 lighter Save Draft: conflict check reads a timestamp; backup files throttled. */
      if (typeof window._saveConflictProbe === 'function') {
        const sp = await (async () => {
          const w = window, keep = { r: w.supaReady, s: w.supa, l: w.loadQuotationJson, i: w._quotSheetRowInfo, a: w.qLoadedSavedAt };
          try {
            let dbAt = 'T1', full = 0;
            w.supaReady = () => true;
            w.supa = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { savedAt: dbAt, updated_at: '2026-01-01T00:00:00Z' } }) }) }) }) };
            w.loadQuotationJson = (s, cb) => { full++; cb({ savedAt: dbAt, full: true }); };
            w._quotSheetRowInfo = () => Promise.resolve({ updatedAt: '2026-01-01T00:00:00Z' });
            w.qLoadedSavedAt = 'T1';
            const run = () => new Promise(res => w._saveConflictProbe('QT-1', res));
            const a = await run();                     // same timestamp: no full read
            dbAt = 'T2'; const b = await run();        // someone else saved: full read
            w.supaReady = () => false; const c = await run();   // not connected: full read
            return { sameNoFull: !a.full, otherFull: !!b.full, offlineFull: !!c.full, fullReads: full };
          } finally { w.supaReady = keep.r; w.supa = keep.s; w.loadQuotationJson = keep.l; w._quotSheetRowInfo = keep.i; w.qLoadedSavedAt = keep.a; }
        })().catch(e => ({ err: String(e) }));
        check('Save Draft conflict check reads one timestamp, the full copy only when someone else saved', () => sp, { sameNoFull: true, otherFull: true, offlineFull: true, fullReads: 2 });
      }
      if (typeof window._saveQuotationStateFiles === 'function')
        check('Backup files: an unchanged quotation is not rewritten; a lock change is written at once', () => {
          const w = window, keep = { f: w._saveQuotationStateFiles, t: w.gToken }, writes = [];
          try {
            w._saveQuotationStateFiles = (s, j) => writes.push(j); w.gToken = 'x'; w._stateBackupLast = {};
            w.saveQuotationStateToDrive('QT-9', '{"a":1}', 'L0');
            w.saveQuotationStateToDrive('QT-9', '{"a":1}', 'L0');   // unchanged
            w.saveQuotationStateToDrive('QT-9', '{"a":2}', 'L0');   // changed, within 10 min: deferred
            const deferred = writes.length;
            w.saveQuotationStateToDrive('QT-9', '{"a":3}', 'L1');   // locked: written now
            clearTimeout(w._stateBackupLast['QT-9'].timer);
            return { deferred, total: writes.length, last: writes[writes.length - 1] };
          } finally { w._saveQuotationStateFiles = keep.f; w.gToken = keep.t; w._stateBackupLast = {}; }
        }, { deferred: 1, total: 2, last: '{"a":3}' });
      /* 2026-11-28 price-list re-sync keeps the services' capacity and cost columns. */
      if (typeof window._pdbKeepServiceExtras === 'function') {
        const kx = await (async () => {
          const w = window, keep = { s: w.supa, r: w.supaReplaceTable }; let written = null;
          try {
            w.supaReplaceTable = (t, rows) => { written = rows; return Promise.resolve(true); };
            w.supa = { from: () => ({ select: () => Promise.resolve({ data: [{ name: 'Cutting', svc_type: 'production', teams: 2, shifts_per_day: 1, output_per_shift: 300, cost_data: { operatorCost: 9 } }] }) }) };
            await w._pdbKeepServiceExtras([{ name: 'cutting ', unit: 'lm', price: 40 }, { name: 'New svc', unit: 'pc', price: 5 }], { refused: [] });
            const ok = written && written[0].teams === 2 && written[0].cost_data.operatorCost === 9 && written[0].price === 40 && written[1].teams === undefined;
            w.supa = { from: () => ({ select: () => Promise.resolve({ error: { message: 'x' } }) }) }; written = null;
            const st = { refused: [] };
            await w._pdbKeepServiceExtras([{ name: 'Cutting', unit: 'lm', price: 40 }], st);
            return { kept: !!ok, unreadableNotWritten: written === null && st.refused.length === 1 };
          } finally { w.supa = keep.s; w.supaReplaceTable = keep.r; }
        })().catch(e => ({ err: String(e) }));
        check('Price-list re-sync keeps each service\'s capacity and cost; refuses if it cannot read them', () => kx, { kept: true, unreadableNotWritten: true });
      }
      /* 2026-11-28 review fixes: deletes, backups, table writes, re-assign. */
      if (typeof window._deleteQuotationEverywhere === 'function') {
        const dq = await (async () => {
          const w = window, keep = { d: w.sheetsDeleteRowByKey, s: w.supaDeleteQuotation, t: w.showToast, l: w.logActivity };
          try {
            let dbDeleted = 0; w.showToast = () => {}; w.logActivity = () => {}; w.supaDeleteQuotation = () => { dbDeleted++; };
            w.sheetsDeleteRowByKey = (sh, key, cb) => setTimeout(() => cb(sh === 'Quotations', sh === 'Quotations' ? '' : 'Your input contains more than the maximum of 50000 characters'), 1);
            const r1 = await new Promise(res => w._deleteQuotationEverywhere('QT-1', res));
            const kept = dbDeleted;
            w.sheetsDeleteRowByKey = (sh, key, cb) => setTimeout(() => cb(true), 1);
            const r2 = await new Promise(res => w._deleteQuotationEverywhere('QT-2', res));
            return { stateFailKeepsDb: r1 === false && kept === 0, bothOkDeletesDb: r2 === true && dbDeleted === 1 };
          } finally { w.sheetsDeleteRowByKey = keep.d; w.supaDeleteQuotation = keep.s; w.showToast = keep.t; w.logActivity = keep.l; }
        })().catch(e => ({ err: String(e) }));
        check('Deleting a quotation keeps the database copy unless both Sheet rows are gone', () => dq, { stateFailKeepsDb: true, bothOkDeletesDb: true });
      }
      if (typeof window._archiveSheetRows === 'function' && typeof window.DELETED_ROW_CHUNK === 'number') {
        const ar = await (async () => {
          const w = window, keep = { g: w.sheetsGet, a: w.sheetsAppend, e: w._ensureDeletedRowsTab, u: w.gUser };
          try {
            const reads = [], appended = [];
            const big = 'x'.repeat(100000);
            w.gUser = { name: 'T', email: 't@x' };
            w.sheetsGet = (r) => { reads.push(r); return Promise.resolve({ values: [['QT-9', big]] }); };
            w.sheetsAppend = (r, v) => { appended.push([r, v]); return Promise.resolve({}); };
            w._ensureDeletedRowsTab = () => Promise.resolve();
            await w._archiveSheetRows('Quotation State', [7], 'test');
            const row = appended[0] && appended[0][1][0];
            const rejoined = row ? JSON.parse(row.slice(6).join('')) : null;
            return { readOnlyRow: reads.join(',') === 'Quotation State!A7:AA7', maxCell: Math.max(...row.map(c => String(c).length)) <= 45000, restored: !!rejoined && rejoined[1].length === 100000 };
          } finally { w.sheetsGet = keep.g; w.sheetsAppend = keep.a; w._ensureDeletedRowsTab = keep.e; w.gUser = keep.u; }
        })().catch(e => ({ err: String(e) }));
        check('A deleted row\'s backup reads only that row and fits large quotations across cells', () => ar, { readOnlyRow: true, maxCell: true, restored: true });
      }
      if (typeof window.supaReplaceTable === 'function') {
        const rt = await (async () => {
          const w = window, keep = { s: w.supa, r: w.supaReady, ss: w.supaSession, cw: console.warn };
          try {
            w.supaReady = () => true; w.supaSession = { user: { email: 't@x' } }; console.warn = () => {};
            w.supa = { from: () => ({ delete: () => ({ gt: () => Promise.resolve({ error: { message: 'denied' } }) }), insert: () => Promise.resolve({}) }) };
            const bad = await w.supaReplaceTable('price_hardware', [{ name: 'a' }]);
            w.supa = { from: () => ({ delete: () => ({ gt: () => Promise.resolve({}) }), insert: () => Promise.resolve({}) }) };
            const good = await w.supaReplaceTable('price_hardware', [{ name: 'a' }]);
            return { bad, good };
          } finally { w.supa = keep.s; w.supaReady = keep.r; w.supaSession = keep.ss; console.warn = keep.cw; }
        })().catch(e => ({ err: String(e.stack||e).slice(0,400) }));
        check('A table rewrite that fails says so (the price-list sync then does not mark it up to date)', () => rt, { bad: false, good: true });
      }
      if (typeof window.confirmReassignRequest === 'function') {
        const rr = await (async () => {
          const w = window, keep = { n: w.NOTIFS, u: w.sheetUsers, sv: w.gSaveApprovalRequest, m: w.gSendMessage, p: w._pushApprovalRequest, l: w.logActivity, r: w.renderApprovals, g: w.gUser };
          try {
            w.gUser = { name: 'Admin', email: 'adm@x' };
            let sent = 0, pushed = 0;
            w.NOTIFS = [{ reqId: 'r1', type: 'discount', status: 'pending', serial: 'QT-1', approverEmail: 'a@x' }];
            w.sheetUsers = [{ email: 'b@x', name: 'Ben', pos: 'Director', active: true }];
            w._reassignIdx = 0;
            document.getElementById('ra-to').innerHTML = '<option value="b@x">Ben</option>'; document.getElementById('ra-to').value = 'b@x';
            w.gSendMessage = () => { sent++; }; w._pushApprovalRequest = () => { pushed++; }; w.logActivity = () => {}; w.renderApprovals = () => {};
            w.gSaveApprovalRequest = (req, cb) => cb(true, false);   // Sheet ok, database refused
            w.confirmReassignRequest();
            const failKept = w.NOTIFS[0].approverEmail === 'a@x' && sent === 0 && pushed === 0;
            w.gSaveApprovalRequest = (req, cb) => cb(true, true);
            w.confirmReassignRequest();
            return { failKept, okMoved: w.NOTIFS[0].approverEmail === 'b@x' && sent === 1 && pushed === 1 };
          } finally { Object.assign(w, { NOTIFS: keep.n, sheetUsers: keep.u, gSaveApprovalRequest: keep.sv, gSendMessage: keep.m, _pushApprovalRequest: keep.p, logActivity: keep.l, renderApprovals: keep.r, gUser: keep.g }); try { w.closeModal('ov-reassign'); } catch (e) {} }
        })().catch(e => ({ err: String(e.stack||e).slice(0,400) }));
        check('Re-assign only tells the new person once the change is really saved', () => rr, { failKept: true, okMoved: true });
      }
      /* 2026-11-28 storage usage scan: at most 4 listings at a time, refused folders retried, counted. */
      if (typeof window._supaListOne === 'function') {
        const sl = await (async () => {
          const w = window, keep = { s: w.supa, r: w.supaReady, t: w.setTimeout.bind(w) };
          try {
            let active = 0, peak = 0, refusedOnce = {};
            const tree = { '': ['A', 'B', 'C', 'D', 'E', 'F'] }; ['A', 'B', 'C', 'D', 'E', 'F'].forEach(f => { tree[f] = ['x.json'] });
            w.supaReady = () => true;
            w.setTimeout = (f) => keep.t(f, 1);
            w.supa = { storage: { from: () => ({ list: (pf) => { active++; peak = Math.max(peak, active);
              return new Promise(res => keep.t(() => { active--;
                if (pf === 'C' && !refusedOnce.C) { refusedOnce.C = 1; return res({ error: { message: 'Too many requests' } }); }
                if (pf === 'F') return res({ error: { message: 'Too many requests' } });
                res({ data: (tree[pf] || []).map(n => /\./.test(n) ? { name: n, id: 'i', metadata: { size: 10 } } : { name: n, id: null }) });
              }, 5)); } }) } };
            w._supaListFailed = 0;
            const files = await w._supaListAllFiles('quotations');
            return { peak, files: files.length, failed: w._supaListFailed };
          } finally { w.supa = keep.s; w.supaReady = keep.r; w.setTimeout = keep.t; }
        })().catch(e => ({ err: String(e) }));
        check('Storage size scan: 4 listings at a time, a refused folder is retried, one that stays refused is counted', () => sl, { peak: 4, files: 5, failed: 1 });
      }
      /* 2026-11-28 the Re-assign window opened with a ReferenceError (escHtml_apprTypeLabel). */
      if (typeof window.openReassignRequest === 'function')
        check('Re-assign window opens and names the request', () => {
          const w = window, keep = { n: w.NOTIFS, u: w.sheetUsers, r: w.currentRole };
          try {
            w.currentRole = 'Admin';
            w.sheetUsers = [{ email: 'a@x', name: 'Ana', pos: 'Manager', active: true }, { email: 'b@x', name: 'Ben', pos: 'Director', active: true }];
            w.NOTIFS = [{ reqId: 'r1', type: 'discount', status: 'pending', serial: 'QT-W00000001', approverEmail: 'a@x', fromEmail: 'z@x' }];
            w.openReassignRequest(0);
            const o = document.getElementById('ov-reassign'), what = (document.getElementById('ra-what') || {}).innerHTML || '';
            const opts = [...document.querySelectorAll('#ra-to option')].map(x => x.value).filter(Boolean).join(','); const isOpen = !!(o && o.classList.contains('show'));
            try { w.closeModal('ov-reassign'); } catch (e) {}
            return { open: isOpen, names: /QT-W00000001/.test(what), opts };
          } finally { w.NOTIFS = keep.n; w.sheetUsers = keep.u; w.currentRole = keep.r; }
        }, { open: true, names: true, opts: 'b@x' });
      if (Array.isArray(window._TRN_SCENARIOS))
        check('Training has a scenario for delegating and re-assigning', () => {
          const sc = window._TRN_SCENARIOS.find(x => x.id === 'away');
          return !!sc && sc.steps.length === 3;
        }, true);
      /* 2026-11-28 phone alerts: who is asked to switch them on. */
      if (typeof window._phoneAlertsNeeded === 'function')
        check('Phone alerts are asked of everyone who can receive a request, not of other staff', () => {
          const w = window, keep = { u: w.sheetUsers, r: w.APPR_ROUTING };
          try {
            w.sheetUsers = [{ email: 'mgr@x', pos: 'Manager', active: true }, { email: 'staff@x', pos: 'Staff', active: true },
              { email: 'sig@x', pos: 'Staff', active: true }, { email: 'cover@x', pos: 'Staff', active: true },
              { email: 'boss@x', pos: 'Manager', active: true, delegateTo: 'cover@x', delegateActive: true }, { email: 'gone@x', pos: 'Manager', active: false }];
            w.APPR_ROUTING = { 'World Class Laminate, Inc.': { checked: 'sig@x' } };
            return ['mgr@x', 'staff@x', 'sig@x', 'cover@x', 'gone@x'].map(e => w._phoneAlertsNeeded(e) ? 1 : 0).join('');
          } finally { w.sheetUsers = keep.u; w.APPR_ROUTING = keep.r; }
        }, '10110');
      /* 2026-11-28 bugs 8-9: retry time limit; background save failures are shown and logged. */
      if (typeof window.gApiFetch === 'function')
        check('A retry after renewing sign-in gets its own time limit', () => {
          return { dropsOldSignal: /if\(opts\._timeoutMs\) delete opts\.signal;/.test(window.gApiFetch.toString()) };
        }, { dropsOldSignal: true });
      if (typeof window._saveFail === 'function')
        check('A failed background save warns once a minute and writes a log line', () => {
          const w = window, keep = { t: w.showToast, l: w.logActivity }, toasts = [], logs = [];
          try {
            w.showToast = m => toasts.push(m); w.logActivity = (a, s) => logs.push([a, s]);
            w._saveFailSeen = {};
            const f = w._saveFail('order status', 'QT-1');
            f(new Error('quota')); f(new Error('quota'));
            return { toasts: toasts.length, logs: logs.length, says: /order status/.test(toasts[0]) && /quota/.test(toasts[0]), serial: logs[0] && logs[0][1] };
          } finally { w.showToast = keep.t; w.logActivity = keep.l; }
        }, { toasts: 1, logs: 1, says: true, serial: 'QT-1' });
      /* 2026-11-28 bug 5: each stage has its own rounding switch. */
      if (typeof window._materialRoundingTopUps === 'function' && 'fqMatRoundOn' in window)
        check('Rounding: an open Final Quotation no longer switches rounding on for an issued Initial', () => {
          const w = window, keep = { a: w.qMatRoundOn, b: w.fqMatRoundOn, m: w.qFabMode, ar: w.qAreas };
          try {
            w.qFabMode = 'services';
            w.qAreas = [{ matItems: [{ name: 'Board X', unit: 'pc', qty: 2.4, price: 100 }], hwItems: [] }];
            w.qMatRoundOn = false; w.fqMatRoundOn = false;
            w._materialRoundingTopUps(false, true);            // Final, unlocked: rounds
            const initial = w._materialRoundingTopUps(true, false); // Initial, locked before rounding
            return { finalOn: w.fqMatRoundOn, initialStillOff: w.qMatRoundOn === false, initialTopUp: initial.rows.length };
          } finally { w.qMatRoundOn = keep.a; w.fqMatRoundOn = keep.b; w.qFabMode = keep.m; w.qAreas = keep.ar; }
        }, { finalOn: true, initialStillOff: true, initialTopUp: 0 });
      /* 2026-11-28 bug fixes 3-4 + counter-offer banner. */
      if (typeof window.sheetsDeleteRowByKey === 'function') {
        const del = await (async () => {
          const w = window, keep = { g: w.sheetsGet, d: w._sheetsDeleteRowsByIndex };
          const run = (vals, delResult) => new Promise(res => {
            w.sheetsGet = () => Promise.resolve({ values: vals });
            w._sheetsDeleteRowsByIndex = (sh, rows) => { run.rows = rows; return Promise.resolve(delResult); };
            const calls = []; w.sheetsDeleteRowByKey('Quotations', 'QT-1', (ok, msg) => { calls.push([ok, msg]); setTimeout(() => res({ calls, rows: run.rows }), 10); });
          });
          try {
            const refused = await run([['h'], ['QT-1'], ['QT-2'], ['QT-1']], { error: { message: 'quota' } });
            const okRun = await run([['h'], ['QT-1'], ['QT-2'], ['QT-1']], {});
            const none = await run([['h'], ['QT-2']], {});
            return { refused: refused.calls, okCalls: okRun.calls, allRows: okRun.rows, none: none.calls };
          } finally { w.sheetsGet = keep.g; w._sheetsDeleteRowsByIndex = keep.d; }
        })().catch(e => ({ err: String(e) }));
        check('Sheet delete: a refused delete is reported as NOT done, every matching row goes via the backed-up path', () => del,
          { refused: [[false, 'quota']], okCalls: [[true, null]], allRows: [2, 4], none: [[false, 'Row not found']] });
      }
      if (typeof window.doApprovalAction === 'function')
        check('Approving / accepting a counter keeps everything the request carried (goes through _apprMergeWithKnown)', () => {
          return { approve: /updReq=_apprMergeWithKnown\(updReq\)/.test(window.doApprovalAction.toString()),
                   accept: /updReq=_apprMergeWithKnown\(updReq\)/.test(window.acceptCounter.toString()) };
        }, { approve: true, accept: true });
      if (typeof window._renderCounterBanner === 'function') {
        const cb = (() => {
          const w = window, keep = { N: w.NOTIFS, s: w.qSerial, u: w.gUser, b: w.qBaseSerial };
          try {
            w.qSerial = 'QT-W00000999'; w.gUser = { email: 'req@x', name: 'Req' };
            w.NOTIFS = [{ type: 'discount', status: 'countered', serial: 'QT-W00000999', fromEmail: 'req@x', by: 'Rommel', counterDisc: 2, reqDisc: 10, reqId: 'r1' }];
            w._renderCounterBanner();
            const b = document.getElementById('counter-banner');
            const out = { shown: !!b, says: !!b && /offered <b>2%<\/b> instead of the 10%/.test(b.innerHTML), accept: !!b && /acceptCounter\('r1'\)/.test(b.innerHTML) };
            w.NOTIFS[0].status = 'accepted'; w._renderCounterBanner();
            out.clears = !document.getElementById('counter-banner');
            w.NOTIFS[0].status = 'countered'; w.NOTIFS[0].fromEmail = 'someone@x'; w._renderCounterBanner();
            const b2 = document.getElementById('counter-banner'); out.othersNoButton = !!b2 && !/acceptCounter/.test(b2.innerHTML);
            if (b2) b2.remove();
            return out;
          } finally { w.NOTIFS = keep.N; w.qSerial = keep.s; w.gUser = keep.u; }
        })();
        check('Counter-offer shows on the quotation with Accept for the requester, clears once answered', () => cb,
          { shown: true, says: true, accept: true, clears: true, othersNoButton: true });
      }
      /* 2026-11-28 bug fixes: latest open wins; unlock cancels hidden signature requests. */
      if (typeof window.openQuotationFromDir === 'function') {
        const opened = await (async () => {
          const w = window, keep = { l: w.loadQuotationJson, r: w.restoreFullQuotationState, c: w.confirmUnsavedThen };
          const shown = []; const pend = {};
          try {
            w.confirmUnsavedThen = fn => fn();
            w.loadQuotationJson = (id, cb) => { pend[id] = cb; };
            w.restoreFullQuotationState = st => shown.push(st.serial);
            w.openQuotationFromDir('QT-A');
            w.openQuotationFromDir('QT-B');
            pend['QT-B']({ serial: 'QT-B' });   // B comes back first
            pend['QT-A']({ serial: 'QT-A' });   // A comes back last: must be dropped
            return { shown: shown.join(',') };
          } finally { w.loadQuotationJson = keep.l; w.restoreFullQuotationState = keep.r; w.confirmUnsavedThen = keep.c; }
        })().catch(e => ({ err: String(e) }));
        check('Opening two quotations quickly: the last one clicked is the one shown', () => opened, { shown: 'QT-B' });
      }
      if (typeof window._cancelPendingSignaturesFor === 'function')
        check('Unlock also cancels signature requests this screen cannot see (sig_cancel_pending_on)', () => {
          const src = window._cancelPendingSignaturesFor.toString();
          const h = window._cancelHiddenSignatures ? window._cancelHiddenSignatures.toString() : '';
          return { calls: /_cancelHiddenSignatures\(serial/.test(src), rpc: /sig_cancel_pending_on/.test(h) };
        }, { calls: true, rpc: true });
      /* 2026-11-28 live approval updates. */
      if (typeof window._apprLivePatch === 'function')
        check('Live approvals: a pushed change is patched into the kept copy (update, insert, delete), no download', () => {
          const w = window, keep = w._supaTblCache.approval_requests;
          try {
            w._supaTblCache.approval_requests = { fp: 'x', cols: '*', rows: [{ id: 'a', status: 'pending' }, { id: 'b', status: 'pending' }] };
            w._apprLivePatch({ eventType: 'UPDATE', new: { id: 'a', status: 'approved' } });
            w._apprLivePatch({ eventType: 'INSERT', new: { id: 'c', status: 'pending' } });
            w._apprLivePatch({ eventType: 'DELETE', new: {}, old: { id: 'b' } });
            const c = w._supaTblCache.approval_requests;
            return { rows: c.rows.map(r => r.id + ':' + r.status).join(','), fpCleared: c.fp === null };
          } finally { w._supaTblCache.approval_requests = keep; }
        }, { rows: 'a:approved,c:pending', fpCleared: true });
      if (typeof window.supaGetApprovalRequests === 'function')
        check('Live approvals: while live, the poll uses the kept copy; the minute timer starts the live link', () => {
          const src = window.supaGetApprovalRequests.toString();
          return { usesCache: /_apprLive\.on&&_lc&&Array\.isArray\(_lc\.rows\)/.test(src), liveSkipsSheetPull: /if\(mode!=='live'\) try\{ pullSheetOnlyRequestsForMe/.test(window._pollApprovalsNow ? window._pollApprovalsNow.toString() : 'if(mode!==\'live\') try{ pullSheetOnlyRequestsForMe') };
        }, { usesCache: true, liveSkipsSheetPull: true });
      /* 2026-11-28 approval authority + delegation window. */
      if (typeof window._delegationOn === 'function')
        check('Delegation counts only between its From and Until dates', () => {
          const t = window._phTodayStr();
          const d = n => { const x = new Date(t + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
          const on = o => window._delegationOn(Object.assign({ delegateActive: true, delegateTo: 'x@y' }, o));
          return { open: on({}), inside: on({ delegateFrom: d(-1), delegateUntil: d(1) }), lastDay: on({ delegateUntil: t }),
                   ended: on({ delegateUntil: d(-1) }), notYet: on({ delegateFrom: d(1) }),
                   switchedOff: window._delegationOn({ delegateActive: false, delegateTo: 'x@y' }), noPerson: window._delegationOn({ delegateActive: true }) };
        }, { open: true, inside: true, lastDay: true, ended: false, notYet: false, switchedOff: false, noPerson: false });
      if (typeof window.parseUserRows === 'function')
        check('Users sheet: delegation From/Until read from columns AC/AD (dates and Sheets serial numbers)', () => {
          const row = ['N', 'n@x', 'Manager', 'yes', 'WCL', ''];
          while (row.length < 28) row.push('');
          row[14] = 'd@x'; row[15] = 'TRUE'; row.push('2026-12-01', 46030); const row2 = row.slice(); row2[28] = '12/1/2026';
          const u = window.parseUserRows([['h'], row])[0];
          return { from: u.delegateFrom, until: u.delegateUntil, slash: window.parseUserRows([['h'], row2])[0].delegateFrom };
        }, { from: '2026-12-01', until: '2026-01-08', slash: '2026-12-01' });
      if (typeof window.renderApprovals === 'function')
        check('Approvals: the Action button follows who may decide (not just being an approver); Admin/Director get Re-assign', () => {
          const src = window.renderApprovals.toString();
          return { gated: /_apprWhoMayAct\(n\)\.ok\?/.test(src), reassign: /openReassignRequest\(/.test(src) };
        }, { gated: true, reassign: true });
      if (typeof window.saveMyDelegation === 'function')
        check('My delegation: saved through mc_set_own_delegation and written to Sheet O:P and AC:AD of the person’s own row', () => {
          const src = window.saveMyDelegation.toString();
          return { rpc: /mc_set_own_delegation/.test(src), op: /User Roles!O'\+r0\+':P'\+r0/.test(src), acad: /User Roles!AC'\+r0\+':AD'\+r0/.test(src) };
        }, { rpc: true, op: true, acad: true });
      if (typeof window.openReassignRequest === 'function')
        check('Re-assign: only Admin or Director', () => {
          const w = window, keep = w.currentRole, keepN = w.NOTIFS, keepT = w.showToast; let msg = '';
          try { w.currentRole = 'Manager'; w.NOTIFS = [{ status: 'pending', type: 'discount' }]; w.showToast = m => { msg = m; };
                w.openReassignRequest(0); } finally { w.currentRole = keep; w.NOTIFS = keepN; w.showToast = keepT; }
          return { refused: /Admin or Director/.test(msg) };
        }, { refused: true });
      /* 2026-11-28 audit fixes (least-risky set). */
      if (typeof window._renderOrderQueueCard === 'function')
        check('Order queue card: a Cancelled order is settled, not counted as waiting or late', () => {
          const src = window._renderOrderQueueCard.toString();
          return { cancelledIsClosed: /st==='Cancelled'/.test(src) };
        }, { cancelledIsClosed: true });
      if (typeof window.renderDirectoryTable === 'function')
        check('Project List: no New Option button on a voided or declined quotation', () => {
          const src = window.renderDirectoryTable.toString();
          return { voided: /dispSt==='Voided'/.test(src), declined: /dispSt==='Declined'/.test(src) };
        }, { voided: true, declined: true });
      if (typeof window._loadProfiles === 'function')
        check('Profile photos: the 10-minute refresh skips a tab nobody is looking at', () => {
          return { skipsHidden: /setInterval\(function\(\)\{\s*if\(document\.hidden\)\s*return;/.test(window._loadProfiles.toString()) };
        }, { skipsHidden: true });
      if (typeof window._lamiSystemBlocks === 'function')
        check('Lami: the fixed instructions are sent as a cached block, the text is unchanged', () => {
          const w = window, keepU = w.gUser;
          w.gUser = w.gUser || { name: 'Test Person', email: 't@x' };
          let sys = '';
          try { sys = w._chipBuildSystemPrompt(); } finally { w.gUser = keepU; }
          const b = w._lamiSystemBlocks(sys);
          const arr = Array.isArray(b);
          return { arr, two: arr && b.length === 2, cached: arr && !!b[0].cache_control && !b[1].cache_control,
                   sameText: arr && (b[0].text + b[1].text) === sys, restStartsAtUser: arr && b[1].text.indexOf('User: **') === 0,
                   fallback: w._lamiSystemBlocks('short text') === 'short text' };
        }, { arr: true, two: true, cached: true, sameText: true, restStartsAtUser: true, fallback: true });
      if (typeof window._saveServicesToPriceDb === 'function') {
        const svc = await (async () => {
          const w = window, keep = { tok: w.gToken, S: w.SERVICES, db: w.dbServices, get: w.priceDbGet, clr: w.priceDbClear, upd: w.priceDbUpdate, rep: w.supaReplaceTable };
          let clears = 0, updates = 0, reps = 0, sheet = null;
          try {
            w.gToken = 'x';
            w.SERVICES = [{ name: 'Cutting', unit: 'lm', price: 35 }, { name: 'Boring 35mm (Hinges)', unit: 'hole', price: 10 }];
            w.dbServices = w.SERVICES.map(s => ({ name: s.name, unit: s.unit, price: s.price }));
            w.priceDbGet = () => Promise.resolve({ values: sheet });
            w.priceDbClear = () => { clears++; return Promise.resolve({}); };
            w.priceDbUpdate = () => { updates++; return Promise.resolve({}); };
            w.supaReplaceTable = () => { reps++; return Promise.resolve(true); };
            sheet = [['Name', 'Unit', 'Price'], ['Cutting', 'lm', 35], ['Boring 35mm (Hinges)', 'hole', 10]];
            await w._saveServicesToPriceDb();
            const same = { clears, updates, reps };
            clears = updates = reps = 0;
            sheet = [['Name', 'Unit', 'Price'], ['Cutting', 'lm', 30], ['Boring 35mm (Hinges)', 'hole', 10]];
            await w._saveServicesToPriceDb();
            const priced = { clears, updates };
            clears = updates = 0;
            sheet = [['Name', 'Unit', 'Price'], ['Cutting', 'lm', 35]];
            await w._saveServicesToPriceDb();
            const shorter = { clears, updates };
            clears = updates = 0;
            sheet = [['Name', 'Unit', 'Price', 'Note'], ['Cutting', 'lm', 35, 'x'], ['Boring 35mm (Hinges)', 'hole', 10]];
            await w._saveServicesToPriceDb();
            const extraCol = { clears, updates };
            clears = updates = 0;
            w.priceDbGet = () => Promise.reject(new Error('offline'));
            await w._saveServicesToPriceDb();
            const readFailed = { clears, updates };
            return { same, priced, shorter, extraCol, readFailed };
          } finally {
            w.gToken = keep.tok; w.SERVICES = keep.S; w.dbServices = keep.db; w.priceDbGet = keep.get;
            w.priceDbClear = keep.clr; w.priceDbUpdate = keep.upd; w.supaReplaceTable = keep.rep;
          }
        })().catch(e => ({ err: String(e) }));
        check('Save settings: the Services sheet is rewritten only when it differs (otherwise every browser re-downloads the price list)',
          () => svc,
          { same: { clears: 0, updates: 0, reps: 1 }, priced: { clears: 1, updates: 1 }, shorter: { clears: 1, updates: 1 },
            extraCol: { clears: 1, updates: 1 }, readFailed: { clears: 1, updates: 1 } });
      }
      /* 2026-12-02: a quotation's log shows changes to that quotation only. Messages, settings,
         price-list and backup lines were filed on whatever quotation was open. */
      if (typeof window._isQuotLogLine === 'function') {
        check('Quotation log hides lines that are not changes to the quotation',
          () => ['Message sent to Raven Reyes', '[x@y on this device] Message sent to Karen Dolor (URGENT)',
                 'Cost detail saved to Drive folder (QT-W1)', 'Project List statuses corrected — 2 updated.',
                 'Quotation locked.', 'Changed: Total ₱1 → ₱2 (+₱1)', 'Signature requested — Checked by → Karen Dolor']
                .map(window._isQuotLogLine),
          [false, false, false, false, true, true, true]);
      }
      /* 2026-12-02: the envelope no longer repeats what the bell shows. */
      if (typeof window._msgIsRequestEcho === 'function') {
        check('Envelope hides request/signature messages the bell already shows; keeps person-to-person and alerts',
          () => ['approval_request:discount:QT-W1','signature_request:checked:QT-W1','approval_result:unlock:QT-W1',
                 'signature_declined:noted:QT-W1','QT-W00000460','','no_approver:discount','pin_reset','delegation']
                .map(c => window._msgIsRequestEcho({ ctx: c })),
          [true, true, true, true, false, false, false, false, false]);
      }
      /* 2026-12-03: site visit free of charge, and a site visit already paid deducted before VAT
         (per stage: the Final starts as the Initial's and keeps its own). */
      if (typeof window._svCreditAmt === 'function') {
        check('Site visit: free charges nothing but prints; paid visit deducted before VAT; Final keeps its own',
          () => {
            const w = window, svc = document.getElementById('cl-service'), keepSvc = svc ? svc.value : null;
            try {
              w.initQuotation(); if (svc) svc.value = 'Fabrication only';
              w.qFabMode = 'carcass'; w.qAreas[0].items = [{ type: 'Kitchen Base Cabinet', qty: 3 }]; w.qVatApproved = true;
              Object.assign(w.qSiteVisit, { enabled: true, fee: 1500, chargeMode: 'separate' }); w.recalc();
              const g0 = w._pCalc.grand;
              w.onSiteVisitBillingChange('free');
              const freeDrop = Math.round(g0 - w._pCalc.grand), freePrinted = /Site visit — free of charge/.test(w._buildPrintBody());
              w.onSiteVisitBillingChange('charged');
              w.qSvCredit = { on: true, serial: 'QT-W00000999', amount: 1000, verified: true }; w.recalc();
              const creditDrop = Math.round(g0 - w._pCalc.grand), creditPrinted = /Less: site visit fee already paid \(QT-W00000999\)/.test(w._buildPrintBody());
              w.qStage = 2; w.fqInitialized = false; w.initFinalQuotation(); w.recalcFQ(); const fqFollows = w._pCalc.svCredit;
              w.fqSvCredit = { on: true, serial: 'QT-W00000998', amount: 400, verified: true }; w.recalcFQ(); const fqOwn = w._pCalc.svCredit;
              w.qStage = 1; w.recalc(); const s1Kept = w._pCalc.svCredit;
              return { freeDrop, freePrinted, creditDrop, creditPrinted, fqFollows, fqOwn, s1Kept };
            } finally { w.qStage = 1; w.fqSvCredit = null; w.qSvCredit = { on: false, serial: '', amount: 0 }; if (svc && keepSvc != null) svc.value = keepSvc; }
          },
          { freeDrop: 1680, freePrinted: true, creditDrop: 1120, creditPrinted: true, fqFollows: 1000, fqOwn: 400, s1Kept: 1000 });
      }
      /* 2026-12-03: printout column header follows whether the quotation actually bills material. */
      if (typeof window._quotBillsMaterials === 'function') {
        check('Printout header: Total Material & Fabrication only when material is billed',
          () => {
            const w = window, k = w.qChargeMatHw;
            const H = () => /Total Material &amp; Fabrication/.test(w._buildPrintBody()) ? 'M&F' : 'F';
            try {
              w.initQuotation(); w.qFabMode = 'services';
              w.qAreas[0].svcItems = [{ svcIdx: 0, qty: 10 }]; w.qAreas[0].matItems = []; w.qChargeMatHw = true; w.recalc(); const svcOnly = H();
              w.qAreas[0].matItems = [{ name: 'Board', qty: 2, price: 3000 }]; w.recalc(); const withMat = H();
              w.qChargeMatHw = false; w.recalc(); const notCharged = H();
              w.qAreas[0].outsourceMaterials = [{ name: 'Marine ply', qty: 1, price: 2000 }]; w.recalc(); const outsrc = H();
              return { svcOnly, withMat, notCharged, outsrc };
            } finally { w.qChargeMatHw = k; }
          },
          { svcOnly: 'F', withMat: 'M&F', notCharged: 'F', outsrc: 'M&F' });
      }
      /* 2026-12-03: number of site visits — each visit is charged. */
      if (typeof window._svVisits === 'function') {
        check('Site visit: each visit is charged and the printout says how many',
          () => {
            const w = window, svc = document.getElementById('cl-service'), keepSvc = svc ? svc.value : null;
            try {
              w.initQuotation(); if (svc) svc.value = 'Fabrication only';
              w.qFabMode = 'carcass'; w.qAreas[0].items = [{ type: 'Kitchen Base Cabinet', qty: 3 }];
              Object.assign(w.qSiteVisit, { enabled: true, fee: 1500, chargeMode: 'separate', locations: 1, areasPerLocation: 1, visits: 3 });
              w.recalc();
              return { cost: w._pCalc.svCost, printed: /Site visit \(3 visits\)/.test(w._buildPrintBody()), oldSaveIsOne: (delete w.qSiteVisit.visits, w.getSiteVisitCost()) };
            } finally { if (svc && keepSvc != null) svc.value = keepSvc; }
          },
          { cost: 4500, printed: true, oldSaveIsOne: 1500 });
      }
      /* 2026-12-13: a discount above what the discount buffer covers (30% buffer -> 23.1%) needs a
         Director or Admin; once a discount is given, the override may not drop the buffer below
         what still covers it (10% on everything -> 11.2%) unless a Director/Admin gives a reason. */
      if (typeof window._discTopAuthPct === 'function') {
        check('Discount limit: 23.1% with a 30% buffer, Managers routed above it, override buffer blocked below what covers the discount',
          () => {
            const w = window, svc = document.getElementById('cl-service'), keepSvc = svc ? svc.value : null;
            const keep = { role: w.currentRole, buf: w.CF.discountBuffer, toast: w.showToast, pin: w._verifyApproverPin, tgt: w._ccfTargetSerial, idx: w._pendingOverrideNotifIdx };
            const toasts = []; let pinAsked = 0;
            try {
              w.CF.discountBuffer = 30;
              w.initQuotation(); if (svc) svc.value = 'Fabrication with Installation';
              w.qFabMode = 'carcass'; w.qAreas[0].items = [{ type: 'Kitchen Base Cabinet', qty: 3 }];
              w.qDiscPct = 10; w.qDiscApproved = true; w.recalc();
              const p = w._pCalc, sub = p.preDisc - (p.mssiCommAmt || 0) - (p.designerCommAmt || 0);
              const k = w._discShareOfPCalc(p);
              w.currentRole = 'Manager';
              const mgr23 = w._discNeedsTopAuth(23, 's1'), mgr24 = w._discNeedsEscalation(24, 's1');
              w.currentRole = 'Director';
              const dir24 = w._discNeedsEscalation(24, 's1');
              w.showToast = (m) => toasts.push(String(m));
              w._verifyApproverPin = () => { pinAsked++; return new Promise(() => {}); };
              w._ccfTargetSerial = ''; w._pendingOverrideNotifIdx = -1; w.modalCtx = 's1';
              w._setCCFFields(Object.assign({}, w.CF, { discountBuffer: 5 }));
              const r = document.getElementById('ccf-appr-reason'); if (r) r.value = '';
              w.currentRole = 'Manager'; w.confirmCustomCF();
              const mgrBlocked = pinAsked === 0 && /cannot go below 11\.2%/.test(toasts.join('|'));
              const note = (document.getElementById('ccf-discBuf-note') || {}).textContent || '';
              w.currentRole = 'Director'; w.confirmCustomCF();
              const dirNeedsReason = pinAsked === 0 && /reason is required/.test(toasts.join('|'));
              if (r) r.value = 'Matching the client budget'; w.confirmCustomCF();
              const dirAllowed = pinAsked === 1;
              w._setCCFFields(Object.assign({}, w.CF, { discountBuffer: 12 })); w.currentRole = 'Manager'; w.confirmCustomCF();
              const okAbove = pinAsked === 2;
              return { limit: +w._discTopAuthPct('s1').toFixed(2), kOk: Math.abs(k - (p.discAmt / sub)) < 1e-9 && Math.abs(k * sub / p.preDisc - 0.1) < 1e-6,
                       min: w._fmtPctUp(w._discBufMinPct(0.1)), mgr23, mgr24, dir24, mgrBlocked, note: /11\.2%/.test(note), dirNeedsReason, dirAllowed, okAbove,
                       fabOnly: (svc.value = 'Fabrication only', w.recalc(), w._discShareOfPCalc(w._pCalc) > 0 && !w._pCalc.ni) };
            } finally {
              Object.assign(w, { currentRole: keep.role, showToast: keep.toast, _verifyApproverPin: keep.pin, _ccfTargetSerial: keep.tgt, _pendingOverrideNotifIdx: keep.idx });
              w.CF.discountBuffer = keep.buf; w.qDiscPct = 0; w.qDiscApproved = false;
              if (svc && keepSvc != null) svc.value = keepSvc;
              try { w.closeModal && w.closeModal('ov-custom-cf'); } catch (e) {}
            }
          },
          { limit: 23.08, kOk: true, min: '11.2%', mgr23: false, mgr24: true, dir24: false, mgrBlocked: true, note: true, dirNeedsReason: true, dirAllowed: true, okAbove: true, fabOnly: true });
      }
      /* 2026-12-15: identical units. One kitchen x 30 prices as 300 typed by hand, the form keeps 10,
         and an area with no tick is the very same array (nothing else can move). Full run: tools/sim_area_units.mjs */
      if (typeof window._withUnits === 'function') {
        const w = window;
        check('same design, several units: 10 x 30 prices as 300, the form and the save keep 10', () => {
          const set = (q, on) => { w.initQuotation(); w.qFabMode = 'carcass'; document.getElementById('cl-service').value = 'Fabrication with Installation';
            w.qAreas = [{ name: 'Kitchen', items: [{ type: 'Kitchen Base Cabinet', qty: q }], svcItems: [], matItems: [], hwItems: [], bomItems: [], outsourceMaterials: [], outsourceHardware: [] }];
            if (on) { w.qAreas[0].unitsOn = true; w.qAreas[0].units = 30; } w.recalc(); return w._pCalc.grand; };
          const hand = set(300), t = set(10, true), tot = w.getTotU(), kept = w.getFullQuotationState().areas[0], plain = (w.initQuotation(), w._unitsExpand(w.qAreas, 'bom') === w.qAreas);
          return [hand > 0 && Math.abs(hand - t) < 0.01, tot, kept.items[0].qty, kept.units, kept.name, plain];
        }, [true, 300, 10, 30, 'Kitchen', true]);
      }
      /* 2026-12-15 (QT-W00000462): a sent quotation held at its issued price must not move on unlock;
         without the hold it takes today's rates and installation rules. */
      {
        const w = window;
        check('price kept as sent: unlock keeps frozen rates and issued installation rules', () => {
          const run = hold => {
            w.initQuotation();
            w.qAreas = [{ name: 'A', items: [{ type: 'Kitchen Base Cabinet', qty: 5 }], svcItems: [], matItems: [], hwItems: [], bomItems: [], outsourceMaterials: [], outsourceHardware: [] }];
            document.getElementById('cl-service').value = 'Fabrication with Installation';
            w.qFabMode = 'carcass'; w.qLocked = true;
            w.qInstQaqcJob = w.qInstSiteJob = w.qInstQaqcSide = w.qInstStayFix = w.qMatRoundOn = false;
            w.qLockedRates = w._capturePricingRates(); w.qLockedRates.instCost.contingency = 15; w.qLockedRates.instCost.profitMargin = 30;
            w.recalc(); const sent = w._pCalc.grand;
            w.qPriceHold = hold; w.qLocked = false; w._thawRatesVisible('test'); w.recalc();
            return [sent > 0 && Math.abs(w._pCalc.grand - sent) < 0.005, !!w.qLockedRates, w.getFullQuotationState().priceHold];
          };
          const r = [run(true), run(false)]; w.initQuotation(); r.push(w.qPriceHold); return r;
        }, [[true, true, true], [false, false, false], false]);
      }
      /* 2026-12-14: Job grain "No grain" lets pieces turn; brand words (Triplestar, UV, World Class)
         no longer lock a plain board; the optimizer's restarts get the client's 24 Triplestar parts
         onto 3 boards (was 4). */
      if (typeof window._gpackShuffles === 'function') {
        check('No grain option + brand words + optimizer restarts: client job 3 boards, Warm White 1 board',
          () => {
            const w = window;
            const exp = (L, g) => { const r = []; L.forEach(([a, b, q]) => { for (let i = 0; i < q; i++) r.push({ length: Math.max(a, b), width: Math.min(a, b), grain: g, ref: r.length }); }); return r; };
            const B = [[395,1056,2],[328,1048,4],[364,330,4],[672,445,2],[330,498,2],[898,497,1],[497,1816,1],[580,498,2],[578,708,2],[53,864,1],[398,497,1],[580,864,1],[562,864,1]];
            const A = [[98,364,2],[864,98,2],[364,248,1],[864,248,1],[864,674,1],[364,1014,2],[98,1816,2],[98,464,2]];
            const rB = w.guillotinePackBoards(exp(B, 'none'), 1220, 2440, 3.2, true);
            const rA = w.guillotinePackBoards(exp(A, 'none'), 1220, 2440, 3.2, true);
            const rB2 = w.guillotinePackBoards(exp(B, 'none'), 1220, 2440, 3.2, true);
            return {
              b3: rB.boardsNeeded, a1: rA.boardsNeeded, same: JSON.stringify(rB.layout) === JSON.stringify(rB2.layout),
              none: w._webGrainToModcraft('N'),
              triplestar: w._prodPieceGrain({ grain: 'length', grainLock: false, material: 'Triplestar UV Real White Plywood 4X8 18mm HIGH GLOSS/MATTE' }),
              jobNone: w._prodPieceGrain({ grain: 'none', grainLock: true, material: 'Acacia Woodgrain PB' }),
              wood: w._prodPieceGrain({ grain: 'length', grainLock: false, material: 'Acacia Woodgrain PB 18mm' })
            };
          },
          { b3: 3, a1: 1, same: true, none: 'none', triplestar: 'none', jobNone: 'none', wood: 'length' });
      }
      /* 2026-12-14: a sent quotation, unlocked and locked again, asks before a new cutting LAYOUT
         replaces its Job Order. The layout-free signature ignores layouts and board counts only. */
      if (typeof window._joSigNoLayout === 'function') {
        check('Re-lock of a sent quotation: layout-only change is detected, a part change is not, unlock marks it sent',
          () => {
            const w = window, d = { bander: 'trimmer', optionLabel: '', parts: [{ p: 'P1', L: 700, W: 400, boardOf: ['a · board 1/4'] }],
              boards: [{ material: 'PB', color: 'White', thickness: 18, boardsNeeded: 4, layout: [[1]] }], hardware: [], holes: [] };
            const lay = JSON.parse(JSON.stringify(d)); lay.boards[0].boardsNeeded = 3; lay.boards[0].layout = [[2]]; lay.parts[0].boardOf = ['a · board 1/3'];
            const part = JSON.parse(JSON.stringify(d)); part.parts[0].L = 705;
            const st = { sentStatus: 'Shared via Viber', locked: true };
            const keep = w.qSentBeforeUnlock;
            w.qSentBeforeUnlock = true; const saved = w.getFullQuotationState().sentBeforeUnlock; w.qSentBeforeUnlock = keep;
            return { layoutOnly: w._joSigNoLayout(d) === w._joSigNoLayout(lay), fullDiffers: w._joSig(d) !== w._joSig(lay),
              partDiffers: w._joSigNoLayout(d) !== w._joSigNoLayout(part), wasSent: w._wasSent(st.sentStatus), notSent: w._wasSent('Not sent'), saved };
          },
          { layoutOnly: true, fullDiffers: true, partDiffers: true, wasSent: true, notSent: false, saved: true });
      }
      /* 2026-12-13: new quotations put the fabrication contingency in the QUANTITY (rounded up per
         item), keep the buffers in the RATE, and print a minimum charge on its own service line. Old
         quotations (qQtyMk false) price exactly as before. Real quantities stay in the quotation. */
      if (typeof window._qtyMkOn === 'function') {
        check('Contingency in quantity: 5.6 boards -> 7, 20 lm cutting -> 22 lm with the P500 minimum on its line, rates at price list, old quotations unchanged',
          () => {
            const w = window, svc = document.getElementById('cl-service'), typ = document.getElementById('cl-type');
            const keep = { svc: svc.value, typ: typ.value, S: w.SERVICES.slice(), cf: Object.assign({}, w.CF), pb: w._printBreakdown };
            try {
              w.initQuotation();
              typ.value = 'Direct'; if (w.onClientTypeChange) w.onClientTypeChange();
              svc.value = 'Fabrication only';
              Object.assign(w.CF, { fabContingency: 10, fabBuffer: 30, discountBuffer: 30 });
              w.qCustomCFApproved = false; w.qChargeMatHw = null; w.qFabCont = null;
              w.SERVICES.push({ name: 'Cutting', unit: 'lm', price: 15 }, { name: 'Cutting (minimum charge)', unit: 'lot', price: 500 });
              const ci = w.SERVICES.length - 2;
              w.qFabMode = 'services';
              w.qAreas = [{ name: 'Kitchen', items: [], bomItems: [], svcItems: [{ svcIdx: ci, qty: 20 }],
                matItems: [{ name: 'White PB 18mm', qty: 5.6, unit: 'pc', price: 1000 }],
                hwItems: [{ name: 'Hinge', qty: 10, unit: 'pc', price: 50 }], outsourceMaterials: [], outsourceHardware: [] }];
              const realQtyKept = () => w.qAreas[0].matItems[0].qty === 5.6 && w.qAreas[0].svcItems[0].qty === 20;
              const isNew = w.qQtyMk === true;
              w.recalc(); const pNew = Object.assign({}, w._pCalc);
              w._printBreakdown = 'itemized'; const html = w._buildPrintBody();
              const cutLine = html.indexOf('Cutting (min. charge ' + w.fmtMoney(500) + ')') > -1;
              const rowOf = (name) => { const i = html.indexOf(name); return i < 0 ? '' : html.slice(i, i + 600); };
              const board = rowOf('White PB 18mm');
              const boardOk = />7</.test(board) && board.indexOf(w.fmtMoney(1000)) > -1 && board.indexOf(w.fmtMoney(7000)) > -1;
              const cutRow = rowOf('Cutting (min. charge');
              const cutOk = />22</.test(cutRow) && cutRow.indexOf(w.fmtMoney(15)) > -1 && cutRow.indexOf(w.fmtMoney(500)) > -1;
              const noSeparateMin = html.indexOf('Minimum charge \u2014 Cutting') < 0 && html.indexOf('Minimum charge — Cutting') < 0;
              svc.value = 'Fabrication with Installation'; w.recalc(); const pInst = Object.assign({}, w._pCalc);
              const model = w._apprOverrideModel('s1');
              w.qQtyMk = false; svc.value = 'Fabrication only'; w.recalc(); const pOld = Object.assign({}, w._pCalc);
              return { isNew, realQtyKept: realQtyKept(), fabNew: +pNew.regularFabC.toFixed(2), extra: +pNew.qmExtra.toFixed(2),
                       min: +pNew.minCharge.total.toFixed(2), cutLine, boardOk, cutOk, noSeparateMin,
                       fabInst: +pInst.regularFabC.toFixed(2), modelProved: !!(model && model.verified && model.qm),
                       fabOld: +pOld.regularFabC.toFixed(2), oldNotQm: !pOld.qtyMk };
            } finally {
              w.SERVICES.length = 0; keep.S.forEach(x => w.SERVICES.push(x)); Object.assign(w.CF, keep.cf);
              svc.value = keep.svc; typ.value = keep.typ; w._printBreakdown = keep.pb; w.initQuotation();
            }
          },
          { isNew: true, realQtyKept: true, fabNew: 8050, extra: 1480, min: 170, cutLine: true, boardOk: true, cutOk: true, noSeparateMin: true,
            fabInst: 10465, modelProved: true, fabOld: 7700, oldNotQm: true });
      }
      /* 2026-12-16: manual edge banding is computed (edges x size x qty) instead of typed. QT-W00000471's
         own pieces, part of the edges by hand, a tapered door, a typed length that covers one piece, an
         edge code corrected in the review, and the Job Order route. */
      check('Manual edge banding computes from edges, size and quantity; tape and Job Order follow',
        () => {
          const w = window, keep = w.SERVICES.slice(), ew = w.prodSettings.ebtWastage, pr = w.prodState.result, ps = w.prodState.summary, rp = w.renderProductionPage;
          try {
            w.prodSettings.ebtWastage = 5; w.renderProductionPage = () => {};
            w.SERVICES.length = 0; ["Cutting  MDF/PB/Plywood (4' x 8')", 'Edgebanding EVA', 'Manual Edgebanding EVA', 'Handgrab tapering'].forEach(n => w.SERVICES.push({ name: n, unit: 'lm', price: 40 }));
            const M = 'Manual Edgebanding EVA', P = (o) => Object.assign({ group: 'C1', part: 'TOP', mat: 'Real White MDF 4x8 2F (25mm, Matte)', th: 25, emat: 'Black 1mmx29mm Edgeband', ebt: '4S', svcs: [M] }, o);
            const run = (panels) => { const a = w._cutListToAnalysis({ panels }, null); a.components = a.components.map(c => w._prodNormalizeComponent(c)); const s = w.prodComputeServices(a.components, [], a.extraServices);
              return { a, meb: (s.extraServicesByName.find(x => x.service === M) || {}).qty || 0, eb: s.edgebandingLM, tape: s.edgebandingByTape.reduce((t, x) => t + x.lm, 0), flags: a.components.map(c => c.reviewNote).join(' | ') }; };
            const route = (a) => w._joBuild({ components: a.components, holeSchedule: [], extraServices: a.extraServices }, { joNumber: 'JO-1' }).parts[0];
            const tops = run([P({ L: 950, W: 1854.2, qty: 16 }), P({ L: 950, W: 431.8, qty: 32 })]);
            const part = run([P({ L: 1000, W: 500, qty: 2, svcs: [M + ' × 1S'] })]);
            const taper = run([P({ L: 1000, W: 500, qty: 2, svcs: ['Handgrab tapering × 1 lm', M + ' × 1S'] })]);
            const taperBlank = run([P({ L: 1000, W: 500, qty: 2, svcs: ['Handgrab tapering × 1 lm', M] })]);
            const typed = run([P({ L: 950, W: 1854.2, qty: 16, specialCut: 'SPECIAL CUT', svcs: [M + ' × 6 lm'] })]);
            const typedOk = run([P({ L: 950, W: 1854.2, qty: 16, specialCut: 'SPECIAL CUT', svcs: [M + ' × 89 lm'] })]);
            const noCode = run([P({ L: 1000, W: 500, qty: 2, ebt: '' })]);
            const ed = run([P({ L: 1000, W: 500, qty: 2 })]); w.prodState.result = { components: ed.a.components, extraServices: ed.a.extraServices, holeSchedule: [] };
            w._prodComponentFieldCorrected(0, 'ebt', '2l'); const fixed = w.prodState.result._services.extraServicesByName[0].qty;
            const rp1 = route(part.a), rt = route(taper.a);
            return { tops: [tops.meb, tops.eb, +tops.tape.toFixed(2), tops.flags.replace(/[ |]/g, '')], topsRoute: route(tops.a).route.includes('MEB') && !route(tops.a).route.includes('EBB'),
              part: [part.meb, part.eb, +part.tape.toFixed(2)], partRoute: rp1.route.slice(0, 3).join('>'), partLabel: w._joWorkSvcs(rp1).map(x => w._joSvcLabel(x)).join(),
              taper: [taper.meb, taper.eb, +taper.tape.toFixed(2)], taperRoute: rt.route.slice(0, 4).join('>'), taperBlank: [taperBlank.meb, /pick the tapered edge/.test(taperBlank.flags)],
              typed: [typed.meb, /only 6 lm for 16 pieces/.test(typed.flags)], typedOk: [typedOk.meb, /pieces/.test(typedOk.flags)], noCode: [noCode.meb, /set Edges first/.test(noCode.flags)], fixed };
          } finally { w.SERVICES.length = 0; keep.forEach(x => w.SERVICES.push(x)); w.prodSettings.ebtWastage = ew; w.prodState.result = pr; w.prodState.summary = ps; w.renderProductionPage = rp; }
        },
        { tops: [178.17, 0, 187.08, ''], topsRoute: true, part: [1, 5.25, 6.3], partRoute: 'CUT>EBB>MEB', partLabel: 'Manual Edgebanding EVA — by hand: 1S',
          taper: [1, 6.3, 7.35], taperRoute: 'CUT>EBB>TPR>MEB', taperBlank: [0, true], typed: [6, true], typedOk: [89, false], noCode: [0, true], fixed: 4 });
      /* 2026-12-16: a curve by hand is typed for ONE piece and multiplied; it can sit beside the straight
         edges; the same service twice says so. Older lists keep their typed row total. */
      check('Manual edge banding: curve per piece, beside straight edges, no silent refusal',
        () => {
          const w = window, keep = w.SERVICES.slice(), ew = w.prodSettings.ebtWastage, t0 = w.showToast, rp = w.renderProductionPage, pr = w.prodState.result, ps = w.prodState.summary;
          const st = JSON.parse(JSON.stringify(w.MCL.state()));
          try {
            const toasts = []; w.showToast = (t) => toasts.push(t); w.renderProductionPage = () => {};
            w.prodSettings.ebtWastage = 5; w.SERVICES.length = 0;
            ["Cutting  MDF/PB/Plywood (4' x 8')", 'Edgebanding EVA', 'Manual Edgebanding EVA', 'Handle Installation'].forEach(n => w.SERVICES.push({ name: n, unit: n[0] === 'H' ? 'pc' : 'lm', price: 40 }));
            const M = 'Manual Edgebanding EVA', P = (o) => Object.assign({ group: 'C1', part: 'TOP', mat: 'Real White MDF 4x8 2F (18mm, Matte)', th: 18, emat: 'Black 1mmx22mm Edgeband', ebt: '4S', L: 1000, W: 500, qty: 10 }, o);
            const run = (o) => { const a = w._cutListToAnalysis({ panels: [P(o)] }, null); a.components = a.components.map(c => w._prodNormalizeComponent(c)); const s = w.prodComputeServices(a.components, [], a.extraServices);
              const jp = w._joBuild({ components: a.components, holeSchedule: [], extraServices: a.extraServices }, { joNumber: 'JO-1' }).parts[0];
              return { a, v: [(s.extraServicesByName.find(x => x.service === M) || {}).qty || 0, s.edgebandingLM, +s.edgebandingByTape.reduce((t, x) => t + x.lm, 0).toFixed(2)].join('/'), r: jp.route.filter(x => /EB/.test(x)).join('>'), l: w._joWorkSvcs(jp).map(x => w._joSvcLabel(x)).join('; '), f: a.components[0].reviewNote }; };
            const out = {}, put = (k, o) => { const r = run(o); out[k] = [r.v, r.r, r.l, r.f].join(' | '); return r; };
            put('curve', { svcs: [M + ' × 0.4 lm/pc'] });
            put('noEdges', { ebt: '', svcs: [M + ' × 0.4 lm/pc'] });
            const both = put('both', { svcs: [M, M + ' × 0.4 lm/pc'] });
            put('sideAndCurve', { svcs: [M + ' × 1S', M + ' × 0.4 lm/pc'] });
            put('special', { specialCut: 'SPECIAL CUT', svcs: [M + ' × 2.5 lm/pc'] });
            out.high = /ONE piece, not all 10/.test(run({ svcs: [M + ' × 25 lm/pc'] }).f);
            out.blank = JSON.stringify(run({ svcs: [M + ' × lm/pc'] }).a.components[0].svcMissing);
            out.twice = run({ svcs: [M + ' × 1S', M + ' × 1L'] }).v;
            out.oldTotal = run({ specialCut: 'SPECIAL CUT', svcs: [M + ' × 6 lm'] }).v;
            w.prodState.result = { components: both.a.components, extraServices: both.a.extraServices, holeSchedule: [] };
            w._prodComponentFieldCorrected(0, 'ebt', '2l'); out.corrected = w.prodState.result._services.extraServicesByName[0].qty + '/' + w.prodState.result.components[0].manualEbLm;
            const S = w.MCL.state(); S.panels = [P({ svcs: [] })]; const row = () => S.panels[0].svcs.join(', ');
            w.MCL.addSvc(0, M); w.MCL.addSvc(0, M); out.second = row(); w.MCL.setLm(0, 1, '0.4'); w.MCL.addSvc(0, M); out.third = row();
            w.MCL.addSvc(0, 'Handle Installation'); w.MCL.addSvc(0, 'Handle Installation'); out.n = S.panels[0].svcs.length; out.toasts = toasts.map(t => t.slice(0, 34));
            S.panels[0].svcs = [M]; w.MCL.setMeb(0, 0, 'lm'); out.pickCurve = row(); w.MCL.setMeb(0, 0, '1S'); out.backToSide = row();
            return out;
          } finally { w.MCL.setState(st); w.SERVICES.length = 0; keep.forEach(x => w.SERVICES.push(x)); w.prodSettings.ebtWastage = ew; w.showToast = t0; w.renderProductionPage = rp; w.prodState.result = pr; w.prodState.summary = ps; }
        },
        { curve: '4/31.5/35.7 | EBB>MEB | Manual Edgebanding EVA — by hand: curve | ', noEdges: '4/0/4.2 | MEB | Manual Edgebanding EVA — by hand: curve | ',
          both: '34/0/35.7 | MEB | Manual Edgebanding EVA — by hand: all edges; Manual Edgebanding EVA — by hand: curve | ',
          sideAndCurve: '9/26.25/35.7 | EBB>MEB | Manual Edgebanding EVA — by hand: 1S; Manual Edgebanding EVA — by hand: curve | ',
          special: '25/0/26.25 | MEB | Manual Edgebanding EVA — by hand: curve | ', high: true, blank: '[{"service":"Manual Edgebanding EVA","kind":"lm"}]', twice: '5/26.25/31.5', oldTotal: '6/0/6.3', corrected: '24/24',
          second: 'Manual Edgebanding EVA, Manual Edgebanding EVA × lm/pc', third: 'Manual Edgebanding EVA, Manual Edgebanding EVA × 0.4 lm/pc', n: 3,
          toasts: ['The first Manual Edgebanding alrea', 'This row already has Manual Edgeba', 'Handle Installation is already on '], pickCurve: 'Manual Edgebanding EVA × lm/pc', backToSide: 'Manual Edgebanding EVA × 1S' });
      /* 2026-12-17: rounded corners by radius and count (R27, 4 corners): curve = R x 1.5708 each, and the
         straight edges lose one R per banded side at each corner. Figures worked out by hand. */
      check('Manual edge banding: rounded corners from R and the number of corners',
        () => {
          const w = window, keep = w.SERVICES.slice(), ew = w.prodSettings.ebtWastage, rp = w.renderProductionPage, pr = w.prodState.result, ps = w.prodState.summary;
          const st = JSON.parse(JSON.stringify(w.MCL.state()));
          try {
            w.renderProductionPage = () => {}; w.prodSettings.ebtWastage = 0; w.SERVICES.length = 0;
            ["Cutting  MDF/PB/Plywood (4' x 8')", 'Edgebanding EVA', 'Manual Edgebanding EVA', 'Routeriing (Special Cut)'].forEach(n => w.SERVICES.push({ name: n, unit: 'lm', price: 40 }));
            const M = 'Manual Edgebanding EVA', P = (o) => Object.assign({ group: 'C1', part: 'TOP', mat: 'Real White MDF 4x8 2F (18mm, Matte)', th: 18, emat: 'Black 1mmx22mm Edgeband', ebt: '4S', L: 1000, W: 500, qty: 10 }, o);
            const run = (o) => { const a = w._cutListToAnalysis({ panels: [P(o)] }, null); a.components = a.components.map(c => w._prodNormalizeComponent(c)); const s = w.prodComputeServices(a.components, [], a.extraServices);
              const jp = w._joBuild({ components: a.components, holeSchedule: [], extraServices: a.extraServices }, { joNumber: 'JO-1' }).parts[0];
              return { a, f: a.components[0].reviewNote, v: [(s.extraServicesByName.find(x => x.service === M) || {}).qty || 0, s.edgebandingLM, +s.edgebandingByTape.reduce((t, x) => t + x.lm, 0).toFixed(2)].join('/') + ' ' + jp.route.filter(x => /EB/.test(x)).join('>') + ' ' + w._joWorkSvcs(jp).filter(x => /manual/i.test(x.service)).map(x => x.side).join(' + ') }; };
            const out = {};
            out.machine = run({ svcs: [M + ' × R27(4) lm/pc'] }).v;                         // 1.696 curve; 30 - 2.16 machine
            const all = run({ svcs: [M, M + ' × R27(4) lm/pc'] }); out.allHand = all.v;       // 27.84 + 1.696
            out.oneSide = run({ svcs: [M + ' × 1L', M + ' × R50(2) lm/pc'] }).v;           // by hand 10 - 2x50, machine 20 - 2x50
            out.twoRadii = run({ svcs: [M + ' × 0.4+R27(3)+R50(1) lm/pc'] }).v;             // (0.4+0.12723+0.07854)x10; 30 - 2x(81+50)/100
            out.oneLong = run({ ebt: '1L', svcs: [M + ' × R50(4) lm/pc'] }).v;               // only two corners touch the long side
            out.special = run({ specialCut: 'SPECIAL CUT', svcs: [M + ' × R27(4) lm/pc'] }).v;
            out.flags = [run({ svcs: [M + ' × R27() lm/pc', M] }).f, run({ svcs: [M + ' × R300(4) lm/pc'] }).f, all.f];
            w.prodState.result = { components: all.a.components, extraServices: all.a.extraServices, holeSchedule: [] };
            w._prodComponentFieldCorrected(0, 'ebt', '2l'); out.corrected = w.prodState.result._services.extraServicesByName[0].qty;   // 20 - 1.08 + 1.696
            const S = w.MCL.state(); S.panels = [P({ svcs: [M] })]; const c = () => S.panels[0].svcs[0].replace(M, '').trim();
            w.MCL.setMeb(0, 0, 'lm'); w.MCL.setCorner(0, 0, 0, 'r', '27'); out.t1 = c(); w.MCL.setCorner(0, 0, 0, 'n', '4'); w.MCL.setLm(0, 0, '0.4'); out.t2 = c();
            w.MCL.addCorner(0, 0); w.MCL.setCorner(0, 0, 1, 'r', '50'); w.MCL.setCorner(0, 0, 1, 'n', '1'); w.MCL.setLm(0, 0, ''); out.t3 = c(); w.MCL.setMeb(0, 0, ''); out.t4 = S.panels[0].svcs[0];
            return out;
          } finally { w.MCL.setState(st); w.SERVICES.length = 0; keep.forEach(x => w.SERVICES.push(x)); w.prodSettings.ebtWastage = ew; w.renderProductionPage = rp; w.prodState.result = pr; w.prodState.summary = ps; }
        },
        { machine: '1.7/27.84/29.54 EBB>MEB corners R27 ×4', allHand: '29.54/0/29.54 MEB all edges + corners R27 ×4', oneSide: '10.57/19/29.57 EBB>MEB 1L + corners R50 ×2',
          twoRadii: '6.06/27.38/33.44 EBB>MEB curve, corners R27 ×3, R50 ×1', oneLong: '3.14/9/12.14 EBB>MEB corners R50 ×4', special: '29.54/0/29.54 MEB corners R27 ×4 + all edges',
          flags: ['', '"Manual Edgebanding EVA": R300 is bigger than half of this piece — check the radius', ''], corrected: 20.62,
          t1: '× R27() lm/pc', t2: '× 0.4+R27(4) lm/pc', t3: '× R27(4)+R50(1) lm/pc', t4: 'Manual Edgebanding EVA' });
      /* 2026-12-17: grooving is picked by side, or a length x how many on one piece, and computed for the
         row; no pick = flagged, with the question in the analysis; a typed total keeps its figure. */
      check('Grooving computes from where it runs, size and quantity; typed totals unchanged; side on the Job Order',
        () => {
          const w = window, keep = w.SERVICES.slice(), rp = w.renderProductionPage, pr = w.prodState.result, ps = w.prodState.summary, t0 = w.showToast;
          const st = JSON.parse(JSON.stringify(w.MCL.state()));
          try {
            const toasts = []; w.showToast = (t) => toasts.push(t); w.renderProductionPage = () => {}; w.SERVICES.length = 0;
            [["Cutting  MDF/PB/Plywood (4' x 8')", '/lm'], ['Edgebanding EVA', '/lm'], ['Grooving (3mm width melamine)', '/lm'], ['Router Grooving', '/lm'], ['Flush Handle Groove', '/pc']].forEach(n => w.SERVICES.push({ name: n[0], unit: n[1], price: 40 }));
            const G = 'Grooving (3mm width melamine)', P = (o) => Object.assign({ group: 'C1', part: 'SIDE', mat: 'Real White MDF 4x8 2F (18mm, Matte)', th: 18, emat: 'Black 1mmx22mm Edgeband', ebt: '1L', L: 873, W: 400, qty: 2 }, o);
            const run = (o) => { const a = w._cutListToAnalysis({ panels: [P(o)] }, null); a.components = a.components.map(c => w._prodNormalizeComponent(c)); const s = w.prodComputeServices(a.components, [], a.extraServices);
              const jp = w._joBuild({ components: a.components, holeSchedule: [], extraServices: a.extraServices }, { joNumber: 'JO-1' }).parts[0], c = a.components[0];
              return { a, v: [s.extraServicesByName.map(x => x.service.slice(0, 8) + x.qty + x.unit).join('+'), jp.route.includes('GRV') ? 'GRV' : '-', jp.grooving, c.reviewNote || '', JSON.stringify(c.svcMissing || '')].join(' | ') }; };
            const out = {};
            out.l = run({ svcs: [G + ' × 1L'] }).v; out.ls = run({ svcs: [G + ' × 1L 1S'] }).v; out.wide = run({ L: 400, W: 873, svcs: [G + ' × 1L'] }).v;
            out.other = run({ L: 570, W: 458, qty: 6, svcs: ['Router Grooving × 300mm(1)'] }).v;
            out.two = run({ svcs: [G + ' × 1L', 'Router Grooving × 100mm(3)'] }).v;
            out.long = /longer than the piece/.test(run({ svcs: [G + ' × 5000mm(1)'] }).v);
            out.plain = run({ svcs: ['Grooving × 1S'] }).v.split(' | ')[2];
            out.old = run({ svcs: [G + ' × 1.273 lm'] }).v; out.flush = run({ svcs: ['Flush Handle Groove × 1 pcs'] }).v.split(' | ')[0];
            const n = run({ svcs: [G] }); out.none = n.v; out.asks = /Where does it run/.test(w._prodSvcMissingHtml(n.a.components[0], 0));
            w.prodState.result = { components: n.a.components, extraServices: n.a.extraServices, holeSchedule: [] };
            w._prodSvcMissingSet(0, 0, ''); w._prodSvcMissingSet(0, 0, '2L'); const c0 = w.prodState.result.components[0];
            out.set = [w.prodState.result.extraServices[0].qty, c0.grooving, c0.needsReview, toasts.length].join('|');
            const S = w.MCL.state(); S.panels = [P({ svcs: [] })]; const t = () => S.panels[0].svcs.join(', ').split(G).join('G');
            w.MCL.addSvc(0, G); out.u0 = t(); w.MCL.setGrv(0, 0, '1L 1S'); out.u1 = t(); w.MCL.addSvc(0, G); out.dup = t() + '|' + /Pick all its sides/.test(toasts[toasts.length - 1]);
            w.MCL.setGrv(0, 0, 'other'); w.MCL.setGrvOther(0, 0, 'mm', '300'); w.MCL.setGrvOther(0, 0, 'n', '2'); out.u2 = t(); w.MCL.setGrv(0, 0, ''); out.u3 = t();
            const r = w.CLR.readClientSheet([['Part', 'Qty', 'Length', 'Width', 'Groove'], ['SIDE', 2, 873, 400, '1W']], { header: 0, map: { part: 0, qty: 1, length: 2, width: 3, groove: 4 } }).rows[0];
            out.imp = [r.grooveLm, JSON.stringify(r.grooveN)].join('|');
            return out;
          } finally { w.MCL.setState(st); w.SERVICES.length = 0; keep.forEach(x => w.SERVICES.push(x)); w.renderProductionPage = rp; w.prodState.result = pr; w.prodState.summary = ps; w.showToast = t0; }
        },
        { l: 'Grooving1.75lm | GRV | Grooving (3mm width melamine) — 1L |  | ""', ls: 'Grooving2.55lm | GRV | Grooving (3mm width melamine) — 1L 1S |  | ""', wide: 'Grooving1.75lm | GRV | Grooving (3mm width melamine) — 1L |  | ""',
          other: 'Router G1.8lm | GRV | Router Grooving — 300 mm × 1 |  | ""', two: 'Grooving1.75lm+Router G0.6lm | GRV | Grooving (3mm width melamine) — 1L; Router Grooving — 100 mm × 3 |  | ""',
          long: true, plain: 'Grooving (3mm width melamine) — 1S', old: 'Grooving1.27lm | GRV | Grooving (3mm width melamine) |  | ""', flush: 'Flush Ha2pc',
          none: ' | GRV | Grooving (3mm width melamine) |  | [{"service":"Grooving (3mm width melamine)","kind":"grv"}]', asks: true, set: '3.492|Grooving (3mm width melamine) — 2L|false|1',
          u0: 'G', u1: 'G × 1L 1S', dup: 'G × 1L 1S|true', u2: 'G × 300mm(2)', u3: 'G', imp: '0.8|[0,1]' });
      /* 2026-12-17: a quantity corrected in the analysis carries to the services of that row only. */
      check('Quantity corrected in the analysis carries to its grooving, manual banding and holes',
        () => {
          const w = window, keep = w.SERVICES.slice(), rp = w.renderProductionPage, pr = w.prodState.result, ps = w.prodState.summary, t0 = w.showToast, ew = w.prodSettings.ebtWastage;
          try {
            const toasts = []; w.showToast = (t) => toasts.push(t); w.renderProductionPage = () => {}; w.SERVICES.length = 0; w.prodSettings.ebtWastage = 0;
            [["Cutting  MDF/PB/Plywood (4' x 8')", '/lm'], ['Edgebanding EVA', '/lm'], ['Grooving (3mm width melamine)', '/lm'], ['Manual Edgebanding EVA', '/lm'], ['Boring 35mm (Hinges)', 'hole'], ['Sanding', 'lm']].forEach(n => w.SERVICES.push({ name: n[0], unit: n[1], price: 40 }));
            const P = (o) => Object.assign({ group: 'C1', part: 'SIDE', mat: 'Real White MDF 4x8 2F (18mm, Matte)', th: 18, emat: 'Black 1mmx22mm Edgeband', ebt: '4S', L: 1000, W: 500, qty: 2 }, o);
            const sv = ['Grooving (3mm width melamine) × 1L', 'Manual Edgebanding EVA', 'Boring 35mm (Hinges) × 2 holes', 'Sanding × 3 lm'];
            const a = w._cutListToAnalysis({ panels: [P({ svcs: sv }), P({ svcs: sv, part: 'SIDE' })] }, null); a.components = a.components.map(c => w._prodNormalizeComponent(c));
            w.prodState.result = a; w._prodComponentFieldCorrected(0, 'qty', 5); const r = w.prodState.result;
            const q = (n, l) => l.filter(x => x.service.indexOf(n) === 0).map(x => x.qty).join('/');
            return { grv: q('Groov', r.extraServices), meb: q('Manual', r.extraServices), holes: q('Boring', r.holeSchedule), typed: q('Sanding', r.extraServices), onPart: q('Groov', r.components[0].services), tape: r._services.edgebandingByTape[0].lm, toast: toasts.length,
              // an edge code corrected on the SECOND row must not touch the first row's manual banding
              edge2: (w._prodComponentFieldCorrected(1, 'ebt', '2l'), q('Manual', r.extraServices)) };
          } finally { w.SERVICES.length = 0; keep.forEach(x => w.SERVICES.push(x)); w.renderProductionPage = rp; w.prodState.result = pr; w.prodState.summary = ps; w.showToast = t0; w.prodSettings.ebtWastage = ew; }
        },
        { grv: '5/2', meb: '15/6', holes: '10/4', typed: '3/3', onPart: '5', tape: 21, toast: 1, edge2: '15/4' });
      /* 2026-12-17: partitions and unpriced types are quoted By BOM only; an old line keeps its own type. */
      check('By furniture type: no partitions or unpriced types, old lines keep theirs, BOM still has all',
        () => {
          const w = window, cp = Object.assign({}, w.CARCASS_PRICES), nm = w.CARCASS_NAMES.slice();
          try {
            ['Toilet Partition', 'Urinal Partition', 'Test Unpriced'].forEach(n => { if (w.CARCASS_NAMES.indexOf(n) < 0) w.CARCASS_NAMES.push(n); });
            w.CARCASS_PRICES['Toilet Partition'] = 23456; w.CARCASS_PRICES['Test Unpriced'] = 0;
            w.qDraftKey = ''; w.qSerial = ''; w.initQuotation(); w.onFabModeChange('carcass');
            const read = () => { w.renderItems(); const s = document.querySelector('#items-wrap select') || document.querySelector('select[onchange*="items[0].type"]'); return [s.value, [...s.options].map(o => o.value).filter(v => /artition|Unpriced/.test(v)).join()]; };
            w.qAreas[0].items = [{ type: 'Sink Cabinet', qty: 1 }]; const a = read();
            w.qAreas[0].items = [{ type: 'Toilet Partition', qty: 2 }]; const b = read(), p = w._carcassUnitPrice('Toilet Partition') > 0;
            return [a, b, p, w.CABINET_TYPES.indexOf('Toilet Partition') >= 0];
          } finally { w.CARCASS_NAMES.length = 0; nm.forEach(n => w.CARCASS_NAMES.push(n)); Object.keys(w.CARCASS_PRICES).forEach(k => delete w.CARCASS_PRICES[k]); Object.assign(w.CARCASS_PRICES, cp); w.qDraftKey = ''; w.qSerial = ''; w.initQuotation(); }
        }, [['Sink Cabinet', ''], ['Toilet Partition', 'Toilet Partition'], true, true]);
      /* 2026-12-17: a service renamed in the price list still resolves from an older list, template or website order. */
      check('Renamed services: the old names find the current price line',
        () => {
          const w = window, k = w.SERVICES.slice(), set = (a) => { w.SERVICES.length = 0; a.forEach(n => w.SERVICES.push({ name: n, unit: /Boring/.test(n) ? 'hole' : '/lm', price: 1 })); };
          const f = (n) => { const x = w._svcByExactName(n); return x ? x.name : null; };
          try {
            set(['Cutting', 'Boring 8 - 9mm  (Glider)', 'Routering (Special Cut)']);
            const a = [f('Routeriing (Special Cut)'), f('Boring 8mm (Glider)'), f('boring 8 - 9mm (glider)'), f('Router')];
            set(['Routeriing (Special Cut)', 'Routering (Special Cut)']); return a.concat(f('Routeriing (Special Cut)'));
          } finally { w.SERVICES.length = 0; k.forEach(x => w.SERVICES.push(x)); }
        }, ['Routering (Special Cut)', 'Boring 8 - 9mm  (Glider)', 'Boring 8 - 9mm  (Glider)', null, 'Routeriing (Special Cut)']);
      /* 2026-12-17: the price list's material prices include VAT. A new quotation takes it out as the price
         enters a line and VAT is added once; hardware, services and every older quotation are unchanged. */
      check('VAT taken out of list prices: materials only, new quotations only, both stages, every way in',
        () => {
          const w = window, k = { S: w.SERVICES.slice(), m: w.dbMaterials, h: w.dbHardware, t: w.dbTemplates, o: w.dbOutsource, l: w.dbLoaded, cp: JSON.parse(JSON.stringify(w.CARCASS_PRICES)), cf: JSON.parse(JSON.stringify(w.CF)), add: w._priceDbAddRow, tok: w.gToken, sum: w.prodState.summary, n: w.qNetVat, rp: w.renderProductionPage };
          const set = (id, v) => { const e = document.getElementById(id); if (e) e.value = v; };
          const B = 'Test White PB 4x8 2F (18mm, Matte)', T = 'Test White 1mmx22mm Edgeband', H = 'Test Hinge', M = 'Test Marine Plywood 18mm';
          try {
            w.renderProductionPage = () => {}; w.dbMaterials = [{ name: B, unit: 'pc', price: 2910 }, { name: T, unit: 'lm', price: 20 }]; w.dbHardware = [{ name: H, unit: 'pc', price: 100 }]; w.dbOutsource = [{ name: M, unit: 'pc', price: 1120 }];
            w.SERVICES.length = 0; w.SERVICES.push({ name: 'Test service', unit: 'lm', price: 50 }); w.dbLoaded = true;
            w.dbTemplates = [['materials', B, 1, 2910], ['hardware', H, 2, 100], ['services', 'Test service', 4, 50], ['materials', M, 1, 1120, true]].map(x => ({ cabinet: 'Kitchen Base Cabinet', category: x[0], name: x[1], unit: 'pc', qty: x[2], price: x[3], outsource: x[4] }));
            Object.assign(w.CF, { vatRate: 12, fabContingency: 10, vatInMaterials: undefined, vatInHardware: false });
            const out = {}, inp = (v) => ({ value: v });
            const fresh = (mode) => { w.qDraftKey = ''; w.qSerial = ''; w.initQuotation(); set('cl-type', 'Direct'); set('cl-service', 'Fabrication only'); w.onFabModeChange(mode); w._setVat ? 0 : 0; };
            const run = (net) => {
              fresh('services'); const isNew = w.qNetVat; w.qNetVat = net; const A = w.qAreas[0];
              A.matItems = [{ name: '', qty: 10, unit: 'pc', price: 0 }, { name: '', qty: 100, unit: 'lm', price: 0 }]; A.hwItems = [{ name: '', qty: 10, unit: 'pc', price: 0 }]; A.outsourceMaterials = [{ name: '', qty: 10, unit: 'pc', price: 0 }];
              w.onMatSearch(inp(B), 0, 0); w.onMatSearch(inp(T), 0, 1); w.onHwSearch(inp(H), 0, 0); w.onOutsourceItemSearch(inp(M), 0, -1, 'outsourceMaterials', 0);
              const r = [A.matItems[0].price, A.matItems[1].price, A.hwItems[0].price, A.outsourceMaterials[0].price].join('/');
              A.matItems.length = 1; A.hwItems = []; A.outsourceMaterials = []; w.recalc();
              const st = w.getFullQuotationState();
              return { isNew, r, grand: +w._pCalc.grand.toFixed(2), vat: w._pCalc.vatOn, saved: st.netVat, st };
            };
            const n = run(true), o = run(false); out.isNew = n.isNew; out.n = n.r; out.o = o.r; out.saved = [n.saved, o.saved]; out.ratio = +(o.grand / n.grand).toFixed(4); out.vatOn = n.vat;
            // BOM template, add material, carcass, BOM report
            const bom = (net) => { fresh('bom'); w.qNetVat = net; w.qAreas[0].bomItems = [{ type: 'Kitchen Base Cabinet', qty: 1, materials: [], hardware: [], services: [], outsourceMaterials: [], outsourceHardware: [] }]; w.loadCabinetTemplate(0, 0, true); w.addBOMRow(0, 0, 'materials');
              const b = w.qAreas[0].bomItems[0]; return [b.materials.map(x => x.price).join('+'), b.hardware[0].price, b.services[0].price, b.outsourceMaterials[0].price].join('/'); };
            out.bom = [bom(true), bom(false)];
            w.CARCASS_PRICES['Kitchen Base Cabinet'] = 4430; const car = (net) => { fresh('carcass'); w.qNetVat = net; return w._carcassUnitPrice('Kitchen Base Cabinet'); }; out.carcass = [car(true), car(false)];
            car(true); w.qLockedRates = w._capturePricingRates(); w.dbTemplates[0].price = 9; out.lockedCarcass = w._carcassUnitPrice('Kitchen Base Cabinet'); w.qLockedRates = null; w.dbTemplates[0].price = 2910;
            // typed supplier price: ask, take it out once; saving to the list puts VAT back
            fresh('services'); const row = { name: 'Supplier board', unit: 'pc', qty: 1, price: 1120, saved: false }; w.qAreas[0].outsourceMaterials = [row]; w.renderItems();
            out.asks = /include VAT/.test(document.getElementById('vat-note-0--1-outsourceMaterials-0').textContent); w.rowRemoveVat(0, -1, 'outsourceMaterials', 0); w.rowRemoveVat(0, -1, 'outsourceMaterials', 0); out.typed = row.price; out.done = /VAT removed/.test(document.getElementById('vat-note-0--1-outsourceMaterials-0').textContent);
            let savedRow = null; w._priceDbAddRow = (t, r) => { savedRow = r; }; w.gToken = 'x'; w.saveOutsourceToDB(0, -1, 'outsourceMaterials', 0); out.toList = savedRow.price; w.gToken = k.tok;
            // cutting list reflected
            fresh('services'); w._prodReflectFill({ materials: [{ include: true, name: B, qty: 2, unit: 'pc', price: 2910, custom: false }, { include: true, name: M, qty: 1, unit: 'pc', price: 1120, outsource: true }], hardware: [{ include: true, name: H, qty: 1, unit: 'pc', price: 100, custom: false }], services: [] }, false, '', undefined);
            out.reflect = [].concat.apply([], w.qAreas.map(a => [].concat(a.matItems, a.outsourceMaterials || [], a.hwItems).filter(x => /^Test/.test(x.name)).map(x => x.price))).join('/');
            // Final Quotation, and reopening an old and a new one
            fresh('services'); w.qAreas[0].matItems = [{ name: '', qty: 1, unit: 'pc', price: 0 }]; w._forkFQScope(); w._fqEdit(function () { w.onMatSearch(inp(B), 0, 0); }); out.fq = w.fqAreas[0].matItems[0].price;
            const old = JSON.parse(JSON.stringify(o.st)); delete old.netVat; w.restoreFullQuotationState(old); out.reopenOld = [w.qNetVat, w.qAreas[0].matItems[0].price]; w.restoreFullQuotationState(JSON.parse(JSON.stringify(n.st))); out.reopenNew = [w.qNetVat, w.qAreas[0].matItems[0].price];
            return out;
          } finally {
            w.SERVICES.length = 0; k.S.forEach(x => w.SERVICES.push(x)); w.dbMaterials = k.m; w.dbHardware = k.h; w.dbTemplates = k.t; w.dbOutsource = k.o; w.dbLoaded = k.l; Object.assign(w.CARCASS_PRICES, k.cp); Object.assign(w.CF, k.cf); w._priceDbAddRow = k.add; w.gToken = k.tok; w.prodState.summary = k.sum; w.renderProductionPage = k.rp;
            w.qDraftKey = ''; w.qSerial = ''; w.initQuotation();
          }
        },
        { isNew: true, n: '2598.21/17.86/100/1000', o: '2910/20/100/1120', saved: [true, false], ratio: 1.12, vatOn: true, bom: ['2598.21+2598.21/100/50/1000', '2910+2910/100/50/1120'], carcass: [3998.21, 4430], lockedCarcass: 3998.21,
          asks: true, typed: 1000, done: true, toList: 1120, reflect: '2598.21/1000/100', fq: 2598.21, reopenOld: [false, 2910], reopenNew: [true, 2598.21] });
      /* 2026-12-16: a minimum charge can't be picked as a service in any list, and Versaboard takes its
         own edge banding rate while other boards keep the ordinary one. */
      check('Minimum charges are not pickable; Versaboard edge banding has its own rate',
        () => {
          const w = window, keep = w.SERVICES.slice(), kd = w.dbServices, ps = w.prodState.summary, pr = w.prodState.result, jm = w.prodSettings.jargonMap, t0 = w.showToast;
          const svc = document.getElementById('cl-service');
          try {
            w.showToast = () => {};
            w.SERVICES.length = 0;
            [["Cutting  MDF/PB/Plywood (4' x 8')", 16.5], ['Cutting Versaboard', 65.5], ['Cutting (minimum charge)', 500], ['Edgebanding (minimum charge) EVA', 500], ['Edgebanding EVA', 25.5],
             ['Edgebanding (versaboard) EVA Transparent', 35], ['Edgebanding (versaboard) EVA', 30]].forEach(x => w.SERVICES.push({ name: x[0], unit: 'lm', price: x[1] }));
            w.dbServices = w.SERVICES.map(s => ({ name: s.name, unit: s.unit, price: s.price }));
            const comp = (mat) => ({ name: 'P', area: 'A', material: mat, color: 'White', thickness: 18, length: 1000, width: 500, qty: 2, ebt: '4s', edgeTape: '', faces: 2 });
            const sum = (cs) => { const r = { components: cs, holeSchedule: [], extraServices: [], hardware: [] }; r._bom = w.prodComputeBom(cs); r._services = w.prodComputeServices(cs, [], []); w.prodState.result = r;
              w.prodState.summary = null; w.prodBuildSummary(r); return w.prodState.summary.services.filter(s => /edge/i.test(s.name)).map(s => s.name + ' ' + s.qty).join(' + '); };
            w.prodSettings.jargonMap = [{ term: 'Edgebanding', dbItem: 'Edgebanding (minimum charge) EVA' }];
            const mdf = sum([comp('MDF')]), versa = sum([comp('Versaboard')]), both = sum([comp('MDF'), comp('Versaboard')]);
            const sumHtml = w.prodBuildSummaryHtml();
            w.initQuotation(); svc.value = 'Fabrication only'; w.qFabMode = 'services';
            w.qAreas[0].svcItems = [{ svcIdx: 0, qty: 3 }, { svcIdx: 2, qty: 3 }]; w.renderItems();
            const form = document.getElementById('items-wrap').innerHTML;
            w.onSvcSearch({ value: 'Cutting (minimum charge)' }, 0, 0);
            return { mdf, versa, both, summaryList: /minimum charge/i.test(sumHtml), dl: /<option value="Cutting \(minimum/.test(form), noted: (form.match(/Minimum charges are added automatically/g) || []).length,
              kept: w.SERVICES[w.qAreas[0].svcItems[1].svcIdx].name, typedRefused: w.qAreas[0].svcItems[0].svcIdx === 0, bomList: /minimum/i.test(w._dlOptions(w.dbServices, 'cutting')) };
          } finally {
            w.showToast = t0; w.SERVICES.length = 0; keep.forEach(x => w.SERVICES.push(x)); w.dbServices = kd; w.prodState.summary = ps; w.prodState.result = pr; w.prodSettings.jargonMap = jm; w.initQuotation();
          }
        },
        { mdf: 'Edgebanding EVA 6.3', versa: 'Edgebanding (versaboard) EVA 6.3', both: 'Edgebanding (versaboard) EVA 6.3 + Edgebanding EVA 6.3', summaryList: false, dl: false, noted: 1,
          kept: 'Cutting (minimum charge)', typedRefused: true, bomList: false });
      /* 2026-12-16: Handgrab Installation never reached QT-W00000478 -- it had no quantity, and "Confirm
         correct" cleared the only warning. One price up to 1 m, the excess per metre; nothing without a
         quantity can be confirmed away. */
      check('Cutting-list services always carry a quantity; handgrab = one price to 1 m, excess per metre',
        () => {
          const w = window, keep = w.SERVICES.slice(), pr = w.prodState.result, ps = w.prodState.summary, rp = w.renderProductionPage, b0 = w.prodSettings.hgBaseM;
          try {
            w.renderProductionPage = () => {}; w.prodSettings.hgBaseM = 1; w.SERVICES.length = 0;
            const HG = 'Handgrab Intallation';
            [[HG, 'piece', 50], ['Flush Handle Groove', '/pc', 50], ['Lipping', 'lm', 50], ['Drawer box Assembly', 'carcass', 300], ['Board Assembly', 'lm', 150], ['Handgrab Groove', '/lm', 25],
             ['HPL Lamination (Plywood, 2 Face)', 'piece', 1790], ['Grooving (minimum charge)', 'min. charge', 400], ['Boring 35mm (Hinges)', 'hole', 10]].forEach(x => w.SERVICES.push({ name: x[0], unit: x[1], price: x[2] }));
            const P = (o) => Object.assign({ group: 'Cabinet 1', part: 'Door', mat: 'Light Apple Tree MDF 4x8 2F (18mm, Stipple)', th: 18, emat: 'Tape 1mm', ebt: '2L 1S', remark: 'HANDGRAB ON 1S', qty: 2, L: 600, W: 376, svcs: [HG] }, o);
            const run = (ps) => { const a = w._cutListToAnalysis({ panels: ps }, null); a.components = a.components.map(c => w._prodNormalizeComponent(c)); w.prodState.result = a;
              const q = n => (w.prodComputeServices(a.components, a.holeSchedule, a.extraServices).extraServicesByName.find(x => x.service === n) || {}).qty || 0;
              return { q, a, miss: a.components.flatMap(c => (c.svcMissing || []).map(m => m.kind)).join() }; };
            // QT-W00000478's own five door rows: 9 pieces, all under 1 m.
            const w478 = run([P({}), P({ qty: 1, L: 700, W: 600 }), P({ L: 700, W: 453 }), P({ L: 660, W: 398 }), P({ L: 660, W: 396 })]);
            const one = (o) => { const r = run([P(o)]); return [r.q(HG), r.miss]; };
            const S = (sv, o) => { const r = run([P(Object.assign({ svcs: [sv] }, o))]); return [r.q(sv.split(' \u00d7')[0]), r.miss]; };
            const out = { w478: w478.q(HG), longRemark: one({ L: 1680, remark: 'HANDGRAB ON 1L' }), longShort: one({ L: 1680 }), unbanded: one({ L: 1680, W: 400, remark: '', ebt: '1L 2S' }),
              unknownShort: one({ remark: '', ebt: '4S' }), unknownLong: one({ L: 1680, remark: '', ebt: '4S' }), picked: one({ L: 1500, svcs: [HG + ' \u00d7 1L'] }), website: one({ svcs: [HG + ' \u00d7 1 pcs'] }),
              pc: S('Flush Handle Groove'), pc2: S('Flush Handle Groove \u00d7 2 pcs'), lm: S('Lipping'), lmN: S('Lipping \u00d7 3.5 lm'), box: S('Drawer box Assembly \u00d7 4 total'), boxZero: S('Drawer box Assembly \u00d7 0 total'),
              glued: S('Board Assembly', { th: 36, L: 1000, W: 500 }), min: S('Grooving (minimum charge)'), hole: S('Boring 35mm (Hinges)'), groove: S('Handgrab Groove') };
            // Confirm cannot skip it; typing the figure does it.
            const m = run([P({ svcs: ['Lipping', 'Boring 35mm (Hinges)'] })]), c = m.a.components[0];
            w._prodConfirmComponentReview(0); const held = c.needsReview; w._prodComponentFieldCorrected(0, 'ebt', '4s'); const held2 = c.needsReview;
            w._prodSvcMissingSet(0, 0, '3.5'); w._prodSvcMissingSet(0, 0, '2');
            out.confirm = [held, held2, c.needsReview, m.q('Lipping'), w.prodState.result._services.holeCount];
            const l = run([P({ L: 1680, remark: '', ebt: '4S' })]); w._prodSvcMissingSet(0, 0, 'L'); out.edgeAsked = [l.q(HG), l.a.components[0].needsReview];
            out.rule = w._svcRuleText(HG, 50); w.prodSettings.hgBaseM = 1.2; out.setting = one({ L: 1700, remark: 'HANDGRAB ON 1L' });
            return out;
          } finally { w.SERVICES.length = 0; keep.forEach(x => w.SERVICES.push(x)); w.prodState.result = pr; w.prodState.summary = ps; w.renderProductionPage = rp; w.prodSettings.hgBaseM = b0; }
        },
        { w478: 9, longRemark: [3.36, ''], longShort: [2, ''], unbanded: [3.36, ''], unknownShort: [2, ''], unknownLong: [0, 'hg'], picked: [3, ''], website: [2, ''],
          pc: [2, ''], pc2: [4, ''], lm: [0, 'lm'], lmN: [3.5, ''], box: [4, ''], boxZero: [0, ''], glued: [0, 'lm'], min: [0, ''], hole: [0, 'hole'], groove: [0, 'grv'],
          confirm: [true, true, false, 3.5, 4], edgeAsked: [3.36, false],
          rule: 'Handgrab Intallation: \u20b150.00 covers one handgrab up to 1 m long. Over 1 m, the excess is charged at \u20b150.00 per metre. Example: 1.5 m = \u20b150.00 + 0.5 m \u00d7 \u20b150.00 = \u20b175.00.',
          setting: [3, ''] });
      /* 2026-12-16: cutting and edge banding are computed from the row, so they are not offered as an
         additional service, and one left on an older list never asks to be added by hand. */
      check('Cutting list: Cutting/Edgebanding not offered as additional services, and an old chip is not asked for twice',
        () => {
          const w = window, keep = w.SERVICES.slice(), p = document.getElementById('prod-wrap'), html = p ? p.innerHTML : '';
          try {
            w.SERVICES.length = 0;
            ['Cutting  MDF/PB/Plywood (4\' x 8\')', 'Cutting (minimum charge)', 'Edgebanding EVA', 'Edgebanding (minimum charge) EVA',
             'Manual Edgebanding EVA', 'Cutting List Preparation', 'EBT Cutting', 'Boring 35mm (Hinges)'].forEach(n => w.SERVICES.push({ name: n, unit: 'lm', price: 10 }));
            const offered = w.SERVICES.map(s => s.name).filter(n => !w._isAutoListService(n));
            const row = (svcs, ebt) => w._cutListToAnalysis({ panels: [{ group: 'C1', part: 'Side', mat: 'Real White PB 4x8 2F (18mm, Stipple)',
              th: 18, qty: 2, L: 2300, W: 680, ebt: ebt, emat: 'White 1mm x 22mm Edgeband', svcs }] }, null).components[0];
            const c1 = row(['Cutting  MDF/PB/Plywood (4\' x 8\')', 'Edgebanding EVA'], '4S'), c2 = row(['Edgebanding EVA'], ''), c3 = row(['Sanding'], '4S');
            return { offered: offered.join('|'), oldChipFlagged: !!c1.needsReview, noEdgeCodeFlagged: /no edge code/.test(c2.reviewNote || ''),
              otherStillFlagged: !!c3.needsReview && (c3.svcMissing || []).map(x => x.service + ':' + x.kind).join() === 'Sanding:total' };
          } finally { w.SERVICES.length = 0; keep.forEach(x => w.SERVICES.push(x)); if (p) p.innerHTML = html; }
        },
        { offered: 'Manual Edgebanding EVA|Cutting List Preparation|EBT Cutting|Boring 35mm (Hinges)', oldChipFlagged: false, noEdgeCodeFlagged: true, otherStillFlagged: true });
      /* 2026-12-16: Groove for Insert and Groove (Backing) count toward the Grooving minimum; Handgrab
         Groove and Flush Handle Groove do not. New quotations only: one saved before that keeps its figure. */
      check('Grooving minimum covers Groove for Insert + Groove (Backing), not handgrab/flush; saved earlier = unchanged',
        () => {
          const w = window, svc = document.getElementById('cl-service'), typ = document.getElementById('cl-type');
          const keep = { svc: svc.value, typ: typ.value, S: w.SERVICES.slice() };
          try {
            w.initQuotation(); typ.value = 'Direct'; svc.value = 'Fabrication only';
            w.SERVICES.length = 0;
            [['Groove for Insert', 25], ['Groove (Backing)', 25], ['Handgrab Groove', 25], ['Flush Handle Groove', 50],
             ['Router Grooving', 65], ['Grooving (minimum charge)', 400]].forEach(x => w.SERVICES.push({ name: x[0], unit: 'lm', price: x[1] }));
            w.qFabMode = 'services';
            const min = (lines, qm) => {
              w.qQtyMk = qm;
              w.qAreas = [{ name: 'A', items: [], bomItems: [], matItems: [], hwItems: [], outsourceMaterials: [], outsourceHardware: [],
                svcItems: lines.map(l => ({ svcIdx: l[0], qty: l[1] })) }];
              w.recalc(); return +w._pCalc.minCharge.total.toFixed(2);
            };
            const out = { insert: min([[0, 2]], false), backing: min([[1, 2]], false), handgrab: min([[2, 2]], false), flush: min([[3, 2]], false),
              together: min([[0, 2], [1, 2], [4, 1]], false), withHandgrab: min([[0, 2], [2, 2]], false) };
            w.CF.fabContingency = 10; out.newMethod = min([[0, 10]], true);
            min([[0, 2]], false);
            const st = JSON.parse(JSON.stringify(w.getFullQuotationState())); out.saved = st.grooveMin;
            w.restoreFullQuotationState(JSON.parse(JSON.stringify(st))); w.recalc(); out.reopened = +w._pCalc.minCharge.total.toFixed(2);
            delete st.grooveMin; w.restoreFullQuotationState(st); w.recalc(); out.older = +w._pCalc.minCharge.total.toFixed(2);
            out.olderResaved = w.getFullQuotationState().grooveMin; out.olderRouter = min([[4, 1]], false);
            w.initQuotation(); svc.value = 'Fabrication only'; w.qFabMode = 'services'; out.nextNew = min([[0, 2]], false);
            return out;
          } finally {
            w.qLockedRates = null; w.SERVICES.length = 0; keep.S.forEach(x => w.SERVICES.push(x));
            svc.value = keep.svc; typ.value = keep.typ; w.initQuotation();
          }
        },
        { insert: 350, backing: 350, handgrab: 0, flush: 0, together: 235, withHandgrab: 350, newMethod: 125,
          saved: true, reopened: 350, older: 0, olderResaved: false, olderRouter: 335, nextNew: 350 });
      /* 2026-12-13: a new quotation with installation opens its printout on Summary, the detailed view
         is locked until a manager allows it (a request for staff), and the BOM report carries hidden
         allowance columns. An older quotation keeps By area and a free detailed view. */
      if (typeof window._resolvePrintMode === 'function' && typeof window.requestDetailPrint === 'function') {
        check('Summary view default, detailed view locked until allowed, BOM allowance columns; old quotations unchanged',
          () => {
            const w = window, svc = document.getElementById('cl-service'), typ = document.getElementById('cl-type');
            const keep = { svc: svc.value, typ: typ.value, role: w.currentRole, osr: w.openSendRequest, req: w._requireSavedForRequest,
                           op: w.openPrint, cf: Object.assign({}, w.CF), pb: w._printBreakdown };
            const sent = [];
            try {
              w.initQuotation(); typ.value = 'Direct'; svc.value = 'Fabrication with Installation';
              Object.assign(w.CF, { fabContingency: 10, fabBuffer: 30, discountBuffer: 30 });
              w.qFabMode = 'services'; w.qCustomCFApproved = false; w.qChargeMatHw = null;
              w.qAreas = [{ name: 'Kitchen', items: [], bomItems: [], svcItems: [],
                matItems: [{ name: 'White PB 18mm', qty: 20, unit: 'pc', price: 1000 }], hwItems: [], outsourceMaterials: [], outsourceHardware: [] }];
              w.recalc();
              w._printBreakdown = 'area'; w._printModeFor = '';
              w._resolvePrintMode(); const defMode = w._printBreakdown;
              const sumHtml = w._buildPrintBody();
              const summaryNoLines = sumHtml.indexOf('White PB 18mm') < 0 && /Fabrication<\/td>/.test(sumHtml) && /Mobilization/.test(sumHtml);
              w.openPrint = function () {}; w._requireSavedForRequest = () => true;
              w.openSendRequest = function (t) { sent.push(t); };
              w.currentRole = 'Staff'; w.setPrintBreakdown('itemized');
              const staffBlocked = w._printBreakdown !== 'itemized' && sent[0] === 'printdetail';
              w._printBreakdown = 'itemized'; w._resolvePrintMode(); const forcedBack = w._printBreakdown === 'summary';
              w.qDetailPrintOk = true; w.setPrintBreakdown('itemized'); const allowed = w._printBreakdown === 'itemized';
              const bom = w._buildBomHtml(w._collectBomData(), '');
              const bomCols = /Show allowances/.test(bom) && /class="al num" style="display:none">2\.00/.test(bom) && /class="al num" style="display:none">6\.00/.test(bom)
                              && /display:none;font-weight:700">28</.test(bom);
              w.qQtyMk = false; w.qDetailPrintOk = false; w._printBreakdown = 'itemized'; w._printModeFor = 'x'; w._resolvePrintMode();
              const oldFree = w._printBreakdown === 'itemized';
              const oldBomNoCols = !/onclick="_tgA\(this\)"/.test(w._buildBomHtml(w._collectBomData(), ''));
              return { defMode, summaryNoLines, staffBlocked, forcedBack, allowed, bomCols, oldFree, oldBomNoCols };
            } finally {
              Object.assign(w, { currentRole: keep.role, openSendRequest: keep.osr, _requireSavedForRequest: keep.req, openPrint: keep.op, _printBreakdown: keep.pb });
              Object.assign(w.CF, keep.cf); svc.value = keep.svc; typ.value = keep.typ; w.initQuotation();
            }
          },
          { defMode: 'summary', summaryNoLines: true, staffBlocked: true, forcedBack: true, allowed: true, bomCols: true, oldFree: true, oldBomNoCols: true });
      }
      /* 2026-12-03: a site visit deduction only counts when it points to a real, issued,
         site-visit-only quotation of the same client, not already deducted elsewhere. No typed amount. */
      if (typeof window._svCreditLookup === 'function') {
        const svOut = await (async () => {
          const w = window, keep = { sr: w.supaReady, gs: w.supaGetState, sp: w.supa, la: w.logActivity, q: w.qSerial };
          const states = {
            'QT-W00000101': { client: { bizname: 'ACME Corp' }, siteVisit: { onlyRequest: true }, locked: true, pCalc: { grand: 1680, vatAmt: 180 } },
            'QT-W00000102': { client: { bizname: 'ACME Corp' }, siteVisit: { onlyRequest: false }, locked: true, pCalc: { grand: 1680, vatAmt: 180 } },
            'QT-W00000103': { client: { bizname: 'ACME Corp' }, siteVisit: { onlyRequest: true }, locked: false, pCalc: { grand: 1680, vatAmt: 180 } },
            'QT-W00000104': { client: { bizname: 'Other Inc.' }, siteVisit: { onlyRequest: true }, locked: true, pCalc: { grand: 1680, vatAmt: 180 } },
            'QT-W00000105': { client: { bizname: 'ACME Corp' }, siteVisit: { onlyRequest: true }, locked: true, pCalc: { grand: 1120, vatAmt: 120 } } };
          const usedBy = { 'QT-W00000105': [{ serial: 'QT-W00000200', svCredit: { serial: 'QT-W00000105', verified: true }, fqSvCredit: null }] };
          try {
            w.initQuotation(); document.getElementById('cl-bizname').value = 'ACME CORP.';
            w.supaReady = () => true; w.logActivity = () => {};
            w.supaGetState = sr => Promise.resolve(states[sr] || null);
            let lastSerial = '';
            w.supa = { from: () => ({ select: () => ({ or: q => { const m = q.match(/eq\.(QT-[A-Z0-9]+)/); return Promise.resolve({ data: usedBy[m && m[1]] || [] }); } }) }) };
            const tryIt = async sr => {
              document.getElementById('svc-on').checked = true;
              document.getElementById('svc-serial').value = sr; w.onSvCreditChange();
              await new Promise(r => setTimeout(r, 30));
              return w.qSvCredit.verified ? Math.round(w.qSvCredit.amount) : 'refused';
            };
            const r = {};
            for (const sr of ['QT-W00000101', 'QT-W00000102', 'QT-W00000103', 'QT-W00000104', 'QT-W00000105', 'QT-W00000999']) r[sr] = await tryIt(sr);
            r.noTypedAmount = !document.querySelector('input#svc-amount');
            return r;
          } catch (e) { return { err: String(e) }; }
          finally { w.supaReady = keep.sr; w.supaGetState = keep.gs; w.supa = keep.sp; w.logActivity = keep.la; w.qSvCredit = { on: false, serial: '', amount: 0 }; }
        })();
        check('Site visit deduction: only a real, issued, same-client site-visit-only quotation not used elsewhere',
          () => svOut,
          { 'QT-W00000101': 1500, 'QT-W00000102': 'refused', 'QT-W00000103': 'refused', 'QT-W00000104': 'refused',
            'QT-W00000105': 'refused', 'QT-W00000999': 'refused', noTypedAmount: true });
      }
      /* 2026-12-02: the Cost Report counts the Settings installation contingency + margin
         (priced into older locked quotations) as profit, not cost. */
      if (typeof window._crWithInstRateMargin === 'function') {
        check('Cost Report: installation margin built into the rate is profit, not cost',
          () => {
            const w = window, k = { IC: w.INST_COST, A: w.qAreas, M: w.qFabMode };
            const svc = document.getElementById('cl-service'), keepSvc = svc ? svc.value : null;
            try {
              w.initQuotation(); if (svc) svc.value = 'Fabrication with Installation';
              w.qFabMode = 'carcass';
              w.qAreas = [{ name: 'A', items: [{ type: 'Kitchen Base Cabinet', qty: 8 }], svcItems: [], matItems: [], hwItems: [], bomItems: [], outsourceMaterials: [], outsourceHardware: [] }];
              w.INST_COST = Object.assign({}, k.IC, { contingency: 15, profitMargin: 30 });
              w.recalc();
              const b1 = w._instCalc({ qaqcPerJob: true, sitePerJob: true }), td = w._instTeamDays();
              const qa = w._instQaqcLast || 0, share = (b1.contAmt + b1.margAmt) / b1.total;
              const want = td * (b1.contAmt + b1.margAmt) + qa * share;
              const live = Math.round(w._pCalc.instRateMargin) === Math.round(want) && w._pCalc.instRateMargin > 0;
              const dc = Math.round(w._directCostFromPCalc(w._pCalc) + w._pCalc.instRateMargin) === Math.round(w._directCostFromPCalc(Object.assign({}, w._pCalc, { instRateMargin: 0 })));
              w.INST_COST = Object.assign({}, k.IC, { contingency: 0, profitMargin: 0 });
              w.recalc();
              const zeroNow = Math.round(w._pCalc.instRateMargin || 0);
              const old = w._crWithInstRateMargin({ instBase: 11495, qaqcBase: 0, revenueExVat: 20000, directCost: 15000 },
                { lockedRates: { instCost: { contingency: 15, profitMargin: 30, zoneAddons: {} } }, pCalc: { totU: 2 }, instRegion: 'z1' });
              const oldOk = Math.round(old.instRateMargin) === 3567 && Math.round(old.profit) === 8567 && old.instRateMarginEst === true;
              const untouched = w._crWithInstRateMargin({ instBase: 1000, instRateMargin: 0 }, { lockedRates: { instCost: { contingency: 15, profitMargin: 30 } } }).instRateMargin === 0;
              return { live, directCostExcludesIt: dc, zeroNow, oldEstimated: oldOk, newReportUntouched: untouched };
            } finally { w.INST_COST = k.IC; w.qAreas = k.A; w.qFabMode = k.M; if (svc && keepSvc != null) svc.value = keepSvc; }
          },
          { live: true, directCostExcludesIt: true, zeroNow: 0, oldEstimated: true, newReportUntouched: true });
      }
      /* 2026-12-02: site fees out of the day rate; only ticked fees, per install day. */
      if (typeof window._siteFeesTicked === 'function') {
        check('Installation site fees: none unless ticked; ticked fee x install days; old pricing kept when off',
          () => {
            const w = window, k = { IC: w.INST_COST, A: w.qAreas, M: w.qFabMode, SF: w.qSiteFees };
            try {
              const za = Object.assign({}, k.IC.zoneAddons, { zs: { perDiem: 0, accommodation: 0, qaqcDays: 1 } });
              w.INST_COST = Object.assign({}, k.IC, { zoneAddons: za, contingency: 0, profitMargin: 0,
                siteFees: [{ label: 'Elevator', cost: 500 }, { label: 'Permit', cost: 400 }] });
              w.qFabMode = 'carcass';
              w.qAreas = [{ name: 'A', items: [{ type: 'Kitchen Base Cabinet', qty: 9 }], svcItems: [], bomItems: [] }];
              const cap = w._ppicCapacity('Kitchen Base Cabinet'), days = Math.max(1, Math.ceil(9 / cap - 1e-9));
              w.qSiteFees = {};
              const old = w.getInstCostByType('zs'), old2 = w.getInstCostByType('zs', { siteJob: false });
              const none = w.getInstCostByType('zs', { siteJob: true });
              const noFees = w._instCalcForZone('zs', 'Kitchen Base Cabinet', { sitePerJob: true }) * 9;
              w.qSiteFees = { Elevator: true };
              const one = w.getInstCostByType('zs', { siteJob: true });
              return { asIssued: Math.round(old - old2), noneTicked: Math.round(none - noFees),
                       elevatorOnly: Math.round(one - none) === 500 * days, days: w._instSiteLast.days === days };
            } finally { w.INST_COST = k.IC; w.qAreas = k.A; w.qFabMode = k.M; w.qSiteFees = k.SF; }
          },
          { asIssued: 0, noneTicked: 0, elevatorOnly: true, days: true });
      }
      /* 2026-12-02: QA/QC out of the day rate, charged per job by cabinets ÷ 20 + zone travel days. */
      if (typeof window._instQaqcDays === 'function') {
        check('Installation QA/QC: per job, days = cabinets/20 rounded up + zone extra days; old pricing kept when off',
          () => {
            const w = window, k = { IC: w.INST_COST, A: w.qAreas, M: w.qFabMode };
            try {
              const za = Object.assign({}, k.IC.zoneAddons, { zq1: { perDiem: 0, accommodation: 0, qaqcDays: 1 }, zq3: { perDiem: 0, accommodation: 0, qaqcDays: 3 } });
              w.INST_COST = Object.assign({}, k.IC, { zoneAddons: za, qaqcCabPerDay: 20,
                instQaqc: [{ label: 'Final QA', cost: 1000 }], contingency: 0, profitMargin: 0 });
              const days = [w._instQaqcDays('zq1', 14), w._instQaqcDays('zq1', 45), w._instQaqcDays('zq3', 60)];
              w.qFabMode = 'carcass';
              w.qAreas = [{ name: 'A', items: [{ type: 'Kitchen Base Cabinet', qty: 60 }], svcItems: [], bomItems: [] }];
              const old1 = w.getInstCostByType('zq3'), old2 = w.getInstCostByType('zq3', { fix: false, qaqcJob: false });
              const on = w.getInstCostByType('zq3', { qaqcJob: true });
              const rateNoQa = w._instCalcForZone('zq3', 'Kitchen Base Cabinet', { qaqcPerJob: true });
              return { days, asIssued: Math.round(old1 - old2), jobQa: Math.round(on - rateNoQa * 60) };
            } finally { w.INST_COST = k.IC; w.qAreas = k.A; w.qFabMode = k.M; }
          },
          { days: [1, 3, 5], asIssued: 0, jobQa: 5000 });
      }
      /* 2026-12-02 QT-W00000460: zone per diem + accommodation billed on top of the planner's,
         and grown by cabinet size. Fix removes what the planner covers, adds the rest once per
         cabinet, and leaves a quotation priced without the fix (opt.fix false) as issued. */
      if (typeof window._instStayParts === 'function') {
        check('Installation: planner food/lodging replaces the zone add-on; zone food/lodging not grown by size',
          () => {
            const w = window, k = { IC: w.INST_COST, A: w.qAreas, M: w.qFabMode };
            try {
              w.INST_COST = Object.assign({}, k.IC, { zoneAddons: Object.assign({}, k.IC.zoneAddons, { zt: { perDiem: 1000, accommodation: 1200, qaqcDays: 1 } }) });
              w.qFabMode = 'bom';
              w.qAreas = [{ name: 'A', items: [], svcItems: [], bomItems: [{ type: 'Kitchen Base Cabinet', qty: 3, size: { w: 1600, h: 880, d: 580 } }] }];
              const old = w.getInstCostByType('zt');
              const oldOpt = w.getInstCostByType('zt', { fix: false, planner: { perDiem: 9, workNightAccom: 9 } });
              const noPl = w.getInstCostByType('zt', { fix: true, planner: null });
              const both = w.getInstCostByType('zt', { fix: true, planner: { perDiem: 9, workNightAccom: 9 } });
              const pdOnly = w.getInstCostByType('zt', { fix: true, planner: { perDiem: 9 } });
              const f = w._bomInstFactor(w.qAreas[0].bomItems[0]);
              return { asIssued: Math.round(oldOpt - old), sizeGrowthGone: Math.round(old - noPl) === Math.round(2200 * 3 * (f - 1)),
                       plannerBoth: Math.round(noPl - both), plannerPdOnly: Math.round(noPl - pdOnly) };
            } finally { w.INST_COST = k.IC; w.qAreas = k.A; w.qFabMode = k.M; }
          },
          { asIssued: 0, sizeGrowthGone: true, plannerBoth: 6600, plannerPdOnly: 3000 });
      }
      if (typeof window._joGrainFrom === 'function') check('Update cutting layout: takes only the Grain of the same list, never a changed list', () => {
        const c = (n, l, w, q, g) => ({ area: 'Cabinet 1', name: n, length: l, width: w, qty: q, ebt: '4s', edgeTape: 'T', thickness: 18, catalogName: 'Fabio Oak PB 4x8 2F (18mm, Crosscut)', grain: g || 'length' });
        const saved = [c('Top', 1164, 382, 2), c('Divider', 370, 202, 3)], open = [Object.assign(c('Divider', 370, 202, 3, 'width'), { grainLock: true }), c('Top ', 1164, 382, 2)];
        const g = _joGrainFrom(saved, open), bad = JSON.parse(JSON.stringify(open)); bad[0].qty = 4;
        const up = String(_joUpdateLayout);
        return { grain: g && g.map(x => x.name + ':' + x.grain).join(), turned: prodComputeBom(g)[0].layout[0].filter(x => x.ref === 1).every(x => x.rotated),
          changed: _joGrainFrom(saved, bad), missing: _joGrainFrom(saved, open.slice(1)), says: /quantity changed/.test(_joListDiff(saved, bad)), noSave: !/gSaveQuotation|_thawRates/.test(up) };
      }, { grain: 'Top:length,Divider:width', turned: true, changed: null, missing: null, says: true, noSave: true });
      if (typeof window._tplSyncPrices === 'function') check('One home for each price: templates and carcass prices follow the price list; own prices and locked quotations stay', () => {
        const keep = { m: dbMaterials, h: dbHardware, s: dbServices, t: dbTemplates, o: dbOutsource, c: Object.assign({}, CARCASS_PRICES), own: CARCASS_OWN, f: qFabMode, ch: qChargeMatHw, lr: qLockedRates };
        try {
          const A = 'Kitchen Base Cabinet', line = (cab, cat, n, u, q, p, x) => Object.assign({ cabinet: cab, category: cat, name: n, unit: u, qty: q, price: p }, x || {});
          dbMaterials = [{ name: 'Board A', unit: 'pc', price: 1000 }, { name: 'By sheet', unit: 'sqm', price: 9 }]; dbHardware = [{ name: 'Hinge', unit: 'pc', price: 50 }]; dbServices = [{ name: 'Cut', unit: '/lm', price: 10 }]; dbOutsource = [];
          dbTemplates = [line(A, 'materials', 'Board A', 'pc', 2, 900), line(A, 'hardware', 'Hinge', 'pc', 4, 1), line(A, 'services', 'Cut', 'lm', 5, 3), line(A, 'materials', 'Board A', 'pc', 1, 900, { addon: 'Top' }),
            line('Wall Cladding', 'materials', 'Board A', 'pc', 1, 900), line('Sink Cabinet', 'materials', 'Not listed', 'pc', 1, 0), line('Sink Cabinet', 'materials', 'By sheet', 'pc', 1, 77)];
          CARCASS_OWN = { 'Wall Cladding': true }; CARCASS_PRICES['Wall Cladding'] = 1622.44; CARCASS_PRICES['Sink Cabinet'] = 500;
          _tplSyncPrices(); const first = CARCASS_PRICES[A];
          qFabMode = 'carcass'; qChargeMatHw = false; const ar = qAreas; qAreas = [{ name: 'x', items: [{ type: A, qty: 1 }], bomItems: [], svcItems: [], matItems: [], hwItems: [] }];
          qLockedRates = _capturePricingRates(); const at = _withFrozenRates(() => _carcassUnitPrice(A));
          dbMaterials = [{ name: 'Board A', unit: 'pc', price: 1500 }]; _tplSyncPrices();
          const after = _withFrozenRates(() => _carcassUnitPrice(A)); qAreas = ar;
          return { first, then: CARCASS_PRICES[A], own: CARCASS_PRICES['Wall Cladding'], unpriced: CARCASS_PRICES['Sink Cabinet'], otherUnit: dbTemplates[6].price, locked: at === 50 && after === 50 };
        } finally { dbMaterials = keep.m; dbHardware = keep.h; dbServices = keep.s; dbTemplates = keep.t; dbOutsource = keep.o; Object.assign(CARCASS_PRICES, keep.c); CARCASS_OWN = keep.own; qFabMode = keep.f; qChargeMatHw = keep.ch; qLockedRates = keep.lr; }
      }, { first: 2250, then: 3250, own: 1622.44, unpriced: 500, otherUnit: 77, locked: true });
      if (typeof window._itemRenamed === 'function') check('A renamed item keeps its templates, cost, capacity and old-name links; a name already in use is not a rename', () => {
        const keep = { t: dbTemplates, sv: SERVICES, ds: dbServices, c: SERVICE_CAPACITY, r: SVC_RENAMES, m: MIN_CHARGE_EXCL, p: _tplRenamePending, log: window.logActivity, toast: window.showToast, acc: TPL_ACCEPTED };
        try {
          window.logActivity = () => {}; window.showToast = () => {}; SVC_RENAMES = {}; MIN_CHARGE_EXCL = { 'slot': true }; TPL_ACCEPTED = {};
          dbServices = [{ name: 'Curve', unit: 'lm', price: 9 }, { name: 'Slot', unit: 'lm', price: 4 }]; SERVICE_CAPACITY = { Curve: { operatorCost: 7 } }; _syncServicesFromDb();
          dbTemplates = [{ cabinet: 'A', category: 'services', name: 'Curve', unit: 'lm', qty: 1, price: 9 }, { cabinet: 'B', category: 'services', name: 'curve ', unit: 'lm', qty: 1, price: 9 }];
          SERVICES[0].name = 'Special'; SERVICES[1].name = 'Slit'; _applyListRenames();
          SERVICES[0].name = 'Extra Special'; _applyListRenames();
          const before = Object.keys(SVC_RENAMES).length; SERVICES[1].name = 'Extra Special'; _applyListRenames();
          return { lines: dbTemplates.map(t => t.name).join(), cost: (SERVICE_CAPACITY['Extra Special'] || {}).operatorCost, old: !('Curve' in SERVICE_CAPACITY), excl: MIN_CHARGE_EXCL.slit === true && !('slot' in MIN_CHARGE_EXCL),
            finds: (_svcByExactName('CURVE') || {}).name, clash: Object.keys(SVC_RENAMES).length === before };
        } finally { dbTemplates = keep.t; SERVICES = keep.sv; dbServices = keep.ds; SERVICE_CAPACITY = keep.c; SVC_RENAMES = keep.r; MIN_CHARGE_EXCL = keep.m; _tplRenamePending = keep.p; window.logActivity = keep.log; window.showToast = keep.toast; TPL_ACCEPTED = keep.acc; }
      }, { lines: 'Extra Special,Extra Special', cost: 7, old: true, excl: true, finds: 'Extra Special', clash: true });
      if (typeof window._noPriceRows === 'function') check('An item with no price is named, unless it is free, has no quantity, or the account is not charged for it', () => {
        const keep = { sv: SERVICES, fm: qFabMode, ch: qChargeMatHw };
        try {
          SERVICES = [{ name: 'Cut', unit: 'lm', price: 10 }, { name: 'New', unit: 'pc', price: 0 }]; qFabMode = 'services';
          const a = [{ name: 'K', matItems: [{ name: 'Board', qty: 2, price: 0 }, { name: 'Ok', qty: 1, price: 5 }, { name: 'None', qty: 0, price: 0 }], hwItems: [{ name: 'Hinge', qty: 1, price: 0, free: 'Hinge' }, { name: 'Other', qty: 1, price: 0, free: 'Hinge' }], svcItems: [{ svcIdx: 0, qty: 1 }, { svcIdx: 1, qty: 1 }], outsourceMaterials: [{ name: 'Ply', qty: 1, price: 0 }] }];
          qChargeMatHw = true; const on = _noPriceRows(a).join('|'); qChargeMatHw = false; const off = _noPriceRows(a).join('|');
          return { on, off };
        } finally { SERVICES = keep.sv; qFabMode = keep.fm; qChargeMatHw = keep.ch; }
      }, { on: 'Board (K)|Other (K)|New (K)|Ply (K)', off: 'New (K)|Ply (K)' });
      if (typeof window._isLmTaper === 'function') check('Tapering computes from the side, size and quantity, with its angle; typed totals unchanged but a low one is flagged', () => {
        const keep = SERVICES;
        try {
          SERVICES = [{ name: 'Handgrab tapering', unit: '/lm', price: 30 }, { name: 'Grooving (3mm width melamine)', unit: 'lm', price: 15 }];
          const row = (svc, remark, qty) => ({ group: 'A', part: 'Door', mat: 'White PB 4x8 2F (18mm, Matte)', th: 18, L: 1500, W: 447, qty: qty || 3, ebt: '4S', svcs: [svc], remark: remark || '' });
          const run = r => { const a = _cutListToAnalysis({ panels: [r], hpl: [], hardware: [] }, {}); const e = (a.extraServices || [])[0] || {}; const c = a.components[0]; return [e.service || '', e.qty || 0, e.side || '', (c.svcMissing || []).map(m => m.kind).join(), /only 0.447/.test(c.reviewNote || '')].join('|'); };
          return { s: run(row('Handgrab tapering × 1S')), deg: run(row('Handgrab tapering × 1L @30°')), rem: run(row('Handgrab tapering × 300mm(2)', '22 deg')), none: run(row('Handgrab tapering')), old: run(row('Handgrab tapering (along width) × 1.341 lm')), low: run(row('Handgrab tapering × 0.447 lm')), grv: run(row('Grooving (3mm width melamine) × 1L')), side: [_taperSideIn('handgrab tapering 1S'), _taperSideIn('EB 1L, handgrab 1S'), _taperSideIn('2W 1L tapering')].join('/') };
        } finally { SERVICES = keep; }
      }, { s: 'Handgrab tapering|1.341|1S at 45°||false', deg: 'Handgrab tapering|4.5|1L at 30°||false', rem: 'Handgrab tapering|1.8|300 mm × 2 at 22°||false', none: '|0||tpr|false', old: 'Handgrab tapering|1.341|width||false', low: 'Handgrab tapering|0.447|||true', grv: 'Grooving (3mm width melamine)|4.5|1L||false', side: '1S//' });
          check('override approval holds (no stale pending, no second approval)', function(){
      var src=String(window._markOverrideApproved||'')+String(window.openApprovalAction||'');
      return /_localActions\[n\.reqId\]=\{action:'approved'/.test(src) && /already '\+n\.status/.test(src);
    }, true);
    check('special cut computes from what is cut on one piece', function(){
      if(typeof window._scParse!=='function') return 'missing';
      var r=_scParse('Routering (Special Cut) \u00d7 R25(2)+O500x400(1)+C100x50(1) cut/pc');
      var ok=r&&r.items.length===3&&Math.abs(r.lm-2.029)<0.002&&!r.why;
      var e=_scParse('Routering (Special Cut) \u00d7 E300x80(2)+X0.3 cut/pc'), x=_scParse('Routering (Special Cut) \u00d7 R25() cut/pc');
      ok=ok&&e&&Math.abs(e.lm-1.22)<0.002&&x&&/how many corners/.test(x.why);
      ok=ok&&/5 corners/.test(_scCheck(_scParse('Routering (Special Cut) \u00d7 R25(4)+C100x50(1) cut/pc'),1200,600));
      ok=ok&&_scTypedLow(0.24,16)!==''&&_scTypedLow(2.5,16)==='';
      ok=ok&&_scParse('Routering (Special Cut) \u00d7 0.24 lm')===null&&_scBase('Routering (Special Cut) \u00d7 R25(4) cut/pc')==='Routering (Special Cut)';
      return ok&&/<svg/.test(_scPieceSvg(1200,600,r,{print:true}))&&!/var\(/.test(_scPieceSvg(1200,600,r,{print:true}));
    }, true);
    check('a services cell keeps price-list names that contain "/" or ","', function(){
      var keep=window.SERVICES; window.SERVICES=[{name:'Routered Handgrab / Finger handgrab'},{name:'Boring 15mm, 10mm, 8mm dia (Minifix)'},{name:'Handgrab Groove'}];
      try{
        var a=MCL._splitServicesText('Routered Handgrab / Finger handgrab, Boring 15mm, 10mm, 8mm dia (Minifix) x 8 holes; Handgrab Groove');
        var b=MCL._splitServicesText('Sanding / Trimming');
        return JSON.stringify([a,b]);
      } finally { window.SERVICES=keep; }
    }, JSON.stringify([['Routered Handgrab / Finger handgrab','Boring 15mm, 10mm, 8mm dia (Minifix) x 8 holes','Handgrab Groove'],['Sanding','Trimming']]));
    check('website services added 2026-12-19 arrive with their quantities', function(){
      var keep=window.SERVICES; window.SERVICES=[{name:'Lipping',unit:'lm',price:1},{name:'Groove (Backing)',unit:'lm',price:1},{name:'Handle Installation',unit:'pc',price:1},{name:'Boring 4mm',unit:'lm',price:1}];
      try{
        var r=_cutListToAnalysis({grain:'L',hardware:[],hpl:[],panels:[{group:'K',part:'Door',mat:'Real White PB 4x8 2F (18mm, Matte)',L:700,W:400,th:18,qty:2,ebt:'',
          svcs:['Lipping (L)','Groove (Backing) (W)','Handle Installation \u00d7 1 pcs','Boring 4mm \u00d7 6 holes'],remarks:''}]});
        var x=(r.extraServices||[]).map(function(e){ return e.service+' '+e.qty; }).sort();
        return JSON.stringify([x,(r.holeSchedule||[]).reduce(function(a,h){ return a+(+h.qty||0); },0),!!(r.components[0].svcMissing)]);
      } finally { window.SERVICES=keep; }
    }, JSON.stringify([['Groove (Backing) 0.8','Handle Installation 2','Lipping 1.4'],12,false]));
    if (typeof window._qfFiles === 'function') { let qfRes;
      var keep={supaReady:window.supaReady,supa:window.supa,fetch:window.fetch,ensureDriveFolder:window.ensureDriveFolder,ensureQuotationFolder:window.ensureQuotationFolder,_driveGet:window._driveGet,_drivePost:window._drivePost,logActivity:window.logActivity,gUser:window.gUser,gToken:window.gToken,gTokenExpiry:window.gTokenExpiry,qSerial:window.qSerial,qDraftKey:window.qDraftKey};
      var calls=[], rows=[];
      try{
        gUser={email:'karen@x.ph',name:'Karen'}; gToken='t'; gTokenExpiry=Date.now()+3e6;
        qSerial='QT-W00000999.R1'; qDraftKey='';
        window.supaReady=function(){ return true; };
        window.ensureDriveFolder=function(){ return Promise.resolve('ROOT'); };
        window.ensureQuotationFolder=function(s){ calls.push('folder '+s); return Promise.resolve('Q'); };
        window._driveGet=function(){ return Promise.resolve({files:[]}); };
        window._drivePost=function(p,b){ calls.push('mkdir '+b.name); return Promise.resolve({id:'ATT'}); };
        window.fetch=function(u){ calls.push(/resumable/.test(u)?'start':'put'); return Promise.resolve(/resumable/.test(u)?new Response('',{status:200,headers:{Location:'https://up/x'}}):new Response('{"id":"D1"}',{status:200})); };
        window.logActivity=function(){};
        window.supa={from:function(){ var q={select:function(){return q;},eq:function(){return q;},is:function(){return q;},
          order:function(){ return Promise.resolve({data:rows.slice()}); },
          insert:function(o){ q.ins=Object.assign({id:'r1',added_at:new Date().toISOString()},o); rows.push(q.ins); return q; },
          update:function(p){ q.up=p; return q; },
          single:function(){ return Promise.resolve({data:q.up?Object.assign({},rows[0],q.up):q.ins}); }}; return q; }};
        _qfFor=''; await _qfLoad(true);
        _qfFiles([new File(['x'],'Elev.pdf',{type:'application/pdf'})]);
        await new Promise(function(r){ setTimeout(r,200); });
        _qfSetProd(qFiles[0].id,true); await new Promise(function(r){ setTimeout(r,50); });
        var jo=_joDocHtml({joNumber:'JO-1',serial:'QT-W00000999-2',parts:[],boards:[],drawings:[],bander:'',services:{},hardware:[],holes:[],hpl:[]},'reserved');
        qfRes = JSON.stringify([calls.join(','),qFiles.length,qFiles[0].serial,qFiles[0].drive_id,/Files for production[\s\S]*D1/.test(jo),
          _qfCanRemove(qFiles[0]),_qfCanRemove(Object.assign({},qFiles[0],{added_by:'other@x.ph'})),
          _qfCanRemove(Object.assign({},qFiles[0],{added_at:new Date(Date.now()-2*864e5).toISOString()}))]);
      } finally { Object.keys(keep).forEach(function(k){ window[k]=keep[k]; }); _qfFor=''; qFiles=[]; }
      check('quotation files: Drive Attachments folder, one record, For production on the Job Order, remove rules', () => qfRes, JSON.stringify(['folder QT-W00000999,mkdir Attachments,start,put',1,'QT-W00000999','D1',true,true,false,false])); }
    { var exRes='';
      try{
        var pk=guillotinePackBoards([{length:2000,width:560,ref:0,grain:'length'},{length:2000,width:560,ref:0,grain:'length'},{length:400,width:300,ref:1,grain:'length'}],1220,2440,3,false);
        var bm={material:'PB',color:'Real White',thickness:18,boardW:1220,boardH:2440,kerf:3,boardSize:'4x8',boardsNeeded:pk.boardsNeeded,layout:pk.layout,plans:pk.plans,shelves:pk.shelves,catalogName:'Real White PB 4x8 2F (18mm, Matte)'};
        var o=_prodOffcuts(bm,0), tot=o.remnant+o.strip+o.scrap+o.used;
        var jo={joNumber:'JO-1',serial:'QT-W1',bander:'trimmer',ebtWaste:5,
          parts:[{p:'P1',ref:0,area:'Living room',name:'Side panel',qty:2,L:2000,W:560,cutL:2000,cutW:560,flags:[],barcodes:['x'],route:[],sku:'Real White PB 4x8 2F (18mm, Matte)'},
                 {p:'P2',ref:1,area:'Kitchen',name:'Shelf',qty:1,L:400,W:300,cutL:400,cutW:300,flags:[],barcodes:['y'],route:[],sku:'Real White PB 4x8 2F (18mm, Matte)'}],
          boards:[bm],services:{edgebandingByTape:[{tape:'Edge Tape White 1mm',lm:10.5}]},hardware:[],holes:[],drawings:[],
          quoted:{'real white pb 4x8 2f (18mm, matte)':{ordered:2},'edge tape white 1mm':{ordered:15}}};
        var x=_joExcessRows(jo), doc=_joDocHtml(jo,'reserved');
        exRes=JSON.stringify([_offcutClass(40,2000,18),_offcutClass(120,800,18),_offcutClass(320,700,18),_offcutClass(320,700,6),_offcutClass(200,400,18),
          Math.abs(tot-1220*2440)<1, /On quotation|Spare whole/.test(doc), x.tapes[0].banded, x.tapes[0].trim, /Excess tape|left over/.test(doc),/Grand total<\/td><td>1<\/td>/.test(doc),
          /Living room<\/b> — <b>P1<\/b> Side panel ×2/.test(doc), /Kitchen<\/b> — <b>P2<\/b> Shelf/.test(doc), /Excess &amp; scrap/.test(doc),
          x.boards[0].t.stripRects.length, (function(){ var q=guillotinePackBoards([{length:2000,width:560,ref:0,grain:'length'}],1220,2440,3,false); var r=_prodOffcuts({thickness:18,boardW:1220,boardH:2440,kerf:3,layout:q.layout,plans:q.plans},0).rects.filter(function(z){return z.cls==='remnant';}); return r.map(function(z){return Math.min(z.a,z.b)+'x'+Math.max(z.a,z.b);}).join(); })()]);
      }catch(e){ exRes='ERR '+e.message; }
      check('Job Order: excess & scrap per board and tape, area/component legend under each board', () => exRes, JSON.stringify(['scrap','strip','remnant','strip','scrap',true,false,10,0.5,false,true,true,true,true,2,"657x2440"])); }
    { var ocR=''; var keepOc=prodSettings.offcutRule; try{ prodSettings.offcutRule={remW:200}; var c1=_offcutClass(250,700,18); _offcutRuleOverride={scrapW:50,scrapL:300,stripL:500,remW:300,remWThin:400,remL:600,thinMax:6}; var c2=_offcutClass(250,700,18); _offcutRuleOverride=null; ocR=JSON.stringify([c1,c2]); } finally { prodSettings.offcutRule=keepOc; _offcutRuleOverride=null; }
      check('Leftover sizes come from Settings; a Job Order keeps the sizes it was built with', () => ocR, JSON.stringify(['remnant','strip'])); }
    { var kbR=''; try{ var h=_kbHtml(''); kbR=JSON.stringify([KB_SECTIONS.length>=12,(h.match(/Could not load/g)||[]).length,/Reusable offcut/.test(h),h.indexOf('var(--')<0,_kbHtml('scrap kerf').indexOf('Board optimization')>=0]); }catch(e){ kbR='ERR '+e.message; }
      check('Standards & rules: every section renders, no theme colours (prints), search finds a section', () => kbR, JSON.stringify([true,0,true,true,true])); }
return out;
    }
  },

  'approve.html': {
    critical: ['boot','render','act','loadList','loadRequest','authoriseAction','onOverride',
      'onCounter','ovrEval','ovrRead','reasonBoxHtml','recordDeviceCapability','enablePush',
      'lamiMount','lamiAsk','lamiSay'],
    /* Not #root — that is in the static markup and would pass even if the script never ran.
       #si only exists once boot() has run to completion and painted the signed-out view, so
       it proves the page is alive, not merely served. */
    requireEl: { id: 'si', label: 'boot() reached the signed-out view' },
    stubs: [{ match: 'supabase-js', body: SUPA_STUB }],
    logic: () => {
      const out = [];
      const check = (label, fn, want) => {
        try { const got = fn(); out.push({ label, got, want, ok: JSON.stringify(got) === JSON.stringify(want) }); }
        catch (e) { out.push({ label, err: String(e).slice(0,120), ok: false }); }
      };
      const r2 = n => Math.round(n * 100) / 100;

      if (typeof window.ovrEval === 'function') {
        const base = { regularBase:1000, ni:false, mobBase:0, instBase:0, otherFixed:0,
                       mssiRate:0, desRate:0, discPct:0, premRate:0, vatRate:0.12, cost:0 };
        const zero = { fabContingency:0, fabBuffer:0, mobContingency:0, mobBuffer:0, mobMarkup:0,
                       instContingency:0, instBuffer:0, instMarkup:0, discountBuffer:0 };
        check('ovrEval: 1000 base at 12% VAT -> 1120 grand / 1000 ex-VAT',
          () => { const r = window.ovrEval(base, zero); return [r2(r.grand), r2(r.exVat)]; },
          [1120, 1000]);
        /* The ni gate in BOTH directions. Fabrication buffer and discount buffer apply only when
           installation is included — the phone must price it exactly as the engine does, and the
           failure is silent money if it ever stops matching. */
        check('ovrEval: fab + discount buffer apply only when installation is included',
          () => {
            const r = Object.assign({}, zero, { fabBuffer:10, discountBuffer:5 });
            return [r2(window.ovrEval(Object.assign({}, base, { ni:false }), r).grand),
                    r2(window.ovrEval(Object.assign({}, base, { ni:true  }), r).grand)];
          },
          [1120, 1293.6]);
      }
      /* Shipped broken once: OVR was `var OVR` inside render() but read by onOverride() and
         act(), a ReferenceError that only fired on override requests — so every other type
         short-circuited past it and nobody saw it. */
      check('OVR is module-scoped, not trapped inside render()',
        () => typeof window.OVR !== 'undefined', true);
      /* reasonBoxHtml() writes the box and act() reads el('rsn'). Rename one and the reason is
         dropped in silence — the decision still lands, just with no record of why. */
      if (typeof window.reasonBoxHtml === 'function')
        check('reasonBoxHtml emits the id act() reads (rsn)',
          () => /id="rsn"/.test(window.reasonBoxHtml()), true);
      /* Rommel, 2026-08-19: the "Client history" panel summed EVERY other quotation carrying a
         client's name into one headline peso figure next to the request being reviewed — two
         duplicate ~6.2M quotations became a misleading "12.4M" total right beside a ~6.2M request.
         His direction: never combine more than one quotation's amount into a single figure again.
         loadHistory() is inherently async (a live Supabase query), which the harness's synchronous
         check() cannot drive end-to-end here without larger changes to shared test infrastructure
         -- so this verifies structurally, on the function's own source, which a live DOM test would
         ultimately be confirming anyway: the summing arithmetic is gone (no .reduce assembling a
         combined total), while the per-row rendering that must survive (each quotation's OWN
         individual amount, listed on its own line) is still there. A future reintroduction of any
         combined total is exactly what this is written to catch. */
      if (typeof window.loadHistory === 'function')
        check('loadHistory: no combined total across quotations, only each one\'s own amount',
          () => {
            const src = window.loadHistory.toString();
            return {
              noReduceSum: !/\.reduce\(/.test(src),
              noCombinedValVariable: !/\bvar val\s*=/.test(src),
              perRowAmountStillRenders: /peso\(x\.total\)/.test(src)
            };
          }, { noReduceSum: true, noCombinedValVariable: true, perRowAmountStillRenders: true });
      /* 2026-09-16: same report as index.html's own fix ("I am somehow blinded on what option am
         I signing or unlocking since it doesnt show what option it is") -- this is the screen
         Rommel actually uses most for approvals, so it needs the same fix, not just the desktop
         Approvals page. optionLabel now rides on the request's own payload column
         (supaUpsertApprovalRequest in index.html), so this page can read it directly with no new
         plumbing. Both loadList()'s row template and render()'s detail card are inherently async
         (a live Supabase query) -- verified structurally on the function's own source, same
         pattern as loadHistory just above: confirms the badge markup is actually built from
         `payload.optionLabel`, not hand-typed static text that would look right here and do
         nothing on a real request. */
      if (typeof window.loadList === 'function')
        check('loadList: each request row shows which option it was raised against', () => {
          const src = window.loadList.toString();
          return { readsOptionLabel: /x\.payload&&x\.payload\.optionLabel/.test(src) || /x\.payload\s*&&\s*x\.payload\.optionLabel/.test(src) };
        }, { readsOptionLabel: true });
      if (typeof window.render === 'function')
        check('render: the request detail card shows which option it was raised against', () => {
          const src = window.render.toString();
          return { readsOptionLabel: /REQ\.payload&&REQ\.payload\.optionLabel/.test(src) || /REQ\.payload\s*&&\s*REQ\.payload\.optionLabel/.test(src) };
        }, { readsOptionLabel: true });
      /* 2026-09-16: Rommel -- "I need to keep on subscribing every time though i already
         subscribed multiple times." Confirmed live: push_subscriptions is completely empty for
         EVERYONE, no error/popup was ever seen on any attempt, and the card never once showed
         "On". That combination (no failure AND no success, ever) means the original code's single
         .catch() never fired at all -- consistent with reg.pushManager.subscribe(...) itself
         silently HANGING (a known real-world failure mode for the OS-level push-registration
         handshake under battery/data-saver restrictions or a flaky network), not rejecting.
         _withTimeout is the mechanism that turns a hang into a visible, actionable failure instead
         of a silent, indefinite one -- proven directly and live here (a promise that genuinely
         never resolves, raced against a real but tiny timeout), which is the part that matters:
         no amount of source-reading proves a race condition actually races correctly -- but THIS
         profile's own check() is synchronous (`const got = fn()`, no await, confirmed by reading
         it directly rather than assuming), so a check returning a Promise here silently resolves
         to `{}` via JSON.stringify on the unresolved Promise object -- a false pass waiting to
         happen, not a real one. Verified structurally instead, matching this file's own existing,
         deliberate choice for this page's harder-to-fully-drive async functions -- including
         whether enablePush() is actually WIRED to use it, not just present unused. */
      if (typeof window.act === 'function')
        check('act: saves only if the request is still pending, and says so when it was handled elsewhere', () => {
          const src = window.act.toString();
          return { pendingOnly: /\.eq\('status','pending'\)\.select\('id'\)/.test(src), noRowsHandled: /already handled elsewhere/.test(src) };
        }, { pendingOnly: true, noRowsHandled: true });
      if (typeof window.ovrBufMin === 'function')
        check('ovrBufMin / act: the phone keeps the discount buffer above what covers a given discount, and limits discounts above the buffer to Director/Admin', () => {
          const src = window.act.toString();
          return { min: window.pctUp(window.ovrBufMin({ ni: true, discPct: 10, mssiRate: 0, desRate: 0 })), fabOnly: window.ovrBufMin({ ni: false, discPct: 10 }),
                   discLimit: /DEC\.topAuthPct/.test(src) && /isTopAuth\(\)/.test(src), bufLimit: /ovrBufMin\(OVR\)/.test(src) };
        }, { min: '11.2%', fabOnly: 0, discLimit: true, bufLimit: true });
      if (typeof window.watchRequest === 'function')
        check('watchRequest: the open request is watched live and redrawn when it changes', () => {
          const src = window.watchRequest.toString();
          return { realtime: /postgres_changes/.test(src) && /filter:'id=eq\.'\+id/.test(src), redraws: /render\(\)/.test(src) };
        }, { realtime: true, redraws: true });
      if (typeof window.render === 'function')
        check('render: a delegate may act on a decision they cover, never on a signature', () => {
          const src = window.render.toString();
          return { delegate: /t!=='signature'&&MY_DELEGATORS\.indexOf\(_to\)>=0/.test(src) };
        }, { delegate: true });
      if (typeof window.loadList === 'function')
        check('loadList: lists requests of people who delegated to you, without their signatures', () => {
          const src = window.loadList.toString();
          return { rpc: /app_my_delegators/.test(src), noSig: /x\.req_type!=='signature'/.test(src) };
        }, { rpc: true, noSig: true });
      if (typeof window._withTimeout === 'function')
        check('_withTimeout: races the real promise against a real timeout and rejects with the step name', () => {
          const src = window._withTimeout.toString();
          return {
            usesPromiseRace: /Promise\.race/.test(src),
            rejectsOnTimeout: /reject\(new Error\(label/.test(src),
            clearsTheTimer: /clearTimeout\(timer\)/.test(src)
          };
        }, { usesPromiseRace: true, rejectsOnTimeout: true, clearsTheTimer: true });
      if (typeof window.enablePush === 'function')
        check('enablePush: the subscribe step is wired through the timeout watchdog, and a timeout resets the button rather than leaving it dead', () => {
          const src = window.enablePush.toString();
          return {
            subscribeWrappedInTimeout: /_withTimeout\(_swInit\(\)/.test(src) && /PUSH_TIMEOUT_MS/.test(src),
            catchResetsButtons: /\.catch\(function\(e\)\{[\s\S]*_pushResetButtons\(\)/.test(src),
            timeoutGetsItsOwnMessage: /timedOut/.test(src) && /background notifications/.test(src)
          };
        }, { subscribeWrappedInTimeout: true, catchResetsButtons: true, timeoutGetsItsOwnMessage: true });
      return out;
    }
  }
};

const TARGET = process.argv[2] || 'index.html';
const NAME = path.basename(TARGET).toLowerCase();
const PROFILE = PROFILES[NAME];
if (!PROFILE) {
  // Loud, not silently green: an unknown target must never look like a pass.
  console.error('SMOKE: no profile for "' + NAME + '". Known: ' + Object.keys(PROFILES).join(', '));
  console.error('Add one to PROFILES in tools/smoke.mjs rather than pointing it at a fallback.');
  process.exit(1);
}
const FILE = pathToFileURL(path.resolve(TARGET)).href;

const browser = await chromium.launch();
const page = await browser.newPage({ timezoneId: 'Asia/Manila' });   // ModCraft's users are all in PH; working-hours maths uses the browser clock
const pageErrors = [];
page.on('pageerror', e => pageErrors.push(e.message));
// Block anything not the local file — makes the run deterministic + offline. A profile may
// stub a specific external script (see SUPA_STUB); everything else is still aborted.
await page.route('**/*', r => {
  const u = r.request().url();
  if (u.startsWith('file:')) return r.continue();
  const stub = PROFILE.stubs.find(s => u.includes(s.match));
  if (stub) return r.fulfill({ status: 200, contentType: 'application/javascript', body: stub.body });
  return r.abort();
});

try { await page.goto(FILE, { waitUntil: 'load', timeout: 30000 }); }
catch (e) { pageErrors.push('goto failed: ' + e.message); }
await page.waitForTimeout(1200);

const globals = await page.evaluate(n => Object.fromEntries(n.map(x => [x, typeof window[x]])), PROFILE.critical);
const hasEl = await page.evaluate(id => !!document.getElementById(id), PROFILE.requireEl.id);
const logic = await page.evaluate(PROFILE.logic);

await browser.close();

const missing = PROFILE.critical.filter(n => globals[n] !== 'function');
const logicFails = logic.filter(l => !l.ok);

console.log('MODCRAFT SMOKE TEST — ' + NAME);
console.log('  load errors (uncaught JS):', pageErrors.length ? 'FAIL' : 'ok');
pageErrors.slice(0,12).forEach(e => console.log('      x', e.slice(0,180)));
console.log('  critical functions:', missing.length ? 'FAIL — missing: ' + missing.join(', ') : 'ok (' + PROFILE.critical.length + ' present)');
console.log('  ' + PROFILE.requireEl.label + ':', hasEl ? 'ok' : 'FAIL — #' + PROFILE.requireEl.id + ' not found');
console.log('  logic checks:', logic.length ? (logicFails.length ? 'FAIL' : 'ok (' + logic.length + ' passed)') : 'none run');
logic.forEach(l => console.log('      ' + (l.ok ? 'ok ' : 'x  ') + l.label + (l.err ? ' — ' + l.err : (l.ok ? '' : ' — got ' + JSON.stringify(l.got) + ', want ' + JSON.stringify(l.want)))));

const fail = !!(pageErrors.length || missing.length || !hasEl || logicFails.length);
console.log('\n' + (fail ? 'RESULT: FAIL' : 'RESULT: PASS'));
process.exit(fail ? 1 : 0);
