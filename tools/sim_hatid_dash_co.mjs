// Simulation: HATID Dashboard company box (2026-12-01) — one company for the whole page.
// Supabase is stubbed (no real data touched). Run: node tools/sim_hatid_dash_co.mjs
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ME = { id: 'u-hannah', email: 'hannah@x.com', name: 'Hannah (CWLI)', role: 'dispatcher', company: 'CWLI', companies: ['CWLI'], active: true, schedule_steps: ['prepare'],
  can_see_costs: false, pickup_role: 'sales_support', pickup_roles: ['sales_support', 'logistics'], pickup_site: null, pk_home: null, guide_lang: 'en', can_approve_undo: false, whats_new_seen: [] };
const STUB = `
window.__me = ${JSON.stringify(ME)};
function chain(t){ let single = false; const res = () => ({ data: t === 'job_staff' ? (single ? window.__me : [window.__me]) : (single ? null : []), error: null, count: 0 });
  const p = new Proxy(function(){}, { get(_, k){
    if (k === 'then') return (a, b) => Promise.resolve(res()).then(a, b);
    if (k === 'maybeSingle' || k === 'single') return () => { single = true; return p; };
    return () => p; } });
  return p; }
const session = { access_token: 'T', user: { id: 'u-hannah', email: 'hannah@x.com' } };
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
await page.waitForFunction(() => typeof state !== 'undefined' && state.me?.id === 'u-hannah', null, { timeout: 15000 });
await page.waitForTimeout(800);



const d = await page.evaluate(async () => {
  state.me = { ...state.me, role: 'admin', companies: null };
  limitCoSelect('dash-co'); $('dash-co').value = 'CWLI';
  await loadDash(); await new Promise(r => setTimeout(r, 300));
  return { vis: !$('dash-co').classList.contains('hidden'), co: dashCo(), sc: $('d-sc-co').value, scHidden: $('d-sc-co').classList.contains('hidden'), today: $('d-today').textContent };
});
ok(d.vis && d.co === 'CWLI' && d.sc === 'CWLI' && d.scHidden && d.today === '0', 'Dashboard company box drives the page and the scorecard');
const s1 = await page.evaluate(() => { state.me = { ...state.me, companies: ['CWLI'] }; limitCoSelect('dash-co'); return { hidden: $('dash-co').classList.contains('hidden'), co: dashCo() }; });
ok(s1.hidden && s1.co === '', 'one-company person: no box (they only ever see their company)');
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' / ') : ''));
await browser.close(); console.log(fails ? `\n${fails} FAILED` : '\nAll passed'); process.exit(fails ? 1 : 0);
