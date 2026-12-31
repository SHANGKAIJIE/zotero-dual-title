import { isTitleField } from "./titleFields";

// Consume only real title revisions after Zotero commits the feed update.
// Read/unread changes, Extra edits and ordinary item notifications do not qualify.
const revisions = new WeakMap<Zotero.Item, string>();
export function takeUpdatedTitles(ids: Array<number | string>) {
  const changed: number[] = [];
  for (const id of ids) {
    try {
      const item = Zotero.Items.get(Number(id));
      if (item && revisions.has(item)) {
        const title = revisions.get(item);
        revisions.delete(item);
        if (title === item.getField("title")) changed.push(item.id);
      }
    } catch {
      /* Item evicted or removed during refresh. */
    }
  }
  return changed;
}

let restore: (() => void) | undefined;

// Feed.updateFeed() calls FeedItem.fromJSON() before its own save transaction.
// Zotero 11 resets Extra when the RSS record omits it. Merge here, before
// persistence, so no second save, database scan or "isTranslated" flag is needed.
function mergeExtra(before: string, after: string, sameTitle: boolean) {
  const lines = before.split(/\r?\n/);
  if (
    !lines.some(
      (line) => isTitleField(line) || /^\s*remark\s*[:：]/i.test(line),
    )
  )
    return after;
  const key = (line: string) =>
    isTitleField(line)
      ? "titletranslation"
      : line.match(/^\s*([^:：]+?)\s*[:：]/)?.[1].toLowerCase();
  const incoming = after ? after.split(/\r?\n/) : [];
  const keys = new Set(incoming.map(key).filter(Boolean));
  const extra = lines.filter((line) => {
    if (!sameTitle && isTitleField(line)) return false;
    return !keys.has(key(line)) && !incoming.includes(line);
  });
  return [...incoming, ...extra].join(before.includes("\r\n") ? "\r\n" : "\n");
}

export function protectFeedRefresh() {
  const proto = (Zotero as any).FeedItem?.prototype;
  if (restore || typeof proto?.fromJSON !== "function") return;
  const original = proto.fromJSON;
  function importFeed(this: any, ...args: any[]) {
    let before = "",
      title = "";
    try {
      if (
        restore &&
        this.id &&
        this.guid &&
        !this.isTranslated &&
        (Zotero as any).Feeds.get(this.libraryID)?.updating
      ) {
        title = this.getField("title");
        before = this.getField("extra") || "";
      }
    } catch {
      /* An uninitialized item must still pass through native import. */
    }
    const result = original.apply(this, args);
    if (before || title) {
      try {
        const updated = this.getField("title");
        if (title && updated && title !== updated) revisions.set(this, updated);
        const current = this.getField("extra") || "";
        const merged = mergeExtra(
          before,
          current,
          !!title && this.getField("title") === title,
        );
        if (merged !== current) this.setField("extra", merged);
      } catch {
        Zotero.debug(
          "[DualTitle] Could not preserve feed Extra during refresh",
        );
      }
    }
    return result;
  }
  proto.fromJSON = importFeed;
  restore = () => {
    if (proto.fromJSON === importFeed) proto.fromJSON = original;
  };
}

export function unprotectFeedRefresh() {
  restore?.();
  restore = undefined;
}
