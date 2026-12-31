function install() {}
function uninstall() {}
function shutdown() {}
function startup() {
  setTimeout(run, 150);
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, ms = 9000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (fn()) return;
    await wait(100);
  }
  throw Error("Timeout " + fn);
}
function verify(test, why) {
  if (!test) throw Error(why);
}
async function run() {
  const q = { version: Zotero.version, baseline: OPTIONS.baseline };
  const save = async (phase) => {
    q.phase = phase;
    await Zotero.File.putContentsAsync(
      ROOT + "\\qa.json",
      JSON.stringify(q, null, 2),
    );
  };
  try {
    await Zotero.uiReadyPromise;
    verify(
      Zotero.DataDirectory.dir === ROOT + "\\data" &&
        Services.dirsvc.get("ProfD", Ci.nsIFile).path === ROOT + "\\profile" &&
        Zotero.version === "11.0",
      "Not isolated",
    );
    q.isolated = true;
    const win = Zotero.getMainWindow(),
      pane = win.ZoteroPane;
    await until(() => pane.libraryView?.itemsView?.tree?._jsWindow);
    const view = pane.libraryView;
    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    const load = (file) =>
      AddonManager.installTemporaryAddon(
        Zotero.File.pathToFile(ROOT + "\\" + file),
      );
    await save("loading PDF Translate");
    const pdft = await load("pdft.xpi");
    q.pdf = pdft.version;
    await until(
      () =>
        Zotero.PDFTranslate?.api?.translate &&
        Zotero.PDFTranslate.data.ztoolkit?.ExtraField,
    );
    await wait(450);
    const setting = (k) => Zotero.Prefs.get("ZoteroPDFTranslate." + k);
    verify(
      setting("chatGPT.endPoint") === OPTIONS.url + "/v1/chat/completions" &&
        setting("translateSource") === "chatgpt",
      "Unexpected provider",
    );
    const nativeImport = Zotero.FeedItem.prototype.fromJSON;
    const addon = await load("candidate.xpi");
    q.addonVersion = addon.version;
    await until(() => Zotero.DualTitle);
    const pref = (k, v) => Zotero.Prefs.set("dualtitle." + k, v);
    const addFeed = async (path) => {
      const feed = new Zotero.Feed({
        name: "QA " + path,
        url: OPTIONS.url + "/" + path,
      });
      await feed.saveTx();
      await wait(550);
      await view.collectionsView.selectLibrary(Zotero.Libraries.userLibraryID);
      await wait(300);
      await feed.updateFeed();
      return feed;
    };
    const entries = async (feed) =>
      Zotero.Items.getAsync(
        await Zotero.Items.getAll(feed.libraryID, true, false, true),
      );
    const value = (it) =>
      Zotero.PDFTranslate.data.ztoolkit.ExtraField.getExtraField(
        it,
        "titleTranslation",
      ) || "";
    const completed = (list) =>
      list.filter((it) => value(it).startsWith("乙服务译名")).length;
    const pending = () =>
      Zotero.File.pathToFile(ROOT + "\\first-started").exists();
    verify(
      setting("customGPT1.endPoint") === OPTIONS.url + "/b/v1/chat/completions",
      "Unexpected endpoint",
    );
    pref("feedTranslate", true);
    pref("autoTranslate", false);
    await save("add subscription");
    const feed = await addFeed("public.xml");
    const first = await entries(feed);
    q.initialItems = first.length;
    q.backgroundLibrary = pane.getSelectedLibraryIDs()?.[0];
    verify(
      first.length === 6 &&
        q.backgroundLibrary === Zotero.Libraries.userLibraryID,
      "Not in My Library",
    );
    if (OPTIONS.baseline) {
      await wait(1900);
      q.offscreenRequested = pending();
      await view.collectionsView.selectFeeds();
    }
    await save("switch during request");
    await until(pending);
    Zotero.Prefs.set("ZoteroPDFTranslate.translateSource", "customgpt1");
    await until(() => first.every((it) => value(it)), 18000);
    q.firstA = first.filter((it) => value(it).startsWith("甲服务译名")).length;
    q.firstB = completed(first);
    if (OPTIONS.baseline) {
      verify(
        !q.offscreenRequested && q.firstA && q.firstB,
        "Baseline did not reproduce",
      );
    } else {
      verify(q.firstB === 6 && !q.firstA, "Stale response saved");
      await save("publisher refresh");
      const titles = new Map(first.map((it) => [it.id, it.getField("title")]));
      const values = new Map(first.map((it) => [it.id, value(it)]));
      for (const it of first) {
        it.setField("extra", it.getField("extra") + "\nremark: 保留");
        await it.saveTx();
      }
      await feed.updateFeed();
      const updated = await entries(feed);
      q.newOnRefresh = updated.filter((it) => !titles.has(it.id)).length;
      const revised = updated.filter(
        (it) => titles.has(it.id) && titles.get(it.id) !== it.getField("title"),
      );
      verify(
        updated.length === 10 && q.newOnRefresh === 4 && revised.length === 1,
        "Invalid snapshot",
      );
      await save("background revisions");
      await until(() => completed(updated) === 10, 16000);
      q.revised = value(revised[0]) !== values.get(revised[0].id);
      q.identical = first.filter(
        (it) => value(it) === values.get(it.id),
      ).length;
      q.remarks = first.filter((it) =>
        it.getField("extra").includes("remark: 保留"),
      ).length;
      verify(
        q.revised && q.identical === 5 && q.remarks === 6,
        "Revised title or Extra",
      );
      const before = updated.map(value);
      await feed.updateFeed();
      await updated[0].toggleRead(true);
      await wait(1200);
      q.unchanged = updated.filter((it, i) => value(it) === before[i]).length;
      verify(q.unchanged === 10, "Refresh/read triggered duplicate work");
      await save("second feed disabled");
      pref("feedTranslate", false);
      const other = await addFeed("other.xml");
      const more = await entries(other);
      verify(more.length === 2, "Second feed");
      const paper = new Zotero.Item("journalArticle");
      paper.setField("title", "Manual title in My Library");
      await paper.saveTx();
      const broken = updated[1];
      broken.setField("extra", "titleTranslation: 翻译失败\nremark: 保留");
      await broken.saveTx();
      await view.collectionsView.selectFeeds();
      await wait(1500);
      verify(!completed(more) && !value(paper), "Disabled auto translation");
      const paneID = Zotero.PreferencePanes.pluginPanes.find(
        (p) => p.pluginID === addon.id,
      ).id;
      const w = Zotero.Utilities.Internal.openPreferences(paneID);
      const control = (name, scope = "feed-") =>
        w.document.getElementById("dualtitle-" + scope + "batch-" + name);
      await until(() => control("start")?.label === "一键补译");
      await save("two manual batches");
      control("start").click();
      await until(
        () => control("start").label === "停止" && !control("progress").hidden,
      );
      control("start", "").click();
      await until(() => control("start", "").label === "停止");
      q.simultaneous = [
        control("status", "").textContent,
        control("status").textContent,
      ];
      control("start").click();
      await until(() => control("status").textContent.includes("已停止"));
      await until(() => value(paper).includes("乙服务译名"));
      // Extra changes in memory before Zotero finishes the save transaction.
      await until(() => control("status", "").textContent === "已补译 1 条");
      q.libraryStatus = control("status", "").textContent;
      q.stopStatus = control("status").textContent;
      verify(
        completed(more) === 0 && value(broken) === "翻译失败",
        "Stopped batch saved a late result",
      );
      control("start").click();
      await until(() => control("status").textContent.includes("1/3"));
      const bar = control("progress").getBoundingClientRect();
      verify(
        bar.width > 0 &&
          bar.x > control("status").getBoundingClientRect().right,
        "Progress position",
      );
      await until(() => control("status").textContent === "已补译 3 条");
      q.feedStatus = control("status").textContent;
      q.afterManual = completed(updated) + completed(more);
      verify(
        q.afterManual === 12 &&
          q.libraryStatus === "已补译 1 条" &&
          control("progress").hidden,
        "Manual scopes",
      );
      control("start").click();
      await until(() => control("status").textContent === "无需补译");
      w.close();
    }
    pref("feedTranslate", false);
    await addon.uninstall();
    q.unhooked = Zotero.FeedItem.prototype.fromJSON === nativeImport;
    verify(q.unhooked, "Native feed import not restored");
    await pdft.uninstall();
    q.pass = true;
    await save("done");
  } catch (e) {
    q.error = String(e);
    q.stack = e.stack;
    await save("failure " + q.phase);
  } finally {
    if (q.isolated)
      setTimeout(() => Services.startup.quit(Ci.nsIAppStartup.eForceQuit), 250);
  }
}
