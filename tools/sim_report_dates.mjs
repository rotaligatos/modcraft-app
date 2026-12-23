// Reports date boxes, by keyboard as a person types: the dates stay as typed and every tab follows them. Network blocked, sample data.
// node tools/sim_report_dates.mjs [screenshot.png]
import { createRequire } from 'module'; import { pathToFileURL } from 'url'; import path from 'path';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch(); const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, timezoneId: 'Asia/Manila', locale: 'en-US' });
page.setDefaultTimeout(6000);
const errs = []; let bad = 0;
const chk = (l, ok, got) => { if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + l + (ok ? '' : ' — got ' + JSON.stringify(got))); };
page.on('pageerror', e => errs.push(e.message));
await page.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());
await page.clock.install({ time: new Date('2026-12-23T10:00:00+08:00') });
await page.goto(pathToFileURL(path.resolve('index.html')).href, { waitUntil: 'load' }); await page.clock.runFor(1500);
await page.evaluate(() => {
  gUser = { email: 'a@x.example', name: 'Admin' }; currentRole = 'Admin'; currentUserCompany = 'World Class Laminate, Inc.'; ACC_KEYS.forEach(k => currentUserAcc[k] = true);
  sheetUsers = ['Ana', 'Ben'].map(n => ({ name: n, email: n + '@x.example', pos: 'Staff', active: true, includeKpi: true, company: 'Module System and Services, Inc.' }));
  const st = ['FQ Approved', 'IQ Awaiting Client Approval', 'Declined', 'Draft', 'IQ Locked', 'FQ Approved', 'IQ Awaiting Client Approval'];
  dirData = []; pendingOrders = []; let n = 0;
  for (let m = 6; m <= 12; m++) for (let i = 0; i < 6 + m; i++) {
    const iso = new Date(Date.UTC(2026, m - 1, 1 + i, 3)).toISOString(), s = st[(i + m) % 7], later = new Date(Date.UTC(2026, m - 1, 2 + i, 3)).toISOString(); n++;
    const id = 'QT-W' + String(n).padStart(8, '0');
    dirData.push({ id, baseSerial: id, created: iso, client: 'Client ' + n % 5, value: 1000 * m + i * 100, user: i % 2 ? 'Ana' : 'Ben', status: s, company: 'World Class Laminate, Inc.', updatedAt: later, initLockedAt: later, leadSource: i % 2 ? 'Facebook Ads' : 'Instagram', clientApprovedAt: s === 'FQ Approved' ? later : '', clientApproved: s === 'FQ Approved', finalLockedAt: s === 'FQ Approved' ? later : '', sourceOrder: '' });
  }
  ordersLoaded = true; document.getElementById('login-overlay').style.display = 'none'; navigate('reports');
});
await page.clock.runFor(500);
const v = async (a, b) => (await page.evaluate(([a, b]) => [el(a).value, el(b).value], [a, b])).join();
const type = async (id, t) => { await page.focus('#' + id); await page.keyboard.type(t, { delay: 0 }); await page.clock.runFor(700); };
const T = t => page.evaluate(t => { setRepTab(t); }, t).then(() => page.clock.runFor(400));
const made = (f, t) => page.evaluate(([f, t]) => dirData.filter(e => e.created.slice(0, 10) >= f && e.created.slice(0, 10) <= t).length, [f, t]);
const total = () => page.evaluate(() => +el('rep-ov-kpis').querySelector('.val').textContent);

await type('rep-from', '10012026'); chk('Overview: From typed', await v('rep-from', 'rep-to') === '2026-10-01,', await v('rep-from', 'rep-to'));
await type('rep-to', '10312026'); chk('Overview: To typed', await v('rep-from', 'rep-to') === '2026-10-01,2026-10-31', await v('rep-from', 'rep-to'));
chk('Overview: total is October only', await total() === await made('2026-10-01', '2026-10-31'), await total());
const texts = {}; const TABS = { user: 'user-kpi-tbl', projects: 'proj-tbl', archive: 'arch-tbl', export: 'rep-export', trend: 'rep-trend' };
const grab = async () => { const o = {}; for (const t in TABS) { await T(t); o[t] = await page.evaluate(id => { const x = el(id); return x.innerText + [...x.querySelectorAll('canvas')].map(c => c.toDataURL().length).join(); }, TABS[t]); } await T('overview'); return o; };
const oct = await grab();
await type('rep-from', '11012026'); await type('rep-to', '11302026');
chk('next month: From first, then To, both stay', await v('rep-from', 'rep-to') === '2026-11-01,2026-11-30', await v('rep-from', 'rep-to'));
chk('Overview: total is November only', await total() === await made('2026-11-01', '2026-11-30'), await total());
const nov = await grab(); for (const t in TABS) chk(t + ' follows the dates', oct[t] !== nov[t], (nov[t] || '').slice(0, 80));
await type('rep-from', '12202026'); await page.focus('#rep-co'); await page.clock.runFor(700);
chk('left the wrong way round: figures stay on November', await v('rep-from', 'rep-to') === '2026-12-20,2026-11-30' && await total() === await made('2026-11-01', '2026-11-30'), await v('rep-from', 'rep-to'));
await type('rep-from', '11302026'); await type('rep-to', '12202026');
await page.focus('#rep-to'); await page.keyboard.press('Backspace'); await page.clock.runFor(200);
await page.focus('#rep-co'); await page.clock.runFor(700); chk('a half date left behind counts as no date', await total() === await made('2026-11-30', '2027-01-01'), await total());

await page.evaluate(() => { const e = dirData[0]; e._c = e.created; e.created = '2026-09-30T22:00:00.000Z'; }); await page.click('#rep-filter-clear'); await type('rep-from', '10012026'); await type('rep-to', '10012026');
chk('a quotation made 1 October, 6 AM counts on 1 October', await total() === 2, await total());
await T('projects'); chk('and the tracker says so', /2026-10-01[\s\S]*2026-10-01/.test(await page.evaluate(() => el('proj-tbl').innerText)), 0);
await page.evaluate(() => { const e = dirData[0]; e.created = e._c; }); await T('leadsrc'); const lead = () => page.evaluate(() => +el('rep-leadsrc').querySelector('.val').textContent);
await type('leadsrc-from', '10012026'); await type('leadsrc-to', '10312026');
chk('Lead source: both typed', await v('leadsrc-from', 'leadsrc-to') === '2026-10-01,2026-10-31', await v('leadsrc-from', 'leadsrc-to'));
chk('Lead source: October only', await lead() === await made('2026-10-01', '2026-10-31'), await lead());
await page.click('#rep-leadsrc button:has-text("Clear")'); await page.clock.runFor(200);
chk('Lead source: Clear', await v('leadsrc-from', 'leadsrc-to') === ',' && await lead() === await made('2026-01-01', '2026-12-31'), await lead());
await T('costrep'); await type('cr-from', '10012026'); await type('cr-to', '10312026');
const cr = await page.evaluate(() => parseInt(el('cr-list').innerText)); chk('Cost report: both typed, October only', await v('cr-from', 'cr-to') === '2026-10-01,2026-10-31' && cr === await made('2026-10-01', '2026-10-31'), cr);
chk('no page errors', !errs.length, errs);
if (process.argv[2]) { await T('leadsrc'); await page.screenshot({ path: process.argv[2] }); }
console.log(bad ? 'RESULT: FAIL ' + bad : 'RESULT: PASS'); await browser.close(); process.exit(bad ? 1 : 0);
