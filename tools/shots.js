/* 生成文档用截图：docs/popup*.png、docs/timeline-*.png */
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
const DOCS = path.join(ROOT, 'docs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function json(u){return new Promise((res,rej)=>{http.get(u,(r)=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{try{res(JSON.parse(d))}catch(e){rej(e)}})}).on('error',rej)})}

async function openPage(port, targetId){
  const list = await json(`http://127.0.0.1:${port}/json/list`);
  const info = list.find((t) => t.id === targetId);
  const ws = new WebSocket(info.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const pend = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Runtime.enable'); await send('Page.enable');
  return { ws, send };
}

(async () => {
  fs.mkdirSync(DOCS, { recursive: true });
  const prof = path.join(ROOT, '.chrome-shot');
  const chrome = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    ['--remote-debugging-port=9466', `--user-data-dir=${prof}`, '--enable-unsafe-extension-debugging',
     '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--headless=new',
     '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  let v = null;
  for (let i = 0; i < 60; i++) { await sleep(300); try { v = await json('http://127.0.0.1:9466/json/version'); break; } catch {} }
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const pend = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } });
  const bsend = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const { id: extId } = await bsend('Extensions.loadUnpacked', { path: ROOT });

  /* ---- popup：按内容实际高度出图 ---- */
  for (const dark of [false, true]) {
    const { targetId } = await bsend('Target.createTarget', { url: 'about:blank' });
    await sleep(300);
    const pg = await openPage(9466, targetId);
    await pg.send('Emulation.setDeviceMetricsOverride', { width: 332, height: 600, deviceScaleFactor: 2, mobile: false });
    await pg.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
    await pg.send('Page.navigate', { url: `chrome-extension://${extId}/src/popup.html` });
    await sleep(1500);
    const h = await pg.send('Runtime.evaluate', {
      expression: 'Math.ceil(document.querySelector(".sheet").getBoundingClientRect().height)',
      returnByValue: true,
    });
    const height = h.result.result.value;
    await pg.send('Emulation.setDeviceMetricsOverride', { width: 332, height, deviceScaleFactor: 2, mobile: false });
    await sleep(400);
    const png = await pg.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(DOCS, dark ? 'popup-dark.png' : 'popup.png');
    fs.writeFileSync(file, Buffer.from(png.result.data, 'base64'));
    console.log('wrote', path.basename(file), `332x${height} @2x`);
    pg.ws.close();
  }

  /* ---- 时间线 ---- */
  for (const dark of [false, true]) {
    const { targetId } = await bsend('Target.createTarget', { url: 'about:blank' });
    await sleep(300);
    const pg = await openPage(9466, targetId);
    await pg.send('Emulation.setDeviceMetricsOverride', { width: 600, height: 620, deviceScaleFactor: 2, mobile: false });
    await pg.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
    const body = Buffer.from(fs.readFileSync(path.join(__dirname, 'fixtures', 'timeline.html'), 'utf8')).toString('base64');
    await pg.send('Fetch.enable', { patterns: [{ urlPattern: 'https://x.com/*', requestStage: 'Request' }] });
    pg.ws.addEventListener('message', async (e) => {
      const m = JSON.parse(e.data);
      if (m.method === 'Fetch.requestPaused') {
        const { requestId, request } = m.params;
        if (request.url.startsWith('https://x.com/home'))
          await pg.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }], body });
        else await pg.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      }
    });
    await pg.send('Page.navigate', { url: 'https://x.com/home' });
    for (let i = 0; i < 40; i++) {
      await sleep(400);
      const n = await pg.send('Runtime.evaluate', { expression: `document.querySelectorAll('.dy-box[data-dy-state="done"]').length`, returnByValue: true });
      if (n.result.result.value >= 3) break;
    }
    await sleep(700);
    const png = await pg.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(DOCS, dark ? 'timeline-dark.png' : 'timeline-light.png');
    fs.writeFileSync(file, Buffer.from(png.result.data, 'base64'));
    console.log('wrote', path.basename(file));
    pg.ws.close();
  }

  ws.close(); chrome.kill();
  await sleep(600);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
