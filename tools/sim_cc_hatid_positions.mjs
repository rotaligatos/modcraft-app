// Simulation: positions per person in Command Center › HATID users (2026-12-02).
// Replaces the pick-up-jobs-only form (sim_cc_hatid_pk_roles.mjs, retired). Modcraft Supabase and
// job-staff-sync are stubbed; nothing real is touched. Run: node tools/sim_cc_hatid_positions.mjs
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const SUPA_STUB = `
window.__db={tables:{jobboard_users:[
  {email:'mike@x.com',name:'Michael',role:'admin',companies:null,company:null,title:'Supply Chain Manager',schedule_steps:['approve'],active:true,can_see_costs:false,pickup_role:'wh_manager',pickup_roles:['wh_manager'],pickup_site:null,can_approve_undo:true,
    positions:[{p:'admin',co:null},{p:'log_manager',co:null},{p:'wh_manager',co:['CWLI']}]},
  {email:'roy@x.com',name:'Roy',role:'dispatcher',companies:['MSSI','WCLI'],company:'World Class Laminate, Inc.',title:'Dispatcher',schedule_steps:[],active:true,can_see_costs:false,pickup_role:'logistics',pickup_roles:['logistics'],pickup_site:null,can_approve_undo:false,
    positions:[{p:'load_checker',co:['MSSI','WCLI']},{p:'pk_logistics',co:['MSSI','WCLI']}]},
  {email:'old@x.com',name:'Old Setup',role:'viewer',companies:['WCLI'],company:'World Class Laminate, Inc.',title:null,schedule_steps:[],active:true,can_see_costs:true,pickup_role:'wh_manager',pickup_roles:['wh_manager'],pickup_site:null,can_approve_undo:false}],
  users:[{email:'boss@x.com',name:'Boss',role:'Admin',company:'World Class Laminate, Inc.',active:true}]},rpc:[],writes:[]};
function q(t){var f=[],op='select',payload=null;var rows=function(){return (__db.tables[t]||[])};
  var o={select:function(){return o},order:function(){return o},limit:function(){return o},maybeSingle:function(){return o},in:function(){return o},
  eq:function(k,v){f.push([k,v]);return o},
  insert:function(r){op='insert';payload=r;return o},update:function(r){op='update';payload=r;return o},delete:function(){op='delete';return o},
  then:function(res){ var match=function(r){return f.every(function(x){return r[x[0]]===x[1]})};
    if(op==='update'){ __db.writes.push({t:t,op:op,row:payload}); var hit=rows().filter(match); hit.forEach(function(r){Object.assign(r,payload)}); return Promise.resolve({data:hit,error:null}).then(res); }
    if(op==='insert'){ __db.writes.push({t:t,op:op,row:payload}); rows().push(payload); return Promise.resolve({data:[payload],error:null}).then(res); }
    return Promise.resolve({data:rows().filter(match),error:null}).then(res); }}; return o;}
window.supabase={createClient:function(){return {
  auth:{getSession:function(){return Promise.resolve({data:{session:{access_token:'TOK',user:{email:'boss@x.com'}}}})},onAuthStateChange:function(){},signOut:function(){return Promise.resolve()}},
  rpc:function(n,a){ __db.rpc.push({n:n,a:a}); if(n==='cc_me') return Promise.resolve({data:{allowed:true,email:'boss@x.com',name:'Boss',level:'owner'}});
    return Promise.resolve({data:[],error:null}); },
  from:q}}};`;

let fails = 0; const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fails++; };
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {}); const page = await browser.newPage(); const calls = [];
page.on('dialog', d => d.accept());
page.on('pageerror', e => { console.log('  PAGE ERROR', e.message); fails++; });
await page.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ contentType: 'text/javascript', body: SUPA_STUB }));
await page.route('https://accounts.google.com/**', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
let hatid = {
  'mike@x.com': { email: 'mike@x.com', role: 'admin', companies: null, active: true, title: 'Supply Chain Manager', schedule_steps: ['approve'], costs_own: false, pickup_site: null,
    positions: [{ p: 'admin', co: null }, { p: 'log_manager', co: null }, { p: 'wh_manager', co: ['CWLI'] }], covering: [] },
  'roy@x.com': { email: 'roy@x.com', role: 'dispatcher', companies: ['CWLI', 'MSSI', 'WCLI'], active: true, title: 'Dispatcher', schedule_steps: [], costs_own: false, pickup_site: null,
    positions: [{ p: 'load_checker', co: ['MSSI', 'WCLI'] }, { p: 'pk_logistics', co: ['MSSI', 'WCLI'] }], covering: [{ p: 'warehouse', co: ['CWLI'], from: 'Hannah Rabo' }] },
};
await page.route('**/functions/v1/job-staff-sync', async r => {
  const req = r.request(); if (req.method() === 'OPTIONS') return r.fulfill({ status: 200, body: 'ok' });
  const b = JSON.parse(req.postData()); calls.push(b);
  if (b.action === 'status') return r.fulfill({ json: { staff: Object.values(hatid) } });
  if (b.action === 'sync') { const row = await page.evaluate(e => __db.tables.jobboard_users.find(u => u.email === e), b.email);
    if (row && row.positions) hatid[b.email] = { ...(hatid[b.email] || { covering: [] }), email: b.email, active: row.active, title: row.title, schedule_steps: row.schedule_steps, costs_own: row.can_see_costs, pickup_site: row.pickup_site, positions: row.positions };
    return r.fulfill({ json: { email: b.email, status: 'updated' } }); }
  if (b.action === 'signer') return r.fulfill({ json: { email: b.email, sig_url: null, passcode: { set: false } } });
  r.fulfill({ status: 400, json: { error: 'Unknown action' } });
});
await page.goto(pathToFileURL(path.resolve('command-center.html')).href + '?tab=hatid');
await page.waitForFunction(() => typeof viewJb === 'function' && TAB === 'jb' && D.jb.length === 3);
await page.waitForTimeout(400);
let rows = await page.locator('tbody tr').allInnerTexts();
const mr = rows.find(t => /mike@x/.test(t)), rr = rows.find(t => /roy@x/.test(t));
ok(/Admin/.test(mr) && /Logistics Manager/.test(mr) && /Warehouse Manager \(CWLI\)/.test(mr), 'list shows Michael\'s three positions, Warehouse Manager (CWLI)');
ok(/in sync/.test(mr), 'Michael matches HATID → "in sync"');
ok(/Load Checker \(MSSI, WCLI\)/.test(rr) && /Covering: Warehouse \(outbound\) \(CWLI\) for Hannah Rabo/.test(rr), 'Roy: Load Checker, plus "Covering … for Hannah Rabo" from HATID');
ok(/in sync/.test(rr), 'a delegation does not make Roy "out of sync"');

// derivation mirrors the database trigger
const dv = await page.evaluate(() => jbDerive([{ p: 'admin', co: null }, { p: 'log_manager', co: null }, { p: 'wh_manager', co: ['CWLI'] }]));
ok(dv.role === 'admin' && dv.companies === null && dv.can_approve_undo && JSON.stringify(dv.pickup_roles) === '["wh_manager"]', 'Michael works out as Admin, all companies, undo approver');
const dh = await page.evaluate(() => jbDerive([{ p: 'scheduler', co: ['CWLI'] }, { p: 'sales_support', co: ['CWLI'] }, { p: 'warehouse', co: ['CWLI'] }, { p: 'load_checker', co: ['CWLI'] }, { p: 'pk_logistics', co: ['CWLI'] }]));
ok(dh.role === 'dispatcher' && JSON.stringify(dh.companies) === '["CWLI"]' && JSON.stringify(dh.pickup_roles) === '["logistics","sales_support","warehouse"]' && dh.pickup_role === 'sales_support' && !dh.posCosts,
  'Hannah works out as office staff, CWLI, three pick-up jobs, no costs');

// Edit Roy: add Warehouse (outbound) for WCLI only
const ri = await page.evaluate(() => D.jb.findIndex(u => u.email === 'roy@x.com'));
await page.evaluate(i => openEd('jb', i), ri); await page.waitForTimeout(150);
let box = page.locator('#jb-' + ri);
ok(await box.locator('.f-posrow').count() === 2, 'Roy\'s form lists 2 positions');
await box.locator('text=+ Add a position').click();
const last = box.locator('.f-posrow').last();
await last.locator('.f-pos').selectOption('warehouse');
await last.locator('.f-pcall').uncheck();
await last.locator('.f-pco[value=WCLI]').check();
ok(/pick-up jobs: Logistics, Warehouse \(outbound\)/.test(await box.locator('.f-possum').innerText()), 'summary updates as positions change');
await page.evaluate(i => saveJb(i), ri); await page.waitForTimeout(500);
let db = await page.evaluate(() => __db), w = db.writes.filter(x => x.op === 'update').pop().row;
ok(JSON.stringify(w.positions) === JSON.stringify([{ p: 'load_checker', co: ['MSSI', 'WCLI'] }, { p: 'warehouse', co: ['WCLI'] }, { p: 'pk_logistics', co: ['MSSI', 'WCLI'] }]), 'save writes the three positions in catalogue order');
ok(w.role === 'dispatcher' && JSON.stringify(w.pickup_roles) === '["logistics","warehouse"]' && w.can_approve_undo === false, '…and the worked-out role / pick-up jobs');
ok(calls.some(c => c.action === 'sync' && c.email === 'roy@x.com'), 'then asks HATID to sync');

// Incomplete row refused
await page.evaluate(i => openEd('jb', i), ri); await page.waitForTimeout(150);
box = page.locator('#jb-' + ri);
await box.locator('text=+ Add a position').click();
const l2 = box.locator('.f-posrow').last(); await l2.locator('.f-pos').selectOption('scheduler'); await l2.locator('.f-pcall').uncheck();
let n0 = db.writes.length; await page.evaluate(i => saveJb(i), ri); await page.waitForTimeout(300);
db = await page.evaluate(() => __db); ok(db.writes.length === n0, 'a position with no company ticked is not saved');
await page.evaluate(() => { ED.jb = null; draw(); });

// Older single-role row: best-guess positions shown, saved only on Save
const oi = await page.evaluate(() => D.jb.findIndex(u => u.email === 'old@x.com'));
await page.evaluate(i => openEd('jb', i), oi); await page.waitForTimeout(150);
box = page.locator('#jb-' + oi);
const guess = await box.locator('.f-pos').evaluateAll(s => s.map(x => x.value));
ok(JSON.stringify(guess) === '["wh_manager","view_only"]', 'older row: positions guessed from role + pick-up job (View only + Warehouse Manager)');
ok(await box.locator('text=older single-role setup').count() === 1, 'older row: says it is a best guess to check');

// Add a temporary person with no position
await page.evaluate(() => openEd('jb', 'add')); await page.waitForTimeout(150);
await page.fill('#jbNewEmail', 'temp@x.com'); await page.fill('#jbNewName', 'Temp');
await page.evaluate(() => { document.querySelector('#jb-new .f-coall').checked = false; jbCoAll(document.querySelector('#jb-new .f-coall')); document.querySelector('#jb-new .f-cos[value=CWLI]').checked = true; });
await page.evaluate(() => addJb()); await page.waitForTimeout(500);
db = await page.evaluate(() => __db); w = db.writes.filter(x => x.op === 'insert').pop()?.row || {};
ok(Array.isArray(w.positions) && w.positions.length === 0 && JSON.stringify(w.companies) === '["CWLI"]' && w.role === 'pickup' && !w.pickup_roles, 'temporary person: no position, CWLI, sees nothing until a delegation');

await browser.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
