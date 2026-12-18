// Simulation: on the delivery form (and every other photo field) "📁 Upload" opens the phone's saved photos, never its camera;
// "📷 Take photo" still opens the camera — 2026-12-18. Supabase is stubbed (no real data touched).
// Run: node tools/sim_hatid_photo_upload.mjs [file]
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const FILE = process.argv[2] || 'hatid.html';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const pics = n => Array.from({ length: n }, (_, i) => ({ name: `p${i}.png`, mimeType: 'image/png', buffer: PNG }));
const STUB = `function chain(){ const p = new Proxy(function(){}, { get(_, k){ if (k === 'then') return (a, b) => Promise.resolve({ data: [], error: null }).then(a, b); return () => p; } }); return p; }
window.supabase = { createClient(){ return { auth: { getSession: () => Promise.resolve({ data: { session: null } }), getUser: () => Promise.resolve({ data: {} }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe(){} } } }) },
  from: chain, rpc: () => Promise.resolve({ data: null, error: null }), channel(){ const c = { on: () => c, subscribe: () => c }; return c; }, removeChannel(){}, storage: { from: () => ({}) }, functions: { invoke: () => Promise.resolve({ data: null, error: null }) } }; } };`;
let fails = 0; const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fails++; };
const browser = await chromium.launch({ ...(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {}), args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });

async function open(cam){   // cam: 'ok' | 'blocked' | 'none' (old phone / in-app browser without a live camera)
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.errs = []; page.on('pageerror', e => page.errs.push(e.message));
  await page.addInitScript(c => {
    if (c === 'none') Object.defineProperty(navigator, 'mediaDevices', { value: undefined });
    if (c === 'blocked') navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
  }, cam);
  await page.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
  await page.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
  await page.goto(pathToFileURL(path.resolve(FILE)).href);
  await page.waitForTimeout(500);
  if (page.errs.length) console.log('  load errors:', page.errs);
  await page.evaluate(() => { const d = document.createElement('div'); d.id = 'sim'; d.style.cssText = 'position:fixed;inset:0;background:#fff;z-index:50;overflow:auto';
    const job = { id: 'j', items: [{ desc: 'Board', qty: 5 }], doc_refs: [] };
    d.innerHTML = deliverFormHtml(job) + '<label class="f">Photo<input class="i" type="file" accept="image/*" capture="environment" id="bare"></label>';
    document.body.appendChild(d); window.__photos = bindDeliver(job); });
  await page.waitForTimeout(100);
  return page;
}
// Click, and report what the phone would be asked for: its camera (capture set) or its saved photos
async function pick(page, sel){
  const [fc] = await Promise.all([page.waitForEvent('filechooser', { timeout: 4000 }).catch(() => null), page.locator(sel).click()]);
  if (!fc) return { kind: 'none' };
  return { fc, many: fc.isMultiple(), kind: await fc.element().evaluate(e => e.hasAttribute('capture')) ? 'camera' : 'saved photos' };
}
const UP = '#sim label:has(#dv-cam) + .cam-open', TAKE = '#sim label:has(#dv-cam)';

for (const cam of ['ok', 'blocked', 'none']){
  console.log('Camera ' + cam);
  const page = await open(cam);
  let r = await pick(page, UP);
  ok(r.kind === 'saved photos', `Delivery › Upload opens saved photos (got: ${r.kind})`); ok(r.many, 'several photos can be picked');
  await r.fc?.setFiles(pics(3)); await page.waitForTimeout(400);
  ok(await page.evaluate(() => window.__photos.length) === 3, 'the 3 picked photos are added to the delivery');
  if (cam === 'none'){ r = await pick(page, TAKE); ok(r.kind === 'camera', `Take photo after an Upload still opens the phone's camera (got: ${r.kind})`); await r.fc?.setFiles(pics(1)); }
  else {
    await page.locator(TAKE).click(); await page.waitForTimeout(500);
    ok(await page.locator('.cam').count() === 1, 'Take photo after an Upload still opens the in-app camera');
    if (cam === 'ok'){ await page.waitForFunction(() => document.querySelector('.cam-v')?.videoWidth > 0); await page.locator('[data-cam=shot]').click(); await page.waitForTimeout(300); await page.locator('[data-cam=use]').click(); }
    else { r = await pick(page, '[data-cam=pick]'); ok(r.kind === 'saved photos', `"From phone" opens saved photos (got: ${r.kind})`); await r.fc?.setFiles(pics(1)); }
  }
  await page.waitForTimeout(400);
  ok(await page.evaluate(() => window.__photos.length) === 4, 'that photo is added too (4)');
  r = await pick(page, UP); ok(r.kind === 'saved photos', 'Upload again after Take photo: saved photos'); await r.fc?.setFiles([]);
  r = await pick(page, '#bare + .cam-row .cam-open:nth-of-type(2)'); ok(r.kind === 'saved photos', 'a plain photo field (receipts, concerns): Upload opens saved photos');
  ok(!page.errs.length, 'no page errors ' + page.errs.join(' | '));
  await page.close();
}
await browser.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS'); process.exit(fails ? 1 : 0);
