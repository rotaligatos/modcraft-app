// Simulation: CWLI in HATID — CWLI Plant pick-up site and per-pool signing steps (2026-12-01).
// Supabase is stubbed (no real data touched). Run: node tools/sim_hatid_cwli.mjs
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

// ---- sites ----
const a = await page.evaluate(() => {
  const r = { mine: pkMySites(), site: pkSite(), cw: pkSiteCode('cwli'), forW: pkSiteForCo('WCLI'), forC: pkSiteForCo('CWLI'),
    optsC: pkSiteOpts('CWLI', 'cwli'), optsW: pkSiteOpts('WCLI', 'plant1') };
  pkFillSiteSelects(); r.sel = [...$('pkt-site').options].map(o => o.value); r.selQ = [...$('pk-site').options].map(o => o.value);
  const keep = state.me; state.me = { ...keep, companies: ['MSSI','WCLI'] }; pkFillSiteSelects();
  r.erma = { mine: pkMySites(), site: pkSite(), sel: [...$('pkt-site').options].map(o => o.textContent) };
  state.me = { ...keep, companies: null }; pkFillSiteSelects(); r.admin = [...$('pkr-site').options].map(o => o.textContent);
  state.me = keep; pkFillSiteSelects(); return r; });
ok(a.mine.join() === 'cwli' && a.site === 'cwli', 'CWLI-only person works at the CWLI Plant (default site)');
ok(a.cw === 'CW', 'CWLI queue numbers start with CW');
ok(a.forC === 'cwli' && a.forW === 'plant1', 'a CWLI ticket defaults to CWLI Plant, a WCLI ticket to Plant 1');
ok(/CWLI Plant/.test(a.optsC) && !/Annex/.test(a.optsC) && !/CWLI/.test(a.optsW), 'site lists only offer sites that serve that company');
ok(a.sel.join() === 'cwli' && a.selQ.join() === 'cwli', 'CWLI person: site boxes show only CWLI Plant (no "All sites")');
ok(a.erma.mine.join() === 'plant1,annex' && a.erma.site === 'plant1' && !a.erma.sel.includes('CWLI Plant') && a.erma.sel[0] === 'All sites', 'MSSI+WCLI person: Plant 1 and Annex, no CWLI Plant');
ok(a.admin.join('|') === 'All sites|Plant 1|Annex|CWLI Plant', 'all-company person sees all three sites');

// ---- signing steps ----
const b = await page.evaluate(() => {
  state.ref.poolById = state.ref.poolById || {};
  state.ref.poolById.pc = { id: 'pc', name: 'CWLI', companies: ['CWLI'], schedule_steps: ['approve'] };
  state.ref.poolById.pm = { id: 'pm', name: 'MSSI-WCLI', companies: ['MSSI','WCLI'], schedule_steps: ['review','confirm','approve'] };
  state.ref.poolById.po = { id: 'po', name: 'Old', companies: ['WCLI'] };
  return { c: [schedStatusAfter('pc', 'prepare')], m: [schedStatusAfter('pm', 'prepare'), schedStatusAfter('pm', 'review'), schedStatusAfter('pm', 'confirm'), schedStatusAfter('pm', 'approve')],
    o: poolSchedSteps('po').join(), rc: schedStatusAfter({ schedule_steps: ['review','approve'] }, 'review'),
    printC: schedFormHtml(state.ref.poolById.pc, localDate(), [], [], {}, false, {}, {}),
    printM: schedFormHtml(state.ref.poolById.pm, localDate(), [], [], {}, false, {}, {}) }; });
ok(b.c[0] === 'for_approval', 'CWLI pool: submitted schedule goes straight to approval');
ok(b.m.join() === 'for_review,for_confirmation,for_approval,approved', 'MSSI-WCLI pool: review → confirm → approve as before');
ok(b.o === 'review,confirm,approve', 'a pool with no steps saved keeps all three');
ok(b.rc === 'for_approval', 'review-only pool: after review it goes to approval');
ok(!/Reviewed by/.test(b.printC) && !/Confirmed by/.test(b.printC) && /Approved by/.test(b.printC) && /Prepared by/.test(b.printC), 'CWLI printed form: Prepared by + Approved by only');
ok(/Reviewed by/.test(b.printM) && /Confirmed by/.test(b.printM), 'MSSI-WCLI printed form keeps all four signatures');

ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
await browser.close();
console.log(fails ? `\n${fails} FAILED` : '\nAll passed'); process.exit(fails ? 1 : 0);
