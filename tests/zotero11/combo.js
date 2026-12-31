function install() {}
function shutdown() {}
function uninstall() {}
function startup() {
  setTimeout(main, 180);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(f, t = 15000) {
  const begin = Date.now();
  while (Date.now() - begin < t) {
    if (f()) return;
    await wait(120);
  }
  throw Error("Timeout " + f.toString().slice(0, 110));
}
function assert(v, why) {
  if (!v) throw Error(why);
}
async function main() {
  const q = { mode: OPT.mode, version: Zotero.version };
  const save = async (phase) => {
    q.phase = phase;
    for (let retry = 0; retry < 8; retry++) {
      try {
        await IOUtils.writeJSON(ROOT + "\\qa.json", q);
        break;
      } catch (err) {
        if (retry === 7) throw err;
        await wait(90);
      }
    }
  };
  try {
    await Zotero.uiReadyPromise;
    assert(
      Zotero.version === "11.0" &&
        Zotero.DataDirectory.dir === ROOT + "\\data" &&
        Services.dirsvc.get("ProfD", Ci.nsIFile).path === ROOT + "\\profile",
      "Isolation",
    );
    q.isolated = true;
    await save("initialization");
    const win = Zotero.getMainWindow(),
      pane = win.ZoteroPane;
    await until(() => pane.libraryView?.itemsView?.tree?._jsWindow);
    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    const file = (name) => Zotero.File.pathToFile(ROOT + "\\" + name);
    q.dialogs = [];
    {
      const inspect = () => {
        for (const w of Services.wm.getEnumerator(null)) {
          if (
            !w.document.location.pathname.endsWith("commonDialog.xhtml") ||
            w.document.readyState !== "complete"
          )
            continue;
          const message = (
            w.document.getElementById("infoBody")?.textContent ||
            w.document.querySelector("#infoBody")?.value ||
            w.document.documentElement.textContent
          )
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 320);
          const dlg = w.document.querySelector("dialog");
          if (
            dlg &&
            message.includes("Zotero MCP") &&
            w.document.title === "[JavaScript Application]"
          ) {
            q.dialogs.push({ message, buttons: dlg.getAttribute("buttons") });
            setTimeout(() => dlg.cancelDialog(), 1400);
            return;
          }
        }
        if (!q.error && !q.pass) setTimeout(inspect, 250);
      };
      inspect();
    }
    await wait(1300);
    const ids = [OPT.dual, ...OPT.plugins.map((x) => x.id)];
    q.order = [];
    if (OPT.mode !== "stack") {
      if (OPT.mode === "reverse") ids.reverse();
      for (const id of ids) {
        const a = await AddonManager.installTemporaryAddon(
          file(id === OPT.dual ? "candidate.xpi" : id + ".xpi"),
        );
        q.order.push({ id, version: a.version, active: a.isActive });
        await wait(240);
      }
    }
    await wait(2000);
    Zotero.Prefs.set("dualtitle.autoTranslate", true);
    q.loaded = [];
    for (const id of ids) {
      const a = await AddonManager.getAddonByID(id);
      q.loaded.push({
        id,
        active: !!a?.isActive,
        version: a?.version,
        compatible: a?.isCompatible,
      });
    }
    await save("checking plugins");
    await until(
      () =>
        Zotero.DualTitle &&
        Zotero.PDFTranslate?.api?.translate &&
        Zotero.PDFTranslate.data.ztoolkit.ExtraField,
      20000,
    );
    const view = pane.libraryView,
      tree = () => view.itemsView.tree;
    const pref = (k) => Zotero.Prefs.get(k);
    q.config = {
      font: pref("fontSize"),
      subtitle: pref("dualtitle.translationFontSize"),
      color: pref("dualtitle.translationColor"),
      feed: pref("dualtitle.feedTranslate"),
      service: pref("ZoteroPDFTranslate.translateSource"),
      target: pref("ZoteroPDFTranslate.targetLanguage"),
      temperature: pref("ZoteroPDFTranslate.customGPT1.temperature"),
      thinkingLevel: pref("ZoteroPDFTranslate.customGPT1.thinkingLevel"),
      stream: pref("ZoteroPDFTranslate.customGPT1.stream"),
      tags: pref("zoterostyle.titleColumn.tags"),
      emoji: pref("zoterostyle.titleColumn.emojiTags"),
    };
    assert(
      q.config.service === "customgpt1" &&
        pref("ZoteroPDFTranslate.customGPT1.endPoint") === OPT.url + "/v1",
      "Provider changed",
    );
    let diagnostic;
    const windows = () =>
      Array.from(Services.wm.getEnumerator(null), (w) => ({
        path: w.document.location.pathname.split("/").pop(),
        title: w.document.title?.slice(0, 54),
        msg: w.document.getElementById("info.body")?.textContent?.slice(0, 110),
      }));
    q.windows = windows();
    const original = Zotero.PDFTranslate.api.translate;
    q.trace = [];
    {
      Zotero.PDFTranslate.api.translate = async function (...args) {
        const entry = { id: args[1]?.itemID, at: Date.now() };
        q.trace.push(entry);
        try {
          const v = await original.apply(this, args);
          entry.status = v?.status;
          entry.hasResult = !!v?.result;
          return v;
        } finally {
          entry.elapsed = Date.now() - entry.at;
        }
      };
    }
    await save("actual subscription import");
    const feed = new Zotero.Feed({
      name: "QA cs.CV",
      url: OPT.url + "/qa.xml",
    });
    await feed.saveTx();
    await save("feed saved");
    await wait(700);
    await view.collectionsView.selectLibrary(Zotero.Libraries.userLibraryID);
    await wait(350);
    await save("updating feed");
    await feed.updateFeed();
    const entries = async () =>
      await Zotero.Items.getAsync(
        await Zotero.Items.getAll(feed.libraryID, true, false, true),
      );
    const get = (i) =>
      Zotero.PDFTranslate.data.ztoolkit.ExtraField.getExtraField(
        i,
        "titleTranslation",
      ) || "";
    const complete = (a) =>
      a.every(
        (i) =>
          get(i) &&
          /[\u3400-\u9fff]/.test(get(i)) &&
          !/think>|🔤|academic expert|analysis:|用户要求|我需要/i.test(get(i)),
      );
    let items = await entries();
    q.firstCount = items.length;
    q.background =
      pane.getSelectedLibraryIDs()[0] === Zotero.Libraries.userLibraryID;
    await save("translating first two");
    assert(items.length === 2 && q.background, "Initial rows missing");
    const since = Date.now();
    q.waits = [];
    while (!complete(items)) {
      await wait(1000);
      q.waits.push({
        elapsed: Date.now() - since,
        windows: windows(),
        extra: items.map((i) => get(i).length),
        service: pref("ZoteroPDFTranslate.translateSource"),
        feed: pref("dualtitle.feedTranslate"),
      });
      await save("translating first two");
      assert(Date.now() - since < 30000, "Timeout first two");
    }
    const firstVals = items.map(get);
    q.first = firstVals;
    await save("native refresh");
    await feed.updateFeed();
    const all = await entries();
    q.refreshCount = all.length;
    assert(all.length === 3, "Missing new entry");
    await until(() => complete(all), 17000);
    q.kept = items.every((item, i) => get(item) === firstVals[i]);
    const personal = new Zotero.Item("journalArticle");
    personal.setField("title", OPT.personal);
    personal.setField("extra", "remark: 测试简记\nDOI: 10.0000/qa");
    personal.addTag("QA-tag");
    personal.addTag("🟢");
    await personal.saveTx();
    await Zotero.Tags.setColor(
      Zotero.Libraries.userLibraryID,
      "QA-tag",
      "#cc3366",
      0,
    );
    await save("new personal item");
    await until(() => complete([personal]), 16000);
    q.samples = [...all, personal].map((i) => ({
      title: i.getField("title"),
      value: get(i),
    }));
    q.metadata = personal.getField("extra").includes("remark: 测试简记");
    const rows = () =>
      [...tree()._jsWindow._renderedRows].map(([i, row]) => {
        const it = view.itemsView.getRow(i)?.ref;
        const sub = row.querySelector(".dual-row-translation");
        const first = row.querySelector(".cell-text");
        const rect = (n) => n?.getBoundingClientRect();
        const r = rect(row),
          t = rect(first),
          s = rect(sub);
        return {
          id: it?.id,
          primary: first?.textContent,
          translated: sub?.textContent,
          copies: row.querySelectorAll(".dual-row-translation").length,
          shown: !!sub && sub.textContent === get(it),
          font: sub ? win.getComputedStyle(sub).fontSize : null,
          original: it?.getField("title"),
          height: r.height,
          offset: s && t ? s.left - t.left : null,
          clipped:
            !(s && t) ||
            Math.max(t.bottom, s.bottom) > r.bottom + 1 ||
            Math.min(t.top, s.top) < r.top - 1 ||
            Math.min(t.bottom, s.bottom) > Math.max(t.top, s.top) + 1,
          tags: row.querySelectorAll('[class*="tag"],[class*="emoji"]').length,
        };
      });
    const capture = async (key, count) => {
      const targets = [...tree()._jsWindow._renderedRows.values()].slice(
        0,
        count,
      );
      const r = targets[0].getBoundingClientRect(),
        end = targets.at(-1).getBoundingClientRect();
      const canvas = win.document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "canvas",
      );
      canvas.width = Math.min(1150, Math.ceil(r.width));
      canvas.height = Math.ceil(end.bottom - r.top) + 2;
      canvas
        .getContext("2d")
        .drawWindow(
          win,
          Math.floor(r.left),
          Math.floor(r.top),
          canvas.width,
          canvas.height,
          "rgb(255,255,255)",
        );
      await IOUtils.write(
        ROOT + "\\" + key + ".png",
        Uint8Array.from(win.atob(canvas.toDataURL().split(",")[1]), (c) =>
          c.charCodeAt(0),
        ),
      );
    };
    await wait(850);
    const styleKey = Zotero.Prefs.get("Zotero.AddonItem.key");
    const storage =
      styleKey &&
      (await Zotero.Items.getByLibraryAndKeyAsync(
        Zotero.Libraries.userLibraryID,
        styleKey,
      ));
    q.storage = storage
      ? {
          found: true,
          title: storage.getField("title"),
          translated: !!get(storage),
        }
      : { found: false };
    q.personal = rows();
    await capture("personal", q.personal.length);
    await view.collectionsView.selectFeeds();
    await until(() => view.itemsView.rowCount === 3);
    await wait(800);
    q.feed = rows();
    await capture("feeds", 3);
    await save("fonts and density");
    const checkRows = () =>
      rows().length === 3 &&
      rows().every(
        (r) =>
          r.shown && !r.clipped && r.copies === 1 && Math.abs(r.offset) < 1.5,
      );
    q.zoom = [];
    const cmd = (id) =>
      win.document.getElementById("view-menuitem-" + id).doCommand();
    for (const density of ["compact", "comfortable"]) {
      cmd("ui-density-" + density);
      await wait(180);
      for (const action of ["bigger", "bigger", "smaller", "reset"]) {
        cmd("font-size-" + action);
        await wait(310);
        q.zoom.push({
          density,
          action,
          size: pref("fontSize"),
          base: tree()._getRowHeight(),
          height: tree()._rowHeight,
          ok: checkRows(),
        });
      }
    }
    await view.collectionsView.selectLibrary(feed.libraryID);
    await wait(500);
    q.single = checkRows();
    q.rightSide = all.every(
      (i) => get(i) === rows().find((r) => r.id === i.id)?.translated,
    );
    {
      const p = Zotero.PreferencePanes.pluginPanes.find(
        (p) => p.pluginID === OPT.dual,
      );
      const w = Zotero.Utilities.Internal.openPreferences(p.id);
      const el = (k) => w.document.getElementById("dualtitle-" + k);
      await until(() => el("batch-start")?.label === "一键补译");
      el("batch-start").click();
      el("feed-batch-start").click();
      await until(
        () =>
          el("batch-status").textContent === "无需补译" &&
          el("feed-batch-status").textContent === "无需补译",
      );
      q.noBacklog = true;
      const duplicate = new Zotero.Item("journalArticle");
      duplicate.setField("title", "Single dispatch concurrency test");
      await duplicate.saveTx();
      el("batch-start").click();
      await until(() => get(duplicate), 18000);
      await wait(1900);
      q.duplicate = q.trace.filter((x) => x.id === duplicate.id).length;
      assert(q.duplicate === 1, "duplicate " + q.duplicate);

      w.close();
    }
    await save("finish");
    q.pass =
      !q.storage.translated &&
      q.kept &&
      q.metadata &&
      q.personal.some(
        (r) => r.id === personal.id && r.shown && !r.clipped && r.copies === 1,
      ) &&
      q.single &&
      q.zoom.every((r) => r.ok) &&
      q.rightSide &&
      q.loaded.every((x) => x.active);
    await save("done");
  } catch (e) {
    q.error = String(e).slice(0, 210);
    q.where = e.stack?.split("\n")[0].split("@")[0];
    await save("error " + q.phase);
  } finally {
    if (q.isolated)
      setTimeout(() => Services.startup.quit(Ci.nsIAppStartup.eForceQuit), 300);
  }
}
