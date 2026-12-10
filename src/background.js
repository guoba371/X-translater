/* 对读 · background service worker
 * - 承载翻译请求（不受页面 CORS / CSP 影响）
 * - 内存 + storage.session 双层缓存，避免重复请求
 * - 双端点回退：clients5（Chrome 扩展端点）→ gtx
 */

try {
  importScripts('shared.js');
} catch (e) {
  /* 已注入时忽略 */
}

const { MSG, getSettings, saveSettings, nextMode, sleep, DEFAULT_SETTINGS, looksChinese } =
  globalThis.DY;

const MEM_CACHE = new Map(); // key -> {ok, text, detected}
const MAX_MEM = 900;
const MAX_Q = 1600; // 单次请求字符上限，超出则按句切分

const ENDPOINTS = [
  {
    // Chrome 官方扩展用的轻量端点，限制最宽松
    build: (q, tl) =>
      `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${tl}&q=${encodeURIComponent(q)}`,
    // 响应形如 [[译文, 源语言]] 或 [译文, 源语言]
    parse: (data) => {
      const head = Array.isArray(data) ? data[0] : data;
      if (typeof head === 'string') return { text: head, detected: data?.[1] || null };
      if (Array.isArray(head)) {
        return { text: typeof head[0] === 'string' ? head[0] : '', detected: head[1] || null };
      }
      return { text: '', detected: null };
    },
  },
  {
    // 经典的 gtx 端点，长文本表现更稳
    build: (q, tl) =>
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${tl}&dt=t&q=${encodeURIComponent(q)}`,
    parse: (data) => {
      const segs = Array.isArray(data?.[0]) ? data[0] : [];
      const text = segs.map((s) => (Array.isArray(s) ? s[0] || '' : '')).join('');
      return { text, detected: data?.[2] || null };
    },
  },
];

let lastCall = 0;
const MIN_GAP = 90;

function memGet(key) {
  return MEM_CACHE.get(key);
}
function memSet(key, val) {
  if (MEM_CACHE.size >= MAX_MEM) MEM_CACHE.delete(MEM_CACHE.keys().next().value);
  MEM_CACHE.set(key, val);
}

async function sessionGet(key) {
  try {
    return (await chrome.storage.session.get(key))[key];
  } catch {
    return undefined;
  }
}
async function sessionSet(key, val) {
  try {
    await chrome.storage.session.set({ [key]: val });
  } catch {
    /* 不可用时退回内存缓存 */
  }
}

async function throttle() {
  const wait = lastCall + MIN_GAP - Date.now();
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
}

async function requestOnce(text, target) {
  let lastErr = 'unknown';
  let rateLimited = false;

  for (const ep of ENDPOINTS) {
    try {
      await throttle();
      const res = await fetch(ep.build(text, target), {
        method: 'GET',
        credentials: 'omit',
        cache: 'no-store',
      });
      if (res.status === 429) {
        rateLimited = true;
        lastErr = 'HTTP 429';
        continue;
      }
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        continue;
      }
      const parsed = ep.parse(await res.json());
      if (parsed.text.trim()) return { ok: true, ...parsed };
      lastErr = 'empty result';
    } catch (err) {
      lastErr = String((err && err.message) || err);
    }
  }

  // 被限流时给一次退避重试
  if (rateLimited) {
    await sleep(1200);
    for (const ep of ENDPOINTS) {
      try {
        await throttle();
        const res = await fetch(ep.build(text, target), { credentials: 'omit', cache: 'no-store' });
        if (!res.ok) continue;
        const parsed = ep.parse(await res.json());
        if (parsed.text.trim()) return { ok: true, ...parsed };
      } catch {
        /* 继续下一个端点 */
      }
    }
  }
  return { ok: false, error: lastErr };
}

/** 按句子切分长文本，保持顺序 */
function splitText(text, max = MAX_Q) {
  if (text.length <= max) return [text];
  const parts = [];
  let buf = '';
  for (const piece of text.split(/(?<=[.!?。！？；\n])\s*/)) {
    if (buf && buf.length + piece.length > max) {
      parts.push(buf);
      buf = '';
    }
    if (piece.length > max) {
      for (let i = 0; i < piece.length; i += max) parts.push(piece.slice(i, i + max));
    } else {
      buf += piece;
    }
  }
  if (buf.trim()) parts.push(buf);
  return parts.filter((s) => s.trim().length);
}

async function translateText(text, target) {
  const key = `${target}::${text}`;

  const hit = memGet(key);
  if (hit) return { ...hit, cached: true };

  const cached = await sessionGet(key);
  if (cached) {
    memSet(key, cached);
    return { ...cached, cached: true };
  }

  const outs = [];
  let detected = null;
  for (const chunk of splitText(text)) {
    const r = await requestOnce(chunk, target);
    if (!r.ok) return r;
    outs.push(r.text);
    detected = detected || r.detected;
  }

  const result = {
    ok: true,
    text: outs.join(' ').replace(/\s+([，。！？；：、）】」』])/g, '$1'),
    detected,
  };
  memSet(key, result);
  await sessionSet(key, result);
  return result;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === MSG.TRANSLATE) {
    (async () => {
      const text = String(msg.text || '').trim();
      if (!text) return sendResponse({ ok: true, text: '' });
      const settings = await getSettings();
      const target = msg.target || settings.target || 'zh-CN';
      // 只有「译入中文」时，跳过中文原文才说得通；
      // 译入英文 / 日文时，中文推文正是要翻译的对象
      const targetIsChinese = /^zh/i.test(target);
      if (settings.onlyNonChinese && targetIsChinese && looksChinese(text)) {
        return sendResponse({ ok: true, skip: true, text: '' });
      }
      sendResponse(await translateText(text, target));
    })();
    return true;
  }

  if (msg.type === MSG.GET_SETTINGS) {
    getSettings().then((settings) => sendResponse({ ok: true, settings }));
    return true;
  }

  if (msg.type === MSG.SET_SETTINGS) {
    (async () => {
      const settings = await saveSettings(msg.patch || {});
      sendResponse({ ok: true, settings });
    })();
    return true;
  }
});

/* 快捷键：循环切换 原文 → 双语 → 译文
 * 只写 storage，各标签页的 content script 通过 storage.onChanged 自动同步。 */
chrome.commands?.onCommand.addListener((cmd) => {
  if (cmd !== 'cycle-mode') return;
  (async () => {
    const s = await getSettings();
    await saveSettings({ mode: nextMode(s.mode) });
  })();
});

chrome.runtime.onInstalled.addListener(async () => {
  const s = await chrome.storage.local.get('settings');
  if (!s.settings) await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
});
