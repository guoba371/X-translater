/* 对读 · content script
 * 在 X（Twitter）时间线上为每条推文注入对照译文。
 * 只读取推文正文，不做任何其他抓取。
 */

(() => {
  const { MSG } = globalThis.DY;

  /* 正文容器：X 2026 版前端不再输出 data-testid，改用样式类区分，
 * 正文形如
 *   <div class="max-w-full text-body font-normal text-primary whitespace-pre-wrap wrap-anywhere" dir="auto">
 * 详情页偶见 text-lead。旧版仍是 data-testid="tweetText"。
 * 两代选择器都留着，命中任意一个就能工作。
 * 限定在 article 内，避免抓到侧栏简介、悬浮名片等同样是 text-body 的文字。 */
  const TEXT_SEL = [
    'article div.text-body.font-normal.text-primary[dir="auto"]',
    'article div.text-lead.font-normal[dir="auto"]',
    '[data-testid="tweetText"]',
  ].join(',');
  const MAX_CONCURRENT = 2;

  const state = {
    settings: { mode: 'dual', target: 'zh-CN', onlyNonChinese: true },
    mode: 'dual',
  };

  const registry = new WeakMap(); // el -> record
  const live = new Set(); // 便于批量刷新与清理

  const queue = [];
  let active = 0;

  /* ---------------- 基础工具 ---------------- */

  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(res || { ok: false, error: 'no response' });
        });
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  function pump() {
    while (active < MAX_CONCURRENT && queue.length) {
      const task = queue.shift();
      active++;
      Promise.resolve()
        .then(task)
        .catch(() => {})
        .finally(() => {
          active--;
          pump();
        });
    }
  }

  function enqueue(task) {
    queue.push(task);
    pump();
  }

  function normalize(text) {
    return text
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /** 纯链接、纯表情、纯数字的内容没有翻译价值 */
  function isTranslatable(text) {
    if (!text || text.length < 2) return false;
    if (/^(https?:\/\/\S+\s*)+$/.test(text)) return false;
    if (!/\p{L}/u.test(text)) return false;
    return true;
  }

  /* ---------------- 渲染 ---------------- */

  function buildBox(record) {
    const box = document.createElement('div');
    box.className = 'dy-box';
    box.dataset.dyState = 'idle';

    const rail = document.createElement('div');
    rail.className = 'dy-rail';
    rail.setAttribute('role', 'button');
    rail.setAttribute('tabindex', '0');
    rail.title = '收起 / 展开译文';
    rail.setAttribute('aria-label', '收起或展开译文');

    const body = document.createElement('div');
    body.className = 'dy-body';

    const text = document.createElement('div');
    text.className = 'dy-text';
    text.setAttribute('lang', 'zh-CN');

    body.appendChild(text);
    box.append(rail, body);

    const toggle = (e) => {
      if (e) {
        e.stopPropagation();
        e.preventDefault();
      }
      if (box.dataset.dyState === 'error') {
        record.status = 'idle';
        requestTranslation(record);
        return;
      }
      const open = box.dataset.dyOpen !== '0';
      box.dataset.dyOpen = open ? '0' : '1';
      record.el.classList.toggle('dy-src-dim', !open && state.mode === 'dual');
    };

    rail.addEventListener('click', toggle);
    rail.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') toggle(e);
    });

    record.box = box;
    record.textEl = text;
    return box;
  }

  function applyMode() {
    document.documentElement.setAttribute('data-dy-mode', state.mode);
  }

  function renderDone(record, translated) {
    record.status = 'done';
    record.box.dataset.dyState = 'done';
    record.textEl.textContent = translated;
    record.textEl.setAttribute('lang', state.settings.target || 'zh-CN');
    record.el.classList.add('dy-has-zh');
    record.el.classList.toggle('dy-src-hidden', state.mode === 'zh');
  }

  function renderSkip(record) {
    record.status = 'skip';
    record.box.remove();
    record.box = null;
    record.el.classList.remove('dy-has-zh');
  }

  function renderError(record) {
    record.box.dataset.dyState = 'error';
    record.textEl.textContent = '译文没取到，点左侧细线重试';
  }

  /* ---------------- 处理单条推文 ---------------- */

  function handleTweet(el, eager = false) {
    if (!el || registry.has(el)) return;
    if (!el.isConnected) return;

    const raw = normalize(el.innerText || el.textContent || '');
    if (!isTranslatable(raw)) return;

    const record = { el, source: raw, status: 'idle', box: null, io: null };
    registry.set(el, record);
    live.add(el);

    const box = buildBox(record);
    el.insertAdjacentElement('afterend', box);
    el.classList.add('dy-has-zh');

    if (state.mode === 'off') return;

    // 用户刚改了设置：立刻翻，不走懒加载（隐藏标签页里观察器不回调）
    if (eager) return requestTranslation(record);

    // 懒加载：滚动到附近才请求，避免一次性打满配额
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          io.disconnect();
          record.io = null;
          requestTranslation(record);
        }
      },
      { rootMargin: '800px 0px' }
    );
    io.observe(el);
    record.io = io;
  }

  function requestTranslation(record) {
    if (!record || !record.box) return;
    if (state.mode === 'off') return;
    if (record.status === 'loading' || record.status === 'done' || record.status === 'skip') return;

    record.status = 'loading';
    record.box.dataset.dyState = 'loading';
    record.textEl.textContent = '';

    enqueue(async () => {
      const res = await send({
        type: MSG.TRANSLATE,
        text: record.source,
        target: state.settings.target,
      });

      if (!record.el.isConnected || !record.box) return;

      if (res && res.skip) return renderSkip(record);
      if (!res || !res.ok || !res.text) return renderError(record);

      record.translation = res.text;
      renderDone(record, res.text);
    });
  }

  /* ---------------- 扫描与监听 ---------------- */

  function prune() {
    for (const el of live) {
      if (!el.isConnected) live.delete(el);
    }
  }

  let scanTimer = null;
  let warnedNoMatch = false;

  function scan(root = document, eager = false) {
    if (state.mode === 'off') return;
    const nodes = root.querySelectorAll ? root.querySelectorAll(TEXT_SEL) : null;
    if (nodes) nodes.forEach((el) => handleTweet(el, eager));
    if (root.matches && root.matches(TEXT_SEL)) handleTweet(root, eager);

    /* X 改版时最常见的故障是「选择器失效 → 脚本安静地什么都不做」：
     * 没有译文，也没有报错，用户只能猜。页面上明明有推文却一条都匹配不到时，
     * 在控制台留一句明确的线索，省掉下一次排查。 */
    if (
      root === document &&
      !warnedNoMatch &&
      nodes &&
      nodes.length === 0 &&
      document.querySelector('article')
    ) {
      warnedNoMatch = true;
      console.warn(
        '[对读] 页面上有推文，但没找到正文容器 —— X 可能又改版了。当前选择器：\n' + TEXT_SEL
      );
    }
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      prune();
      scan(document);
    }, 200);
  }

  function startObserver() {
    const mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type !== 'childList') continue;
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          const hit =
            (n.matches && n.matches(TEXT_SEL)) || (n.querySelector && n.querySelector(TEXT_SEL));
          if (hit) {
            scheduleScan();
            return;
          }
        }
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  /** 模式切换后，统一刷新所有已处理的推文 */
  function refreshAll() {
    applyMode();

    if (state.mode === 'off') {
      // 关闭时取消排队中的任务，避免无谓请求
      queue.length = 0;
      for (const el of live) {
        const rec = registry.get(el);
        if (!rec) continue;
        if (rec.io) {
          rec.io.disconnect();
          rec.io = null;
        }
        el.classList.remove('dy-src-hidden');
      }
      return;
    }

    for (const el of live) {
      const rec = registry.get(el);
      if (!rec) continue;

      el.classList.toggle('dy-src-hidden', state.mode === 'zh' && rec.status === 'done');

      // 从「原文」切回来时，补齐还没翻译的条目
      if (rec.status === 'idle' && rec.box && !rec.io) requestTranslation(rec);
    }

    scan(document);
  }

  /** 译入语言或「跳过中文」变了：已有译文全部作废重翻 */
  function retranslateAll() {
    queue.length = 0;
    const rebuild = [];

    for (const el of [...live]) {
      const rec = registry.get(el);
      if (!rec) continue;
      if (rec.io) {
        rec.io.disconnect();
        rec.io = null;
      }
      rec.translation = null;
      el.classList.remove('dy-src-hidden');

      if (rec.status === 'skip' || !rec.box) {
        // 之前被跳过（框已移除）的推文要重新建框，而且必须立刻翻：
        // 用户往往在 popup 里操作，此时标签页不可见，IntersectionObserver 不会回调
        if (rec.box) rec.box.remove();
        registry.delete(el);
        live.delete(el);
        el.classList.remove('dy-has-zh', 'dy-src-dim');
        rebuild.push(el);
        continue;
      }
      rec.status = 'idle';
      rec.box.dataset.dyState = 'idle';
      rec.textEl.textContent = '';
      requestTranslation(rec);
    }

    for (const el of rebuild) {
      if (el.isConnected) handleTweet(el, true);
    }
    scan(document, true);
  }

  /* ---------------- 启动 ---------------- */

  async function init() {
    const res = await send({ type: MSG.GET_SETTINGS });
    if (res && res.settings) state.settings = { ...state.settings, ...res.settings };
    state.mode = state.settings.mode || 'dual';

    applyMode();
    scan(document);
    startObserver();

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.settings) return;
      const prev = state.settings;
      const next = { ...state.settings, ...(changes.settings.newValue || {}) };
      const modeChanged = next.mode !== state.mode;
      const langChanged = next.target !== prev.target;
      const skipChanged = !!next.onlyNonChinese !== !!prev.onlyNonChinese;

      state.settings = next;
      if (modeChanged) {
        state.mode = next.mode;
        refreshAll();
      }
      // 换了语言或改了「跳过中文」，旧译文就不作数了
      if (langChanged || skipChanged) retranslateAll();
    });

    // 页面从后台返回时补扫一次（X 的 SPA 会延迟挂载）
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) scheduleScan();
    });
  }

  init();
})();
