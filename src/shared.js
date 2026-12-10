/* 对读 · 共享设置与消息名
 * 同时被 background（importScripts）、content script 和 popup 使用。
 * 挂在 globalThis.DY 上，避免重复注入时 const 重声明报错。
 */

(() => {
  if (globalThis.DY) return;

  const MODES = ['off', 'dual', 'zh'];
  const MODE_LABEL = { off: '原文', dual: '双语', zh: '译文' };

  const DEFAULT_SETTINGS = {
    mode: 'dual',
    target: 'zh-CN',
    onlyNonChinese: true,
  };

  const MSG = {
    GET_SETTINGS: 'dy:get-settings',
    SET_SETTINGS: 'dy:set-settings',
    TRANSLATE: 'dy:translate',
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function getSettings() {
    try {
      const stored = await chrome.storage.local.get('settings');
      return { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  async function saveSettings(patch) {
    const next = { ...(await getSettings()), ...patch };
    await chrome.storage.local.set({ settings: next });
    return next;
  }

  function nextMode(mode) {
    const i = MODES.indexOf(mode);
    return MODES[(i + 1) % MODES.length] || 'dual';
  }

  /** 文本是否已经是中文：中文字符占比超过阈值即视为中文
   *  (英文按半权计入，避免「中文里夹几个英文单词」被误判) */
  function looksChinese(text) {
    const cjk = (text.match(/[\u3400-\u9fff]/g) || []).length;
    const letters = (text.match(/[A-Za-z]/g) || []).length;
    if (!cjk && !letters) return false;
    return cjk / (cjk + letters / 2) > 0.5;
  }

  globalThis.DY = {
    MODES,
    MODE_LABEL,
    DEFAULT_SETTINGS,
    MSG,
    sleep,
    getSettings,
    saveSettings,
    nextMode,
    looksChinese,
  };
})();
