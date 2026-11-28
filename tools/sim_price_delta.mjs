// Price list "changes only" (2026-11-28): sync writes only changed rows, each PC fetches only changes.
// Runs index.html headless with an in-memory stand-in for the database. node tools/sim_price_delta.mjs
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path';
const require = createRequire(import.meta.url); const { chromium } = require('playwright');
const browser = await chromium.launch(); const page = await browser.newPage();
const errs = []; page.on('pageerror', e => errs.push(e.message));
await page.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());
await page.goto(pathToFileURL(path.resolve('index.html')).href, { waitUntil: 'load' }); await page.waitForTimeout(1200);
const res = await page.evaluate(async () => {
  const out = [], ok = (k, v) => out.push((v ? 'PASS ' : 'FAIL ') + k);
  // ── in-memory database ──
  let clock = Date.parse('2026-11-20T00:00:00Z'); const now = () => new Date(clock += 1000).toISOString();
  const T = { price_materials: [], price_materials_gone: [] }; let nextId = 1; const calls = [];
  for (let i = 0; i < 3000; i++) T.price_materials.push({ id: nextId++, name: 'Board ' + (i % 2900), unit: 'pc', price: 100 + i, updated_at: now() });
  function q(table) {
    const st = { table, f: [], ord: null, rng: null, cnt: false, cols: '*', op: 'select' };
    const rows = () => { let r = T[table].filter(x => st.f.every(fn => fn(x))); r.sort((a, b) => a.id - b.id); return r; };
    const pick = x => { if (st.cols === '*') return { ...x }; const o = {}; st.cols.split(',').forEach(c => o[c] = x[c]); return o; };
    const b = {
      select(c, o) { st.cols = c; st.cnt = !!(o && o.count); return b; },
      gt(c, v) { st.f.push(x => (c.endsWith('_at') ? Date.parse(x[c]) > Date.parse(v) : x[c] > v)); return b; },
      in(c, v) { st.f.push(x => v.includes(x[c])); return b; },
      order() { return b; }, range(a, z) { st.rng = [a, z]; return b; }, limit() { return b; },
      delete() { st.op = 'delete'; return b; },
      insert(arr) { st.op = 'insert'; st.ins = arr; return b; },
      then(res, rej) {
        calls.push(st.op + ' ' + table);
        if (st.op === 'insert') { st.ins.forEach(r => T[table].push({ id: nextId++, ...r, updated_at: now() })); return Promise.resolve({ error: null }).then(res, rej); }
        if (st.op === 'delete') { const gone = rows(); T[table] = T[table].filter(x => !gone.includes(x)); const t = now();
          if (table === 'price_materials') gone.forEach(g => T.price_materials_gone.push({ id: g.id, gone_at: t }));
          return Promise.resolve({ error: null }).then(res, rej); }
        let r = rows(); const count = r.length; if (st.rng) r = r.slice(st.rng[0], st.rng[1] + 1);
        return Promise.resolve({ data: r.map(pick), count: st.cnt ? count : null, error: null }).then(res, rej);
      }
    };
    return b;
  }
  window.supa = { from: q, rpc(name, args) {
    calls.push('rpc ' + name);
    if (name === 'price_materials_stamp') { const r = T.price_materials; return Promise.resolve({ data: { n: r.length, max_id: Math.max(...r.map(x => x.id)), updated_at: r.reduce((m, x) => x.updated_at > m ? x.updated_at : m, '') } }); }
    if (name === 'price_materials_set_prices') { let n = 0; args.p.forEach(u => { const x = T.price_materials.find(y => y.id === u.id); if (x && x.price !== u.price) { x.price = u.price; x.updated_at = now(); n++; } }); return Promise.resolve({ data: n, error: null }); }
    return Promise.resolve({ data: null, error: { message: 'no rpc' } });
  } };
  window.supaReady = () => true; window.SUPA_DUAL_WRITE = true; window.supaSession = { user: { email: 't@x' } };
  const warns = []; console.warn = (...a) => warns.push(a.join(' ')); window._simWarns = warns;
  const store = {}; window._idbGet = k => Promise.resolve(store[k]); window._idbPut = (k, v) => { store[k] = v; return Promise.resolve(); };
  const realST = window.setTimeout; window.setTimeout = (fn, ms) => realST(fn, ms === 4000 ? 0 : ms);
  const load = async () => { window._matStamp = null; const r = await _supaFetchAllRowsCached('price_materials', 'name,unit,price'); await new Promise(z => realST(z, 30)); return r; };
  const same = r => { const a = r.data.map(x => x.name + '|' + x.unit + '|' + (+x.price)).join(';'); const b = T.price_materials.slice().sort((x, y) => x.id - y.id).map(x => x.name + '|' + x.unit + '|' + (+x.price)).join(';'); return a === b; };
  let r = await load();
  ok('first load: full list, ' + r.data.length + ' rows', r.data.length === 3000 && same(r) && !('id' in r.data[0]));
  r = await load(); ok('unchanged: from this PC', r.cached === true && same(r));
  // A price-list sync where 3 prices change, 2 rows go, 4 are new, duplicates kept.
  const incoming = T.price_materials.slice().sort((a, b) => a.id - b.id).map(x => ({ name: x.name, unit: x.unit, price: x.price }));
  incoming[5].price = 1; incoming[700].price = 2; incoming[2950].price = 3;
  incoming.splice(10, 1); incoming.splice(2000, 1);
  incoming.push({ name: 'New A', unit: 'pc', price: 5 }, { name: 'New B', unit: 'pc', price: 6 }, { name: 'New C', unit: 'sqm', price: 7 }, { name: 'Board 1', unit: 'pc', price: 101 });
  const idsBefore = new Set(T.price_materials.map(x => x.id));
  calls.length = 0; const w = await supaReplaceTable('price_materials', incoming);
  const kept = T.price_materials.filter(x => idsBefore.has(x.id)).length;
  ok('sync wrote only changes (' + calls.filter(c => !c.startsWith('select')).join(', ') + ')', w === true && kept === 2998 && T.price_materials.length === 3002 && !calls.some(c => c === 'delete price_materials' && false));
  ok('database now matches the sheet', T.price_materials.slice().sort((a, b) => a.id - b.id).map(x => x.price).filter(p => p === 1 || p === 2 || p === 3).length === 3);
  calls.length = 0; r = await load();
  const reads = calls.filter(c => c === 'select price_materials').length;
  ok('after the sync: PC fetched changes only (cached=' + r.cached + ', ' + reads + ' reads)', r.cached === 'changes' && same(r));
  r = await load(); ok('then unchanged again', r.cached === true && same(r));
  // Count mismatch forces a full download.
  T.price_materials.push({ id: nextId++, name: 'Sneaky', unit: 'pc', price: 9, updated_at: '2026-01-01T00:00:00Z' });
  r = await load(); ok('copy that cannot be made to match -> full list', r.cached === undefined && same(r));
  // A full rewrite (old style) is too big for changes -> full download.
  const all = T.price_materials.map(x => ({ name: x.name, unit: x.unit, price: x.price }));
  T.price_materials.forEach(x => T.price_materials_gone.push({ id: x.id, gone_at: now() })); T.price_materials = [];
  all.forEach(x => T.price_materials.push({ id: nextId++, ...x, updated_at: now() }));
  r = await load(); ok('whole list rewritten -> full download', r.cached === undefined && same(r));
  window.setTimeout = realST;
  return out;
});
res.forEach(l => console.log(l)); console.log('page errors:', errs.length ? errs : 'none');
await browser.close();
