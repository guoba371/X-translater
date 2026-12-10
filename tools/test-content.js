/* 无浏览器环境下的行为测试
 * 用 jsdom 载入模拟的 X 时间线，桩掉 chrome.* API，
 * 翻译请求走真实端点（OFFLINE=1 时用假数据）。
 *
 * 桩里复刻了 background.js 的「跳过中文」判定，用于验证 content 侧的响应处理。
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const OFFLINE = process.env.OFFLINE === '1';

const ENDPOINT = (q, tl) =>
  `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${tl}&q=${encodeURIComponent(q)}`;

async function realTranslate(text, target) {
  if (OFFLINE) return { ok: true, text: '离线译文：' + text.slice(0, 20), detected: 'en' };
  const res = await fetch(ENDPOINT(text, target));
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
  const data = await res.json();
  // 响应形如 [[译文, 源语言]]
  const head = data[0];
  const text2 = Array.isArray(head) ? head[0] : head;
  const detected = Array.isArray(head) ? head[1] : data[1];
  return { ok: true, text: text2, detected };
}

const TWEETS = [
  `The best way to get rich is to build something people want.

Most people optimize for looking busy instead of being useful.`,
  'Write an essay to figure out what you think, not to show what you know.',
  '今天把扩展跑通了，剩下的就是细节打磨。',
  'https://t.co/onlylink',
  'Good typography is invisible. Bad typography is everywhere.',
];

// 这两条应当被跳过：纯链接、已是中文
const SKIP_INDEX = new Set([2, 3]);

function buildHTML() {
  const items = TWEETS.map(
    (t) => `
    <article data-testid="tweet" class="tweet">
      <div class="body">
        <div class="head">Somebody <span>@handle</span></div>
        <div data-testid="tweetText" lang="en">${t
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/\n/g, '<br>')}</div>
        <div class="actions">reply · like</div>
      </div>
    </article>`
  ).join('');

  return `<!doctype html><html><head><meta charset="utf-8"></head><body>
    <main role="main"><section>${items}</section></main>
  </body></html>`;
}

function makeChromeStub(settingsRef, getDY) {
  const listeners = [];
  const calls = { translate: 0, skipped: 0 };

  const chrome = {
    runtime: {
      lastError: null,
      sendMessage(msg, cb) {
        if (msg.type === 'dy:get-settings') {
          cb({ ok: true, settings: settingsRef.current });
          return;
        }
        if (msg.type === 'dy:translate') {
          calls.translate++;
          const s = settingsRef.current;
          if (s.onlyNonChinese && getDY().looksChinese(msg.text)) {
            calls.skipped++;
            cb({ ok: true, skip: true, text: '' });
            return;
          }
          realTranslate(msg.text, msg.target || s.target).then(cb);
          return;
        }
        cb({ ok: false, error: 'unknown message' });
      },
      onMessage: { addListener() {} },
    },
    storage: {
      onChanged: { addListener: (fn) => listeners.push(fn) },
      local: { get: async () => ({ settings: settingsRef.current }), set: async () => {} },
    },
  };

  function setMode(mode) {
    settingsRef.current = { ...settingsRef.current, mode };
    listeners.forEach((fn) => fn({ settings: { newValue: settingsRef.current } }, 'local'));
  }

  return { chrome, calls, setMode };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const settingsRef = { current: { mode: 'dual', target: 'zh-CN', onlyNonChinese: true } };

  const dom = new JSDOM(buildHTML(), {
    url: 'https://x.com/home',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;

  // jsdom 没有 IntersectionObserver：立即视作进入视口
  window.IntersectionObserver = class {
    constructor(cb) {
      this.cb = cb;
    }
    observe(el) {
      setTimeout(() => this.cb([{ isIntersecting: true, target: el }]), 0);
    }
    disconnect() {}
  };

  const stub = makeChromeStub(settingsRef, () => window.DY);
  window.chrome = stub.chrome;

  window.eval(fs.readFileSync(path.join(SRC, 'shared.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(SRC, 'content.js'), 'utf8'));

  await sleep(OFFLINE ? 500 : 3500);

  const doc = window.document;
  const sources = Array.from(doc.querySelectorAll('[data-testid="tweetText"]'));
  const rows = sources.map((el, i) => {
    const box = el.nextElementSibling && el.nextElementSibling.classList.contains('dy-box')
      ? el.nextElementSibling
      : null;
    return {
      '#': i,
      source: el.textContent.slice(0, 40).replace(/\n/g, ' ⏎ '),
      state: box ? box.dataset.dyState : 'none',
      zh: box ? (box.querySelector('.dy-text').textContent || '').slice(0, 40) : '',
    };
  });

  const boxes = doc.querySelectorAll('.dy-box');
  const done = doc.querySelectorAll('.dy-box[data-dy-state="done"]');

  console.log('模式:', doc.documentElement.getAttribute('data-dy-mode'));
  console.log(
    '注入框:',
    boxes.length,
    '| 已完成:',
    done.length,
    '| 翻译请求:',
    stub.calls.translate,
    '| 跳过:',
    stub.calls.skipped
  );
  console.table(rows);

  // 模式切换：双语 → 译文 → 原文 → 双语
  stub.setMode('zh');
  await sleep(200);
  const zhMode = doc.documentElement.getAttribute('data-dy-mode');
  const hiddenSources = doc.querySelectorAll('[data-testid="tweetText"].dy-src-hidden').length;

  stub.setMode('off');
  await sleep(200);
  const offMode = doc.documentElement.getAttribute('data-dy-mode');
  const hiddenInOff = doc.querySelectorAll('[data-testid="tweetText"].dy-src-hidden').length;

  stub.setMode('dual');
  await sleep(OFFLINE ? 400 : 1500);
  const backMode = doc.documentElement.getAttribute('data-dy-mode');
  const doneAfter = doc.querySelectorAll('.dy-box[data-dy-state="done"]').length;

  console.log('切到译文:', zhMode, '| 隐藏原文:', hiddenSources);
  console.log('切到原文:', offMode, '| 原文模式下隐藏数:', hiddenInOff);
  console.log('切回双语:', backMode, '| 已完成:', doneAfter);

  const translatedCount = TWEETS.length - SKIP_INDEX.size;
  const checks = [
    ['双语模式生效', doc.documentElement.getAttribute('data-dy-mode') === 'dual'],
    ['可翻译的推文都注入了译文框', boxes.length === translatedCount],
    ['纯链接推文没有注入', rows[3].state === 'none'],
    ['中文推文被跳过（框被移除）', rows[2].state === 'none'],
    ['英文推文有译文', rows[0].state === 'done' && rows[0].zh.length > 0],
    ['译文是中文', OFFLINE || /[\u4e00-\u9fff]/.test(rows[0].zh)],
    ['多段推文保留了段落', rows[0].zh.includes('。') || OFFLINE],
    ['译文模式隐藏原文', hiddenSources === translatedCount],
    ['原文模式生效', offMode === 'off'],
    ['原文模式下原文全部可见', hiddenInOff === 0],
    ['可切回双语', backMode === 'dual'],
    ['切回后译文仍在', doneAfter === translatedCount],
  ];

  console.log('');
  let failed = 0;
  for (const [name, ok] of checks) {
    console.log(`${ok ? '✓' : '✗'} ${name}`);
    if (!ok) failed++;
  }
  console.log(failed ? `\n${failed} 项未通过` : '\n全部通过');
  process.exit(failed ? 1 : 0);
})();
