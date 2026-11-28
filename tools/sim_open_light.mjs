// Big quotation opens in two parts (2026-11-28). node tools/sim_open_light.mjs
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path';
const require = createRequire(import.meta.url); const { chromium } = require('playwright');
const browser = await chromium.launch(); const page = await browser.newPage();
const errs = []; page.on('pageerror', e => errs.push(e.message));
await page.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());
await page.goto(pathToFileURL(path.resolve('index.html')).href, { waitUntil: 'load' }); await page.waitForTimeout(1500);
const res = await page.evaluate(async () => {
  const out = [], ok = (k, v) => out.push((v ? 'PASS ' : 'FAIL ') + k), wait = ms => new Promise(z => setTimeout(z, ms));
  window.gToken = 'tok'; window.gTokenExpiry = Date.now() + 36e5; window.gUser = { email: 't@x', name: 'Tester' };
  window.currentRole = 'Admin'; window.currentUserAcc = { Quotations: 1, Projects: 1 };
  window.supaSession = { user: { email: 't@x' } }; window.supaReady = () => true; window.USE_SUPABASE = true;
  window.confirmUnsavedThen = fn => fn(); window._quotSheetRowInfo = () => Promise.resolve(null);
  try { document.getElementById('login-overlay').style.display = 'none'; } catch (e) {}
  initQuotation(); qSerial = 'QT-W00009999';
  const full = JSON.parse(JSON.stringify(getFullQuotationState()));
  full.serial = 'QT-W00009999'; full.savedAt = new Date().toISOString();
  full.optionsList = [{ id: 1, label: 'Option 1', status: 'active', grand: 1, snapshot: captureQuotationSnapshot() }, { id: 2, label: 'Option 2', status: 'active', grand: 2, snapshot: captureQuotationSnapshot() }];
  full.activeOptionId = 1; full.log = [{ ts: '2026-11-01', action: 'Old entry', user: 'X' }];
  let restDelay = 400, restFails = false, saves = 0;
  const realSave = window.saveQuotationJson;
  window.supa = { rpc(name, a) {
    if (name !== 'qs_open_part') return Promise.resolve({ data: null, error: { message: 'x' } });
    if (a.p_part === 'main') { const st = JSON.parse(JSON.stringify(full)); delete st.optionsList; delete st.log; return Promise.resolve({ data: { state: st, updated_at: full.savedAt, partial: true } }); }
    return wait(restDelay).then(() => ({ data: restFails ? null : { optionsList: full.optionsList, log: full.log } }));
  }, from() {
    const b = new Proxy({}, { get(t, k) {
      if (k === 'then') return (r, j) => Promise.resolve({ data: [], error: null }).then(r, j);
      if (k === 'maybeSingle') return () => Promise.resolve({ data: { state: full, updated_at: full.savedAt } });
      return () => b; } });
    return b; } };
  window.supaUpsertState = () => { saves++; return Promise.resolve(true); };
  initQuotation();
  openQuotationFromDir('QT-W00009999');
  await wait(150);
  ok('main part on screen while the rest loads', qSerial === 'QT-W00009999' && _qRestBusy() && !!document.getElementById('q-rest-banner'));
  ok('options not yet there, bar says loading', (qOptionsList || []).length === 0 && /Loading options/.test(document.getElementById('q-options-bar').innerHTML));
  const lockBtn = document.getElementById('lock-btn');
  ok('lock gate closed while loading', !_lockGateOk());
  saveQuotationJson(); gSaveQuotation();
  ok('saves refused while loading', saves === 0);
  logActivity('Added while loading');
  await wait(600);
  ok('rest arrived: options back', !_qRestBusy() && qOptionsList.length === 2 && !document.getElementById('q-rest-banner'));
  ok('history kept, new entry on top', qLog.length === 2 && qLog[0].action === 'Added while loading' && qLog[1].action === 'Old entry');
  ok('gate open again', _lockGateOk() === (projectSizeValue() > 0 && _carcassCountGateOk()));
  saveQuotationJson(); await wait(50);
  ok('save works after loading', saves === 1);
  // Rest fails -> whole quotation fetched the ordinary way.
  restFails = true; initQuotation(); openQuotationFromDir('QT-W00009999'); await wait(800);
  ok('rest unreadable -> full copy used', !_qRestBusy() && qOptionsList.length === 2);
  // Opening another quotation while waiting drops the first.
  restFails = false; restDelay = 800; initQuotation(); openQuotationFromDir('QT-W00009999'); await wait(100);
  initQuotation(); await wait(900);
  ok('new quotation while waiting: nothing stale applied', !_qRestBusy() && qOptionsList.length === 0 && !qSerial);
  return out;
});
res.forEach(l => console.log(l)); console.log('page errors:', errs.length ? errs : 'none');
await browser.close();
