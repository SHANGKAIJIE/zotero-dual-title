import { getTranslationFromExtra } from "./translate";
import { getPref as readPref } from "../utils/prefs";

// Zotero 11 has a separate virtual table for each library tab.
const windows = new Set<any>();
const tables = new Map<any, ReturnType<typeof attach>>();
let timer: any;
let refreshTimer: any;
let layoutTimer: any;
let idleDelay = 500;

// Repair visible layout changes promptly, even when the fallback check is idle.
function requestLayout() {
  if (layoutTimer != null || refreshTimer != null) return;
  layoutTimer = setTimeout(() => {
    layoutTimer = undefined;
    scan();
  }, 16);
}
const preferences = new Map<string, unknown>();
function getPref(key: Parameters<typeof readPref>[0]) {
  if (!preferences.has(key)) preferences.set(key, readPref(key));
  return preferences.get(key);
}

export function setDocument(doc: Document) {
  if (doc.defaultView) windows.add(doc.defaultView);
}

// Use the language field only. Never infer language from the title or change metadata.
export function isChineseLanguage(item: Zotero.Item): boolean {
  try {
    const code = String(item.getField("language") || "").trim();
    return /^(?:zh|zho|chi)(?:[-_][a-z0-9]+)*$/i.test(code);
  } catch {
    return false;
  }
}

function attach(view: any, tree: any) {
  const original = tree._renderItem;
  const hadOwn = Object.prototype.hasOwnProperty.call(tree, "_renderItem");
  let base = tree._rowHeight;
  let applied = base;
  let list: any;
  let active = true;
  let count = -1;
  let custom: number[][] = [];
  let dirty = true;
  let pending: any;
  let generation = 0;
  let compactRows = false;
  let compactChildren = false;
  function singleLine(item: any): boolean {
    if (!item || !compactRows) return false;
    return item.isRegularItem?.() ? isChineseLanguage(item) : compactChildren;
  }
  let lastBase = base;
  let rows: any;
  let cursor = 0;
  let result: number[][] = [];

  // Zotero 11 calls _toggleOpenState synchronously, then notifies the list.
  // Only intercept interactive toggles, not internal sort/search batch changes.
  const provider = view.rowProvider;
  const toggle = provider?.toggleOpenState;
  const mutate = provider?._toggleOpenState;
  const ownsToggle = provider && Object.prototype.hasOwnProperty.call(provider, "toggleOpenState");
  const ownsMutate = provider && Object.prototype.hasOwnProperty.call(provider, "_toggleOpenState");
  let interactive = false;
  function publicToggle(this: any, ...args: any[]) {
    const previous = interactive;
    interactive = true;
    try { return toggle.apply(this, args); }
    finally { interactive = previous; }
  }
  function changeRows(this: any, index: number, ...args: any[]) {
    const track = active && interactive && compactRows && !dirty &&
      rows === provider._rows && count === view.rowCount && list === tree._jsWindow;
    const value = mutate.call(this, index, ...args);
    if (!track || count === view.rowCount) return value;
    try {
      const start = index + 1;
      const delta = view.rowCount - count;
      const removedEnd = start + Math.max(0, -delta);
      const inserted: number[][] = [];
      for (let i = start; i < start + delta; i++) {
        const item = view.getRow(i)?.ref;
        if (singleLine(item)) inserted.push([i, base]);
      }
      // Keep offsets sorted, including any already expanded items below this one.
      const adjust = (heights: number[][]) => [
        ...heights.filter(([i]) => i < start),
        ...inserted,
        ...heights.filter(([i]) => i >= removedEnd).map(([i,h]) => [i + delta, h]),
      ];
      custom = adjust(custom);
      if (pending != null && start <= cursor) {
        result = adjust(result);
        cursor = Math.max(start, cursor + delta);
      }
      count = view.rowCount;
      // updateCustomRowHeights updates both the DOM height map and WindowedList
      // before Zotero runs its update listeners and restores the scroll position.
      tree.updateCustomRowHeights(custom);
    } catch (e) {
      dirty = true;
      Zotero.debug("[DualTitle] toggle: " + e);
    }
    return value;
  }
  if (typeof toggle === "function" && typeof mutate === "function" &&
      typeof tree.updateCustomRowHeights === "function") {
    provider.toggleOpenState = publicToggle;
    provider._toggleOpenState = changeRows;
  }
  function cancelWork() {
    generation++;
    if (pending != null) clearTimeout(pending);
    pending = undefined;
  }
  function render(index: number, old?: HTMLElement) {
    const node = original.call(tree, index, old);
    if (!active || !node) return node;
    try {
      // Native Zotero reuses the row but rebuilds its cells.
      node.classList.remove("dual-row-item");
      if (!compactRows) return node;
      const item = view.getRow(index)?.ref;
      const compact = singleLine(item);
      if (!compact && item?.isRegularItem?.()) injectTranslation(node, item);
      if (pending == null && !!tree._customRowHeightMap?.[index] !== compact) dirty = true;
      if (dirty || tree._rowHeight !== applied || tree._jsWindow !== list ||
          count !== view.rowCount || rows !== view.rowProvider?._rows) requestLayout();
    } catch (e) { Zotero.debug("[DualTitle] row: " + e); }
    return node;
  }
  const bound = render.bind(tree);
  tree._renderItem = render;

  function sync(force = false) {
    const next = tree._jsWindow;
    if (!next || !active) return;
    const enabled = getPref("enableDualTitle") !== false;
    const keepChildren = enabled && getPref("childRowHeightMode") === "keep";
    const currentRows = view.rowProvider?._rows;
    const changed = next !== list || tree._rowHeight !== applied || next.itemHeight !== applied;
    const rebuild = enabled !== compactRows || keepChildren !== compactChildren || (enabled && (dirty || count !== view.rowCount ||
      rows !== currentRows || next !== list));
    if (!force && !changed && !rebuild && (!enabled || next.customRowHeights === custom)) return;
    if (tree._rowHeight !== applied && tree._rowHeight > 10) base = tree._rowHeight;
    const mult = Number(getPref("rowHeightMultiplier"));
    applied = enabled ? Math.round(base * (mult >= 1 && mult <= 5 ? mult : 2)) : base;
    tree._rowHeight = applied;
    count = view.rowCount;
    rows = currentRows;
    compactRows = enabled;
    compactChildren = keepChildren;
    list = next;
    dirty = false;

    // Let the virtual list paint before classifying the rest of a large library.
    if (rebuild || base !== lastBase) {
      cancelWork();
      lastBase = base;
      const token = generation;
      result = [];
      cursor = 0;
      const collect = (end: number) => {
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
          pending = undefined;
          if (tree._jsWindow !== next || view.rowCount !== count ||
              view.rowProvider?._rows !== rows) { dirty = true; return; }
          try {
            const start = Date.now();
            const limit = Math.min(count, cursor + 2048);
            do { collect(Math.min(limit, cursor + 128)); }
            while (cursor < limit && Date.now() - start < 4);
            if (cursor < count) { pending = setTimeout(step, 8); return; }
            if (result.length === custom.length &&
                result.every(([i], k) => i === custom[k][0])) return;
            // A change below every mounted row only affects the scrollbar.
            let firstChange = 0;
            while (firstChange < custom.length && firstChange < result.length &&
                   custom[firstChange][0] === result[firstChange][0]) firstChange++;
            const affected = Math.min(custom[firstChange]?.[0] ?? Infinity,
                                      result[firstChange]?.[0] ?? Infinity);
            custom = result;
            tree.updateCustomRowHeights?.(custom);
            next.update();
            const mounted = next._renderedRows;
            if (!mounted?.size || typeof mounted.keys !== "function" ||
                Array.from(mounted.keys() as Iterable<number>).some(i => i >= affected)) {
              next.invalidate();
            }
          } catch (e) { Zotero.debug("[DualTitle] heights: " + e); }
        };
        pending = setTimeout(step, 24);
      }
    }
    if (next.customRowHeights !== custom && (enabled || next.customRowHeights?.length)) {
      tree.updateCustomRowHeights?.(custom);
    }
    // WindowedList captures a bound renderer when it is constructed.
    next.update({itemHeight: applied, renderItem: tree._renderItem === render
      ? bound : tree._renderItem.bind(tree)});
    next.invalidate();
    idleDelay = 500;
  }
  // Collection changes can replace the tree before the old renderer runs again.
  const bindings = [view.onRefresh, view.onRowCountChange].filter(event =>
    typeof event?.addListener === "function" && typeof event.removeListener === "function");
  const onViewChange = () => { if (active) requestLayout(); };
  for (const event of bindings) {
    try { event.addListener(onViewChange); }
    catch (e) { Zotero.debug("[DualTitle] listener: " + e); }
  }
  function detach() {
    for (const event of bindings) {
      try { event.removeListener(onViewChange); } catch {}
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
    tree._jsWindow.update({itemHeight: tree._rowHeight, renderItem: tree._renderItem.bind(tree)});
    tree._jsWindow.invalidate();
  }
  return {sync, detach};
}

const unloaded = new WeakSet<object>();
const libraryTrees = new WeakMap<object, any>();
function release(tree: any) {
  const state = tables.get(tree);
  tables.delete(tree);
  try { state?.detach(); } catch (e) { Zotero.debug("[DualTitle] detach: " + e); }
}

export function removeWindow(win: Window) {
  windows.delete(win);
  win.document.getElementById("dualtitle-styles")?.remove();
}

export function removeLibrary(library: any) {
  unloaded.add(library);
  release(libraryTrees.get(library));
  libraryTrees.delete(library);
}

function connect(library: any, force: boolean) {
  if (!library || unloaded.has(library)) return;
  const view = library.itemsView;
  const tree = view?.tree;
  if (!tree?._jsWindow || !tree._renderItem || !tree._rowHeight) return;
  const previous = libraryTrees.get(library);
  if (previous && previous !== tree) release(previous);
  libraryTrees.set(library, tree);
  try {
    if (!tables.has(tree)) tables.set(tree, attach(view, tree));
    tables.get(tree)!.sync(force);
  } catch (e) { Zotero.debug("[DualTitle] table: " + e); }
  return tree;
}

export function attachLibrary(library: any) {
  unloaded.delete(library);
  if (!connect(library, false)) requestLayout();
}

function scan(force = false) {
  const seen = new Set<any>();
  let waiting = false;
  for (const win of windows) {
    if (win.closed) { windows.delete(win); continue; }
    const pane = win.ZoteroPane;
    for (const library of pane?.libraryViews ?? [pane]) {
      if (library?.loaded === false) continue;
      const tree = connect(library, force);
      if (tree) seen.add(tree);
      else if (library) waiting = true;
    }
  }
  for (const tree of tables.keys()) if (!seen.has(tree)) release(tree);
  if (waiting) idleDelay = 500;
}

export function patch() {
  if (timer != null) return;
  function check() {
    try { scan(); } finally {
      timer = setTimeout(check, idleDelay);
      idleDelay = Math.min(4000, idleDelay * 2);
    }
  }
  check();
}
export function unpatch() {
  if (timer != null) clearTimeout(timer);
  timer = undefined;
  idleDelay = 500;
  if (layoutTimer != null) clearTimeout(layoutTimer);
  layoutTimer = undefined;
  if (refreshTimer != null) clearTimeout(refreshTimer);
  refreshTimer = undefined;
  preferences.clear();
  for (const win of windows) win.document?.getElementById("dualtitle-styles")?.remove();
  windows.clear();
  scan();
}
export function refresh() {
  preferences.clear();
  if (refreshTimer != null) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined;
    scan(true);
  }, 16);
}


function updateCellText(ct: HTMLElement, text: string) {
  // 只替换第一个文本节点，保留其他子元素（Ethereal Style 进度条等）
  let textNode: Node | null = null;
  let removedCount = 0;
  for (const child of Array.from(ct.childNodes) as Node[]) {
    if (child.nodeType === 3 && !textNode) {
      textNode = child;
      (textNode as Text).textContent = text;
    } else if (child.nodeType === 3 && textNode) {
      ct.removeChild(child);
      removedCount++;
    }
  }
  if (!textNode) {
    // 没有直接文本节点（cellText 只有非文本子元素，如 Ethereal Style span）
    // 直接设置 textContent = text 会移除所有子元素（丢失进度条）
    // 改用 insertBefore + 清空子元素内的文本
    ct.insertBefore(ct.ownerDocument!.createTextNode(text), ct.firstChild);
    const children = Array.from(ct.childNodes) as Node[];
    for (let i = 1; i < children.length; i++) {
      const child = children[i];
      if (child.nodeType !== 3 && child.textContent) {
        child.textContent = '';
      }
    }
  }
}

function cleanupDualRowClasses(div: HTMLElement, primaryCell: HTMLElement, item?: Zotero.Item) {
  div.classList.remove('dual-row-item');
  primaryCell.classList.remove('dual-row-primary', 'has-translation', 'translation-first');
  const oldTrans = primaryCell.querySelector('.dual-row-translation');
  if (oldTrans) oldTrans.remove();
  const ct = primaryCell.querySelector('.cell-text') as HTMLElement | null;
  if (ct) {
    if (item) {
      let realTitle = item.getField('title') as string;
      // 清理 PDF Translate 早期版本导致的拼接污染（仅作用于显示）
      try {
        const trans = getTranslation(item);
        const cleaned = stripAppendedTranslation(realTitle, trans);
        if (cleaned && cleaned !== realTitle) {
          realTitle = cleaned;
        }
      } catch (e) { /* silent */ }
      if (realTitle) updateCellText(ct, realTitle);
    } else if (ct.dataset.dualTitleOriginal) {
      updateCellText(ct, ct.dataset.dualTitleOriginal);
    }
    if (ct.dataset.dualTitleOriginal) delete ct.dataset.dualTitleOriginal;
  }
}

function calcCellTextOffset(firstLine: HTMLElement): number {
  let offset = 0;
  const indent = firstLine.querySelector(':scope > .cell-indent') as HTMLElement | null;
  if (indent) {
    const ps = indent.style.paddingInlineStart;
    offset += ps ? (parseFloat(ps) || 0) : 0;
  }
  if (firstLine.querySelector(':scope > .twisty')) offset += 20;
  if (firstLine.querySelector(':scope > .cell-icon, :scope > .icon-item-type')) offset += 20;
  offset += 4;
  return Math.round(offset);
}

function injectTranslation(div: HTMLElement, item: Zotero.Item) {
  const dm = getPref('displayMode');
  if (dm === 'original') return;
  const isRemarkMode = dm === 'original-remark';
  const translation = isRemarkMode ? null : getTranslation(item);
  const secondLineContent = isRemarkMode ? getRemark(item) : translation;
  if (!secondLineContent) return;
  const primaryCell = div.querySelector('.cell.primary') as HTMLElement;
  if (!primaryCell) return;
  const doc = div.ownerDocument;
  const secondLineFirst = getPref('titleOrder') === 'subtitle-first';
  const showTranslatedOnly = dm === 'translated';

  // === 模式 2：仅翻译标题（替换原标题文字） ===
  if (showTranslatedOnly) {
    cleanupDualRowClasses(div, primaryCell, item);
    const cellText = primaryCell.querySelector('.cell-text') as HTMLElement | null;
    if (cellText) updateCellText(cellText, translation || '');
    return;
  }

  // === 模式 3 & 4：双行显示（翻译或简记） ===
  div.classList.add('dual-row-item');
  primaryCell.classList.add('dual-row-primary');
  primaryCell.classList.toggle('has-translation', true);
  primaryCell.classList.toggle('translation-first', secondLineFirst);

  // 读取原始 title 并清理 PDF Translate 早期版本导致的拼接污染
  // 污染格式: "英文原标题中文翻译" (无分隔符)
  // 检测方法：如果 title 末尾包含与 extra 中翻译相同的子串（允许标点差异），则剥离
  let originalTitle = item.getField('title') as string;
  if (originalTitle && secondLineContent && originalTitle.length > secondLineContent.length * 2) {
    const transNormalized = translation ?? getTranslation(item) ?? '';
    const cleaned = stripAppendedTranslation(originalTitle, transNormalized);
    if (cleaned && cleaned !== originalTitle) {
      originalTitle = cleaned;
    }
  }

  const ct = primaryCell.querySelector('.cell-text') as HTMLElement | null;
  if (ct && originalTitle && ct.textContent !== originalTitle && !ct.childElementCount) {
    updateCellText(ct, originalTitle);
  }
  // Keep native icons and tags in their original order.
  const firstLine = doc.createElement('span');
  firstLine.className = 'dual-row-first-line';
  while (primaryCell.firstChild) firstLine.appendChild(primaryCell.firstChild);
  primaryCell.appendChild(firstLine);

  const alignPadding = calcCellTextOffset(firstLine);

  let transSpan = primaryCell.querySelector('.dual-row-translation') as HTMLElement;
  if (!transSpan) {
    transSpan = doc.createElement('span');
    transSpan.className = 'dual-row-translation';
    primaryCell.appendChild(transSpan);
  }
  transSpan.textContent = secondLineContent || '';
  transSpan.style.paddingLeft = `${alignPadding}px`;

  let fontSize = parseFloat(String(getPref('translationFontSize') || '12'));
  if (isNaN(fontSize) || fontSize < 6 || fontSize > 32) fontSize = 12;
  transSpan.style.fontSize = `${fontSize}px`;

  const color = String(getPref('translationColor') || '');
  if (color) {
    transSpan.style.color = color;
  } else {
    transSpan.style.color = '';
  }

  // 暗色主题下的副标题颜色（跟随 Zotero 亮暗主题切换）
  // 通过 CSS 变量 + @media (prefers-color-scheme: dark) 在暗色主题下覆盖亮色
  const darkColor = String(getPref('translationColorDark') || '');
  if (darkColor) {
    transSpan.style.setProperty('--dual-title-dark-color', darkColor);
  } else {
    transSpan.style.removeProperty('--dual-title-dark-color');
  }

  // 副标题字重（v0.1.7 新增）
  const fontWeight = String(getPref('subtitleFontWeight') || 'normal');
  transSpan.style.fontWeight = fontWeight;

  let gap = parseInt(String(getPref('translationGap') || '2'), 10);
  if (isNaN(gap) || gap < 0 || gap > 40) gap = 2;
  if (secondLineFirst) {
    transSpan.style.marginTop = '0';
    transSpan.style.marginBottom = `${gap}px`;
  } else {
    transSpan.style.marginTop = `${gap}px`;
    transSpan.style.marginBottom = '0';
  }
}

// Cache only rendered items. Batch scans must not populate this cache.
const renderedTranslations = new WeakMap<Zotero.Item, { extra: string; value: string | null }>();
function getTranslation(item: Zotero.Item): string | null {
  const extra = String(item.getField("extra") || "");
  if (!extra) return null;
  const cached = renderedTranslations.get(item);
  if (cached?.extra === extra) return cached.value;
  const value = getTranslationFromExtra(item, extra);
  if (extra.length <= 4096) renderedTranslations.set(item, {extra, value});
  else renderedTranslations.delete(item);
  return value;
}

function getRemark(item: Zotero.Item): string | null {
  return getFieldFromExtra(item, ["remark"]);
}

/**
 * 从 extra 字段中按 key 列表查找值（优先级从前往后）
 */
/**
 * 检测并剥离拼接在原标题末尾的翻译文本
 * PDF Translate 早期版本会将翻译直接追加到 title 末尾（无分隔符）
 *
 * 策略：
 * 1. 如果 extra 中有 translation（中文），在 title 末尾查找该中文子串
 * 2. 允许标点差异（句号/逗号/括号等变换）
 * 3. 只剥离明确以中文/全角字符开始的部分（保护英文标题不被误切）
 */
function stripAppendedTranslation(title: string, translation: string | null): string | null {
  if (!title || !translation) return null;
  if (title.length <= translation.length) return null;

  // 如果原标题已经包含中文字符，跳过拼接检测
  // PDFT 拼接翻译只可能发生在英文标题上，中文标题无需处理
  if (/[\u4e00-\u9FFF\u3400-\u4DBF]/.test(title)) return null;

  // 从 title 末尾开始，寻找与 translation 匹配的连续中文字符串
  let matchLen = 0;
  let minStart = title.length;

  // 用翻译中最长的连续中文字段来定位
  // 先把 translation 按非中文字符分割成片段
  const segments = translation.match(/[\u4e00-\u9FFF\u3400-\u4DBF\u3000-\u303F\uff00-\uffef]+[\u4e00-\u9FFF\u3400-\u4DBF]*/g) || [];
  for (const seg of segments) {
    if (seg.length < 3) continue; // 至少 3 个中文字符才有意义
    const pos = title.lastIndexOf(seg);
    if (pos !== -1 && pos > title.length / 2) {
      // 翻译出现在 title 的后半段 → 确认污染
      if (pos < minStart) {
        minStart = pos;
        matchLen = Math.max(matchLen, seg.length);
      }
    }
  }

  if (minStart < title.length && matchLen >= 3) {
    // 从第一个匹配的中文片段开始剥离
    const cleaned = title.substring(0, minStart).trim();
    if (cleaned && cleaned.length > translation.length / 2) {
      return cleaned;
    }
  }

  return null;
}

function getFieldFromExtra(item: Zotero.Item, keys: string[]): string | null {
  const extra = item.getField('extra') as string;
  if (!extra) return null;
  const lines = extra.split('\n');
  for (const line of lines) {
    const match = line.trim().match(/^([a-zA-Z][a-zA-Z _-]+):\s*(.+)$/);
    if (!match) continue;
    const key = match[1].trim()
      .replace(/([a-z])([A-Z])/g, '$1-$2')
      .toLowerCase()
      .replace(/[\s_]+/g, '-');
    if (keys.includes(key)) {
      return match[2].trim();
    }
  }
  return null;
}
