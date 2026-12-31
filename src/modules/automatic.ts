import {
  detectSource,
  needsTranslation,
  isChinese,
  isChineseLanguage,
  translateTitle,
} from "./translate";
import { providerStalled } from "./provider";
import { getPref } from "../utils/prefs";

// Never wait for a translation or save from an item notifier. A feed import
// can deliver hundreds of IDs in one transaction, before they are all cached.
type Entry = {
  library: boolean;
  feeds: boolean;
  attempts: number;
  loads: number;
  due: number;
  key?: string;
  libraryID?: number;
};
const added = new Map<number, Entry>();
let timer: ReturnType<typeof setTimeout> | undefined;
let wakeAt = Infinity;
let busy = false;
let stopped = false;
let cancelRequest: (() => void) | undefined;
let activeFeed = false;
const disk =
  (typeof _globalThis !== "undefined" && (_globalThis as any).dualQueue) ||
  undefined;
let restoring: Promise<void> | undefined;
let finished = 0;

// Never store source text, credentials or translation output. Saved titles
// are the commit marker, so a slightly older snapshot is safe to replay.
async function checkpoint() {
  if (!disk || stopped) return;
  if (restoring) await restoring;
  if (stopped) return;
  finished = 0;
  const rows = [];
  for (const [id, e] of added) {
    if (e.key && e.libraryID)
      rows.push([
        id,
        e.libraryID,
        e.key,
        e.library,
        e.feeds,
        e.attempts,
        e.due,
      ]);
  }
  try {
    await disk.write(rows);
  } catch {
    Zotero.debug("[DualTitle] Could not checkpoint automatic translations");
  }
}

export function restoreAutomatic() {
  if (!disk) return;
  restoring = (async () => {
    try {
      const rows = await disk.read();
      if (stopped || !Array.isArray(rows)) return;
      for (const row of rows) {
        if (!Array.isArray(row)) continue;
        const [id, libraryID, key, personal, feed, attempts, due] = row;
        if (
          !Number.isSafeInteger(id) ||
          id <= 0 ||
          !Number.isSafeInteger(libraryID) ||
          typeof key !== "string" ||
          !key ||
          added.has(id) ||
          !Number.isInteger(attempts) ||
          attempts < 0 ||
          attempts >= 3
        )
          continue;
        const library = personal === true && !!getPref("autoTranslate");
        const feeds = feed === true && !!getPref("feedTranslate");
        if (library || feeds)
          added.set(id, {
            key,
            libraryID,
            library,
            feeds,
            attempts,
            loads: 0,
            due: Number.isFinite(due) ? Math.min(due, Date.now() + 20000) : 0,
          });
      }
      if (rows.length && !added.size) await disk.write([]);
    } catch {
      Zotero.debug("[DualTitle] Could not restore automatic translations");
    } finally {
      restoring = undefined;
      schedule(1000);
    }
  })();
}

function schedule(ms: number) {
  if (restoring || stopped || busy || !added.size || Date.now() + ms >= wakeAt)
    return;
  if (timer != null) clearTimeout(timer);
  wakeAt = Date.now() + ms;
  timer = setTimeout(() => {
    timer = undefined;
    wakeAt = Infinity;
    void drain();
  }, ms);
}

function matches(item: Zotero.Item, entry: Entry) {
  return (item as any).isFeedItem
    ? entry.feeds && getPref("feedTranslate")
    : entry.library &&
        getPref("autoTranslate") &&
        item.libraryID === Zotero.Libraries.userLibraryID;
}

export function enqueueAdded(ids: Array<number | string>, revised = false) {
  if (stopped || !ids.length) return;
  const library = !!getPref("autoTranslate"),
    feeds = !!getPref("feedTranslate");
  if (!library && !feeds) return;
  let changed = false;
  for (const id of ids) {
    const key = Number(id);
    if (!Number.isSafeInteger(key) || key <= 0 || (!revised && added.has(key)))
      continue;
    const entry: Entry = { library, feeds, attempts: 0, loads: 0, due: 0 };
    try {
      const identity = (Zotero.Items as any).getLibraryAndKeyFromID?.(key);
      const current = identity || Zotero.Items.get?.(key);
      if (current?.key) {
        entry.key = current.key;
        entry.libraryID = current.libraryID;
      }
      if (identity) {
        if (current.libraryID === Zotero.Libraries.userLibraryID)
          entry.feeds = false;
        else if (!(Zotero as any).Feeds.get(current.libraryID)) continue;
        else entry.library = false;
        if (!entry.library && !entry.feeds) continue;
      } else if (current) {
        if (!matches(current, entry)) continue;
        if ((current as any).isFeedItem) entry.library = false;
        else entry.feeds = false;
      }
    } catch {
      /* getAsync below handles entries not yet cached. */
    }
    // A committed RSS revision replaces a job for the old title. Its
    // identity check prevents an older response from removing this entry.
    changed = true;
    added.set(key, entry);
  }
  schedule(500);
  if (changed && disk) return checkpoint();
}

function eligible(item: Zotero.Item) {
  if (item.deleted || !item.isRegularItem() || item.isEditable?.() === false)
    return false;
  const title = String(item.getField("title") || "").trim();
  return (
    !!title &&
    !isChineseLanguage(item) &&
    !isChinese(title) &&
    needsTranslation(item)
  );
}

// One worker and one timer for the entire import. Deferred retries move to
// the back so a single bad title cannot hold up the rest of a subscription.
async function drain() {
  if (busy || stopped) return;
  busy = true;
  let delay = 0;
  let processing: [number, Entry] | undefined;
  try {
    if (
      providerStalled() ||
      (typeof Services !== "undefined" && Services.io?.offline)
    ) {
      delay = 5000;
      return;
    }
    if (detectSource() === "none") {
      delay = 5000;
      return;
    }
    const now = Date.now();
    let next = Infinity;
    for (const [id, entry] of added) {
      if (entry.due > now) {
        next = Math.min(next, entry.due);
        continue;
      }
      // On a cold start a feed may have only primary data loaded. Wait for
      // the owning library before reading title/Extra, even if its tab is closed.
      const item = await (async () => {
        if (entry.libraryID) {
          await (Zotero.Libraries as any)
            .get?.(entry.libraryID)
            ?.waitForDataLoad?.("item");
        }
        return Zotero.Items.getAsync(id);
      })().catch(() => null);
      if (stopped || added.get(id) !== entry) return;
      processing = [id, entry];
      if (!item) {
        if (++entry.loads < 3) {
          entry.due = Date.now() + 500;
          processing = undefined;
        }
        return;
      }
      if (
        entry.key &&
        (item.key !== entry.key || item.libraryID !== entry.libraryID)
      )
        return;
      const enabled = () =>
        !stopped && added.get(id) === entry && matches(item, entry);
      if (!entry.key && item.key) {
        entry.key = item.key;
        entry.libraryID = item.libraryID;
        await checkpoint();
      }
      if (!enabled() || !eligible(item)) return;
      activeFeed = !!(item as any).isFeedItem;
      const title = item.getField("title");
      const stop = new Promise<null>((resolve) => {
        cancelRequest = () => {
          entry.feeds = entry.library = false;
          resolve(null);
        };
      });
      delay = 350;
      const result = await translateTitle(
        item,
        () => enabled() && eligible(item),
        stop,
      );
      if (
        !result &&
        enabled() &&
        eligible(item) &&
        item.getField("title") === title &&
        ++entry.attempts < 3
      ) {
        entry.due = Date.now() + (entry.attempts === 1 ? 4000 : 20000);
        added.delete(id);
        added.set(id, entry);
        processing = undefined;
        await checkpoint();
      }
      return;
    }
    delay = Math.max(0, next - Date.now());
  } catch {
    Zotero.debug("[DualTitle] Automatic translation failed");
  } finally {
    if (!stopped && processing && added.get(processing[0]) === processing[1]) {
      added.delete(processing[0]);
      if (!added.size || processing[1].attempts >= 3 || ++finished >= 32)
        await checkpoint();
    }
    cancelRequest = undefined;
    busy = false;
    schedule(delay);
  }
}

export function automaticPrefsChanged() {
  const library = !!getPref("autoTranslate"),
    feeds = !!getPref("feedTranslate");
  if (activeFeed ? !feeds : !library) cancelRequest?.();
  for (const [id, entry] of added) {
    entry.library &&= library;
    entry.feeds &&= feeds;
    if (!entry.library && !entry.feeds) added.delete(id);
  }
  if (disk) void checkpoint();
  if (!added.size && timer != null) {
    clearTimeout(timer);
    timer = undefined;
    wakeAt = Infinity;
  }
}

export function shutdownAutomatic() {
  stopped = true;
  if (timer != null) clearTimeout(timer);
  timer = undefined;
  added.clear();
  cancelRequest?.();
}
