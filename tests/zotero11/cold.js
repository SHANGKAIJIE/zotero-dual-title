function install() {}
function uninstall() {}
function shutdown() {}
function startup() {
  setTimeout(probe, 100);
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(ok, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (ok()) return;
    await wait(100);
  }
  throw Error("Timeout " + ok);
}
function verify(ok, reason) {
  if (!ok) throw Error(reason);
}
async function probe() {
  const report = { version: Zotero.version };
  const save = async (phase) => {
    report.phase = phase;
    await Zotero.File.putContentsAsync(
      ROOT + "\\qa.json",
      JSON.stringify(report, null, 2),
    );
  };
  try {
    await Zotero.uiReadyPromise;
    verify(
      Zotero.DataDirectory.dir === ROOT + "\\data" &&
        Services.dirsvc.get("ProfD", Ci.nsIFile).path === ROOT + "\\profile" &&
        Zotero.version === "11.0",
      "Isolation",
    );
    report.isolated = true;
    const window = Zotero.getMainWindow(),
      view = window.ZoteroPane.libraryView;
    await until(() => Zotero.DualTitle && view?.itemsView?.tree?._jsWindow);
    const prefs = (k, v) => Zotero.Prefs.set("dualtitle." + k, v);
    verify(
      Zotero.Prefs.get("dualtitle.startupTranslate"),
      "Startup not configured",
    );
    await view.collectionsView.selectLibrary(Zotero.Libraries.userLibraryID);
    const starts = [],
      byItem = new Set();
    let active = 0,
      peak = 0;
    const began = Date.now();
    Zotero.PDFTranslate = {
      api: {
        translate: async (title, opts) => {
          starts.push(Date.now() - began);
          byItem.add(opts.itemID);
          peak = Math.max(++active, peak);
          await wait(125);
          active--;
          return { status: "success", result: "冷启动 " + title };
        },
      },
    };
    async function add(title, extra = "") {
      const it = new Zotero.Item("journalArticle");
      it.setField("title", title);
      it.setField("extra", extra);
      await it.saveTx();
      return it;
    }
    await save("manual");
    const manual = await add("Manual batch paper");
    const existing = await add("Edited paper", "titleTranslation: 不应改动");
    const chinese = await add("中文文章");
    const pane = Zotero.PreferencePanes.pluginPanes.find(
      (p) => p.pluginID === "dualtitle@dual-title.zotero",
    );
    const settings = Zotero.Utilities.Internal.openPreferences(pane.id);
    const start = () =>
      settings.document.getElementById("dualtitle-batch-start");
    await until(() => start()?.getAttribute("data-bound") === "true");
    start().click();
    await until(
      () =>
        manual.getField("extra").includes("冷启动") &&
        start().label === "一键补译" &&
        !start().disabled,
    );
    report.manual = settings.document.getElementById(
      "dualtitle-batch-status",
    ).textContent;
    verify(starts.length === 1, "Manual duplicate");
    settings.close();
    const pending = await add(
      "Pending startup paper",
      "titleTranslation: 翻译失败",
    );
    const next = await add("Second startup paper", "DOI: 42");
    await save("large feed import");
    const feed = new Zotero.Feed({
      name: "Local scale QA",
      url: "http://127.0.0.1:1/qa.xml",
    });
    await feed.saveTx();
    await wait(600);
    report.newFeedSelection = view.itemsView.getRow(0)?.ref?.libraryID || null;
    await view.collectionsView.selectLibrary(Zotero.Libraries.userLibraryID);
    await until(
      () =>
        view.itemsView.getRow(0)?.ref?.libraryID ===
        Zotero.Libraries.userLibraryID,
    );
    await wait(300);
    prefs("autoTranslate", true);
    prefs("feedTranslate", true);
    await Zotero.DB.executeTransaction(async () => {
      for (let i = 0; i < 1000; i++) {
        const it = new Zotero.FeedItem("journalArticle");
        it.libraryID = feed.libraryID;
        it.guid = "cold-" + i;
        it.setField("title", "Off-screen paper " + i);
        await it.save();
      }
    });
    report.imported = await Zotero.DB.valueQueryAsync(
      "SELECT count(*) FROM feedItems",
    );
    await wait(2500);
    report.backgroundRequests = starts.length - 1;
    report.libraryDuringImport =
      view.itemsView.getRow(0)?.ref?.libraryID || null;
    report.itemIDs = Array.from(byItem);
    verify(
      report.imported === 1000 &&
        report.backgroundRequests > 0 &&
        report.backgroundRequests < 10 &&
        peak === 1 &&
        report.libraryDuringImport === Zotero.Libraries.userLibraryID,
      "Off-screen import",
    );
    prefs("feedTranslate", false);
    const stoppedAt = starts.length;
    await wait(800);
    prefs("feedTranslate", true);
    await view.collectionsView.selectFeeds();
    await until(() => view.itemsView.rowCount === 1000);
    view.itemsView.tree._jsWindow.scrollToRow(950, true);
    await save("verify removed startup timer and no scroll translation");
    await wait(Math.max(1000, 65000 - (Date.now() - began)));
    report.startsFromUIReady = starts;
    report.elapsed = Date.now() - began;
    report.unique = byItem.size;
    report.peak = peak;
    verify(
      starts.length === stoppedAt &&
        byItem.size === starts.length &&
        peak === 1,
      "Unexpected startup calls",
    );
    verify(
      !chinese.getField("extra") &&
        existing.getField("extra") === "titleTranslation: 不应改动" &&
        pending.getField("extra") === "titleTranslation: 翻译失败" &&
        next.getField("extra") === "DOI: 42",
      "Metadata",
    );
    report.pass = true;
    await save("done");
  } catch (error) {
    report.error = String(error);
    report.trace = error.stack;
    await save("error " + report.phase);
  } finally {
    if (report.isolated)
      setTimeout(() => Services.startup.quit(Ci.nsIAppStartup.eForceQuit), 250);
  }
}
