// Simulation: Annex uploader loading an MSSI ticket is asked before it goes to Plant 1 — HATID 2026-12-03.
// Supabase is stubbed (empty tables, one signed-in staff row); nothing real is touched.
// Run: node tools/sim_hatid_pk_two_jobs.mjs   (PW_EXE=<chrome> if Playwright's own browser isn't installed)
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ME = { id: 'u-annex', email: 'annex@x.com', name: 'Annex Checker', role: 'pickup', company: 'WCLI', companies: ['MSSI','WCLI'], active: true, schedule_steps: [],
  can_see_costs: false, pickup_role: 'sales_support', pickup_roles: ['sales_support'], pickup_site: 'annex', pk_home: null, guide_lang: 'en', can_approve_undo: false, whats_new_seen: [] };
const STUB = `
window.__me = ${JSON.stringify(ME)};
function chain(t){ let single = false; const res = () => ({ data: t === 'job_staff' ? (single ? window.__me : [window.__me]) : (single ? null : []), error: null, count: 0 });
  const p = new Proxy(function(){}, { get(_, k){
    if (k === 'then') return (a, b) => Promise.resolve(res()).then(a, b);
    if (k === 'maybeSingle' || k === 'single') return () => { single = true; return p; };
    return () => p; } });
  return p; }
const session = { access_token: 'T', user: { id: 'u-annex', email: 'annex@x.com' } };
window.supabase = { createClient(){ return {
  auth: { getSession: () => Promise.resolve({ data: { session } }), getUser: () => Promise.resolve({ data: { user: session.user } }),
    onAuthStateChange(cb){ setTimeout(() => cb('SIGNED_IN', session), 50); return { data: { subscription: { unsubscribe(){} } } }; }, signOut: () => Promise.resolve({}) },
  from: chain, rpc: () => Promise.resolve({ data: null, error: null }),
  channel(){ const c = { on: () => c, subscribe: () => c, unsubscribe(){} }; return c; }, removeChannel(){},
  storage: { from: () => ({ upload: () => Promise.resolve({ data: {}, error: null }), createSignedUrl: () => Promise.resolve({ data: { signedUrl: '' } }) }) },
  functions: { invoke: () => Promise.resolve({ data: null, error: null }) } }; } };`;

let fails = 0; const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fails++; };
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errs = []; page.on('pageerror', e => errs.push(e.message));
page.on('dialog', d => d.accept());
await page.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: STUB }));
await page.route(/^https:\/\/(?!cdn\.jsdelivr).*/, r => r.fulfill({ status: 204, body: '' }));
await page.goto(pathToFileURL(path.resolve('hatid.html')).href);
page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
await page.waitForFunction(() => typeof state !== 'undefined' && state.me?.id === 'u-annex', null, { timeout: 15000 });
await page.waitForTimeout(800);


const click = sel => page.evaluate(s => document.querySelector('#pk-sitechk [data-a=' + s + ']')?.click(), sel);
// 1. MSSI ticket from the Annex → asked; "Change to WCLI"
let p = page.evaluate(() => { window.__r = pkAskSite('S81235', 'MSSI', 'plant1'); return true; });
await p; await page.waitForTimeout(150);
const t1 = await page.evaluate(() => ({ shown: !!document.getElementById('pk-sitechk'), text: document.getElementById('pk-sitechk')?.innerText || '' }));
ok(t1.shown && /MSSI/.test(t1.text) && /Plant 1/.test(t1.text) && /Change to WCLI: Annex/.test(t1.text), 'box shown: ' + t1.text.replace(/\s+/g, ' ').slice(0, 160));
await page.evaluate(() => document.querySelector('#pk-sitechk [data-a=co]').click());
const r1 = await page.evaluate(() => window.__r);
ok(r1 && r1.co === 'WCLI' && r1.site === 'annex' && r1.changed === 'MSSI', 'Change to WCLI → WCLI at the Annex');
// 2. keep
await page.evaluate(() => { window.__r = pkAskSite('S1', 'MSSI', 'plant1'); }); await page.waitForTimeout(100); await click('keep');
const r2 = await page.evaluate(() => window.__r);
ok(r2 && r2.co === 'MSSI' && r2.site === 'plant1' && !r2.changed, 'It is correct → stays MSSI at Plant 1');
// 3. back
await page.evaluate(() => { window.__r = pkAskSite('S1', 'MSSI', 'plant1'); }); await page.waitForTimeout(100); await click('back');
ok(await page.evaluate(() => window.__r) === null, 'Back → nothing loaded');
// 4. Escape
await page.evaluate(() => { window.__r = pkAskSite('S1', 'MSSI', 'plant1'); }); await page.waitForTimeout(100); await page.keyboard.press('Escape');
ok(await page.evaluate(() => window.__r) === null && await page.evaluate(() => !document.getElementById('pk-sitechk')), 'Escape → closed, nothing loaded');
// 5. WCLI ticket at the Annex → no box
await page.evaluate(() => { window.__r = pkAskSite('S2', 'WCLI', 'annex'); }); await page.waitForTimeout(100);
ok(!(await page.evaluate(() => !!document.getElementById('pk-sitechk'))) && (await page.evaluate(() => window.__r)).co === 'WCLI', 'WCLI ticket at the Annex: no box');
// 6. Plant 1 person loading MSSI → no box
await page.evaluate(() => { state.pkSite = 'plant1'; window.__r = pkAskSite('S3', 'MSSI', 'plant1'); }); await page.waitForTimeout(100);
ok(!(await page.evaluate(() => !!document.getElementById('pk-sitechk'))), 'Plant 1 person loading MSSI: no box');
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
await browser.close();
console.log(fails ? fails + ' FAILED' : 'all passed'); process.exit(fails ? 1 : 0);
