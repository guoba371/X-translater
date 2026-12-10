/* 对读 · popup 逻辑 */

const { MODES, getSettings } = globalThis.DY;

const HINTS = {
  off: '只显示原文，扩展不发送任何翻译请求。',
  dual: '原文在上，译文紧随其后。',
  zh: '只显示中文译文，原文暂存。',
};

const el = {
  seg: document.querySelector('.segmented'),
  buttons: Array.from(document.querySelectorAll('.segmented button')),
  hint: document.getElementById('mode-hint'),
  target: document.getElementById('target'),
  onlyNonChinese: document.getElementById('onlyNonChinese'),
};

/* 滑块：把选中项的位置换算成位移 */
function paintThumb(mode) {
  const idx = Math.max(0, MODES.indexOf(mode));
  let thumb = el.seg.querySelector('.thumb');
  if (!thumb) {
    thumb = document.createElement('div');
    thumb.className = 'thumb';
    el.seg.prepend(thumb);
  }
  thumb.style.transform = `translateX(${idx * 100}%)`;
  el.buttons.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === mode)));
  el.hint.textContent = HINTS[mode] || '';
}

async function persist(patch) {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings: next });
}

async function init() {
  const s = await getSettings();
  paintThumb(s.mode);
  el.target.value = s.target;
  el.onlyNonChinese.checked = !!s.onlyNonChinese;

  el.buttons.forEach((btn) => {
    btn.addEventListener('click', async () => {
      paintThumb(btn.dataset.mode);
      await persist({ mode: btn.dataset.mode });
    });
  });

  el.target.addEventListener('change', () => persist({ target: el.target.value }));
  el.onlyNonChinese.addEventListener('change', () =>
    persist({ onlyNonChinese: el.onlyNonChinese.checked })
  );

  // 键盘：左右键在分段控件内移动
  el.seg.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const current = el.buttons.find((b) => b.getAttribute('aria-checked') === 'true');
    const cur = MODES.indexOf(current ? current.dataset.mode : 'dual');
    const next = (cur + (e.key === 'ArrowRight' ? 1 : MODES.length - 1)) % MODES.length;
    el.buttons[next].click();
    el.buttons[next].focus();
  });
}

init();
