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
    if (Zotero.File.pathToFile(ROOT + "\\restart.flag").exists()) {
      await save("restart");
      await view.collectionsView.selectFeeds();
      await until(() => view.itemsView.rowCount === 16);
      const items = Array.from(
        { length: 16 },
        (_, i) => view.itemsView.getRow(i).ref,
      );
      q.persisted = items.filter((it) =>
        Zotero.PDFTranslate.data.ztoolkit.ExtraField.getExtraField(
          it,
          "titleTranslation",
        )?.startsWith("本地模拟译名"),
      ).length;
      q.remarks = items.filter((it) =>
        it.getField("extra").includes("remark: 保留"),
      ).length;
      q.rows = view.itemsView.rowCount;
      await until(() =>
        view.itemsView.tree._jsWindow._renderedRows
          .get(0)
          ?.querySelector(".dual-row-translation"),
      );
      verify(q.persisted === 16 && q.remarks === 1, "Restart persistence");
      await addon.uninstall();
      await pdft.uninstall();
      q.pass = true;
      await save("done");
      return;
    }
    await save("RSS");
    const feed = new Zotero.Feed({
      name: "QA public RSS",
      url: OPTIONS.url + "/public.xml",
    });
    await feed.saveTx();
    await feed.updateFeed();
    await view.collectionsView.selectFeeds();
    await until(() => view.itemsView.rowCount >= 16);
    const item = (i) => view.itemsView.getRow(i)?.ref;
    const list = () => view.itemsView.tree._jsWindow;
    const extra = (it) => it.getField("extra") || "";
    const right = (it) =>
      Zotero.PDFTranslate.data.ztoolkit.ExtraField.getExtraField(
        it,
        "titleTranslation",
      ) || "";
    const sub = (i) =>
      list()._renderedRows.get(i)?.querySelector(".dual-row-translation")
        ?.textContent || "";
    const all = Array.from({ length: 16 }, (_, i) => item(i));
    const count = () =>
      all.filter((it) => right(it).startsWith("本地模拟译名")).length;
    const dirty =
      "We need answer user's request. They ask: As an academic expert, translate the text enclosed in 🔤 🔤. The enclosed text appears empty.";
    const chosen = all[0];
    chosen.setField("extra", "titleTranslation: " + dirty + "\nremark: 保留");
    await chosen.saveTx();
    await view.itemsView.selectItems([chosen.id]);
    await wait(500);
    q.initial = {
      raw: !!chosen.getField("title"),
      listEmpty: !sub(0),
      rightDirty: right(chosen) === dirty,
      rows: view.itemsView.rowCount,
    };
    const domValues = () =>
      Array.from(
        win.document.querySelectorAll(
          ".meta-row[data-custom-row-id] .custom-row-value",
        ),
      )
        .filter((n) => n.getBoundingClientRect().height)
        .map((n) => n.value || n.textContent);
    q.initial.infoRows = domValues().length;
    q.initial.domDirty = domValues().some((s) => s.includes("They ask"));
    verify(q.initial.listEmpty && q.initial.rightDirty, "Missing reproduction");
    await save("bridge");
    pref("autoTranslate", true);
    pref("feedTranslate", true);
    await wait(650);
    const debugViewport = () => ({
      offset: list().scrollOffset,
      height: list().targetElement.clientHeight,
      rowHeight: list().itemHeight,
      first: list().getFirstVisibleRow(),
      last: list().getLastVisibleRow(),
      items: all
        .slice(0, 9)
        .map((it, i) => [
          it.id,
          list()._getItemPosition(i),
          it.getField("language"),
          right(it).slice(0, 18),
        ]),
    });
    q.pre = debugViewport();
    let topEnd = Math.min(15, list().getLastVisibleRow());
    if (
      list()._getItemPosition(topEnd) >=
      list().scrollOffset + list().targetElement.clientHeight
    )
      topEnd--;
    q.viewHeight = list().targetElement.clientHeight;
    q.visibleEnd = topEnd;
    if (OPTIONS.baseline) {
      await wait(6800);
      q.valid = count();
      q.stale = right(chosen) === dirty;
      q.contaminated = all.filter((it) =>
        /They ask|Analysis:/.test(right(it)),
      ).length;
      q.sample = all.slice(0, topEnd + 1).map((it) => right(it).slice(0, 28));
    } else {
      verify(count() === 0, "Historical rows translated on preference change");
      const paneID = Zotero.PreferencePanes.pluginPanes.find(
        (p) => p.pluginID === addon.id,
      ).id;
      const w = Zotero.Utilities.Internal.openPreferences(paneID);
      const btn = () => w.document.getElementById("dualtitle-feed-batch-start");
      await until(() => btn()?.label === "一键补译");
      btn().click();
      await until(() => count() >= 2, 20000);
      Zotero.Prefs.set("ZoteroPDFTranslate.chatGPT.stream", true);
      await until(() => btn().label === "一键补译", 25000);
      q.firstPass = count();
      verify(
        q.firstPass === 16,
        "One-click backfill left a title untranslated",
      );
      w.close();
      await wait(600);
      q.viewport = debugViewport();
      await save("visible");
      // A provider error banner can reduce the viewport height mid-request.
      const inView = () =>
        all.filter(
          (it, i) =>
            list()._getItemPosition(i) <
              list().scrollOffset + list().targetElement.clientHeight &&
            i >= list().getFirstVisibleRow(),
        );
      await until(
        () =>
          inView().length > 0 &&
          inView().every((it) => right(it).startsWith("本地模拟译名")),
        16000,
      );
      q.visibleCount = inView().length;
      await wait(600);
      q.topCount = count();
      q.rightSynced =
        right(chosen) === sub(0) && right(chosen).startsWith("本地模拟译名");
      q.domSynced = domValues().includes(right(chosen));
      verify(
        q.rightSynced && extra(chosen).includes("remark: 保留"),
        "Right and list disagree",
      );
      verify(!q.initial.domDirty || q.domSynced, "Info panel still dirty");
      await save("scroll and mark read");
      Zotero.Prefs.set("ZoteroPDFTranslate.chatGPT.stream", true);
      for (const i of [14, 0, 9, 3, 12, 0, 6, 15]) list().scrollToRow(i, true);
      await wait(350);
      for (let i = 0; i < 16; i++) {
        if (right(item(i)).startsWith("本地模拟译名")) continue;
        list().scrollToRow(i, true);
        await until(() => right(item(i)).startsWith("本地模拟译名"), 12000);
      }
      q.beforeRefresh = count();
      verify(q.beforeRefresh === 16, "Incomplete RSS");
      await chosen.toggleRead(!chosen.isRead);
      await wait(300);
      q.readPreserved = right(chosen).startsWith("本地模拟译名");
      verify(q.readPreserved, "Read lost translation");
      await save("refresh");
      const savedBefore = all.map(extra);
      await feed.updateFeed();
      q.keptBeforeRetranslation = all.filter(
        (it, i) => savedBefore[i] === extra(it),
      ).length;
      await wait(700);
      q.afterRefresh = count();
      q.remarkAfter = extra(chosen).includes("remark: 保留");
      for (let i = 0; i < 16; i++) {
        if (right(item(i)).startsWith("本地模拟译名")) continue;
        list().scrollToRow(i, true);
        await until(() => right(item(i)).startsWith("本地模拟译名"), 12000);
      }
      q.final = count();
      verify(
        q.final === 16 && q.keptBeforeRetranslation === 16 && q.remarkAfter,
        "Refresh changed Extra",
      );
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
