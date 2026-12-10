/* 真实 Chrome 端到端测试
 *
 * 关键约束（Chrome 158 起）：
 *   --load-extension / --disable-extensions-except 在正式版 Chrome 已被忽略，
 *   解压扩展必须通过 CDP 的 Extensions.loadUnpacked 安装（需
 *   --enable-unsafe-extension-debugging）。
 *
 * 流程：
 *   1. 启动 Chrome（不依赖 --load-extension）
 *   2. Extensions.loadUnpacked 装入本目录
 *   3. Fetch 拦截把 https://x.com/home 换成 fixtures/timeline.html，
 *      这样 content script 真的按 manifest matches 注入，页面本身不含任何扩展代码
 *   4. 断言：注入 / 跳过中文 / 三态切换 / 折叠 / 缓存 / popup UI
 */
const { spawn, execSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '..');
const PORT = 9333;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROFILE = path.join(ROOT, '.chrome-e2e');
const FIXTURE = path.join(__dirname, 'fixtures', 'timeline.html');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- CDP ---------- */
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
        return;
      }
      if (msg.method && this.handlers.has(msg.method)) this.handlers.get(msg.method)(msg.params);
    });
  }
  on(method, fn) {
    this.handlers.set(method, fn);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`timeout: ${method}`));
        }
      }, 20000);
    });
  }
  async evaluate(expr) {
    const r = await this.send('Runtime.evaluate', {
      expression: `(async () => { ${expr} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
    return r.result.value;
  }
}

/** 页面级连接：开 Runtime/Page */
async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  const cdp = new CDP(ws);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  return { cdp, ws };
}

/** 浏览器级连接：只有 Target/Domain 命令，没有 Runtime */
async function connectBrowser(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  return { cdp: new CDP(ws), ws };
}

function json(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let d = '';
        res.on('data', (c) => (d += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(d));
          } catch (e) {
            reject(e);
          }
        });
      })
      .on('error', reject);
  });
}

/** manifest.key 决定扩展 ID：公钥 DER 的 SHA-256 前 16 字节，每字节拆成两个 a–p 字母 */
function idFromManifest() {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  if (!manifest.key) return null;
  const hash = crypto.createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest();
  return [...hash.subarray(0, 16)]
    .map((b) => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15)))
    .join('');
}

/** 把 https://x.com/home 的响应替换成 fixture，content script 因此能按 matches 注入。
 *  注意：拦截到的 Document 请求 resourceType 可能是 undefined，不能用它判断，
 *  否则主文档会被 failRequest 掉，页面空白。 */
async function interceptX(cdp) {
  await cdp.send('Fetch.enable', {
    patterns: [{ urlPattern: 'https://x.com/*', requestStage: 'Request' }],
  });
  const html = fs.readFileSync(FIXTURE, 'utf8');
  const body = Buffer.from(html, 'utf8').toString('base64');
  cdp.on('Fetch.requestPaused', async (params) => {
    const { requestId, request } = params;
    if (request.url.startsWith('https://x.com/home')) {
      await cdp.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 200,
        responseHeaders: [
          { name: 'Content-Type', value: 'text/html; charset=utf-8' },
          { name: 'Cache-Control', value: 'no-store' },
        ],
        body,
      });
    } else {
      await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    }
  });
}

async function main() {
  if (fs.existsSync(PROFILE)) fs.rmSync(PROFILE, { recursive: true, force: true });

  const chrome = spawn(
    CHROME,
    [
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${PROFILE}`,
      '--enable-unsafe-extension-debugging',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--headless=new',
      '--hide-scrollbars',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  let version = null;
  for (let i = 0; i < 50; i++) {
    await sleep(300);
    try {
      version = await json(`http://127.0.0.1:${PORT}/json/version`);
      break;
    } catch {}
  }
  if (!version) throw new Error('Chrome 调试端口未就绪');
  console.log('浏览器:', version.Browser);

  /* ---- 安装扩展 ---- */
  const browser = await connectBrowser(version.webSocketDebuggerUrl);
  const loaded = await browser.cdp.send('Extensions.loadUnpacked', { path: ROOT });
  const extId = loaded.id || idFromManifest();
  console.log('扩展 ID:', extId);
  if (idFromManifest() && loaded.id !== idFromManifest()) {
    throw new Error(`扩展 ID 与 manifest.key 不一致: ${loaded.id} vs ${idFromManifest()}`);
  }

  /* ---- 打开被拦截的 x.com ---- */
  const { targetId } = await browser.cdp.send('Target.createTarget', { url: 'about:blank' });
  await sleep(400);
  const targets = await json(`http://127.0.0.1:${PORT}/json/list`);
  const pageInfo = targets.find((t) => t.id === targetId);
  const page = await connect(pageInfo.webSocketDebuggerUrl);
  await interceptX(page.cdp);

  await page.cdp.send('Page.navigate', { url: 'https://x.com/home' });

  // 等 fixture 与扩展注入
  let ready = false;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    try {
      const n = await page.cdp.evaluate(
        `return document.querySelectorAll('.dy-box[data-dy-state="done"]').length;`
      );
      if (n >= 3) {
        ready = true;
        break;
      }
    } catch {}
  }
  console.log('扩展注入就绪:', ready);

  const snapshot = await page.cdp.evaluate(`
    const sources = [...document.querySelectorAll('article div.text-body.font-normal.text-primary[dir="auto"]')];
    return {
      url: location.href,
      mode: document.documentElement.getAttribute('data-dy-mode'),
      boxes: document.querySelectorAll('.dy-box').length,
      done: document.querySelectorAll('.dy-box[data-dy-state="done"]').length,
      rows: sources.map((el) => {
        const box = el.nextElementSibling && el.nextElementSibling.classList.contains('dy-box')
          ? el.nextElementSibling : null;
        return {
          src: el.textContent.slice(0, 34).replace(/\\n/g, ' / '),
          state: box ? box.dataset.dyState : 'none',
          zh: box ? (box.querySelector('.dy-text').textContent || '').slice(0, 34) : '',
        };
      }),
    };
  `);
  console.log('模式:', snapshot.mode, '| 译文框:', snapshot.boxes, '| 完成:', snapshot.done);
  console.table(snapshot.rows);

  /* ---- popup（真实扩展页面）驱动模式切换 ---- */
  const popupTarget = await browser.cdp.send('Target.createTarget', {
    url: `chrome-extension://${extId}/src/popup.html`,
  });
  await sleep(1200);
  const list2 = await json(`http://127.0.0.1:${PORT}/json/list`);
  const popupInfo = list2.find((t) => t.id === popupTarget.targetId);
  if (!popupInfo) throw new Error('popup 未打开');
  const popup = await connect(popupInfo.webSocketDebuggerUrl);

  const popupDoc = await popup.cdp.evaluate(
    `return { href: location.href, buttons: document.querySelectorAll('.segmented button').length };`
  );
  if (popupDoc.href !== `chrome-extension://${extId}/src/popup.html`) {
    throw new Error(`popup 打开失败: ${popupDoc.href}`);
  }

  const setMode = async (mode) => {
    await popup.cdp.evaluate(`
      const btn = document.querySelector('.segmented button[data-mode="${mode}"]');
      if (!btn) throw new Error('no button ${mode}');
      btn.click();
      await new Promise((r) => setTimeout(r, 150));
      return true;
    `);
    await sleep(600);
    return page.cdp.evaluate(`return document.documentElement.getAttribute('data-dy-mode');`);
  };

  const zhMode = await setMode('zh');
  const zhState = await page.cdp.evaluate(`
    return {
      mode: document.documentElement.getAttribute('data-dy-mode'),
      hidden: document.querySelectorAll('article div.text-body.font-normal.text-primary[dir="auto"].dy-src-hidden').length,
      visibleSources: [...document.querySelectorAll('article div.text-body.font-normal.text-primary[dir="auto"]')].filter((e) => e.offsetParent !== null).length,
      visibleBoxes: [...document.querySelectorAll('.dy-box')].filter((e) => e.offsetParent !== null).length,
    };
  `);

  const offMode = await setMode('off');
  const offState = await page.cdp.evaluate(`
    return {
      mode: document.documentElement.getAttribute('data-dy-mode'),
      visibleSources: [...document.querySelectorAll('article div.text-body.font-normal.text-primary[dir="auto"]')].filter((e) => e.offsetParent !== null).length,
      visibleBoxes: [...document.querySelectorAll('.dy-box')].filter((e) => e.offsetParent !== null).length,
    };
  `);

  const dualMode = await setMode('dual');
  const dualState = await page.cdp.evaluate(`
    return {
      mode: document.documentElement.getAttribute('data-dy-mode'),
      visibleSources: [...document.querySelectorAll('article div.text-body.font-normal.text-primary[dir="auto"]')].filter((e) => e.offsetParent !== null).length,
      visibleBoxes: [...document.querySelectorAll('.dy-box')].filter((e) => e.offsetParent !== null).length,
      done: document.querySelectorAll('.dy-box[data-dy-state="done"]').length,
    };
  `);

  console.log('译文模式:', zhMode, '| 隐藏原文:', zhState.hidden, '| 可见原文:', zhState.visibleSources, '| 可见译文:', zhState.visibleBoxes);
  console.log('原文模式:', offMode, '| 可见原文:', offState.visibleSources, '| 可见译文:', offState.visibleBoxes);
  console.log('双语模式:', dualMode, '| 可见原文:', dualState.visibleSources, '| 可见译文:', dualState.visibleBoxes, '| 完成:', dualState.done);

  /* ---- 切换译入语言：中文推文此时应该被翻成英文 ---- */
  await popup.cdp.evaluate(`
    const sel = document.getElementById('target');
    sel.value = 'en';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
    return true;
  `);
  let enReady = false;
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    try {
      const n = await page.cdp.evaluate(
        `return document.querySelectorAll('.dy-box[data-dy-state="done"]').length;`
      );
      if (n >= 4) {
        enReady = true;
        break;
      }
    } catch {}
  }
  const enState = await page.cdp.evaluate(`
    const sources = [...document.querySelectorAll('article div.text-body.font-normal.text-primary[dir="auto"]')];
    const zhTweet = sources[2];
    const box = zhTweet.nextElementSibling && zhTweet.nextElementSibling.classList.contains('dy-box')
      ? zhTweet.nextElementSibling : null;
    return {
      target: document.querySelector('.dy-text') ? document.querySelector('.dy-text').getAttribute('lang') : null,
      done: document.querySelectorAll('.dy-box[data-dy-state="done"]').length,
      zhTweetState: box ? box.dataset.dyState : 'none',
      zhTweetOut: box ? (box.querySelector('.dy-text').textContent || '').slice(0, 40) : '',
      rows: sources.map((el) => {
        const b = el.nextElementSibling && el.nextElementSibling.classList.contains('dy-box')
          ? el.nextElementSibling : null;
        return (b ? b.dataset.dyState : 'none') + '|' + (b ? (b.querySelector('.dy-text').textContent || '').slice(0, 24) : '');
      }),
    };
  `);
  console.log('译入英文:', JSON.stringify(enState), '| 就绪:', enReady);

  // 切回中文，供后续断言使用
  await popup.cdp.evaluate(`
    const sel = document.getElementById('target');
    sel.value = 'zh-CN';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
    return true;
  `);
  for (let i = 0; i < 20; i++) {
    await sleep(400);
    const ok = await page.cdp.evaluate(
      `return document.querySelectorAll('.dy-box[data-dy-state="done"]').length === 3;`
    );
    if (ok) break;
  }

  /* ---- 折叠 ---- */
  const collapse = await page.cdp.evaluate(`
    const box = document.querySelector('.dy-box');
    if (!box) return { err: 'no box' };
    const rail = box.querySelector('.dy-rail');
    rail.click();
    await new Promise((r) => setTimeout(r, 150));
    const open = box.dataset.dyOpen;
    const bodyVisible = box.querySelector('.dy-body').offsetParent !== null;
    rail.click();
    await new Promise((r) => setTimeout(r, 150));
    return {
      open,
      bodyVisible,
      reopened: box.dataset.dyOpen,
      bodyVisibleAgain: box.querySelector('.dy-body').offsetParent !== null,
    };
  `);
  console.log('折叠:', JSON.stringify(collapse));

  /* ---- 缓存（background 的 storage.session） ---- */
  const cacheProbe = await popup.cdp.evaluate(`
    const all = await new Promise((r) => chrome.storage.session.get(null, r));
    const vals = Object.values(all || {});
    return { cachedKeys: Object.keys(all || {}).length, sample: (vals[0] && vals[0].text || '').slice(0, 18) };
  `);
  console.log('缓存:', JSON.stringify(cacheProbe));

  /* ---- popup UI 几何 ---- */
  const popupUi = await popup.cdp.evaluate(`
    const thumb = document.querySelector('.thumb');
    const seg = document.querySelector('.segmented');
    const btns = [...document.querySelectorAll('.segmented button')];
    const segBox = seg.getBoundingClientRect();
    const activeIndex = Math.max(0, btns.findIndex((b) => b.getAttribute('aria-checked') === 'true'));
    return {
      checked: btns.map((b) => b.dataset.mode + ':' + b.getAttribute('aria-checked')).join(' '),
      activeIndex,
      thumbOffset: Math.round(thumb.getBoundingClientRect().left - segBox.left),
      thumbWidth: Math.round(thumb.getBoundingClientRect().width),
      third: Math.round(segBox.width / 3),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      target: document.getElementById('target').value,
      width: Math.round(document.body.getBoundingClientRect().width),
    };
  `);
  console.log('popup:', JSON.stringify(popupUi));

  const checks = [
    ['扩展真的装上了（ID 与 key 一致）', !!loaded.id && loaded.id === idFromManifest()],
    ['content script 注入并完成翻译', snapshot.done >= 3],
    ['中文推文被跳过', snapshot.rows[2].state === 'none'],
    ['纯链接推文被跳过', snapshot.rows[4].state === 'none'],
    ['英文推文得到中文译文', /[\u4e00-\u9fff]/.test(snapshot.rows[0].zh)],
    // 只有「有译文的推文」在译文模式下隐藏原文；中文与纯链接推文没有译文，原文保留
    ['译文模式隐藏已翻译的原文', zhState.hidden >= 3],
    ['译文模式保留未翻译的原文', zhState.visibleSources === 2],
    ['译文模式译文可见', zhState.visibleBoxes >= 3],
    ['原文模式隐藏译文', offState.visibleBoxes === 0],
    ['原文模式恢复全部原文', offState.visibleSources === 5],
    ['双语模式两者都可见', dualState.visibleSources === 5 && dualState.visibleBoxes >= 3],
    ['折叠后正文隐藏', collapse.open === '0' && collapse.bodyVisible === false],
    ['再次点击可展开', collapse.reopened === '1' && collapse.bodyVisibleAgain === true],
    ['译文进入 session 缓存', cacheProbe.cachedKeys >= 3],
    // 译入英文时，中文推文必须被翻译（不能被「跳过中文」误杀）
    ['译入英文时中文推文被翻译', enState.zhTweetState === 'done' && /[A-Za-z]/.test(enState.zhTweetOut)],
    ['译文标签跟随译入语言', enState.target === 'en'],
    // 当前是「双语」，它在三段里的索引是 1
    ['popup 滑块对齐当前模式', Math.abs(popupUi.thumbOffset - popupUi.third * popupUi.activeIndex) <= 2],
    ['popup 滑块宽度等于一格', Math.abs(popupUi.thumbWidth - popupUi.third) <= 2],
    ['popup 无横向溢出', popupUi.overflow === false],
  ];

  console.log('');
  let failed = 0;
  for (const [name, ok] of checks) {
    console.log(`${ok ? '✓' : '✗'} ${name}`);
    if (!ok) failed++;
  }

  page.ws.close();
  popup.ws.close();
  browser.ws.close();
  chrome.kill();
  await sleep(300);
  console.log(failed ? `\n${failed} 项未通过` : '\n全部通过');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('E2E 失败:', e.message);
  try {
    execSync('taskkill /F /IM chrome.exe /T', { stdio: 'ignore' });
  } catch {}
  process.exit(1);
});
