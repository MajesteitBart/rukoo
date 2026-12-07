// Serves voice/ui on 127.0.0.1, so the pages run outside Tauri with their mocks (ES modules and fetch don't work from file://),
// and launches the bare Electron app (electron-main.js) that check.js and screenshots.js drive through Playwright.
//   node voice/ui/dev/serve.js [port]   then open http://127.0.0.1:<port>/settings.html?mock=1&page=meetings&theme=dark&lang=nl
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8' };
function start(port = 0) {
  const server = http.createServer((req, res) => {
    const file = path.normalize(path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname)));
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
async function launch(args = []) {
  const { _electron: electron } = require('@playwright/test');
  const server = await start(0);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: [path.join(__dirname, 'electron-main.js'), ...args], env });
  const close = async () => { await app.close(); server.close(); };
  const page = await app.firstWindow().catch((error) => close().then(() => { throw error; }));
  const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  return { app, page, size, close, base: `http://127.0.0.1:${server.address().port}/` };
}
module.exports = { start, launch };
if (require.main === module)
  start(Number(process.argv[2]) || 0).then((server) => {
    const { port } = server.address();
    console.log(`Rukoo Voice UI on http://127.0.0.1:${port}/\n  http://127.0.0.1:${port}/dev/gallery.html\n  http://127.0.0.1:${port}/settings.html?mock=1`);
  });
