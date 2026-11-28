// Tests app-sw.js against a local server that mimics GitHub Pages. Run from the repo root: node tools/sim_app_sw.mjs
// Tests app-sw.js on a local server that mimics GitHub Pages (/modcraft-app/ prefix, Last-Modified, 304s).
import http from 'http'; import fs from 'fs'; import path from 'path'; import { createRequire } from 'module';
const REPO = process.cwd().split(path.sep).join('/');
const require = createRequire(REPO + '/package.json'); const { chromium } = require('playwright');
let mode = 'ok', delayMs = 0, version = 1, lm = new Date(Date.now() - 3600e3).toUTCString();
const page = n => `<!doctype html><title>v${n}</title><body>APP v${n}<script src="./holiday-theme.js"></script></body>`;
const srv = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x'); let p = u.pathname.replace(/^\/modcraft-app\//, '');
  if (mode === 'down' && p !== 'register.html') { r.socket.destroy(); return; }
  const send = (body, type) => setTimeout(() => {
    if (q.headers['if-modified-since'] === lm && p === '') { r.writeHead(304); return r.end(); }
    r.writeHead(200, { 'Content-Type': type, 'Last-Modified': lm }); r.end(body);
  }, p === '' || p === 'index.html' ? delayMs : 0);
  if (p === '' || p === 'index.html') return send(page(version), 'text/html');
  if (p === 'register.html') return send('<!doctype html><body>reg', 'text/html');
  if (p === 'hatid.html') return send('HATID-LIVE', 'text/html');
  const f = path.join(REPO, p);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) return send(fs.readFileSync(f), p.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
  r.writeHead(404); r.end();
});
await new Promise(r => srv.listen(8787, r));
const B = 'http://localhost:8787/modcraft-app/';
const br = await chromium.launch(); const ctx = await br.newContext(); const pg = await ctx.newPage();
const out = (k, v) => console.log((v ? 'PASS ' : 'FAIL ') + k);
await pg.goto(B + 'register.html');
await pg.evaluate(async () => { await navigator.serviceWorker.register('./app-sw.js', { scope: './' }); await navigator.serviceWorker.ready; });
await pg.goto(B); await pg.waitForTimeout(500);
out('online load served v1', (await pg.content()).includes('APP v1'));
out('page controlled by worker', await pg.evaluate(() => !!navigator.serviceWorker.controller));
const keys = await pg.evaluate(async () => (await (await caches.open('modcraft-app-v1')).keys()).map(k => new URL(k.url).pathname));
out('index + holiday-theme kept: ' + keys.join(','), keys.includes('/modcraft-app/index.html') && keys.includes('/modcraft-app/holiday-theme.js'));
mode = 'down'; await pg.goto(B + '?fs=1');
out('line down -> opens from copy', (await pg.content()).includes('APP v1'));
out('copy keeps Last-Modified', await pg.evaluate(lm0 => Date.parse(document.lastModified) === Date.parse(lm0), lm));
await pg.goto(B + 'hatid.html').catch(() => {});
out('other page not served from copy', !(await pg.content()).includes('APP v'));
mode = 'ok'; delayMs = 10000; let t = Date.now(); await pg.goto(B); const dt = Date.now() - t;
out('slow line -> copy within ~6s (' + dt + 'ms)', (await pg.content()).includes('APP v1') && dt < 8500);
delayMs = 0; await pg.waitForTimeout(4000);
version = 2; lm = new Date().toUTCString(); await pg.goto(B);
out('new version online -> shows v2', (await pg.content()).includes('APP v2'));
mode = 'down'; await pg.goto(B);
out('copy refreshed to v2', (await pg.content()).includes('APP v2'));
mode = 'ok'; version = 3; lm = new Date(Date.now() + 1000).toUTCString(); delayMs = 9000;
t = Date.now(); await pg.goto(B + '?cb=' + Date.now());
out('reload for new version waits for network -> v3 (' + (Date.now() - t) + 'ms)', (await pg.content()).includes('APP v3'));
delayMs = 0; await pg.goto(B + '?code=abc');
out('sign-in callback goes to network', (await pg.content()).includes('APP v3'));
await br.close(); srv.close();
