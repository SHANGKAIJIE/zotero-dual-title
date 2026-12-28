import { detectSource, getTranslationFromExtra, isChinese, translateTitle } from "./translate";
import { isChineseLanguage } from "./itemTreePatch";

let startupTimer: any;
let automatic = false;
const startupKey = "extensions.zotero.dualtitle.startupTranslate";
export function scheduleStartupBatch(started: number) {
  if (startupTimer != null) return;
  startupTimer = setTimeout(() => {
    startupTimer = undefined;
    if (Zotero.Prefs.get(startupKey, true) === true && !running) void run(true);
  }, Math.max(0, 60000 - (Date.now() - started)));
}

let panel: Document | undefined;
let running = false;
let cancelled = false;
let stopRequest: (() => void) | undefined;
let total = 0, done = 0, saved = 0, failed = 0, skipped = 0;
let message = "";
let name = "";
let chinese = true;
const tr = (cn: string, en: string) => chinese ? cn : en;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function library() {
  const pane = Zotero.getMainWindow()?.ZoteroPane as any;
  const ids = pane?.getSelectedLibraryIDs?.();
  return ids?.length === 1 ? Zotero.Libraries.get(ids[0]) : null;
}

function draw() {
  if (!panel) return;
  try {
    const get = (key: string) => panel!.getElementById("dualtitle-batch-" + key) as any;
    const bar = get("progress");
    if (!bar) return;
    get("start").disabled = running;
    get("stop").disabled = !running || cancelled;
    bar.max = total || 1;
    if (running && !total) bar.removeAttribute("value");
    else bar.value = done;
    const counts = tr("成功 " + saved + " · 失败 " + failed + " · 跳过 " + skipped,
      "Saved " + saved + " · Failed " + failed + " · Skipped " + skipped);
    const progress = total ? "  " + done + "/" + total + " (" + Math.floor(100 * done / total) + "%)" : "";
    get("status").textContent = [name, message + progress, name ? counts : ""].filter(Boolean).join("  ·  ");
  } catch { panel = undefined; }
}

function eligible(item: any, id: number) {
  if (!item || item.libraryID !== id || item.deleted || !item.isRegularItem() ||
      isChineseLanguage(item) || item.isEditable?.() === false) return false;
  const title = String(item.getField("title") || "").trim();
  return !!title && !isChinese(title) && !getTranslationFromExtra(item);
}

async function run(auto = false) {
  if (running) return;
  running = true;
  automatic = auto;
  chinese = String((Zotero as any).locale || "zh").startsWith("zh");
  cancelled = false;
  total = done = saved = failed = skipped = 0;
  name = "";
  try {
    const lib = auto ? Zotero.Libraries.get(Zotero.Libraries.userLibraryID) : library();
    if (!lib || !lib.editable) {
      message = tr("请在主窗口选择一个可编辑的文库。", "Select one editable library in Zotero.");
      return;
    }
    if (detectSource() === "none") {
      message = tr("请先安装并启用 PDF Translate。", "Install and enable PDF Translate first.");
      return;
    }
    name = lib.name;
    message = tr("正在筛选标题…", "Scanning titles…");
    draw();
    const id = lib.libraryID;
    const ids = await (Zotero.Items as any).getAll(id, true, false, true);
    const queue: number[] = [];
    for (let i = 0; i < ids.length && !cancelled; i += 100) {
      if (auto && !Zotero.Prefs.get(startupKey, true)) { cancelled = true; break; }
      const items = await Zotero.Items.getAsync(ids.slice(i, i + 100));
      for (const item of items) {
        if (eligible(item, id)) queue.push(item.id);
        else skipped++;
      }
      if (!cancelled) {
        message = tr("正在筛选 ", "Scanning ") + Math.min(i + 100, ids.length) + "/" + ids.length;
        draw();
        await pause(0);
      }
    }
    total = queue.length;
    if (!cancelled) message = tr("正在翻译", "Translating");
    draw();
    for (const key of queue) {
      if (auto && !Zotero.Prefs.get(startupKey, true)) cancelled = true;
      if (cancelled) break;
      try {
        const item = Zotero.Items.get(key);
        if (!eligible(item, id)) skipped++;
        else {
          const stop = new Promise<null>(resolve => { stopRequest = () => resolve(null); });
          const result = await translateTitle(item, () => !cancelled && eligible(item, id), stop);
          stopRequest = undefined;
          if (result) saved++;
          else if (cancelled) break;
          else if (!eligible(item, id)) skipped++;
          else failed++;
        }
      } catch { failed++; }
      done++;
      draw();
      if (done < total && !cancelled) await pause(300);
    }
    message = cancelled ? tr("已停止", "Stopped") : !total ?
      tr("没有待翻译的标题", "No titles to translate") : tr("已完成", "Finished");
  } catch (e) {
    message = tr("批量翻译中断，请检查文库和翻译服务。", "Interrupted. Check the library and translation service.");
    Zotero.debug("[DualTitle] batch: " + e);
  } finally {
    stopRequest = undefined;
    running = false;
    draw();
  }
}

export function bindBatch(doc: Document) {
  const start = doc.getElementById("dualtitle-batch-start");
  const stop = doc.getElementById("dualtitle-batch-stop");
  if (!start || !stop) return;
  panel = doc;
  chinese = !String((Zotero as any).locale || "zh").toLowerCase().startsWith("en");
  if (!start.hasAttribute("data-bound")) {
    const checkbox = doc.getElementById("zotero-prefpane-dualtitle-startupTranslate") as any;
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
      message = tr("正在停止…", "Stopping…");
      draw();
    });
    doc.defaultView?.addEventListener("unload", () => {
      if (panel === doc) panel = undefined;
    }, {once: true});
  }
  draw();
}

export function shutdownBatch() {
  if (startupTimer != null) clearTimeout(startupTimer);
  startupTimer = undefined;
  cancelled = true;
  stopRequest?.();
  panel = undefined;
}
