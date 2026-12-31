function install() {}
function uninstall() {}
function shutdown() {}
function startup() {
  setTimeout(() => runTest(), 100);
}
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function until(fn, ms = 8000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (fn()) return;
    await wait(80);
  }
  throw Error("Timeout " + fn);
}
async function runTest() {
  const qa = {
    phase: "start",
    version: Zotero.version,
    build: Services.appinfo.appBuildID,
  };
  const save = async (phase) => {
    qa.phase = phase;
    await Zotero.File.putContentsAsync(
      ROOT + "\\qa.json",
      JSON.stringify(qa, null, 2),
    );
  };
  try {
    await save("startup");
    await Zotero.uiReadyPromise;
    if (
      Zotero.DataDirectory.dir !== ROOT + "\\data" ||
      Services.dirsvc.get("ProfD", Ci.nsIFile).path !== ROOT + "\\profile" ||
      Zotero.version !== "11.0"
    )
      throw Error("Non-isolated environment");
    qa.isolated = true;
    const win = Zotero.getMainWindow(),
      pane = win.ZoteroPane;
    const lib = () => Array.from(pane.libraryViews);
    await until(() => lib()[0]?.itemsView?.tree?._jsWindow);
    const first = lib()[0];
    const table = (v) => v.itemsView.tree;
    qa.native = table(first)._rowHeight;
    await save("install");
    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    const plugin = await AddonManager.installTemporaryAddon(
      Zotero.File.pathToFile(ROOT + "\\candidate.xpi"),
    );
    qa.addonVersion = plugin.version;
    await until(() => Zotero.DualTitle && table(first)._rowHeight > qa.native);
    const pref = (key, val) => Zotero.Prefs.set("dualtitle." + key, val);
    await save("seed");
    const verify = (condition, label) => {
      if (!condition) throw Error(label);
    };
    const starts = [],
      seen = new Set();
    let active = 0,
      peak = 0;
    Zotero.PDFTranslate = {
      api: {
        translate: async (text, { itemID }) => {
          starts.push(Date.now());
          seen.add(itemID);
          peak = Math.max(++active, peak);
          await wait(20);
          active--;
          return {
            status: "success",
            raw: text,
            result: "实时订阅测试 " + itemID,
          };
        },
      },
    };
    pref("feedTranslate", true);
    pref("displayMode", "original");
    const url = "https://rss.arxiv.org/rss/cs.CV";
    qa.feedURL = url;
    await save("fetch public feed");
    const feed = new Zotero.Feed({ name: "arXiv cs.CV", url });
    await feed.saveTx();
    await wait(700);
    await first.collectionsView.selectLibrary(Zotero.Libraries.userLibraryID);
    await feed.updateFeed();
    qa.feedError = feed.lastCheckError || null;
    qa.library = pane.getSelectedLibraryIDs()[0];
    const ids = await Zotero.Items.getAll(feed.libraryID, true, false, true);
    qa.imported = ids.length;
    verify(
      ids.length > 0 && qa.library === Zotero.Libraries.userLibraryID,
      "Public feed unavailable or empty: " + qa.feedError,
    );
    const items = await Zotero.Items.getAsync(ids);
    const eligible = items.filter((it) => {
      const title = it.getField("title").trim();
      return (
        title &&
        it.isFeedItem &&
        it.isRegularItem() &&
        !/^zh\b/i.test(it.getField("language") || "") &&
        (title.match(/[\u3400-\u9fff]/g) || []).length / title.length <= 0.3
      );
    });
    qa.expected = eligible.length;
    await save("translate offscreen");
    let last = -1,
      moved = Date.now();
    while (true) {
      qa.requests = starts.length;
      qa.saved = eligible.filter((it) =>
        it.getField("extra").includes("实时订阅测试 " + it.id),
      ).length;
      if (qa.saved === eligible.length) break;
      if (qa.saved !== last) {
        moved = Date.now();
        last = qa.saved;
        if (last % 20 === 0) await save("translate offscreen");
      }
      verify(Date.now() - moved < 12000, "Stalled feed");
      await wait(550);
    }
    await wait(1000);
    qa.peak = peak;
    qa.distinct = seen.size;
    qa.requests = starts.length;
    qa.durationMs = starts.at(-1) - starts[0];
    qa.minGapMs = Math.min(...starts.slice(1).map((t, i) => t - starts[i]));
    verify(
      peak === 1 && seen.size === starts.length && qa.saved === starts.length,
      "Unexpected duplicates",
    );
    pref("feedTranslate", false);
    await plugin.uninstall();
    delete Zotero.PDFTranslate;
    qa.pass = true;
    await save("done");
  } catch (e) {
    qa.error = String(e);
    qa.stack = e.stack;
    await save("error: " + qa.phase);
  } finally {
    if (qa.isolated)
      setTimeout(() => Services.startup.quit(Ci.nsIAppStartup.eForceQuit), 150);
  }
}
