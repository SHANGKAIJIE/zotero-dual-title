"use strict";
(() => {
  // package.json
  var config = {
    addonName: "Dual Title",
    addonID: "dualtitle@dual-title.zotero",
    addonRef: "dualtitle",
    addonInstance: "DualTitle",
    prefsPrefix: "extensions.zotero.dualtitle"
  };

  // src/modules/translate.ts
  function detectSource() {
    if (hasPDFTranslate()) return "pdf-translate";
    return "none";
  }
  function hasPDFTranslate() {
    return typeof Zotero.PDFTranslate?.api?.translate === "function";
  }
  var translationLine = /^\s*(title[\s_-]*translation|dual[\s_-]*row[\s_-]*translation)\s*[:：]\s*(.*)$/i;
  function failure(text) {
    return /^(?:\[(?:PDF\s*Translate|Error|错误)\]\s*)?(?:翻译失败|翻譯失敗|翻译出错|翻译错误|translation failed|failed to translate|translation error|translate failed)(?:[!！.。]|[:：]\s*.*)?$/i.test(text.trim());
  }
  function getTranslationFromExtra(item, extra = String(item.getField("extra") || "")) {
    if (!extra || !/translation/i.test(extra)) return null;
    let fallback = null;
    for (const line of extra.split("\n")) {
      const match = line.match(translationLine);
      const value = match?.[2].trim();
      if (!match || !value || failure(value)) continue;
      if (/^title/i.test(match[1])) return value;
      fallback ??= value;
    }
    return fallback;
  }
  async function saveTranslation(item, value) {
    const before = String(item.getField("extra") || "");
    const lines = before ? before.split("\n") : [];
    const index = lines.findIndex((line) => translationLine.test(line));
    if (index < 0) lines.push("titleTranslation: " + value);
    else lines[index] = lines[index].match(translationLine)[1] + ": " + value;
    const after = lines.join("\n");
    item.setField("extra", after);
    try {
      await item.saveTx();
    } catch (e) {
      if (item.getField("extra") === after) item.setField("extra", before);
      throw e;
    }
  }
  async function translateTitle(item, canSave, stop) {
    if (!item.isRegularItem()) return null;
    const title = item.getField("title");
    if (!title) return null;
    const existing = getTranslationFromExtra(item);
    if (existing) return existing;
    const source = detectSource();
    if (source === "none") return null;
    let result = null;
    try {
      if (source === "pdf-translate") {
        const request = translateViaPDFT(item, title);
        if (stop) {
          let timer2;
          const timeout = new Promise((resolve) => {
            timer2 = setTimeout(() => resolve(null), 6e4);
          });
          try {
            result = await Promise.race([request, stop, timeout]);
          } finally {
            clearTimeout(timer2);
          }
        } else {
          result = await request;
        }
      }
    } catch (e) {
      Zotero.logError(new Error("[DualTitle] Translation failed: " + String(e?.message || e)));
      return null;
    }
    if (typeof result !== "string" || !result.trim()) return null;
    result = result.replace(/[\r\n]+/g, " ").trim();
    if (item.deleted || item.getField("title") !== title || getTranslationFromExtra(item) || canSave && !canSave()) return null;
    if (failure(result)) return null;
    await saveTranslation(item, result);
    return result;
  }
  async function translateViaPDFT(item, title) {
    const task = await Zotero.PDFTranslate.api.translate(title, {
      pluginID: "dualtitle@dual-title.zotero",
      itemID: item.id
    });
    return task?.status === "success" ? task.result : null;
  }
  function isChinese(text) {
    const cjkChars = text.match(/[\u4e00-\u9FFF\u3400-\u4DBF]/g);
    if (!cjkChars) return false;
    return cjkChars.length / text.length > 0.3;
  }

  // src/utils/prefs.ts
  var PREFS_PREFIX = config.prefsPrefix;
  var DEFAULT_VALUES = {
    enableDualTitle: true,
    displayMode: "original-translated",
    titleOrder: "original-first",
    subtitleFontWeight: "normal",
    translationFontSize: 12,
    translationColor: "#6b6b6b",
    translationColorDark: "#b9b9b9",
    translationGap: 2,
    rowHeightMultiplier: "2",
    childRowHeightMode: "keep",
    autoTranslate: true
  };
  function getPref(key) {
    const fullKey = `${PREFS_PREFIX}.${key}`;
    if (key === "rowHeightMultiplier") {
      try {
        const prefType = Services.prefs.getPrefType(fullKey);
        if (prefType === Services.prefs.PREF_STRING) {
          return Services.prefs.getStringPref(fullKey);
        } else if (prefType === Services.prefs.PREF_INT) {
          const intVal = Services.prefs.getIntPref(fullKey);
          Services.prefs.clearUserPref(fullKey);
          Services.prefs.setStringPref(fullKey, String(intVal));
          return String(intVal);
        }
        return DEFAULT_VALUES[key];
      } catch (e) {
        return DEFAULT_VALUES[key];
      }
    }
    const val = Zotero.Prefs.get(fullKey, true);
    if (val === void 0 || val === null) {
      return DEFAULT_VALUES[key];
    }
    return val;
  }

  // src/modules/itemTreePatch.ts
  var windows = /* @__PURE__ */ new Set();
  var tables = /* @__PURE__ */ new Map();
  var timer;
  var refreshTimer;
  var layoutTimer;
  var idleDelay = 500;
  function requestLayout() {
    if (layoutTimer != null || refreshTimer != null) return;
    layoutTimer = setTimeout(() => {
      layoutTimer = void 0;
      scan();
    }, 16);
  }
  var preferences = /* @__PURE__ */ new Map();
  function getPref2(key) {
    if (!preferences.has(key)) preferences.set(key, getPref(key));
    return preferences.get(key);
  }
  function setDocument(doc) {
    if (doc.defaultView) windows.add(doc.defaultView);
  }
  function isChineseLanguage(item) {
    try {
      const code = String(item.getField("language") || "").trim();
      return /^(?:zh|zho|chi)(?:[-_][a-z0-9]+)*$/i.test(code);
    } catch {
      return false;
    }
  }
  function attach(view, tree) {
    const original = tree._renderItem;
    const hadOwn = Object.prototype.hasOwnProperty.call(tree, "_renderItem");
    let base = tree._rowHeight;
    let applied = base;
    let list;
    let active = true;
    let count = -1;
    let custom = [];
    let dirty = true;
    let pending;
    let generation = 0;
    let compactRows = false;
    let compactChildren = false;
    function singleLine(item) {
      if (!item || !compactRows) return false;
      return item.isRegularItem?.() ? isChineseLanguage(item) : compactChildren;
    }
    let lastBase = base;
    let rows;
    let cursor = 0;
    let result = [];
    const provider = view.rowProvider;
    const toggle = provider?.toggleOpenState;
    const mutate = provider?._toggleOpenState;
    const ownsToggle = provider && Object.prototype.hasOwnProperty.call(provider, "toggleOpenState");
    const ownsMutate = provider && Object.prototype.hasOwnProperty.call(provider, "_toggleOpenState");
    let interactive = false;
    function publicToggle(...args) {
      const previous = interactive;
      interactive = true;
      try {
        return toggle.apply(this, args);
      } finally {
        interactive = previous;
      }
    }
    function changeRows(index, ...args) {
      const track = active && interactive && compactRows && !dirty && rows === provider._rows && count === view.rowCount && list === tree._jsWindow;
      const value = mutate.call(this, index, ...args);
      if (!track || count === view.rowCount) return value;
      try {
        const start = index + 1;
        const delta = view.rowCount - count;
        const removedEnd = start + Math.max(0, -delta);
        const inserted = [];
        for (let i = start; i < start + delta; i++) {
          const item = view.getRow(i)?.ref;
          if (singleLine(item)) inserted.push([i, base]);
        }
        const adjust = (heights) => [
          ...heights.filter(([i]) => i < start),
          ...inserted,
          ...heights.filter(([i]) => i >= removedEnd).map(([i, h]) => [i + delta, h])
        ];
        custom = adjust(custom);
        if (pending != null && start <= cursor) {
          result = adjust(result);
          cursor = Math.max(start, cursor + delta);
        }
        count = view.rowCount;
        tree.updateCustomRowHeights(custom);
      } catch (e) {
        dirty = true;
        Zotero.debug("[DualTitle] toggle: " + e);
      }
      return value;
    }
    if (typeof toggle === "function" && typeof mutate === "function" && typeof tree.updateCustomRowHeights === "function") {
      provider.toggleOpenState = publicToggle;
      provider._toggleOpenState = changeRows;
    }
    function cancelWork() {
      generation++;
      if (pending != null) clearTimeout(pending);
      pending = void 0;
    }
    function render(index, old) {
      const node = original.call(tree, index, old);
      if (!active || !node) return node;
      try {
        node.classList.remove("dual-row-item");
        if (!compactRows) return node;
        const item = view.getRow(index)?.ref;
        const compact = singleLine(item);
        if (!compact && item?.isRegularItem?.()) injectTranslation(node, item);
        if (pending == null && !!tree._customRowHeightMap?.[index] !== compact) dirty = true;
        if (dirty || tree._rowHeight !== applied || tree._jsWindow !== list || count !== view.rowCount || rows !== view.rowProvider?._rows) requestLayout();
      } catch (e) {
        Zotero.debug("[DualTitle] row: " + e);
      }
      return node;
    }
    const bound = render.bind(tree);
    tree._renderItem = render;
    function sync(force = false) {
      const next = tree._jsWindow;
      if (!next || !active) return;
      const enabled = getPref2("enableDualTitle") !== false;
      const keepChildren = enabled && getPref2("childRowHeightMode") === "keep";
      const currentRows = view.rowProvider?._rows;
      const changed = next !== list || tree._rowHeight !== applied || next.itemHeight !== applied;
      const rebuild = enabled !== compactRows || keepChildren !== compactChildren || enabled && (dirty || count !== view.rowCount || rows !== currentRows || next !== list);
      if (!force && !changed && !rebuild && (!enabled || next.customRowHeights === custom)) return;
      if (tree._rowHeight !== applied && tree._rowHeight > 10) base = tree._rowHeight;
      const mult = Number(getPref2("rowHeightMultiplier"));
      applied = enabled ? Math.round(base * (mult >= 1 && mult <= 5 ? mult : 2)) : base;
      tree._rowHeight = applied;
      count = view.rowCount;
      rows = currentRows;
      compactRows = enabled;
      compactChildren = keepChildren;
      list = next;
      dirty = false;
      if (rebuild || base !== lastBase) {
        cancelWork();
        lastBase = base;
        const token = generation;
        result = [];
        cursor = 0;
        const collect = (end) => {
          for (; cursor < end; cursor++) {
            const item = view.getRow(cursor)?.ref;
            if (singleLine(item)) result.push([cursor, base]);
          }
        };
        if (enabled) collect(Math.min(count, 64));
        custom = result.slice();
        if (enabled && cursor < count) {
          const step = () => {
            if (!active || token !== generation) return;
            pending = void 0;
            if (tree._jsWindow !== next || view.rowCount !== count || view.rowProvider?._rows !== rows) {
              dirty = true;
              return;
            }
            try {
              const start = Date.now();
              const limit = Math.min(count, cursor + 2048);
              do {
                collect(Math.min(limit, cursor + 128));
              } while (cursor < limit && Date.now() - start < 4);
              if (cursor < count) {
                pending = setTimeout(step, 8);
                return;
              }
              if (result.length === custom.length && result.every(([i], k) => i === custom[k][0])) return;
              let firstChange = 0;
              while (firstChange < custom.length && firstChange < result.length && custom[firstChange][0] === result[firstChange][0]) firstChange++;
              const affected = Math.min(
                custom[firstChange]?.[0] ?? Infinity,
                result[firstChange]?.[0] ?? Infinity
              );
              custom = result;
              tree.updateCustomRowHeights?.(custom);
              next.update();
              const mounted = next._renderedRows;
              if (!mounted?.size || typeof mounted.keys !== "function" || Array.from(mounted.keys()).some((i) => i >= affected)) {
                next.invalidate();
              }
            } catch (e) {
              Zotero.debug("[DualTitle] heights: " + e);
            }
          };
          pending = setTimeout(step, 24);
        }
      }
      if (next.customRowHeights !== custom && (enabled || next.customRowHeights?.length)) {
        tree.updateCustomRowHeights?.(custom);
      }
      next.update({ itemHeight: applied, renderItem: tree._renderItem === render ? bound : tree._renderItem.bind(tree) });
      next.invalidate();
      idleDelay = 500;
    }
    const bindings = [view.onRefresh, view.onRowCountChange].filter((event) => typeof event?.addListener === "function" && typeof event.removeListener === "function");
    const onViewChange = () => {
      if (active) requestLayout();
    };
    for (const event of bindings) {
      try {
        event.addListener(onViewChange);
      } catch (e) {
        Zotero.debug("[DualTitle] listener: " + e);
      }
    }
    function detach() {
      for (const event of bindings) {
        try {
          event.removeListener(onViewChange);
        } catch {
        }
      }
      cancelWork();
      active = false;
      if (provider?.toggleOpenState === publicToggle) {
        if (ownsToggle) provider.toggleOpenState = toggle;
        else delete provider.toggleOpenState;
      }
      if (provider?._toggleOpenState === changeRows) {
        if (ownsMutate) provider._toggleOpenState = mutate;
        else delete provider._toggleOpenState;
      }
      if (tree._renderItem === render) {
        if (hadOwn) tree._renderItem = original;
        else delete tree._renderItem;
      }
      if (!tree._jsWindow) return;
      if (tree._rowHeight === applied) tree._rowHeight = base;
      tree.updateCustomRowHeights?.(tree.props?.customRowHeights ?? []);
      tree._jsWindow.update({ itemHeight: tree._rowHeight, renderItem: tree._renderItem.bind(tree) });
      tree._jsWindow.invalidate();
    }
    return { sync, detach };
  }
  var unloaded = /* @__PURE__ */ new WeakSet();
  var libraryTrees = /* @__PURE__ */ new WeakMap();
  function release(tree) {
    const state = tables.get(tree);
    tables.delete(tree);
    try {
      state?.detach();
    } catch (e) {
      Zotero.debug("[DualTitle] detach: " + e);
    }
  }
  function removeWindow(win) {
    windows.delete(win);
    win.document.getElementById("dualtitle-styles")?.remove();
  }
  function removeLibrary(library2) {
    unloaded.add(library2);
    release(libraryTrees.get(library2));
    libraryTrees.delete(library2);
  }
  function connect(library2, force) {
    if (!library2 || unloaded.has(library2)) return;
    const view = library2.itemsView;
    const tree = view?.tree;
    if (!tree?._jsWindow || !tree._renderItem || !tree._rowHeight) return;
    const previous = libraryTrees.get(library2);
    if (previous && previous !== tree) release(previous);
    libraryTrees.set(library2, tree);
    try {
      if (!tables.has(tree)) tables.set(tree, attach(view, tree));
      tables.get(tree).sync(force);
    } catch (e) {
      Zotero.debug("[DualTitle] table: " + e);
    }
    return tree;
  }
  function attachLibrary(library2) {
    unloaded.delete(library2);
    if (!connect(library2, false)) requestLayout();
  }
  function scan(force = false) {
    const seen = /* @__PURE__ */ new Set();
    let waiting = false;
    for (const win of windows) {
      if (win.closed) {
        windows.delete(win);
        continue;
      }
      const pane = win.ZoteroPane;
      for (const library2 of pane?.libraryViews ?? [pane]) {
        if (library2?.loaded === false) continue;
        const tree = connect(library2, force);
        if (tree) seen.add(tree);
        else if (library2) waiting = true;
      }
    }
    for (const tree of tables.keys()) if (!seen.has(tree)) release(tree);
    if (waiting) idleDelay = 500;
  }
  function patch() {
    if (timer != null) return;
    function check() {
      try {
        scan();
      } finally {
        timer = setTimeout(check, idleDelay);
        idleDelay = Math.min(4e3, idleDelay * 2);
      }
    }
    check();
  }
  function unpatch() {
    if (timer != null) clearTimeout(timer);
    timer = void 0;
    idleDelay = 500;
    if (layoutTimer != null) clearTimeout(layoutTimer);
    layoutTimer = void 0;
    if (refreshTimer != null) clearTimeout(refreshTimer);
    refreshTimer = void 0;
    preferences.clear();
    for (const win of windows) win.document?.getElementById("dualtitle-styles")?.remove();
    windows.clear();
    scan();
  }
  function refresh() {
    preferences.clear();
    if (refreshTimer != null) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = void 0;
      scan(true);
    }, 16);
  }
  function updateCellText(ct, text) {
    let textNode = null;
    let removedCount = 0;
    for (const child of Array.from(ct.childNodes)) {
      if (child.nodeType === 3 && !textNode) {
        textNode = child;
        textNode.textContent = text;
      } else if (child.nodeType === 3 && textNode) {
        ct.removeChild(child);
        removedCount++;
      }
    }
    if (!textNode) {
      ct.insertBefore(ct.ownerDocument.createTextNode(text), ct.firstChild);
      const children = Array.from(ct.childNodes);
      for (let i = 1; i < children.length; i++) {
        const child = children[i];
        if (child.nodeType !== 3 && child.textContent) {
          child.textContent = "";
        }
      }
    }
  }
  function cleanupDualRowClasses(div, primaryCell, item) {
    div.classList.remove("dual-row-item");
    primaryCell.classList.remove("dual-row-primary", "has-translation", "translation-first");
    const oldTrans = primaryCell.querySelector(".dual-row-translation");
    if (oldTrans) oldTrans.remove();
    const ct = primaryCell.querySelector(".cell-text");
    if (ct) {
      if (item) {
        let realTitle = item.getField("title");
        try {
          const trans = getTranslation(item);
          const cleaned = stripAppendedTranslation(realTitle, trans);
          if (cleaned && cleaned !== realTitle) {
            realTitle = cleaned;
          }
        } catch (e) {
        }
        if (realTitle) updateCellText(ct, realTitle);
      } else if (ct.dataset.dualTitleOriginal) {
        updateCellText(ct, ct.dataset.dualTitleOriginal);
      }
      if (ct.dataset.dualTitleOriginal) delete ct.dataset.dualTitleOriginal;
    }
  }
  function calcCellTextOffset(firstLine) {
    let offset = 0;
    const indent = firstLine.querySelector(":scope > .cell-indent");
    if (indent) {
      const ps = indent.style.paddingInlineStart;
      offset += ps ? parseFloat(ps) || 0 : 0;
    }
    if (firstLine.querySelector(":scope > .twisty")) offset += 20;
    if (firstLine.querySelector(":scope > .cell-icon, :scope > .icon-item-type")) offset += 20;
    offset += 4;
    return Math.round(offset);
  }
  function injectTranslation(div, item) {
    const dm = getPref2("displayMode");
    if (dm === "original") return;
    const isRemarkMode = dm === "original-remark";
    const translation = isRemarkMode ? null : getTranslation(item);
    const secondLineContent = isRemarkMode ? getRemark(item) : translation;
    if (!secondLineContent) return;
    const primaryCell = div.querySelector(".cell.primary");
    if (!primaryCell) return;
    const doc = div.ownerDocument;
    const secondLineFirst = getPref2("titleOrder") === "subtitle-first";
    const showTranslatedOnly = dm === "translated";
    if (showTranslatedOnly) {
      cleanupDualRowClasses(div, primaryCell, item);
      const cellText = primaryCell.querySelector(".cell-text");
      if (cellText) updateCellText(cellText, translation || "");
      return;
    }
    div.classList.add("dual-row-item");
    primaryCell.classList.add("dual-row-primary");
    primaryCell.classList.toggle("has-translation", true);
    primaryCell.classList.toggle("translation-first", secondLineFirst);
    let originalTitle = item.getField("title");
    if (originalTitle && secondLineContent && originalTitle.length > secondLineContent.length * 2) {
      const transNormalized = translation ?? getTranslation(item) ?? "";
      const cleaned = stripAppendedTranslation(originalTitle, transNormalized);
      if (cleaned && cleaned !== originalTitle) {
        originalTitle = cleaned;
      }
    }
    const ct = primaryCell.querySelector(".cell-text");
    if (ct && originalTitle && ct.textContent !== originalTitle && !ct.childElementCount) {
      updateCellText(ct, originalTitle);
    }
    const firstLine = doc.createElement("span");
    firstLine.className = "dual-row-first-line";
    while (primaryCell.firstChild) firstLine.appendChild(primaryCell.firstChild);
    primaryCell.appendChild(firstLine);
    const alignPadding = calcCellTextOffset(firstLine);
    let transSpan = primaryCell.querySelector(".dual-row-translation");
    if (!transSpan) {
      transSpan = doc.createElement("span");
      transSpan.className = "dual-row-translation";
      primaryCell.appendChild(transSpan);
    }
    transSpan.textContent = secondLineContent || "";
    transSpan.style.paddingLeft = `${alignPadding}px`;
    let fontSize = parseFloat(String(getPref2("translationFontSize") || "12"));
    if (isNaN(fontSize) || fontSize < 6 || fontSize > 32) fontSize = 12;
    transSpan.style.fontSize = `${fontSize}px`;
    const color = String(getPref2("translationColor") || "");
    if (color) {
      transSpan.style.color = color;
    } else {
      transSpan.style.color = "";
    }
    const darkColor = String(getPref2("translationColorDark") || "");
    if (darkColor) {
      transSpan.style.setProperty("--dual-title-dark-color", darkColor);
    } else {
      transSpan.style.removeProperty("--dual-title-dark-color");
    }
    const fontWeight = String(getPref2("subtitleFontWeight") || "normal");
    transSpan.style.fontWeight = fontWeight;
    let gap = parseInt(String(getPref2("translationGap") || "2"), 10);
    if (isNaN(gap) || gap < 0 || gap > 40) gap = 2;
    if (secondLineFirst) {
      transSpan.style.marginTop = "0";
      transSpan.style.marginBottom = `${gap}px`;
    } else {
      transSpan.style.marginTop = `${gap}px`;
      transSpan.style.marginBottom = "0";
    }
  }
  var renderedTranslations = /* @__PURE__ */ new WeakMap();
  function getTranslation(item) {
    const extra = String(item.getField("extra") || "");
    if (!extra) return null;
    const cached = renderedTranslations.get(item);
    if (cached?.extra === extra) return cached.value;
    const value = getTranslationFromExtra(item, extra);
    if (extra.length <= 4096) renderedTranslations.set(item, { extra, value });
    else renderedTranslations.delete(item);
    return value;
  }
  function getRemark(item) {
    return getFieldFromExtra(item, ["remark"]);
  }
  function stripAppendedTranslation(title, translation) {
    if (!title || !translation) return null;
    if (title.length <= translation.length) return null;
    if (/[\u4e00-\u9FFF\u3400-\u4DBF]/.test(title)) return null;
    let matchLen = 0;
    let minStart = title.length;
    const segments = translation.match(/[\u4e00-\u9FFF\u3400-\u4DBF\u3000-\u303F\uff00-\uffef]+[\u4e00-\u9FFF\u3400-\u4DBF]*/g) || [];
    for (const seg of segments) {
      if (seg.length < 3) continue;
      const pos = title.lastIndexOf(seg);
      if (pos !== -1 && pos > title.length / 2) {
        if (pos < minStart) {
          minStart = pos;
          matchLen = Math.max(matchLen, seg.length);
        }
      }
    }
    if (minStart < title.length && matchLen >= 3) {
      const cleaned = title.substring(0, minStart).trim();
      if (cleaned && cleaned.length > translation.length / 2) {
        return cleaned;
      }
    }
    return null;
  }
  function getFieldFromExtra(item, keys) {
    const extra = item.getField("extra");
    if (!extra) return null;
    const lines = extra.split("\n");
    for (const line of lines) {
      const match = line.trim().match(/^([a-zA-Z][a-zA-Z _-]+):\s*(.+)$/);
      if (!match) continue;
      const key = match[1].trim().replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase().replace(/[\s_]+/g, "-");
      if (keys.includes(key)) {
        return match[2].trim();
      }
    }
    return null;
  }

  // src/modules/batch.ts
  var startupTimer;
  var automatic = false;
  var startupKey = "extensions.zotero.dualtitle.startupTranslate";
  function scheduleStartupBatch(started) {
    if (startupTimer != null) return;
    startupTimer = setTimeout(() => {
      startupTimer = void 0;
      if (Zotero.Prefs.get(startupKey, true) === true && !running) void run(true);
    }, Math.max(0, 6e4 - (Date.now() - started)));
  }
  var panel;
  var running = false;
  var cancelled = false;
  var stopRequest;
  var total = 0;
  var done = 0;
  var saved = 0;
  var failed = 0;
  var skipped = 0;
  var message = "";
  var name = "";
  var chinese = true;
  var tr = (cn, en) => chinese ? cn : en;
  var pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  function library() {
    const pane = Zotero.getMainWindow()?.ZoteroPane;
    const ids = pane?.getSelectedLibraryIDs?.();
    return ids?.length === 1 ? Zotero.Libraries.get(ids[0]) : null;
  }
  function draw() {
    if (!panel) return;
    try {
      const get = (key) => panel.getElementById("dualtitle-batch-" + key);
      const bar = get("progress");
      if (!bar) return;
      get("start").disabled = running;
      get("stop").disabled = !running || cancelled;
      bar.max = total || 1;
      if (running && !total) bar.removeAttribute("value");
      else bar.value = done;
      const counts = tr(
        "\u6210\u529F " + saved + " \xB7 \u5931\u8D25 " + failed + " \xB7 \u8DF3\u8FC7 " + skipped,
        "Saved " + saved + " \xB7 Failed " + failed + " \xB7 Skipped " + skipped
      );
      const progress = total ? "  " + done + "/" + total + " (" + Math.floor(100 * done / total) + "%)" : "";
      get("status").textContent = [name, message + progress, name ? counts : ""].filter(Boolean).join("  \xB7  ");
    } catch {
      panel = void 0;
    }
  }
  function eligible(item, id) {
    if (!item || item.libraryID !== id || item.deleted || !item.isRegularItem() || isChineseLanguage(item) || item.isEditable?.() === false) return false;
    const title = String(item.getField("title") || "").trim();
    return !!title && !isChinese(title) && !getTranslationFromExtra(item);
  }
  async function run(auto = false) {
    if (running) return;
    running = true;
    automatic = auto;
    chinese = String(Zotero.locale || "zh").startsWith("zh");
    cancelled = false;
    total = done = saved = failed = skipped = 0;
    name = "";
    try {
      const lib = auto ? Zotero.Libraries.get(Zotero.Libraries.userLibraryID) : library();
      if (!lib || !lib.editable) {
        message = tr("\u8BF7\u5728\u4E3B\u7A97\u53E3\u9009\u62E9\u4E00\u4E2A\u53EF\u7F16\u8F91\u7684\u6587\u5E93\u3002", "Select one editable library in Zotero.");
        return;
      }
      if (detectSource() === "none") {
        message = tr("\u8BF7\u5148\u5B89\u88C5\u5E76\u542F\u7528 PDF Translate\u3002", "Install and enable PDF Translate first.");
        return;
      }
      name = lib.name;
      message = tr("\u6B63\u5728\u7B5B\u9009\u6807\u9898\u2026", "Scanning titles\u2026");
      draw();
      const id = lib.libraryID;
      const ids = await Zotero.Items.getAll(id, true, false, true);
      const queue = [];
      for (let i = 0; i < ids.length && !cancelled; i += 100) {
        if (auto && !Zotero.Prefs.get(startupKey, true)) {
          cancelled = true;
          break;
        }
        const items = await Zotero.Items.getAsync(ids.slice(i, i + 100));
        for (const item of items) {
          if (eligible(item, id)) queue.push(item.id);
          else skipped++;
        }
        if (!cancelled) {
          message = tr("\u6B63\u5728\u7B5B\u9009 ", "Scanning ") + Math.min(i + 100, ids.length) + "/" + ids.length;
          draw();
          await pause(0);
        }
      }
      total = queue.length;
      if (!cancelled) message = tr("\u6B63\u5728\u7FFB\u8BD1", "Translating");
      draw();
      for (const key of queue) {
        if (auto && !Zotero.Prefs.get(startupKey, true)) cancelled = true;
        if (cancelled) break;
        try {
          const item = Zotero.Items.get(key);
          if (!eligible(item, id)) skipped++;
          else {
            const stop = new Promise((resolve) => {
              stopRequest = () => resolve(null);
            });
            const result = await translateTitle(item, () => !cancelled && eligible(item, id), stop);
            stopRequest = void 0;
            if (result) saved++;
            else if (cancelled) break;
            else if (!eligible(item, id)) skipped++;
            else failed++;
          }
        } catch {
          failed++;
        }
        done++;
        draw();
        if (done < total && !cancelled) await pause(300);
      }
      message = cancelled ? tr("\u5DF2\u505C\u6B62", "Stopped") : !total ? tr("\u6CA1\u6709\u5F85\u7FFB\u8BD1\u7684\u6807\u9898", "No titles to translate") : tr("\u5DF2\u5B8C\u6210", "Finished");
    } catch (e) {
      message = tr("\u6279\u91CF\u7FFB\u8BD1\u4E2D\u65AD\uFF0C\u8BF7\u68C0\u67E5\u6587\u5E93\u548C\u7FFB\u8BD1\u670D\u52A1\u3002", "Interrupted. Check the library and translation service.");
      Zotero.debug("[DualTitle] batch: " + e);
    } finally {
      stopRequest = void 0;
      running = false;
      draw();
    }
  }
  function bindBatch(doc) {
    const start = doc.getElementById("dualtitle-batch-start");
    const stop = doc.getElementById("dualtitle-batch-stop");
    if (!start || !stop) return;
    panel = doc;
    chinese = !String(Zotero.locale || "zh").toLowerCase().startsWith("en");
    if (!start.hasAttribute("data-bound")) {
      const checkbox = doc.getElementById("zotero-prefpane-dualtitle-startupTranslate");
      checkbox?.addEventListener("command", () => {
        if (!checkbox.checked && running && automatic) {
          cancelled = true;
          stopRequest?.();
        }
      });
      start.setAttribute("data-bound", "true");
      start.addEventListener("command", () => void run());
      stop.addEventListener("command", () => {
        if (!running) return;
        cancelled = true;
        stopRequest?.();
        message = tr("\u6B63\u5728\u505C\u6B62\u2026", "Stopping\u2026");
        draw();
      });
      doc.defaultView?.addEventListener("unload", () => {
        if (panel === doc) panel = void 0;
      }, { once: true });
    }
    draw();
  }
  function shutdownBatch() {
    if (startupTimer != null) clearTimeout(startupTimer);
    startupTimer = void 0;
    cancelled = true;
    stopRequest?.();
    panel = void 0;
  }

  // src/utils/locale.ts
  var _l10n = null;
  function initLocale() {
    try {
      _l10n = new Localization([`${config.addonRef}-addon.ftl`], true);
      addon.data.locale = { current: _l10n };
    } catch {
      try {
        const L10n = Zotero[Symbol.for("Localization")] || Localization;
        _l10n = new L10n([`${config.addonRef}-addon.ftl`], true);
        addon.data.locale = { current: _l10n };
      } catch {
      }
    }
  }

  // src/hooks.ts
  var DEFAULT_PREFS = {
    enableDualTitle: true,
    displayMode: "original-translated",
    titleOrder: "original-first",
    subtitleFontWeight: "normal",
    translationFontSize: 12,
    translationGap: 2,
    rowHeightMultiplier: "2",
    autoTranslate: true,
    startupTranslate: false,
    translationColor: "#6b6b6b",
    translationColorDark: "#b9b9b9"
  };
  var _prefObserverRegistered = false;
  var _prefObserverRefs = [];
  async function onStartup(appStartup = false) {
    const started = Date.now();
    Zotero.debug("[DualTitle] onStartup: initializing...");
    try {
      initLocale();
    } catch (e) {
      Zotero.debug("[DualTitle] Locale init failed: " + e);
    }
    ensureDefaultPrefs();
    migrateLegacyDisplayMode();
    registerNotifier();
    registerPrefObserver();
    try {
      await Promise.all([
        Zotero.initializationPromise,
        Zotero.unlockPromise,
        Zotero.uiReadyPromise
      ]);
    } catch (e) {
    }
    if (!addon.data.alive) return;
    if (appStartup) scheduleStartupBatch(started);
    for (const win of Zotero.getMainWindows()) {
      registerStyleSheet(win);
      setDocument(win.document);
      for (const library2 of win.ZoteroPane?.libraryViews ?? []) {
        if (library2.loaded) attachLibrary(library2);
      }
    }
    try {
      Zotero.PreferencePanes.register({
        pluginID: addon.data.config.addonID,
        src: `chrome://${addon.data.config.addonRef}/content/preferences.xhtml`,
        label: "Dual Title"
      });
      Zotero.debug("[DualTitle] Preferences registered");
    } catch (e) {
      Zotero.debug("[DualTitle] Prefs registration failed: " + e);
    }
    try {
      patch();
    } catch (e) {
      Zotero.debug("[DualTitle] Patch failed: " + e);
    }
    Zotero.debug("[DualTitle] Startup complete");
  }
  function ensureDefaultPrefs() {
    const prefix = addon.data.config.prefsPrefix;
    for (const [key, value] of Object.entries(DEFAULT_PREFS)) {
      const fullKey = `${prefix}.${key}`;
      try {
        const existing = Zotero.Prefs.get(fullKey, true);
        if (existing === void 0 || existing === null) {
          Zotero.Prefs.set(fullKey, value, true);
        }
      } catch (e) {
      }
    }
    const colorDefaults = [
      ["translationColor", "#6b6b6b"],
      ["translationColorDark", "#b9b9b9"]
    ];
    for (const [key, def] of colorDefaults) {
      try {
        const fullKey = `${prefix}.${key}`;
        if (Zotero.Prefs.get(fullKey, true) === "") {
          Zotero.Prefs.set(fullKey, def, true);
        }
      } catch (e) {
      }
    }
  }
  function migrateLegacyDisplayMode() {
    const prefix = addon.data.config.prefsPrefix;
    try {
      const dm = String(Zotero.Prefs.get(`${prefix}.displayMode`, true) ?? "");
      if (dm === "translated-original" || dm === "remark-original") {
        const newDm = dm === "translated-original" ? "original-translated" : "original-remark";
        Zotero.Prefs.set(`${prefix}.displayMode`, newDm, true);
        Zotero.Prefs.set(`${prefix}.titleOrder`, "subtitle-first", true);
        Zotero.debug(
          `[DualTitle] Migrated displayMode: ${dm} \u2192 ${newDm} + titleOrder=subtitle-first`
        );
      }
    } catch (e) {
      Zotero.debug("[DualTitle] migrateLegacyDisplayMode error: " + e);
    }
  }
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
      "childRowHeightMode"
    ];
    for (const key of watchedKeys) {
      try {
        const ref = Zotero.Prefs.registerObserver(
          `${prefix}.${key}`,
          () => {
            try {
              refresh();
            } catch (e) {
            }
          },
          true
        );
        if (ref) _prefObserverRefs.push(ref);
      } catch (e) {
        Zotero.debug("[DualTitle] Pref observer register failed for " + key + ": " + e);
      }
    }
  }
  function unregisterPrefObserver() {
    for (const ref of _prefObserverRefs) {
      try {
        Zotero.Prefs.unregisterObserver(ref);
      } catch (e) {
      }
    }
    _prefObserverRefs = [];
    _prefObserverRegistered = false;
  }
  function registerStyleSheet(win) {
    try {
      const doc = win.document;
      if (doc.getElementById("dualtitle-styles")) return;
      const link = doc.createElementNS("http://www.w3.org/1999/xhtml", "link");
      link.id = "dualtitle-styles";
      link.type = "text/css";
      link.rel = "stylesheet";
      link.href = `chrome://${addon.data.config.addonRef}/content/zoteroPane.css`;
      doc.documentElement?.appendChild(link);
    } catch (e) {
      Zotero.debug("[DualTitle] CSS injection failed: " + e);
    }
  }
  async function onMainWindowLoad(win) {
    setDocument(win.document);
    registerStyleSheet(win);
    try {
      win.MozXULElement.insertFTLIfNeeded(
        `${addon.data.config.addonRef}-mainWindow.ftl`
      );
    } catch (e) {
      Zotero.debug("[DualTitle] FTL loading failed: " + e);
    }
    try {
      patch();
    } catch (e) {
    }
    Zotero.debug("[DualTitle] Main window loaded");
  }
  function onLibraryViewLoad(win, library2) {
    registerStyleSheet(win);
    setDocument(win.document);
    attachLibrary(library2);
  }
  function onLibraryViewUnload(win, library2) {
    removeLibrary(library2);
  }
  function onMainWindowUnload(win) {
    removeWindow(win);
  }
  function onShutdown() {
    shutdownBatch();
    unregisterPrefObserver();
    unregisterNotifier();
    unpatch();
    addon.data.alive = false;
    delete Zotero[addon.data.config.addonInstance];
    Zotero.debug("[DualTitle] Shutdown complete");
  }
  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  async function onNotify(event, type, ids, extraData) {
    if (event === "add" && type === "item") {
      try {
        const autoTranslate = Zotero.Prefs.get(
          `${addon.data.config.prefsPrefix}.autoTranslate`,
          true
        );
        if (autoTranslate === false) return;
        for (const id of ids) {
          const item = Zotero.Items.get(id);
          if (!item || !item.isRegularItem()) continue;
          const title = item.getField("title");
          if (!title || isChinese(title)) continue;
          if (getTranslationFromExtra(item)) continue;
          delay(500).then(() => {
            translateTitle(item).catch(
              (e) => Zotero.debug("[DualTitle] translateTitle failed: " + e)
            );
          });
        }
      } catch (e) {
        Zotero.debug("[DualTitle] autoTranslate error: " + e);
      }
    }
  }
  function onPrefsEvent(type, data) {
    if (type === "load") {
      if (data.window?.document) bindBatch(data.window.document);
      bindPrefPaneUI(data.window);
      return;
    }
    try {
      refresh();
    } catch (e) {
    }
  }
  function bindPrefPaneUI(win) {
    if (!win?.document) return;
    const doc = win.document;
    const prefix = addon.data.config.prefsPrefix;
    const ref = addon.data.config.addonRef;
    const checkboxBindings = [
      { id: `zotero-prefpane-${ref}-enableDualTitle`, key: "enableDualTitle" },
      { id: `zotero-prefpane-${ref}-autoTranslate`, key: "autoTranslate" }
    ];
    for (const { id, key } of checkboxBindings) {
      const cb = doc.getElementById(id);
      if (!cb) continue;
      cb.addEventListener("command", () => {
        if (key === "enableDualTitle") {
          try {
            refresh();
          } catch (e) {
          }
        }
      });
    }
    const menulistBindings = [
      { id: `zotero-prefpane-${ref}-displayMode`, key: "displayMode" },
      { id: `zotero-prefpane-${ref}-titleOrder`, key: "titleOrder" },
      { id: `zotero-prefpane-${ref}-subtitleFontWeight`, key: "subtitleFontWeight" },
      { id: `zotero-prefpane-${ref}-childRowHeightMode`, key: "childRowHeightMode" }
    ];
    for (const { id, key } of menulistBindings) {
      const sel = doc.getElementById(id);
      if (!sel) continue;
      const fullKey = `${prefix}.${key}`;
      try {
        const val = String(Zotero.Prefs.get(fullKey, true));
        sel.value = val;
      } catch (e) {
      }
      sel.addEventListener("command", () => {
        try {
          Zotero.Prefs.set(fullKey, sel.value, true);
          try {
            refresh();
          } catch (e) {
          }
        } catch (e) {
        }
      });
    }
    const inputBindings = [
      { id: `zotero-prefpane-${ref}-translationFontSize`, key: "translationFontSize" },
      { id: `zotero-prefpane-${ref}-translationGap`, key: "translationGap" },
      { id: `zotero-prefpane-${ref}-rowHeightMultiplier`, key: "rowHeightMultiplier" }
    ];
    for (const { id, key } of inputBindings) {
      const inp = doc.getElementById(id);
      if (!inp) continue;
      const fullKey = `${prefix}.${key}`;
      try {
        if (key === "rowHeightMultiplier") {
          try {
            inp.value = Services.prefs.getStringPref(fullKey) ?? "";
          } catch (e) {
            try {
              const v = Services.prefs.getIntPref(fullKey);
              inp.value = String(v);
              Services.prefs.clearUserPref(fullKey);
              Services.prefs.setStringPref(fullKey, String(v));
            } catch (e2) {
              inp.value = "2";
            }
          }
        } else {
          inp.value = String(Zotero.Prefs.get(fullKey, true) ?? "");
        }
      } catch (e) {
      }
      inp.addEventListener("change", () => {
        try {
          if (key === "rowHeightMultiplier") {
            Services.prefs.setStringPref(fullKey, inp.value);
          } else {
            Zotero.Prefs.set(fullKey, inp.value, true);
          }
          Zotero.debug("[DualTitle] Pref " + key + " = " + inp.value);
          try {
            refresh();
          } catch (e) {
          }
        } catch (e) {
          Zotero.debug("[DualTitle] input handler error: " + e);
        }
      });
    }
    bindColorRow(doc, ref, prefix, "translationColor", "#6b6b6b");
    bindColorRow(doc, ref, prefix, "translationColorDark", "#b9b9b9");
  }
  function bindColorRow(doc, ref, prefix, suffix, defaultColor) {
    const picker = doc.getElementById(`zotero-prefpane-${ref}-${suffix}`);
    const hexInput = doc.getElementById(`zotero-prefpane-${ref}-${suffix}Hex`);
    const resetBtn = doc.getElementById(`zotero-prefpane-${ref}-${suffix}Reset`);
    if (!picker) return;
    const fullKey = `${prefix}.${suffix}`;
    const syncFromPref = () => {
      let stored = "";
      try {
        stored = String(Zotero.Prefs.get(fullKey, true) ?? "");
      } catch (e) {
      }
      const m = stored.trim().match(/^#?([0-9a-fA-F]{6})$/);
      if (m) {
        const hex = "#" + m[1].toLowerCase();
        picker.value = hex;
        if (hexInput) hexInput.value = hex;
      } else {
        if (!stored.trim()) {
          try {
            Zotero.Prefs.set(fullKey, defaultColor, true);
          } catch (e) {
          }
        }
        picker.value = defaultColor;
        if (hexInput) hexInput.value = defaultColor;
      }
    };
    const syncToPref = () => {
      const raw = String(hexInput?.value ?? "").trim();
      const m = raw.match(/^#?([0-9a-fA-F]{6})$/);
      if (m) {
        const hex = "#" + m[1].toLowerCase();
        picker.value = hex;
        if (hexInput && hexInput.value !== hex) hexInput.value = hex;
        try {
          Zotero.Prefs.set(fullKey, hex, true);
        } catch (e) {
        }
      } else {
        syncFromPref();
      }
      try {
        refresh();
      } catch (e) {
      }
    };
    syncFromPref();
    const onPickerChange = () => {
      const hex = picker.value || defaultColor;
      if (hexInput) hexInput.value = hex;
      try {
        Zotero.Prefs.set(fullKey, hex, true);
      } catch (e) {
      }
      try {
        refresh();
      } catch (e) {
      }
    };
    picker.addEventListener("input", onPickerChange);
    picker.addEventListener("change", onPickerChange);
    if (hexInput) {
      hexInput.addEventListener("input", syncToPref);
      hexInput.addEventListener("change", syncToPref);
    }
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        try {
          Zotero.Prefs.set(fullKey, defaultColor, true);
        } catch (e) {
        }
        picker.value = defaultColor;
        if (hexInput) hexInput.value = defaultColor;
        Zotero.debug(`[DualTitle] ${suffix} reset to ${defaultColor}`);
        try {
          refresh();
        } catch (e) {
        }
      });
    }
  }
  function onShortcuts(type) {
    if (type === "translate") {
      const items = Zotero.getMainWindow()?.ZoteroPane?.getSelectedItems();
      if (items?.length) {
        for (const item of items) translateTitle(item);
      }
    }
  }
  var _notifierID = null;
  function registerNotifier() {
    if (_notifierID) return;
    const callback = {
      notify: async (event, type, ids, extraData) => {
        if (!addon?.data?.alive) {
          unregisterNotifier();
          return;
        }
        await onNotify(event, type, ids, extraData);
      }
    };
    _notifierID = Zotero.Notifier.registerObserver(callback, ["item"]);
  }
  function unregisterNotifier() {
    if (_notifierID) {
      try {
        Zotero.Notifier.unregisterObserver(_notifierID);
      } catch (e) {
      }
      _notifierID = null;
    }
  }
  var hooks_default = {
    onStartup,
    onShutdown,
    onMainWindowLoad,
    onMainWindowUnload,
    onLibraryViewLoad,
    onLibraryViewUnload,
    onNotify,
    onPrefsEvent,
    onShortcuts
  };

  // src/addon.ts
  var Addon = class {
    data;
    hooks;
    api;
    constructor() {
      this.data = {
        alive: true,
        config,
        env: "production"
      };
      this.hooks = hooks_default;
      this.api = {};
    }
  };
  var addon_default = Addon;

  // src/index.ts
  if (!Zotero[config.addonInstance]) {
    _globalThis.addon = new addon_default();
    Zotero[config.addonInstance] = addon;
  }
})();
