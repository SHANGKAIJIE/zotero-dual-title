/**
 * hooks.ts — Dual Title 生命周期钩子
 *
 * 完全不使用 ztoolkit（Zotero 9 中 ChromeUtils.import() 已移除）。
 * 所有操作直接使用 Zotero 原生 API。
 */

import { bindBatch, shutdownBatch } from "./modules/batch";
import { providerChanged } from "./modules/provider";
import { takeUpdatedTitles, protectFeedRefresh, unprotectFeedRefresh } from "./modules/feedRefresh";
import { initLocale } from "./utils/locale";
import { patch, unpatch, setDocument, refresh, attachLibrary, removeLibrary, removeWindow, restoreAfterWindowActivation } from "./modules/itemTreePatch";
import { restoreAutomatic, enqueueAdded, automaticPrefsChanged, shutdownAutomatic } from "./modules/automatic";
import { translateBatch, shutdownTranslations } from "./modules/translate";

// 默认偏好值（兜底，prefs.js 应已注册，此处仅作双保险）
// 注意：translationFontSize 现在使用 px（默认 12），不再使用 em 倍率
// 注意：rowHeightMultiplier 使用字符串类型，避免 Mozilla 偏好系统按 int 截断小数
const DEFAULT_PREFS: Record<string, any> = {
  enableDualTitle: true,
  displayMode: "original-translated",
  titleOrder: "original-first",
  subtitleFontWeight: "normal",
  translationFontSize: 12,
  translationGap: 2,
  rowHeightMultiplier: "2",
  autoTranslate: true,
  feedTranslate: false,
  childRowHeightMode: "keep",
  chineseRowHeightMode: "follow",
  translationColor: "#6b6b6b",
  translationColorDark: "#b9b9b9",
};

let _prefObserverRegistered = false;
let _prefObserverRefs: any[] = [];

// One listener set per main window; remove it on window unload/shutdown.
const _resumeCleanups = new Map<Window, () => void>();
function registerWindowResumeHandlers(win: Window) {
  if (_resumeCleanups.has(win)) return;
  let pending: ReturnType<typeof setTimeout> | null = null;
  let wasMinimized = false;
  const isMinimized = () => {
    const w = win as any;
    return typeof w.STATE_MINIMIZED === "number" && w.windowState === w.STATE_MINIMIZED;
  };
  const scheduleRepair = () => {
    if (isMinimized()) return;
    if (pending !== null) clearTimeout(pending);
    pending = setTimeout(() => {
      pending = null;
      if ((win as any).closed || isMinimized()) return;
      try { restoreAfterWindowActivation(); }
      catch (e) { Zotero.debug("[DualTitle] Window restore failed: " + e); }
    }, 200);
  };
  const onSizeModeChange = () => {
    if (isMinimized()) { wasMinimized = true; return; }
    if (wasMinimized) { wasMinimized = false; scheduleRepair(); }
  };
  const onFocus = () => scheduleRepair();
  const onVisibilityChange = () => { if (!win.document.hidden) scheduleRepair(); };
  win.addEventListener("sizemodechange", onSizeModeChange);
  win.addEventListener("focus", onFocus);
  win.document.addEventListener("visibilitychange", onVisibilityChange);
  _resumeCleanups.set(win, () => {
    if (pending !== null) clearTimeout(pending);
    win.removeEventListener("sizemodechange", onSizeModeChange);
    win.removeEventListener("focus", onFocus);
    win.document.removeEventListener("visibilitychange", onVisibilityChange);
  });
}

function unregisterWindowResumeHandlers(win: Window) {
  _resumeCleanups.get(win)?.();
  _resumeCleanups.delete(win);
}

async function onStartup() {
  Zotero.debug("[DualTitle] onStartup: initializing...");

  try { initLocale(); } catch (e) { Zotero.debug("[DualTitle] Locale init failed: " + e); }

  // 确保默认偏好已设置（双保险，bootstrap 已加载 prefs.js）
  ensureDefaultPrefs();

  // 一次性迁移：v0.1.6 之前的 6 值 displayMode → v0.1.7 的 4 值 + titleOrder
  migrateLegacyDisplayMode();

  // 注册通知监听
  restoreAutomatic();
  registerNotifier();
  protectFeedRefresh();

  // 注册偏好变化观察者 — 设置改变后立即刷新列表
  registerPrefObserver();

  // 等待主窗口与 UI 就绪后再注入 CSS / 打补丁
  try {
    await Promise.all([
      Zotero.initializationPromise,
      Zotero.unlockPromise,
      Zotero.uiReadyPromise,
    ]);
  } catch (e) {}

  if (!addon.data.alive) return;
  protectFeedRefresh();

  // 注入 CSS
  // Enabling or updating an extension does not replay existing view events.
  for (const win of Zotero.getMainWindows()) {
    registerStyleSheet(win);
    setDocument(win.document);
    registerWindowResumeHandlers(win);
    for (const library of (win as any).ZoteroPane?.libraryViews ?? []) {
      if (library.loaded) attachLibrary(library);
    }
  }

  // 注册偏好面板
  try {
    Zotero.PreferencePanes.register({
      pluginID: addon.data.config.addonID,
      src: `chrome://${addon.data.config.addonRef}/content/preferences.xhtml`,
      label: "Dual Title",
      image: "chrome://dualtitle/content/icons/icon-auto.svg",
    });
    Zotero.debug("[DualTitle] Preferences registered");
  } catch (e) {
    Zotero.debug("[DualTitle] Prefs registration failed: " + e);
  }

  // 应用补丁
  try {
    patch();
  } catch (e) {
    Zotero.debug("[DualTitle] Patch failed: " + e);
  }

  // 注册右键菜单（暂时禁用，排查右键无响应问题）
  // try {
  //   registerMenu();
  // } catch (e) {
  //   Zotero.debug("[DualTitle] Menu registration failed: " + e);
  // }

  Zotero.debug("[DualTitle] Startup complete");
}

/**
 * 确保默认偏好值已写入 Zotero 偏好存储（双保险）
 */
function ensureDefaultPrefs() {
  const prefix = addon.data.config.prefsPrefix;
  for (const [key, value] of Object.entries(DEFAULT_PREFS)) {
    const fullKey = `${prefix}.${key}`;
    try {
      const existing = Zotero.Prefs.get(fullKey, true);
      if (existing === undefined || existing === null) {
        Zotero.Prefs.set(fullKey, value, true);
      }
    } catch (e) {
      // 静默处理
    }
  }
  // 迁移：旧版本颜色偏好为空字符串（使用 CSS 默认）→ 新默认色
  const colorDefaults: [string, string][] = [
    ["translationColor", "#6b6b6b"],
    ["translationColorDark", "#b9b9b9"],
  ];
  for (const [key, def] of colorDefaults) {
    try {
      const fullKey = `${prefix}.${key}`;
      if (Zotero.Prefs.get(fullKey, true) === "") {
        Zotero.Prefs.set(fullKey, def, true);
      }
    } catch (e) {
      // 静默处理
    }
  }
}

/**
 * 一次性迁移：v0.1.6 之前的 displayMode 6 值集合 → v0.1.7 的 4 值 + titleOrder 组合
 *
 * 迁移判据：displayMode 是否属于旧值集合 {translated-original, remark-original}
 * - translated-original → original-translated + titleOrder=subtitle-first
 * - remark-original     → original-remark     + titleOrder=subtitle-first
 * 新值集合不触发，幂等：迁移后 displayMode 必属于
 * {original, translated, original-translated, original-remark}，下次启动不再进入分支。
 */
function migrateLegacyDisplayMode() {
  const prefix = addon.data.config.prefsPrefix;
  try {
    const dm = String(Zotero.Prefs.get(`${prefix}.displayMode`, true) ?? "");
    if (dm === "translated-original" || dm === "remark-original") {
      const newDm =
        dm === "translated-original" ? "original-translated" : "original-remark";
      Zotero.Prefs.set(`${prefix}.displayMode`, newDm, true);
      Zotero.Prefs.set(`${prefix}.titleOrder`, "subtitle-first", true);
      Zotero.debug(
        `[DualTitle] Migrated displayMode: ${dm} → ${newDm} + titleOrder=subtitle-first`,
      );
    }
  } catch (e) {
    Zotero.debug("[DualTitle] migrateLegacyDisplayMode error: " + e);
  }
}

/**
 * 注册偏好变化观察者
 * 当 enableDualTitle / displayMode / translationFontSize / translationGap / rowHeightMultiplier 改变时刷新列表
 */
function registerPrefObserver() {
  if (_prefObserverRegistered) return;
  _prefObserverRegistered = true;
  const prefix = addon.data.config.prefsPrefix;

  const watchedKeys = [
    "enableDualTitle",
    "displayMode",
    "titleOrder",
    "subtitleFontWeight",
    "translationFontSize",
    "translationColor",
    "translationColorDark",
    "translationGap",
    "rowHeightMultiplier",
    "childRowHeightMode",
    "chineseRowHeightMode",
    "feedTranslate",
    "autoTranslate",
  ];

  // Native UIPropertiesChanged also rebuilds the WindowedList options.
  // Observe both preferences for hidden views and older Zotero versions.
  for (const key of ["fontSize", "uiDensity"]) {
    try {
      _prefObserverRefs.push(Zotero.Prefs.registerObserver(key, refresh));
    } catch (e) { Zotero.debug("[DualTitle] UI prefs: " + e); }
  }

  for (const key of ["translateSource", "sourceLanguage", "targetLanguage"]) {
    try {
      _prefObserverRefs.push(Zotero.Prefs.registerObserver("ZoteroPDFTranslate." + key, providerChanged));
    } catch (e) { Zotero.debug("[DualTitle] Provider prefs: " + e); }
  }

  for (const key of watchedKeys) {
    try {
      const ref = Zotero.Prefs.registerObserver(
        `${prefix}.${key}`,
        () => {
          if (key === "autoTranslate" || key === "feedTranslate") automaticPrefsChanged();
          try { refresh(); } catch (e) {}
        },
        true,
      );
      if (ref) _prefObserverRefs.push(ref);
    } catch (e) {
      Zotero.debug("[DualTitle] Pref observer register failed for " + key + ": " + e);
    }
  }
}

function unregisterPrefObserver() {
  for (const ref of _prefObserverRefs) {
    try { Zotero.Prefs.unregisterObserver(ref); } catch (e) {}
  }
  _prefObserverRefs = [];
  _prefObserverRegistered = false;
}

function registerStyleSheet(win: any) {
  try {
    const doc = win.document;
    // 避免重复注入
    if (doc.getElementById('dualtitle-styles')) return;

    const link = doc.createElementNS('http://www.w3.org/1999/xhtml', 'link') as HTMLLinkElement;
    link.id = 'dualtitle-styles';
    link.type = "text/css";
    link.rel = "stylesheet";
    link.href = `chrome://${addon.data.config.addonRef}/content/zoteroPane.css`;
    doc.documentElement?.appendChild(link);
  } catch (e) {
    Zotero.debug("[DualTitle] CSS injection failed: " + e);
  }
}

async function onMainWindowLoad(win: _ZoteroTypes.MainWindow): Promise<void> {
  setDocument(win.document);
  registerStyleSheet(win);
  registerWindowResumeHandlers(win);

  // 加载主窗口 FTL 本地化文件（菜单项标签等）
  try {
    // @ts-ignore MozXULElement is a Mozilla-specific API
    win.MozXULElement.insertFTLIfNeeded(
      `${addon.data.config.addonRef}-mainWindow.ftl`
    );
  } catch (e) {
    Zotero.debug("[DualTitle] FTL loading failed: " + e);
  }

  try { patch(); } catch (e) {}

  Zotero.debug("[DualTitle] Main window loaded");
}

function onLibraryViewLoad(win: Window, library: any) {
  registerStyleSheet(win);
  setDocument(win.document);
  attachLibrary(library);
}

function onLibraryViewUnload(win: Window, library: any) {
  removeLibrary(library);
}

function onMainWindowUnload(win: Window) {
  unregisterWindowResumeHandlers(win);
  removeWindow(win);
}

function onShutdown(): void {
  for (const cleanup of _resumeCleanups.values()) cleanup();
  _resumeCleanups.clear();
  shutdownAutomatic();
  shutdownBatch();
  shutdownTranslations();
  unprotectFeedRefresh();
  unregisterPrefObserver();
  unregisterNotifier();
  // unregisterMenu(); // 菜单已禁用
  unpatch();
  addon.data.alive = false;
  delete (Zotero as any)[addon.data.config.addonInstance];
  Zotero.debug("[DualTitle] Shutdown complete");
}

async function onNotify(
  event: string,
  type: string,
  ids: Array<string | number>,
  _extraData: { [key: string]: any },
) {
  // Native ItemTree already repaints modified items. Refreshing the whole
  // library here would race its selection restoration.
  if (event === "add" && type === "item") await enqueueAdded(ids);
  if (event === "modify" && type === "item") await enqueueAdded(takeUpdatedTitles(ids), true);
}

/**
 * 偏好面板事件
 * - load: 面板加载，绑定 HTML checkbox/select/input ↔ Zotero.Prefs
 * - pref: 偏好值改变时触发刷新
 */
function onPrefsEvent(type: string, data: { [key: string]: any }) {
  if (type === "load") {
    if (data.window?.document) bindBatch(data.window.document);
    bindPrefPaneUI(data.window);
    return;
  }
  // 其他事件触发刷新
  try {
    refresh();
  } catch (e) {}
}

/**
 * 绑定偏好面板中的 HTML 控件和 XUL 控件
 * 从 onPrefsEvent('load', { window }) 获得的 window.document 是偏好面板的内层文档
 * 注意：内联 <html:script> 在 Zotero 偏好面板中不会执行（片段加载方式剥离 script），
 * 因此必须在此回调中操作 DOM
 * 注意：HTML <select> / <input> 的 preference 属性在 Zotero 中不自动绑定（仅 XUL 元素支持），
 * 必须手动读写 Zotero.Prefs
 * menulist 是 XUL 元素，支持 preference 属性自动绑定
 */
function bindPrefPaneUI(win: Window | undefined) {
  if (!win?.document) return;
  const doc = win.document;
  const prefix = addon.data.config.prefsPrefix;
  const ref = addon.data.config.addonRef;

  // —— Checkbox 绑定 ——
  // 使用 XUL 原生 preference 属性绑定（在 preferences.xhtml 中设置）
  // 此处仅添加 command 事件监听以触发 UI 刷新
  // XUL <checkbox> 触发 command 事件
  const checkboxBindings = [
    { id: `zotero-prefpane-${ref}-enableDualTitle`, key: "enableDualTitle" },
    { id: `zotero-prefpane-${ref}-autoTranslate`, key: "autoTranslate" },
  ];
  for (const { id, key } of checkboxBindings) {
    const cb = doc.getElementById(id) as any;
    if (!cb) continue;
    // preference 属性已自动绑定偏好值，无需手动设置 checked
    cb.addEventListener("command", () => {
      // 仅触发 UI 刷新，偏好值已由 preference 属性自动管理
      if (key === "enableDualTitle") {
        try { refresh(); } catch (e) {}
      }
    });
  }

  // —— Menulist 绑定（标题内容） ——
  // menulist 是 XUL 元素，但为保险起见仍手动绑定
  const menulistBindings = [
    { id: `zotero-prefpane-${ref}-displayMode`, key: "displayMode" },
    { id: `zotero-prefpane-${ref}-titleOrder`, key: "titleOrder" },
    { id: `zotero-prefpane-${ref}-subtitleFontWeight`, key: "subtitleFontWeight" },
    { id: `zotero-prefpane-${ref}-childRowHeightMode`, key: "childRowHeightMode" },
    { id: `zotero-prefpane-${ref}-chineseRowHeightMode`, key: "chineseRowHeightMode" },
  ];
  for (const { id, key } of menulistBindings) {
    const sel = doc.getElementById(id) as any;
    if (!sel) continue;
    const fullKey = `${prefix}.${key}`;
    try {
      const val = String(Zotero.Prefs.get(fullKey, true));
      sel.value = val;
    } catch (e) {}
    sel.addEventListener("command", () => {
      try {
        Zotero.Prefs.set(fullKey, sel.value, true);
        try { refresh(); } catch (e) {}
      } catch (e) {}
    });
  }

  // —— Text Input 绑定（字号 px、间距 px、行高倍率） ——
  // 注意：rowHeightMultiplier 必须以 STRING 类型存储，避免 Mozilla 偏好系统
  // 的 getPrefType 检测到 INT 类型后用 setIntPref 截断小数
  const inputBindings = [
    { id: `zotero-prefpane-${ref}-translationFontSize`, key: "translationFontSize" },
    { id: `zotero-prefpane-${ref}-translationGap`, key: "translationGap" },
    { id: `zotero-prefpane-${ref}-rowHeightMultiplier`, key: "rowHeightMultiplier" },
  ];
  for (const { id, key } of inputBindings) {
    const inp = doc.getElementById(id) as HTMLInputElement;
    if (!inp) continue;
    const fullKey = `${prefix}.${key}`;
    try {
      // 读取：对于 rowHeightMultiplier 强制使用 getStringPref 以获得字符串值
      if (key === 'rowHeightMultiplier') {
        try {
          inp.value = Services.prefs.getStringPref(fullKey) ?? '';
        } catch (e) {
          // 如果偏好类型不是 STRING（旧版本残留 INT），尝试读取后转换
          try {
            const v = Services.prefs.getIntPref(fullKey);
            inp.value = String(v);
            // 同时修复偏好类型
            Services.prefs.clearUserPref(fullKey);
            Services.prefs.setStringPref(fullKey, String(v));
          } catch (e2) {
            inp.value = '2';
          }
        }
      } else {
        inp.value = String(Zotero.Prefs.get(fullKey, true) ?? '');
      }
    } catch (e) {}
    // 使用 change 事件而非 input 事件，避免数值输入过程中频繁刷新
    inp.addEventListener("change", () => {
      try {
        if (!inp.value.trim() || !inp.checkValidity()) {
          inp.value = String(Zotero.Prefs.get(fullKey, true) ?? DEFAULT_PREFS[key]);
          return;
        }
        if (key === 'rowHeightMultiplier') {
          // 强制 STRING 类型写入
          Services.prefs.setStringPref(fullKey, inp.value);
        } else {
          Zotero.Prefs.set(fullKey, Number(inp.value), true);
        }
        Zotero.debug("[DualTitle] Pref " + key + " = " + inp.value);
        try { refresh(); } catch (e) {}
      } catch (e) {
        Zotero.debug("[DualTitle] input handler error: " + e);
      }
    });
  }

  // —— 副标题颜色（亮/暗）：颜色框 + Hex 输入框双向同步（参考 zotero-hover-translate-eudic） ——
  // 亮色: translationColor（默认 #6b6b6b）;暗色: translationColorDark（默认 #b9b9b9）
  bindColorRow(doc, ref, prefix, "translationColor", "#6b6b6b");
  bindColorRow(doc, ref, prefix, "translationColorDark", "#b9b9b9");
}

/**
 * 绑定一组颜色控件（颜色框 + Hex 输入框 + 恢复默认按钮）与偏好双向同步
 * @param suffix 偏好键后缀（如 translationColor / translationColorDark）
 * @param defaultColor 恢复默认时使用的颜色
 */
function bindColorRow(
  doc: Document,
  ref: string,
  prefix: string,
  suffix: string,
  defaultColor: string,
) {
  const picker = doc.getElementById(`zotero-prefpane-${ref}-${suffix}`) as HTMLInputElement | null;
  const hexInput = doc.getElementById(`zotero-prefpane-${ref}-${suffix}Hex`) as HTMLInputElement | null;
  const resetBtn = doc.getElementById(`zotero-prefpane-${ref}-${suffix}Reset`) as any;
  if (!picker) return;
  const fullKey = `${prefix}.${suffix}`;
  // 从偏好读取当前颜色并同步到颜色框与 Hex 输入框
  const syncFromPref = () => {
    let stored = '';
    try { stored = String(Zotero.Prefs.get(fullKey, true) ?? ''); } catch (e) {}
    const m = stored.trim().match(/^#?([0-9a-fA-F]{6})$/);
    if (m) {
      const hex = '#' + m[1].toLowerCase();
      picker.value = hex;
      if (hexInput) hexInput.value = hex;
    } else {
      // 空值或非 hex 值：回退到默认色（若为空则写入默认色偏好）
      if (!stored.trim()) {
        try { Zotero.Prefs.set(fullKey, defaultColor, true); } catch (e) {}
      }
      picker.value = defaultColor;
      if (hexInput) hexInput.value = defaultColor;
    }
  };
  // 将控件当前值规范化后写入偏好（非法输入不写入，控件复位）
  const syncToPref = () => {
    const raw = String(hexInput?.value ?? '').trim();
    const m = raw.match(/^#?([0-9a-fA-F]{6})$/);
    if (m) {
      const hex = '#' + m[1].toLowerCase();
      picker.value = hex;
      if (hexInput && hexInput.value !== hex) hexInput.value = hex;
      try { Zotero.Prefs.set(fullKey, hex, true); } catch (e) {}
    } else {
      syncFromPref();
    }
    try { refresh(); } catch (e) {}
  };
  syncFromPref();
  // 颜色框 → Hex 输入框 + 偏好（同时监听 input/change，确保所有选色路径都写入偏好）
  const onPickerChange = () => {
    const hex = picker.value || defaultColor;
    if (hexInput) hexInput.value = hex;
    try { Zotero.Prefs.set(fullKey, hex, true); } catch (e) {}
    try { refresh(); } catch (e) {}
  };
  picker.addEventListener("input", onPickerChange);
  picker.addEventListener("change", onPickerChange);
  // Hex 输入框 → 偏好 + 颜色框（支持 #ffe94f / ffe94f 格式）
  if (hexInput) {
    hexInput.addEventListener("input", () => {
      if (/^#?[0-9a-f]{6}$/i.test(hexInput.value.trim())) syncToPref();
    });
    hexInput.addEventListener("change", syncToPref);
  }
  // 「恢复默认」按钮（恢复为默认色）
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      try { Zotero.Prefs.set(fullKey, defaultColor, true); } catch (e) {}
      picker.value = defaultColor;
      if (hexInput) hexInput.value = defaultColor;
      Zotero.debug(`[DualTitle] ${suffix} reset to ${defaultColor}`);
      try { refresh(); } catch (e) {}
    });
  }
}

function onShortcuts(type: string) {
  if (type === "translate") {
    const items = Zotero.getMainWindow()?.ZoteroPane?.getSelectedItems();
    if (items?.length) {
      void translateBatch(items);
    }
  }
}

let _notifierID: string | null = null;
function registerNotifier() {
  if (_notifierID) return;
  const callback = {
    notify: async (
      event: string, type: string, ids: Array<string | number>,
      extraData: { [key: string]: any },
    ) => {
      if (!addon?.data?.alive) { unregisterNotifier(); return; }
      await onNotify(event, type, ids, extraData);
    },
  };
  _notifierID = Zotero.Notifier.registerObserver(callback, ["item"]);
}

function unregisterNotifier() {
  if (_notifierID) {
    try {
      Zotero.Notifier.unregisterObserver(_notifierID);
    } catch (e) {}
    _notifierID = null;
  }
}

export default {
  onStartup, onShutdown, onMainWindowLoad, onMainWindowUnload,
  onLibraryViewLoad, onLibraryViewUnload, onNotify, onPrefsEvent, onShortcuts,
};
