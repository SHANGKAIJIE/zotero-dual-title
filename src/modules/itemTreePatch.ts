import { getTranslationFromExtra, isChinese } from "./translate";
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

function uiScale() {
  const scale = Number(Zotero.Prefs.get("fontSize"));
  return scale >= 0.5 && scale <= 4 ? scale : 1;
}

function numericPref(
  key: "translationFontSize" | "translationGap" | "rowHeightMultiplier",
  min: number,
  max: number,
  fallback: number,
) {
  const value = Number(getPref(key));
  return Number.isFinite(value) && value >= min && value <= max
    ? value
    : fallback;
}

function metrics(tree: any, base: number, dual: boolean, enabled = false) {
  const scale = uiScale();
  const font =
    Math.round(numericPref("translationFontSize", 6, 32, 12) * scale * 10) / 10;
  const gap = Math.round(numericPref("translationGap", 0, 40, 2) * scale);
  const originalLine = Math.ceil(
    (Number(tree._renderedTextHeight) || 17) * scale,
  );
  const minimum = dual ? originalLine + Math.ceil(font * 1.3) + gap + 4 : base;
  const scaled = Math.round(base * numericPref("rowHeightMultiplier", 1, 5, 2));
  return {
    font,
    gap,
    minimum,
    height: enabled ? Math.max(scaled, minimum) : base,
  };
}

function attach(view: any, tree: any, library?: any) {
  const original = tree._renderItem;
  const hadOwn = Object.prototype.hasOwnProperty.call(tree, "_renderItem");
  let base = tree._rowHeight;
  let applied = base;
  let layout = metrics(tree, base, false);
  let list: any;
  let active = true;
  let count = -1;
  let custom: number[][] = [];
  let dirty = true;
  let pending: any;
  let generation = 0;
  let enabledForView = false;
  let keepChildHeight = false;
  let keepChinese = false;
  // A zero override lets WindowedList use its main row height.
  function overrideHeight(item: any): number {
    if (!item) return 0;
    if (!item.isRegularItem?.()) return keepChildHeight ? base : 0;
    if (!keepChinese) return 0;
    const title = String(item.getField("title") || "")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (!isChinese(title)) return 0;
    const mode = getPref("displayMode");
    const second =
      mode === "original-remark"
        ? getRemark(item)
        : mode === "original-translated" && getTranslation(item);
    return second ? Math.max(base, layout.minimum) : base;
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
  const ownsToggle =
    provider &&
    Object.prototype.hasOwnProperty.call(provider, "toggleOpenState");
  const ownsMutate =
    provider &&
    Object.prototype.hasOwnProperty.call(provider, "_toggleOpenState");
  let interactive = false;
  function publicToggle(this: any, ...args: any[]) {
    // An immediately opened tab may have painted the parent before its
    // deferred layout pass. Reconcile the baseline before shifting offsets.
    if (active && !interactive && (keepChildHeight || keepChinese)) {
      try {
        sync();
      } catch {
        dirty = true;
      }
    }
    const previous = interactive;
    interactive = true;
    try {
      return toggle.apply(this, args);
    } finally {
      interactive = previous;
    }
  }
  function changeRows(this: any, index: number, ...args: any[]) {
    const track =
      active &&
      interactive &&
      (keepChildHeight || keepChinese) &&
      !dirty &&
      rows === provider._rows &&
      count === view.rowCount &&
      list === tree._jsWindow;
    const value = mutate.call(this, index, ...args);
    if (!track || count === view.rowCount) return value;
    try {
      const start = index + 1;
      const delta = view.rowCount - count;
      const removedEnd = start + Math.max(0, -delta);
      const inserted: number[][] = [];
      for (let i = start; i < start + delta; i++) {
        const item = view.getRow(i)?.ref;
        const height = overrideHeight(item);
        if (height) inserted.push([i, height]);
      }
      // Keep offsets sorted, including any already expanded items below this one.
      const adjust = (heights: number[][]) => [
        ...heights.filter(([i]) => i < start),
        ...inserted,
        ...heights
          .filter(([i]) => i >= removedEnd)
          .map(([i, h]) => [i + delta, h]),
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
  if (
    typeof toggle === "function" &&
    typeof mutate === "function" &&
    typeof tree.updateCustomRowHeights === "function"
  ) {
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
      if (!enabledForView) return node;
      const item = view.getRow(index)?.ref;
      const compact = overrideHeight(item);
      if (item?.isRegularItem?.()) {
        injectTranslation(node, item, layout);
      }
      if (Number(tree._customRowHeightMap?.[index] || 0) !== compact) {
        // Keep the first visible paint correct even if Zotero replaced its
        // backing rows before we could observe the expand/collapse event.
        node.style.height = (compact || applied) + "px";
        if (pending == null) dirty = true;
      }
      if (
        dirty ||
        tree._rowHeight !== applied ||
        tree._jsWindow !== list ||
        count !== view.rowCount ||
        rows !== view.rowProvider?._rows
      )
        requestLayout();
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
    const enabled = getPref("enableDualTitle") !== false;
    const dual =
      enabled &&
      getPref("displayMode") !== "original" &&
      getPref("displayMode") !== "translated";
    const compactChinese =
      enabled && getPref("chineseRowHeightMode") === "keep";
    const keepChildren = enabled && getPref("childRowHeightMode") === "keep";
    const currentRows = view.rowProvider?._rows;
    const changed =
      next !== list ||
      tree._rowHeight !== applied ||
      next.itemHeight !== applied;
    const rebuild =
      enabled !== enabledForView ||
      keepChildren !== keepChildHeight ||
      keepChinese !== compactChinese ||
      (compactChinese && (force || changed)) ||
      (enabled &&
        (dirty ||
          count !== view.rowCount ||
          rows !== currentRows ||
          next !== list));
    if (
      !force &&
      !changed &&
      !rebuild &&
      (!enabled || next.customRowHeights === custom)
    )
      return;
    // _rowHeight may already include our multiplier. Read Zotero's native
    // measurement on each layout change, even if the two happen to coincide.
    const native = tree._getRowHeight?.();
    if (Number.isFinite(native) && native > 0) base = native;
    else if (tree._rowHeight !== applied && tree._rowHeight > 10)
      base = tree._rowHeight;
    layout = metrics(tree, base, dual, enabled);
    applied = layout.height;
    tree._rowHeight = applied;
    count = view.rowCount;
    rows = currentRows;
    enabledForView = enabled;
    keepChildHeight = keepChildren;
    keepChinese = compactChinese;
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
          const height = overrideHeight(item);
          if (height) result.push([cursor, height]);
        }
      };
      if (keepChildren || compactChinese) collect(Math.min(count, 64));
      custom = result.slice();
      if ((keepChildren || compactChinese) && cursor < count) {
        const step = () => {
          if (!active || token !== generation) return;
          pending = undefined;
          if (
            tree._jsWindow !== next ||
            view.rowCount !== count ||
            view.rowProvider?._rows !== rows
          ) {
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
            if (
              result.length === custom.length &&
              result.every(
                ([i, h], k) => i === custom[k][0] && h === custom[k][1],
              )
            )
              return;
            // A change below every mounted row only affects the scrollbar.
            let firstChange = 0;
            while (
              firstChange < custom.length &&
              firstChange < result.length &&
              custom[firstChange][0] === result[firstChange][0] &&
              custom[firstChange][1] === result[firstChange][1]
            )
              firstChange++;
            const affected = Math.min(
              custom[firstChange]?.[0] ?? Infinity,
              result[firstChange]?.[0] ?? Infinity,
            );
            custom = result;
            tree.updateCustomRowHeights?.(custom);
            next.update();
            const mounted = next._renderedRows;
            if (
              !mounted?.size ||
              typeof mounted.keys !== "function" ||
              Array.from(mounted.keys() as Iterable<number>).some(
                (i) => i >= affected,
              )
            ) {
              next.invalidate();
            }
          } catch (e) {
            Zotero.debug("[DualTitle] heights: " + e);
          }
        };
        pending = setTimeout(step, 24);
      }
    }
    // WindowedList.update computes the scroll extent from its previous
    // offsets before rebuilding them. Reapply only when offsets changed.
    const heightChanged = next.itemHeight !== applied;
    const customChanged = next.customRowHeights !== custom;
    if (customChanged && (enabled || next.customRowHeights?.length)) {
      tree.updateCustomRowHeights?.(custom);
    }
    // WindowedList captures a bound renderer when it is constructed.
    next.update({
      itemHeight: applied,
      renderItem:
        tree._renderItem === render ? bound : tree._renderItem.bind(tree),
    });
    if (heightChanged && custom.length) next.update();
    next.invalidate();
    idleDelay = 500;
  }
  // Zotero 11 resets itemHeight AND customRowHeights in updateFontSize.
  // Finish the update in the same turn, before a one-line frame is painted.
  const updateFontSize = tree.updateFontSize;
  const ownFontUpdate = Object.prototype.hasOwnProperty.call(
    tree,
    "updateFontSize",
  );
  function fontChanged(this: any, ...args: any[]) {
    const before = tree._jsWindow;
    const anchor = before?.getFirstVisibleRow?.();
    const result = updateFontSize.apply(this, args);
    if (active && getPref("enableDualTitle") !== false) {
      try {
        sync(true);
        if (
          before &&
          before === tree._jsWindow &&
          anchor > 0 &&
          anchor < view.rowCount
        ) {
          before.scrollToRow?.(anchor, true);
        }
      } catch (e) {
        requestLayout();
        Zotero.debug("[DualTitle] font: " + e);
      }
    }
    return result;
  }
  if (typeof updateFontSize === "function") tree.updateFontSize = fontChanged;

  // Collection changes can replace the tree before the old renderer runs again.
  const bindings = [view.onRefresh, view.onRowCountChange].filter(
    (event) =>
      typeof event?.addListener === "function" &&
      typeof event.removeListener === "function",
  );
  const onViewChange = () => {
    if (keepChinese) dirty = true;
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
      } catch {}
    }
    cancelWork();
    active = false;
    if (tree.updateFontSize === fontChanged) {
      if (ownFontUpdate) tree.updateFontSize = updateFontSize;
      else delete tree.updateFontSize;
    }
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
    tree._jsWindow.update({
      itemHeight: tree._rowHeight,
      renderItem: tree._renderItem.bind(tree),
    });
    for (const row of tree._jsWindow._renderedRows?.values?.() ?? []) {
      row.classList?.remove("dual-row-item");
    }
    tree._jsWindow.invalidate();
  }
  return { sync, detach };
}

const unloaded = new WeakSet<object>();
const libraryTrees = new WeakMap<object, any>();
function release(tree: any) {
  const state = tables.get(tree);
  tables.delete(tree);
  try {
    state?.detach();
  } catch (e) {
    Zotero.debug("[DualTitle] detach: " + e);
  }
}

export function removeWindow(win: Window) {
  windows.delete(win);
  win.document.getElementById("dualtitle-styles")?.remove();
  const pane = (win as any).ZoteroPane;
  for (const library of pane?.libraryViews ?? (pane ? [pane] : [])) {
    const tree = libraryTrees.get(library);
    if (tree) release(tree);
    libraryTrees.delete(library);
  }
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
    if (!tables.has(tree)) tables.set(tree, attach(view, tree, library));
    tables.get(tree)!.sync(force);
  } catch (e) {
    Zotero.debug("[DualTitle] table: " + e);
  }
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
    if (win.closed) {
      windows.delete(win);
      continue;
    }
    const pane = win.ZoteroPane;
    // Zotero 11 can have zero library views; older versions expose a single pane.
    for (const library of pane?.libraryViews ?? (pane ? [pane] : [])) {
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
    try {
      scan();
    } finally {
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
  for (const tree of Array.from(tables.keys())) release(tree);
  for (const win of windows)
    win.document?.getElementById("dualtitle-styles")?.remove();
  windows.clear();
}
export function refresh() {
  preferences.clear();
  if (refreshTimer != null) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined;
    scan(true);
  }, 16);
}

// Reconcile native row height and visible rows after window activation. Never
// call ItemsView.refresh(), because its async selection handling can race.
export function restoreAfterWindowActivation() {
  if (getPref("enableDualTitle") === false) return;
  scan(true);
}

// Use Zotero's whitelist for title formatting, never interpret service text
// as arbitrary HTML. Preserve native tag swatches, icons and the original title.
function renderTitle(target: HTMLElement, value: string) {
  const internal = (Zotero.Utilities as any)?.Internal;
  if (typeof internal?.renderItemTitle === "function") {
    internal.renderItemTitle(value, target);
  } else {
    target.textContent = value;
  }
}

function injectTranslation(
  div: HTMLElement,
  item: Zotero.Item,
  layout: ReturnType<typeof metrics>,
) {
  const mode = getPref("displayMode");
  if (mode === "original") return;
  const remark = mode === "original-remark";
  const subtitle = remark ? getRemark(item) : getTranslation(item);
  if (!subtitle) return;
  const cell = div.querySelector<HTMLElement>(".cell.primary");
  const title = cell?.querySelector<HTMLElement>(".cell-text");
  const doc = div.ownerDocument;
  if (!cell || !title || !doc || cell.querySelector(".dual-row-lines")) return;

  if (mode === "translated") {
    // Replace the native title text/markup only, retaining addon widgets.
    for (const node of Array.from(title.childNodes)) {
      if (
        node &&
        (node.nodeType === 3 ||
          /^(?:i|b|sub|sup|em|strong)$/i.test(node.nodeName))
      )
        title.removeChild(node);
    }
    const replacement = doc.createElement("span");
    renderTitle(replacement, subtitle);
    title.prepend(replacement);
    title.setAttribute("aria-label", replacement.textContent || subtitle);
    return;
  }

  // Older PDF Translate versions sometimes appended the complete Chinese
  // translation with no separator. Only remove an exact duplicate for display.
  if (
    !remark &&
    !title.childElementCount &&
    /^[\u3400-\u9fff]{3}/.test(subtitle)
  ) {
    const text = title.textContent || "";
    const prefix = text.slice(0, -subtitle.length);
    if (
      text.endsWith(subtitle) &&
      /[a-z0-9]$/i.test(prefix) &&
      !/[\u3400-\u9fff]/.test(prefix)
    ) {
      title.textContent = prefix;
    }
  }

  // Both text lines share the native text slot. No icon measurements or
  // pixel offsets are needed for feed rows, zoom, tags, or RTL layouts.
  const lines = doc.createElement("span");
  lines.className = "dual-row-lines";
  lines.classList.toggle(
    "translation-first",
    getPref("titleOrder") === "subtitle-first",
  );
  lines.style.gap = layout.gap + "px";
  const second = doc.createElement("span");
  second.className = "dual-row-translation";
  if (remark) second.textContent = subtitle;
  else renderTitle(second, subtitle);
  second.style.fontSize = layout.font + "px";
  second.style.fontWeight = String(getPref("subtitleFontWeight") || "normal");
  second.style.setProperty(
    "--dual-title-color",
    String(getPref("translationColor") || "#6b6b6b"),
  );
  second.style.setProperty(
    "--dual-title-dark-color",
    String(getPref("translationColorDark") || "#b9b9b9"),
  );
  div.classList.add("dual-row-item");
  title.replaceWith(lines);
  lines.append(title, second);
}

// Cache only rendered items. Batch scans must not populate this cache.
const renderedTranslations = new WeakMap<
  Zotero.Item,
  { extra: string; value: string | null }
>();
function getTranslation(item: Zotero.Item): string | null {
  const extra = String(item.getField("extra") || "");
  if (!extra) return null;
  const cached = renderedTranslations.get(item);
  if (cached?.extra === extra) return cached.value;
  const value = getTranslationFromExtra(item, extra);
  if (extra.length <= 4096) renderedTranslations.set(item, { extra, value });
  else renderedTranslations.delete(item);
  return value;
}

function getRemark(item: Zotero.Item): string | null {
  return getFieldFromExtra(item, ["remark"]);
}

function getFieldFromExtra(item: Zotero.Item, keys: string[]): string | null {
  const extra = item.getField("extra") as string;
  if (!extra) return null;
  const lines = extra.split("\n");
  for (const line of lines) {
    const match = line.trim().match(/^([a-zA-Z][a-zA-Z _-]+)\s*[:：]\s*(.+)$/);
    if (!match) continue;
    const key = match[1]
      .trim()
      .replace(/([a-z])([A-Z])/g, "$1-$2")
      .toLowerCase()
      .replace(/[\s_]+/g, "-");
    if (keys.includes(key)) {
      return match[2].trim();
    }
  }
  return null;
}
