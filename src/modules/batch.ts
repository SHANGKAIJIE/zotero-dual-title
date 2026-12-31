import {
  detectSource,
  needsTranslation,
  isChinese,
  isChineseLanguage,
  translateTitle,
} from "./translate";

import { providerStalled, recoveryCount } from "./provider";

type Scope = "library" | "feeds";

function createBatch(scope: Scope) {
  const feeds = scope === "feeds";
  const prefix = feeds ? "dualtitle-feed-batch-" : "dualtitle-batch-";
  let panel: Document | undefined;
  let running = false;
  let cancelled = false;
  let stopRequest: (() => void) | undefined;
  let total = 0,
    done = 0,
    saved = 0,
    failed = 0,
    skipped = 0;
  let message = "";
  let name = "";
  let chinese = true;
  const tr = (cn: string, en: string) => (chinese ? cn : en);
  const pause = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));

  function draw() {
    if (!panel) return;
    try {
      const button = panel.getElementById(
        prefix + "start",
      ) as HTMLButtonElement | null;
      const feedback = panel.getElementById(
        prefix + "feedback",
      ) as HTMLElement | null;
      const bar = panel.getElementById(
        prefix + "progress",
      ) as HTMLProgressElement | null;
      const status = panel.getElementById(prefix + "status");
      if (!button || !feedback || !bar || !status) return;
      const label = running
        ? "dualtitle-pref-batch-stop"
        : feeds
          ? "dualtitle-pref-feed-batch-start"
          : "dualtitle-pref-batch-start";
      if (button.getAttribute("data-l10n-id") !== label) {
        button.setAttribute("data-l10n-id", label);
      }
      button.disabled = running && cancelled;
      feedback.hidden = !message;
      bar.hidden = !running || cancelled;
      bar.max = total || 1;
      if (running && !total) bar.removeAttribute("value");
      else bar.value = done;

      const counts = tr(
        "成功 " + saved + " · 失败 " + failed + " · 跳过 " + skipped,
        "Saved " + saved + " · Failed " + failed + " · Skipped " + skipped,
      );
      const progress = total ? " " + done + "/" + total : "";
      const percent = total
        ? " (" + Math.floor((100 * done) / total) + "%)"
        : "";
      const summary = message + (running && !cancelled ? progress : "");
      if (status.textContent !== summary) status.textContent = summary;
      // Keep large library names and detailed counters out of the inline row.
      const detail = total ? done + "/" + total + percent : message;
      feedback.title = [name, detail, name ? counts : ""]
        .filter(Boolean)
        .join("  ·  ");
      feedback.setAttribute("tooltiptext", feedback.title);
    } catch {
      panel = undefined;
    }
  }

  function finishMessage() {
    const result = tr("已补译 " + saved + " 条", "Translated " + saved);
    const errors = failed
      ? tr(" · 失败 " + failed + " 条", " · Failed " + failed)
      : "";
    if (cancelled)
      return tr("已停止", "Stopped") + (done ? " · " + result + errors : "");
    if (!total) return tr("无需补译", "No titles to translate");
    return result + errors;
  }

  function stopBatch() {
    if (!running || cancelled) return;
    cancelled = true;
    stopRequest?.();
    message = tr("正在停止…", "Stopping…");
    draw();
  }

  function eligible(item: any, id: number): item is Zotero.Item {
    if (
      !item ||
      item.libraryID !== id ||
      !!item.isFeedItem !== feeds ||
      item.deleted ||
      !item.isRegularItem() ||
      isChineseLanguage(item) ||
      item.isEditable?.() === false
    )
      return false;
    const title = String(item.getField("title") || "").trim();
    return !!title && !isChinese(title) && needsTranslation(item);
  }

  async function startBatch() {
    if (running) return;
    running = true;
    chinese = String((Zotero as any).locale || "zh").startsWith("zh");
    cancelled = false;
    total = done = saved = failed = skipped = 0;
    name = "";
    try {
      const personal = Zotero.Libraries.userLibraryID;
      const libraries: number[] = feeds
        ? (Zotero as any).Feeds.getAll().map((f: any) => f.libraryID)
        : [personal];
      const userLibrary = !feeds && Zotero.Libraries.get(personal);
      if (!feeds && (!userLibrary || !userLibrary.editable)) {
        message = tr("无法编辑我的文库", "My Library is read-only");
        return;
      }
      if (detectSource() === "none") {
        message = tr(
          "请先安装并启用 PDF Translate。",
          "Install and enable PDF Translate first.",
        );
        return;
      }
      name = feeds ? tr("订阅", "Feeds") : tr("我的文库", "My Library");
      message = tr("正在筛选…", "Scanning…");
      draw();
      const queue = new Map<number, number>();
      let scanned = 0;
      for (const id of libraries) {
        if (cancelled) break;
        if (feeds) await (Zotero.Libraries as any).get?.(id)?.waitForDataLoad?.("item");
        const ids = await (Zotero.Items as any).getAll(id, true, false, true);
        for (let i = 0; i < ids.length && !cancelled; i += 100) {
          const group = await Zotero.Items.getAsync(ids.slice(i, i + 100));
          for (const item of Array.isArray(group) ? group : [group]) {
            if (eligible(item, id)) queue.set(item.id, id);
            else skipped++;
            scanned++;
          }
          if (!cancelled) {
            message = tr("正在筛选 ", "Scanning ") + scanned;
            draw();
            await pause(0);
          }
        }
      }
      total = queue.size;
      if (!cancelled) message = tr("补译中", "Translating");
      draw();
      // Retry malformed GPT responses once at the end of the batch. Preserve
      // the original denominator and never retry an edited or cancelled item.
      const retry = new Map<number, number>();
      const originals = new Map<number, string>();
      for (const pass of [queue, retry]) {
        for (const [key, id] of pass) {
          if (cancelled) break;
          // Let a late request release its slot without dropping the batch.
          for (let wait = 0; !cancelled && providerStalled() && wait < 20; wait++) await pause(500);
          if (cancelled) break;
          if (providerStalled()) {
            message = tr(
              "翻译服务超时，等待服务恢复后请重新开始。",
              "Provider timed out. Restart the batch after recovery.",
            );
            return;
          }
          try {
            const item = Zotero.Items.get(key);
            if (
              !eligible(item, id) ||
              (pass === retry && item.getField("title") !== originals.get(key))
            )
              skipped++;
            else {
              const stop = new Promise<null>((resolve) => {
                stopRequest = () => resolve(null);
              });
              const sequence = recoveryCount(item);
              const title = item.getField("title");
              const result = await translateTitle(
                item,
                () => !cancelled && eligible(item, id),
                stop,
              );
              stopRequest = undefined;
              if (result) saved++;
              else if (cancelled) break;
              else if (!eligible(item, id)) skipped++;
              else if (
                pass === queue &&
                recoveryCount(item) !== sequence &&
                item.getField("title") === title
              ) {
                retry.set(key, id);
                originals.set(key, title);
                continue;
              } else failed++;
            }
          } catch {
            failed++;
          }
          done++;
          draw();
          if (done < total && !cancelled) await pause(300);
        }
      }
      message = finishMessage();
    } catch (e) {
      message = tr(
        "批量翻译中断，请检查文库和翻译服务。",
        "Interrupted. Check the library and translation service.",
      );
      Zotero.debug("[DualTitle] batch: " + e);
    } finally {
      stopRequest = undefined;
      running = false;
      draw();
    }
  }

  function bind(doc: Document) {
    const start = doc.getElementById(prefix + "start");
    if (!start) return;
    panel = doc;
    chinese = String((Zotero as any).locale || "zh").startsWith("zh");
    if (!start.hasAttribute("data-bound")) {
      start.setAttribute("data-bound", "true");
      start.addEventListener("command", () => {
        if (running) stopBatch();
        else void startBatch();
      });
      doc.defaultView?.addEventListener(
        "unload",
        () => {
          if (panel === doc) panel = undefined;
        },
        { once: true },
      );
    }
    draw();
  }

  function shutdown() {
    cancelled = true;
    stopRequest?.();
    panel = undefined;
  }
  return { bind, shutdown, run: startBatch };
}

const batches = {
  library: createBatch("library"),
  feeds: createBatch("feeds"),
};

export function bindBatch(doc: Document) {
  for (const batch of Object.values(batches)) batch.bind(doc);
}
export function shutdownBatch() {
  for (const batch of Object.values(batches)) batch.shutdown();
}
