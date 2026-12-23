// Price agreed, cutting list to follow: training scenario 32 plus hand-checked figures. Network blocked, Sheets emulated.
// node tools/sim_trn32.mjs
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path';
const require = createRequire(import.meta.url); const { chromium } = require('playwright');
const FILE = pathToFileURL(path.resolve('index.html')).href;
const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errs = [], realWrites = [], logs = []; let bad = 0;
const chk = (l, ok, got) => { if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + l + (ok ? '' : ' — got ' + JSON.stringify(got))); };
page.on('pageerror', e => errs.push(e.message + ' @ ' + String(e.stack || '').split('\n').slice(1, 4).join(' | ')));
page.on('console', m => { if (/ALERT|error/i.test(m.text()) && !/ERR_FAILED|net::/.test(m.text())) logs.push(m.text().slice(0, 200)); });
await page.route('**/*', async route => {
  const u = route.request().url(), meth = route.request().method();
  if (u.startsWith('file:')) return route.continue();
  if (u.includes('supabase.co')) { if (meth !== 'GET') realWrites.push(meth + ' ' + u.split('?')[0]); return route.abort(); }
  if (u.includes('sheets.googleapis.com')) {
    if (meth !== 'GET' && !/TRN/.test(decodeURIComponent(u))) realWrites.push(meth + ' ' + decodeURIComponent(u).split('?')[0]);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(u.includes('batchGet') ? { valueRanges: [] } : (meth === 'GET' ? { values: [] } : { updates: { updatedRange: 'TRN Quotations!A2' } })) });
  }
  if (u.includes('googleapis.com')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"files":[]}' });
  return route.abort();
});
await page.addInitScript(() => { localStorage.setItem('mc_training', '1'); window.alert = m => console.log('ALERT ' + m); });
await page.goto(FILE, { waitUntil: 'load', timeout: 30000 }); await page.waitForTimeout(1200);
const W = ms => page.waitForTimeout(ms);
const steps = () => page.evaluate(() => { const c = document.getElementById('trn-card'); return c ? [...c.querySelectorAll('.trn-step')].map(x => (x.classList.contains('ok') ? '✓' : '·')).join('') : 'no card'; });
const ok = async () => { await page.evaluate(() => { const o = document.getElementById('ov-confirm'); if (o && o.classList.contains('show')) _confirmOk(); }); };
const setup = role => page.evaluate(role => {
  window.gToken = 'tok'; window.gTokenExpiry = Date.now() + 36e5; window.gUser = { email: 'trainee@worldclasslaminate.com.ph', name: 'Trainee' };
  window.currentRole = role; window.currentUserCompany = 'World Class Laminate, Inc.'; window.currentUserAcc = { Quotations: 1, Approvals: 1, Projects: 1, Settings: 1, 'Designers Support': 1 };
  window.sheetUsers = [{ email: 'trainee@worldclasslaminate.com.ph', name: 'Trainee', pos: role, active: true, row: 5, pinHash: 'h', pinSalt: 's', company: 'World Class Laminate, Inc.' },
    { email: 'mgr@worldclasslaminate.com.ph', name: 'WCL Manager', pos: 'Manager', active: true, row: 6, company: 'World Class Laminate, Inc.' }];
  try { document.getElementById('login-overlay').style.display = 'none'; } catch (e) {}
  const B = 'Real White PB 4x8 2F (18mm, Matte)';
  dbMaterials = [{ name: B, unit: 'pc', price: 1120 }, { name: 'Edgeband Real White 1mmx22mm', unit: 'lm', price: 22.4 }];
  dbHardware = [{ name: 'Hinge soft close', unit: 'pc', price: 50 }];
  dbServices = [{ name: 'Cutting (PB/MDF)', unit: 'lm', price: 15 }, { name: 'Edgebanding EVA', unit: 'lm', price: 17 }, { name: 'Boring 35mm (Hinges)', unit: 'hole', price: 10 }];
  SERVICES = dbServices.map(s => Object.assign({}, s));
  dbTemplates = []; Object.assign(window.CF, { fabContingency: 10, fabBuffer: 30, discountBuffer: 30, materialMarginPct: 30 });
}, role);
// two base cabinets: 3 boards, 20 lm tape, 4 hinges, 20 lm cutting, 20 lm banding, 8 holes EACH
const quote = () => page.evaluate(() => {
  document.getElementById('cl-name').value = 'Agreed Client'; const B = 'Real White PB 4x8 2F (18mm, Matte)', n = p => _listNet('material', p);
  qAreas[0].bomItems = [{ type: 'Kitchen Base Cabinet', qty: 2, materials: [{ name: B, unit: 'pc', qty: 3, price: n(1120) }, { name: 'Edgeband Real White 1mmx22mm', unit: 'lm', qty: 20, price: n(22.4) }],
    hardware: [{ name: 'Hinge soft close', unit: 'pc', qty: 4, price: 50 }], services: [{ name: 'Cutting (PB/MDF)', unit: 'lm', qty: 20, price: 15 }, { name: 'Edgebanding EVA', unit: 'lm', qty: 20, price: 17 }, { name: 'Boring 35mm (Hinges)', unit: 'hole', qty: 8, price: 10 }], outsourceMaterials: [], outsourceHardware: [] }];
  document.getElementById('project-size') && (document.getElementById('project-size').value = 20); onProjectSizeChange(); recalc();
});
const lockApprove = async () => {
  await page.evaluate(() => { qGoStep(2); doLockOnly(); }); await W(400); await ok(); await W(1800);
  await page.evaluate(() => doApprove()); await W(300); await ok(); await W(1200);
};
const load = n => page.evaluate(n => {
  navigate('production'); setProdTab('cutlist'); const s = MCL.state(), B = 'Real White PB 4x8 2F (18mm, Matte)';
  s.panels.forEach((p, i) => { Object.keys(p).forEach(() => 0); if (i === 0) Object.assign(p, { group: 'Kitchen', part: 'Side panel', mat: B, th: 18, qty: n, L: 1200, W: 600, ebt: '4S', emat: 'Edgeband Real White 1mmx22mm', grain: '', svcs: [] }); else Object.assign(p, { part: '', mat: '', qty: '', L: '', W: '', ebt: '', emat: '', svcs: [] }); });
  s.hw = []; if (typeof MCL.loadNow === 'function') MCL.loadNow(); else MCL.load();
}, n);
const st = () => page.evaluate(() => ({ st: qPriceAgreed && qPriceAgreed.status, tag: (document.getElementById('pl-top') || {}).textContent, total: qLockedTotal, jo: _trnJoLoad().filter(x => x.serial === (qBaseSerial || qSerial)).map(x => x.jo_number + ':' + x.status + ':' + x.piece_count), da: !!qDrawingAnalysis, mode: qFabMode }));

// ── A. within the limits, as an Admin ──
await setup('Admin'); await page.evaluate(() => trnStartScenario('priceagreed')); await W(1500); await page.evaluate(() => { try { trnDemoEnd(); } catch (e) {} });
await setup('Admin'); await quote();
chk('not offered on a draft', await page.evaluate(() => !!_plWhyNot() && _plPanelHtml() === ''));
await lockApprove(); const t0 = await page.evaluate(() => qLockedTotal);
chk('offered once locked and approved', (await page.evaluate(() => _plWhyNot())) === '', await page.evaluate(() => _plWhyNot()));
await page.evaluate(() => openJobOrders()); await W(500);
chk('Job Order window shows the option', await page.evaluate(() => /cutting list to follow…/.test(document.getElementById('ov-jo-body').textContent)));
await page.evaluate(() => { _plAskOn(); _plTurnOn(); }); chk('a reason is required', !(await page.evaluate(() => _plOn())));
await page.evaluate(() => { document.getElementById('pl-on-reason').value = 'Client approved the budget'; _plTurnOn(); }); await W(1500);
console.log('steps', await steps()); let s = await st(); chk('waiting, tag shown', s.st === 'waiting' && /waiting for cutting list/.test(s.tag), s);
chk('reflecting is blocked, price would move', await page.evaluate(() => /Link the list/.test(_prodReflectStageBlock('fq')) && /Link the list/.test(_prodReflectStageBlock('s1'))));
await load(10); await W(1500); console.log('steps', await steps());
await page.evaluate(() => { prodState.summary.services.forEach(r => { r.needsReview = false; }); prodReflectToQuotation(); }); await W(500);
chk('link button offered', await page.evaluate(() => document.getElementById('ov-reflect-target').classList.contains('show') && document.getElementById('reflect-to-link-btn').style.display === 'flex'), logs.slice(-2));
await page.evaluate(() => _plOpenLink()); await W(700);
const f = await page.evaluate(() => { const f = _plDraft.figs; return { rows: _plDraft.rows, rev: f.rev, c0: f.cost0, c1: f.cost1, p0: f.pct0, p1: f.pct1, ok: f.ok, fams: f.cmp.fams.map(x => [x.k, x.q0, x.q1, x.kept, x.c0, x.c1]), delta: f.cmp.delta, p: _pCalc.regularBase, txt: document.getElementById('ov-pl').textContent }; });
console.log(JSON.stringify(f.rows)); console.log(JSON.stringify(f.fams)); console.log('rev', f.rev, 'cost', f.c0, '→', f.c1, 'pct', f.p0, '→', f.p1);
// by hand: services have no cost breakdown, so they cost their price; materials 70% of price before VAT; hinges 70%
const mat = q => q.b * 1000 * .7 + q.t * 20 * .7;
const list = Object.fromEntries(f.fams.map(x => [x[0], x])); const nb = list.board[2], nt = list.tape[2], nc = list.cut[2], ne = list.edge[2];
const hand = (mat({ b: nb, t: nt }) + nc * 15 + ne * 17) - (mat({ b: 6, t: 40 }) + 40 * 15 + 40 * 17);
chk('10 pcs of 1200x600 = 3 boards (4 to a 4x8)', nb === 3, nb);
chk('cost difference equals the hand count', Math.abs(f.delta - hand) < 0.05, [f.delta, hand]);
chk('hinges and boring not in the list: kept as quoted', list.hw[3] === true && list.bore[3] === true, list.hw);
await page.evaluate(() => _plLink()); await W(3500); s = await st(); console.log(JSON.stringify(s));
chk('linked, Job Order made, price and mode unchanged', s.st === 'ok' && s.jo.length === 1 && /:10$/.test(s.jo[0]) && s.total === t0 && s.mode === 'bom', [s, t0]);
chk('steps done', /^✓+$/.test(await steps()), await steps());
const ar = await page.evaluate(() => { const a = qPriceAgreed.list.areas[0]; return { m: a.matItems.map(x => x.name + ':' + x.qty), h: a.hwItems.map(x => x.name + ':' + x.qty) }; });
chk('warehouse list = list boards + quoted hinges', ar.m.some(x => /PB 4x8.*:3$/.test(x)) && ar.h[0] === 'Hinge soft close:8', ar);
const back = await page.evaluate(() => { const st0 = JSON.parse(JSON.stringify(getFullQuotationState())); restoreFullQuotationState(st0); return { on: _plOn(), st: qPriceAgreed.status, t: qLockedTotal, tag: document.getElementById('pl-top').textContent }; });
chk('survives save and reopen', back.on && back.st === 'ok' && back.t === t0 && /linked/.test(back.tag), back);

// ── B. past the limits, as Staff: sent, refused, sent again, approved ──
await page.evaluate(() => { newQuotation(); }); await W(400); await ok(); await W(500); await setup('Staff');
await page.evaluate(() => { qFabMode = 'bom'; }); await quote(); await setup('Admin'); await lockApprove(); await setup('Staff'); const t1 = await page.evaluate(() => qLockedTotal);
await page.evaluate(() => { _plAskOn(); document.getElementById('pl-on-reason').value = 'Budget ok'; _plTurnOn(); }); await W(1000);
await load(60); await W(1500);
await page.evaluate(() => { prodState.summary.services.forEach(r => { r.needsReview = false; }); _plOpenLink(); }); await W(700);
const b = await page.evaluate(() => ({ ok: _plDraft.figs.ok, why: _plDraft.figs.why, txt: document.getElementById('ov-pl').textContent }));
chk('stops past the limits', b.ok === false && /needs approval/.test(b.txt), b.why);
chk('Staff sees quantities but no cost or profit', !/Profit|Our cost|Cost now/.test(b.txt) && !/points|below/.test(b.txt) && /Boards/.test(b.txt), b.txt.slice(0, 300));
await page.evaluate(() => { _plDraft && _plLink(); }); chk('cannot be linked without approval', (await st()).st === 'waiting');
await page.evaluate(() => { _plSend(); }); chk('a note is required', (await st()).st === 'waiting');
await page.evaluate(() => { window._trnScenarioDecision = () => 'rejected'; document.getElementById('pl-note').value = 'More shelves than planned'; _plSend(); }); await W(600);
s = await st(); const n = await page.evaluate(() => { const n = _plNotif(); return n && { to: n.approverEmail, by: _plMayDecide(n), keys: JSON.stringify(n) }; });
chk('waiting for approval, routed to the manager, no Job Order', s.st === 'pending' && s.jo.length === 0 && n.to === 'mgr@worldclasslaminate.com.ph', [s, n]);
chk('the sender cannot approve it', /someone else/.test(n.by), n.by); chk('no profit figure on the request', !/profit1|pct1|cost1/.test(n.keys));
const decide = async (act, why) => page.evaluate(([act, why]) => { const n = _plNotif(); n.status = act; _plAfterDecision(n, act, 'WCL Manager', why); }, [act, why]);
if ((await st()).st === 'pending') await decide('rejected', 'Trim it'); await W(800); s = await st();
chk('refused: back to waiting, nothing linked', s.st === 'waiting' && s.jo.length === 0 && !s.da, s);
await load(60); await W(1500); await page.evaluate(() => { prodState.summary.services.forEach(r => { r.needsReview = false; }); _plOpenLink(); }); await W(600);
await page.evaluate(() => { document.getElementById('pl-note').value = 'Client insists'; _plSend(); }); await W(500); // the manager opens it from Approvals and decides with a PIN
await page.evaluate(() => { gUser = { email: 'mgr@worldclasslaminate.com.ph', name: 'WCL Manager' }; currentRole = 'Manager'; window._verifyApproverPin = async p => p === '4321'; openApprovalAction(_notifRef(_plNotif())); }); await W(900);
const m = await page.evaluate(() => document.getElementById('ov-pl').textContent); chk('the manager sees cost, profit and why it stopped', /Our cost/.test(m) && /It was stopped because/.test(m), m.slice(0, 300));
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '_decide.png') });
await page.evaluate(() => { document.getElementById('pl-pin').value = '4321'; _plDecide('approved'); }); chk('approving needs a reason', (await st()).st === 'pending');
await page.evaluate(() => { document.getElementById('pl-note').value = 'Accepted for this client'; document.getElementById('pl-pin').value = '1'; _plDecide('approved'); }); await W(400); chk('wrong PIN refused', (await st()).st === 'pending');
await page.evaluate(() => { document.getElementById('pl-pin').value = '4321'; _plDecide('approved'); }); await W(3500); s = await st(); console.log(JSON.stringify(s));
chk('decision recorded', await page.evaluate(() => qPriceAgreed.decidedBy === 'WCL Manager' && qPriceAgreed.decidedWhy === 'Accepted for this client'));
chk('approved: linked, Job Order made, price unchanged', s.st === 'ok' && s.jo.length === 1 && s.total === t1, [s, t1]);
// ── C. By furniture type: same cost rule, template lines × cabinets, add-ons left out ──
const c = await page.evaluate(() => { dbTemplates = [{ cabinet: 'X Cab', category: 'materials', name: 'Real White PB 4x8 2F (18mm, Matte)', unit: 'pc', qty: 2, price: 1120 }, { cabinet: 'X Cab', category: 'services', name: 'Edgebanding EVA', unit: 'lm', qty: 10, price: 17 }, { cabinet: 'X Cab', category: 'materials', name: 'Real White PB 4x8 2F (18mm, Matte)', unit: 'pc', qty: 5, price: 1120, addon: 'Extra' }];
  const sv = [qAreas, qFabMode]; qAreas = [{ name: 'A', items: [{ type: 'X Cab', qty: 3 }, { type: 'No template', qty: 1 }] }]; qFabMode = 'carcass'; CARCASS_PRICES['No template'] = 500; const r = _plQuotedRows().map(x => x.k + ':' + x.qty + ':' + x.price); qAreas = sv[0]; qFabMode = sv[1]; return r; });
chk('furniture type lines', JSON.stringify(c) === JSON.stringify(['mat:6:1000', 'svc:30:17', 'cab:1:500']), c);
if (process.env.SHOT) { await page.evaluate(() => { currentRole = 'Admin'; openJobOrders(); }); await W(800); await page.screenshot({ path: process.env.SHOT }); }
console.log('page errors:', errs.length ? errs : 'none'); if (logs.length) console.log(logs.slice(0, 8)); chk('no writes outside training', !realWrites.length, realWrites.slice(0, 4));
console.log(bad ? 'RESULT: ' + bad + ' FAILED' : 'RESULT: PASS'); await browser.close(); process.exit(bad ? 1 : 0);
