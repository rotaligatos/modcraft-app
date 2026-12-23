// Dashboard date range: every card follows the dates, and typing a date never throws the range away. Network blocked, sample data.
// node tools/sim_dash_dates.mjs [screenshot.png]
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, timezoneId: 'Asia/Manila', locale: 'en-US' });
page.setDefaultTimeout(6000);
const errs = []; let bad = 0; const V = process.env.V;
const chk = (l, ok, got) => { if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + l + (ok ? '' : ' — got ' + JSON.stringify(got))); };
page.on('pageerror', e => errs.push(e.message));
await page.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());
await page.clock.install({ time: new Date('2026-12-23T06:30:00+08:00') });
await page.goto(pathToFileURL(path.resolve('index.html')).href, { waitUntil: 'load' }); await page.clock.runFor(1500);
await page.evaluate(() => {
  gUser = { email: 'a@x.example', name: 'Admin' }; currentRole = 'Admin'; currentUserCompany = 'World Class Laminate, Inc.';
  ACC_KEYS.forEach(k => currentUserAcc[k] = true);
  sheetUsers = ['Ana', 'Ben'].map(n => ({ name: n, email: n + '@x.example', pos: 'Staff', active: true, includeKpi: true, company: 'Module System and Services, Inc.' }));
  const st = ['FQ Approved', 'IQ Awaiting Client Approval', 'Declined', 'Draft', 'IQ Locked', 'FQ Approved', 'IQ Awaiting Client Approval'];
  dirData = []; pendingOrders = []; let n = 0;
  for (let m = 6; m <= 12; m++) for (let i = 0; i < 6 + m; i++) {
    const d = new Date(Date.UTC(2026, m - 1, 1 + i, 3)), s = st[(i + m) % 7], iso = d.toISOString(), later = new Date(+d + 864e5).toISOString(); n++;
    const id = 'QT-W' + String(n).padStart(8, '0');
    dirData.push({ id, baseSerial: id, created: iso, client: 'Client ' + n % 5, value: 1000 * m + i * 100, user: i % 2 ? 'Ana' : 'Ben', status: s, company: i % 3 ? 'World Class Laminate, Inc.' : 'Cebu World Laminate, Inc.', updatedAt: later, initLockedAt: later, clientApprovedAt: s === 'FQ Approved' ? later : '', clientApproved: s === 'FQ Approved', finalLockedAt: s === 'FQ Approved' ? later : '', sourceOrder: '' });
    if (i % 2) pendingOrders.push({ id: String(9000 + n), status: i % 3 ? 'Done' : 'Pending', receivedAt: iso, sentAt: i % 3 ? later : '', quotSerial: i % 3 ? id : '', sourceCompany: 'World Class Laminate, Inc.', kind: 'Wufoo' });
  }
  _dirLoadedAt = Date.now(); ordersLoaded = true;
  dashLayout = DASH_CAT.filter(d => !d.roles).map(d => ({ id: d.id, w: d.size[0], h: d.size[1] }));
  document.getElementById('login-overlay').style.display = 'none'; renderDashboard();
});
const cards = () => page.evaluate(() => { const o = {}; document.querySelectorAll('#dash-grid .dw').forEach(c => { let t = c.innerText.replace(/\s+/g, ' '); const cv = c.querySelector('canvas'); if (cv) t += cv.toDataURL().length + ':' + cv.toDataURL().slice(-400); o[c.dataset.id] = t; }); o.label = document.getElementById('dash-period-label').textContent; return o; });
const vals = () => page.evaluate(() => [el('dash-from').value, el('dash-to').value]);
chk('opens on 1 January to today, Philippine date', (await vals()).join() === '2026-01-01,2026-12-23', await vals());
const all = await cards(); if (V) console.log(all);
const set = async (f, t) => { await page.fill('#dash-from', f); await page.fill('#dash-to', t); await page.dispatchEvent('#dash-to', 'change'); await page.clock.runFor(1500); };
await set('2026-10-01', '2026-10-31'); const oct = await cards(); if (V) console.log(oct);
await set('2026-11-01', '2026-11-30'); const nov = await cards();
const same = Object.keys(all).filter(k => all[k] === oct[k] || oct[k] === nov[k]);
chk('every card follows the dates (expiring and followed are about today)', !same.filter(k => !['kpi-exp', 'followed', 'revisions', 'ageing', 'kpi-arch', 'breach'].includes(k)).length, same);
chk('archived, ageing and SLA follow them too', ['kpi-arch', 'ageing', 'breach'].every(k => all[k] !== oct[k]), same);
// By keyboard, as a person does it: 10/31 -> month 11 passes through 11/31, which is no date.
await set('2026-10-01', '2026-10-31');
await page.focus('#dash-to'); await page.keyboard.type('11302026', { delay: 0 }); await page.clock.runFor(1500);
chk('typing 11/30/2026 over 10/31/2026 gives that date', (await vals()).join() === '2026-10-01,2026-11-30', await vals());
await set('2026-10-31', '2026-12-23');
await page.focus('#dash-from'); await page.keyboard.type('11152026', { delay: 0 }); await page.clock.runFor(1500);
chk('typing 11/15/2026 over 10/31/2026 (From) gives that date', (await vals()).join() === '2026-11-15,2026-12-23', await vals());
await page.focus('#dash-from'); await page.keyboard.press('Backspace'); await page.clock.runFor(200);
chk('a half-typed date changes nothing yet', (await vals())[1] === '2026-12-23' && (await page.evaluate(() => el('dash-period-label').textContent)) === 'Performance overview · Nov 15, 2026 to Dec 23, 2026', await vals());
await page.focus('#dash-co'); await page.clock.runFor(200);
chk('left blank, it goes back to 1 January', (await vals())[0] === '2026-01-01', await vals());
await set('2026-10-01', '2026-10-31');
await page.evaluate(() => { const e = dirData.find(x => x.status === 'FQ Approved'); e.clientApprovedAt = '2026-11-30T22:00:00.000Z'; }); await set('2026-12-01', '2026-12-01');
chk('approved 1 December, 6 AM: won on 1 December', /1 won/.test((await cards())['kpi-conv']) || /2 won/.test((await cards())['kpi-conv']), (await cards())['kpi-conv']);
const keep = (await cards())['kpi-total']; await page.fill('#dash-from', '2026-12-10'); await page.focus('#dash-co'); await page.clock.runFor(700);
chk('start after the end: figures and dates in use stay, box is red', (await cards())['kpi-total'] === keep && /Dec 1, 2026 to Dec 1/.test((await cards()).label) && await page.evaluate(() => !!el('dash-from').style.boxShadow), await cards().then(c => c.label));
await page.fill('#dash-to', '2026-12-23'); await set('2026-10-01', '2026-12-31'); await set('2026-10-01', '2026-10-31');
const fresh = await page.evaluate(async () => { const n = +el('kpi-total').textContent; window.gToken = gToken = 't'; let calls = 0; window.sheetsGet = r => { calls++; return Promise.resolve({ values: [['h'], ...dirData.slice(0, 80).map(e => [e.id, e.created, e.client, '', '', e.status, String(e.value), e.user])] }); }; _healStrayQuotHeaderRows = () => {}; _loadDirOptLines = () => {}; _dirLoadedAt = Date.now() - 60000; renderDashboard(); renderDashboard(); await Promise.resolve(); await new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); }); return { calls, rows: dirData.length, n, now: +el('kpi-total').textContent }; });
chk('an old list is read again, once', fresh.calls === 1 && fresh.rows === 80 && fresh.now > 0, fresh);
chk('no page errors', !errs.length, errs);
if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
console.log(bad ? 'RESULT: FAIL ' + bad : 'RESULT: PASS'); await browser.close(); process.exit(bad ? 1 : 0);
