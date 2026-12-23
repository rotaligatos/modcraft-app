// Orders page "Received" dates, by keyboard as a person types. Network blocked, sample data.
// node tools/sim_order_dates.mjs [path to index.html]
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, timezoneId: 'Asia/Manila', locale: 'en-US' });
page.setDefaultTimeout(6000);
const errs = []; let bad = 0;
const chk = (l, ok, got) => { if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + l + (ok ? '' : ' — got ' + JSON.stringify(got))); };
page.on('pageerror', e => errs.push(e.message));
await page.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());
await page.clock.install({ time: new Date('2026-12-23T10:00:00+08:00') });
await page.goto(pathToFileURL(path.resolve(process.argv[2] || 'index.html')).href, { waitUntil: 'load' }); await page.clock.runFor(1500);
await page.evaluate(() => {
  gUser = { email: 'a@x.example', name: 'Admin' }; currentRole = 'Admin'; currentUserCompany = 'World Class Laminate, Inc.'; ACC_KEYS.forEach(k => currentUserAcc[k] = true);
  pendingOrders = []; let n = 0;
  for (const m of ['10', '11', '12']) for (let d = 1; d <= 20; d++) pendingOrders.push({ id: String(9000 + n++), status: d % 2 ? 'Pending' : 'Done', receivedAt: new Date(`2026-${m}-${String(d).padStart(2, '0')}T${d === 1 ? '06:00' : '13:00'}:00+08:00`).toISOString(), sentAt: d % 2 ? '' : new Date().toISOString(), quotSerial: '', clientName: 'Client ' + d, sourceCompany: 'World Class Laminate, Inc.', kind: 'Wufoo', attachments: [], pauseHistory: [] });
  ordersLoaded = true; document.getElementById('login-overlay').style.display = 'none'; navigate('orders'); setOrdersTab('new');
  el('orders-handler').value = ''; renderOrders();
  window._draws = 0; const r = renderOrders; renderOrders = function () { _draws++; return r.apply(this, arguments); };
});
const st = () => page.evaluate(() => ({ v: el('orders-from').value + ',' + el('orders-to').value, list: el('orders-wrap').querySelectorAll('.card').length, tab: +(el('orders-tabs').querySelector('button span') || { textContent: 0 }).textContent, first: /#9000\b/.test(el('orders-wrap').innerText), draws: _draws }));
const type = async (id, t) => { await page.evaluate(() => { _draws = 0; }); await page.focus('#' + id); await page.keyboard.type(t, { delay: 0 }); await page.clock.runFor(700); };
const away = async () => { await page.focus('#orders-search'); await page.clock.runFor(200); };
chk('no dates: all new orders', (await st()).list === 30, await st());
await type('orders-from', '10012026'); let s = await st(); chk('typing the first date redraws once, not on every key', s.draws <= 1, s);
await type('orders-to', '10312026'); s = await st(); chk('October: dates stay, list and tab count agree', s.v === '2026-10-01,2026-10-31' && s.list === 10 && s.tab === 10, s);
chk('an order received 1 October, 6 AM is in October', s.first, s);
await type('orders-from', '11012026'); await type('orders-to', '11302026'); await away(); s = await st();
chk('then November', s.v === '2026-11-01,2026-11-30' && s.list === 10 && s.tab === 10, s);
await type('orders-from', '12052026'); s = await st(); chk('start after the end is not used: November stays', s.list === 10 && s.tab === 10 && s.draws === 0, s);
await away(); s = await st(); chk('left that way: nothing reordered, marked red', s.v === '2026-12-05,2026-11-30' && s.list === 10 && await page.evaluate(() => !!el('orders-to').style.boxShadow && /start date is after/.test(document.body.innerText)), s);
await type('orders-to', '12102026'); s = await st(); chk('corrected: used, red gone', s.list === 3 && s.tab === 3 && await page.evaluate(() => !el('orders-to').style.boxShadow && el('orders-to').min === '2026-12-05'), s);
await away(); await page.focus('#orders-to'); for (const k of '11152026') { await page.keyboard.type(k); await page.clock.runFor(700); } await page.focus('#orders-from'); for (const k of '11012026') { await page.keyboard.type(k); await page.clock.runFor(700); } s = await st();
chk('typed slowly, a pause after every key', s.v === '2026-11-01,2026-11-15' && s.list === 8, s);
await page.evaluate(() => { clearOrdersFilters(); el('orders-handler').value = '__me'; renderOrders(); }); s = await st();
chk('My orders on New: list equals the tab count', s.list === s.tab, s);
chk('no page errors', !errs.length, errs);
console.log(bad ? 'RESULT: FAIL ' + bad : 'RESULT: PASS'); await browser.close(); process.exit(bad ? 1 : 0);
