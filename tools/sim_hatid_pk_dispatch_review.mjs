// Simulation: pick-up check at dispatch — Logistics ticks each line, sends a short line back, the warehouse fixes it (HATID 2026-12-17).
// Supabase is stubbed (empty tables, one signed-in staff row); nothing real is touched.
// Run: node tools/sim_hatid_pk_two_jobs.mjs   (PW_EXE=<chrome> if Playwright's own browser isn't installed)
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ME = { id: 'u-annex', email: 'annex@x.com', name: 'Annex Checker', role: 'pickup', company: 'WCLI', companies: ['WCLI'], active: true, schedule_steps: [],
  can_see_costs: false, pickup_role: 'warehouse', pickup_roles: ['warehouse', 'logistics'], pickup_site: 'annex', pk_home: null, guide_lang: 'en', can_approve_undo: false, whats_new_seen: [] };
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

const clickStep = async (sel, what) => { const el = page.locator(sel).first(); try { await el.waitFor({ state: 'visible', timeout: 5000 }); await el.evaluate(b => b.click()); return true; } catch { ok(false, 'could not find ' + what); return false; } };
const V = () => page.evaluate(() => { const v = prPkV('S80051'); return v && JSON.parse(JSON.stringify(v)); });

// rules of the practice database (same as pk_review_step)
const rules = await page.evaluate(async () => { window.prCtx = () => ({ co: 'WCLI', today: localDate(), agent: null }); prStart('p-sendback'); await new Promise(r => setTimeout(r, 900));
  const v = prPkV('S80051'), o = SIM.pk_orders.find(x => x.so_no === 'S80051'), call = async (p, t) => (await sb.rpc('pk_step', { p_visit: v.id, p_step: p, p_taken: t })).error?.message || 'ok';
  const lines = o.lines.filter(l => l.want);
  return { n: lines.length, persona: PR.persona,
    wh: await (async () => { const keep = state.me; state.me = { ...keep, pickup_role: 'warehouse', pickup_roles: ['warehouse'] }; const r = await call('ready', {}); state.me = keep; return r; })(),
    partial: await call('ready', { [o.id]: { [lines[0].i]: true } }),
    noWhy: await call('send_back', { ok: {}, back: [{ o: o.id, i: lines[1].i, kind: 'short', why: '' }] }),
    st: prPkV('S80051').status }; });
ok(rules.n >= 2, 'sample SO has two lines to check');
ok(/Only Logistics/.test(rules.wh), 'the warehouse cannot confirm ready: ' + rules.wh);
ok(/Tick/.test(rules.partial), 'ready refused while a line is not ticked: ' + rules.partial);
ok(/Say what is wrong/.test(rules.noWhy), 'send back needs a reason: ' + rules.noWhy);
ok(rules.st === 'accepted', 'still at dispatch after the refusals');

// the scenario, step by step
await page.evaluate(() => prStart('p-sendback')); await page.waitForTimeout(1200);
await clickStep('#pkm-body [data-pkm=review]', 'Check items');
await page.waitForSelector('#pkr-t', { timeout: 5000 }).catch(() => {}); await page.waitForTimeout(1500);
ok(await page.evaluate(() => !/tick all/i.test([...document.querySelectorAll('#overlay button')].map(b => b.textContent).join(' '))), 'no tick-all button');
await page.evaluate(() => { const rows = document.querySelectorAll('#pkr-t tbody tr');
  const c0 = rows[0].querySelector('.pkr-ok'); c0.checked = true; c0.dispatchEvent(new Event('change'));
  const k = rows[1].querySelector('.pkr-kind'); k.value = 'short'; k.dispatchEvent(new Event('change'));
  rows[1].querySelector('.pkr-why').value = 'only 2 rolls'; });
ok(await page.evaluate(() => $('pkr-ready').disabled && !$('pkr-back').classList.contains('hidden')), 'with a problem: ready off, Send back shown');
await clickStep('#pkr-back', 'Send back to warehouse'); await page.waitForTimeout(800);
let v = await V();
ok(v.status === 'accepted' && v.back_lines?.length === 1 && v.back_lines[0].kind === 'short' && v.back_lines[0].why === 'only 2 rolls', 'sent back: one short line with its reason, clock stays with the warehouse');
ok(Object.keys(v.review || {}).length === 1, 'the boards stay ticked');
ok(v.back_count === 1, 'counted as one send-back');

await page.waitForTimeout(1500);
const whSees = await page.evaluate(() => ({ persona: PR.persona, fixed: !!document.querySelector('#pkm-body [data-pkm=fixed]'), txt: document.querySelector('#pkm-body')?.innerText || '' }));
ok(whSees.persona === 'pwh' && whSees.fixed && /only 2 rolls/.test(whSees.txt), 'the warehouse sees what came back and why');
await clickStep('#pkm-body [data-pkm=fixed]', 'Fixed – back to Logistics'); await page.waitForTimeout(800);
v = await V();
ok(!v.back_lines && v.fixed_at && v.status === 'accepted', 'fixed: back with Logistics, still not ready');

await page.waitForTimeout(1500);
await clickStep('#pkm-body [data-pkm=review]', 'Check items again');
await page.waitForSelector('#pkr-t', { timeout: 5000 }).catch(() => {}); await page.waitForTimeout(1500);
const pre = await page.evaluate(() => [...document.querySelectorAll('#pkr-t .pkr-ok')].map(c => c.checked));
ok(pre[0] === true && pre[1] === false, 'only the returned line needs ticking again');
await page.evaluate(() => { const c = document.querySelectorAll('#pkr-t .pkr-ok')[1]; c.checked = true; c.dispatchEvent(new Event('change')); });
await clickStep('#pkr-ready', 'Prepared – ready for loading'); await page.waitForTimeout(800);
v = await V();
ok(v.status === 'ready' && v.ready_at, 'ready for loading after Logistics ticked every line');
ok(await page.evaluate(() => !!$('pkl-go')), 'Load & photos opens straight after');

// warehouse tab has no Ready / Accept & ready buttons any more
await page.evaluate(() => { try { prStop(); } catch {} });
const src = await page.evaluate(() => loadPkRole.toString());
ok(!/acceptready/.test(src) && !/data-pkm="?ready/.test(src), 'warehouse screen has no Ready for loading / Accept & ready buttons');
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
await browser.close();
console.log(fails ? `\n${fails} FAILED` : '\nAll passed'); process.exit(fails ? 1 : 0);
