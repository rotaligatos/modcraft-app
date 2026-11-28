// Signature pictures stored once (2026-11-28). node tools/sim_sig_store.mjs
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path'; import crypto from 'crypto';
const require = createRequire(import.meta.url); const { chromium } = require('playwright');
const browser = await chromium.launch(); const page = await browser.newPage();
const errs = []; page.on('pageerror', e => errs.push(e.message));
await page.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());
await page.goto(pathToFileURL(path.resolve('index.html')).href, { waitUntil: 'load' }); await page.waitForTimeout(1200);
const img = 'data:image/png;base64,' + 'A'.repeat(30000) + 'ñ';
const want = crypto.createHash('sha256').update(Buffer.from(img, 'utf8')).digest('hex');
const res = await page.evaluate(async ({ img, want }) => {
  const out = [], ok = (k, v) => out.push((v ? 'PASS ' : 'FAIL ') + k);
  const DB = { states: {}, images: {} }; let imgFail = false, imgReads = 0;
  window.supaSession = { user: { email: 't@x' } }; window.supaReady = () => true; window.SUPA_DUAL_WRITE = true; window.USE_SUPABASE = true; window.gToken = 'tok';
  window._quotSheetRowInfo = () => Promise.resolve(null);
  const idb = {}; window._idbGet = k => Promise.resolve(idb[k]); window._idbPut = (k, v) => { idb[k] = v; return Promise.resolve(); };
  window.supa = { from(t) {
    const st = { t, f: {} }; const b = {
      upsert(row) { if (t === 'signature_images') { if (imgFail) return Promise.resolve({ error: { message: 'down' } }); DB.images[row.hash] = row.img; } if (t === 'quotation_states') DB.states[row.serial] = JSON.parse(JSON.stringify(row.state)); return Promise.resolve({ error: null }); },
      select() { return b; }, eq(c, v) { st.f[c] = v; return b; }, in(c, v) { st.in = v; return b; },
      maybeSingle() { const s = DB.states[st.f.serial]; return Promise.resolve({ data: s ? { state: JSON.parse(JSON.stringify(s)), updated_at: '2026-11-28' } : null }); },
      then(r, j) { if (t === 'signature_images') { imgReads++; return Promise.resolve({ data: (st.in || []).filter(h => DB.images[h]).map(h => ({ hash: h, img: DB.images[h] })) }).then(r, j); } return Promise.resolve({ data: [] }).then(r, j); }
    }; return b; }, rpc() { return Promise.resolve({ data: null, error: { message: 'x' } }); } };
  const state = { serial: 'QT-W00001234', savedAt: '2026-11-28T00:00:00Z', signatures: { prepared: { name: 'A', email: 'a@x', img, at: 'x' }, checked: { name: 'B', email: 'b@x', img, at: 'y' }, noted: { name: 'C', img: '' } } };
  let r = await supaUpsertState('QT-W00001234', state);
  const saved = DB.states['QT-W00001234'];
  ok('state saved without pictures, both point to one stored picture', r === true && !saved.signatures.prepared.img && saved.signatures.prepared.imgRef === want && saved.signatures.checked.imgRef === want && Object.keys(DB.images).length === 1);
  ok('the original state in memory still has its pictures', state.signatures.prepared.img === img);
  ok('names, dates and empty slot kept', saved.signatures.prepared.name === 'A' && saved.signatures.checked.at === 'y' && saved.signatures.noted.img === '' && !saved.signatures.noted.imgRef);
  const big = JSON.stringify(state).length, small = JSON.stringify(saved).length;
  ok('database copy ' + Math.round(small / 1024) + ' KB instead of ' + Math.round(big / 1024) + ' KB', small < big / 10);
  window._sigImgMem = {}; Object.keys(window._sigImgMem).forEach(k => delete window._sigImgMem[k]);
  const got = await new Promise(z => loadQuotationJson('QT-W00001234', z, { quiet: true }));
  ok('opening puts the pictures back', got && got.signatures.prepared.img === img && got.signatures.checked.img === img);
  const reads1 = imgReads;
  const got2 = await new Promise(z => loadQuotationJson('QT-W00001234', z, { quiet: true }));
  ok('second open uses this PC\'s copy, no download', got2.signatures.prepared.img === img && imgReads === reads1);
  imgFail = true; window._sigStoredHash = {}; for (const k in _sigStoredHash) delete _sigStoredHash[k];
  const s2 = JSON.parse(JSON.stringify(state)); s2.signatures.prepared.img = img + 'x';
  r = await supaUpsertState('QT-W00001234', s2);
  ok('picture that cannot be stored stays in the quotation', DB.states['QT-W00001234'].signatures.prepared.img === img + 'x');
  return out;
}, { img, want });
res.forEach(l => console.log(l)); console.log('page errors:', errs.length ? errs : 'none');
await browser.close();
