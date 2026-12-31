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
    const feed = new Zotero.Feed({
      name: "Local QA",
      url: "http://127.0.0.1:1/qa.xml",
    });
    await feed.saveTx();
    async function create(title, extra = "", rss = true, lang = "en") {
      const item = rss
        ? new Zotero.FeedItem("journalArticle")
        : new Zotero.Item("journalArticle");
      if (rss) {
        item.guid = "test-" + Zotero.Utilities.randomString();
        item.libraryID = feed.libraryID;
      }
      item.setField("title", title);
      item.setField("language", lang);
      if (extra) item.setField("extra", extra);
      await item.saveTx();
      return item;
    }
    const original = await create(
      "Test paper",
      "titleTranslation: 中文标题\nremark: 文库简记",
      false,
    );
    const attachment = await Zotero.Attachments.linkFromURL({
      url: "https://example.invalid/doc.pdf",
      contentType: "application/pdf",
      title: "Synthetic PDF",
      parentItemID: original.id,
    });
    const translated = await create(
      "Air quality PM<sub>2.5</sub>",
      "titleTranslation: 空气质量 PM<sub>2.5</sub>",
    );
    const missing = await create("Missing translation");
    const bad = await create(
      "Bad response",
      'titleTranslation: We need answer user\'s request. They ask: "As an academic expert..."',
    );
    const chinese = await create("中文标题", "", true, "zh-CN");
    const calls = [];
    Zotero.PDFTranslate = {
      api: {
        translate: async (t) => {
          calls.push(t);
          await wait(60);
          return { status: "success", result: "自动翻译 " + t };
        },
      },
    };
    pref("autoTranslate", true);

    await save("select");
    await first.collectionsView.selectFeeds();
    await until(() => first.itemsView.getRow(0)?.ref?.isFeedItem);
    await wait(750);
    verify(!calls.length, "Feed backfill must be opt-in");
    qa.feedOptIn = true;
    const manualFeeds = async () => {
      const paneID = Zotero.PreferencePanes.pluginPanes.find(
        (p) => p.pluginID === "dualtitle@dual-title.zotero",
      ).id;
      const w = Zotero.Utilities.Internal.openPreferences(paneID);
      const btn = () => w.document.getElementById("dualtitle-feed-batch-start");
      await until(() => btn()?.label === "一键补译");
      btn().click();
      await until(() =>
        w.document
          .getElementById("dualtitle-feed-batch-status")
          .textContent.startsWith("已补译"),
      );
      w.close();
      await until(() => w.closed);
      await wait(350);
    };
    pref("feedTranslate", true);
    await wait(1000);
    verify(!calls.length, "Enabling the switch must not sweep history");
    await manualFeeds();
    await until(
      () =>
        missing.getField("extra").includes("自动翻译") &&
        bad.getField("extra").includes("自动翻译"),
    );
    await wait(350);
    const rows = (v) =>
      Array.from(table(v)._jsWindow._renderedRows, ([i, el]) => {
        const item = v.itemsView.getRow(i)?.ref;
        const sub = el.querySelector(".dual-row-translation"),
          ct = el.querySelector(".cell-text");
        const rect = (x) => x?.getBoundingClientRect();
        return {
          id: item?.id,
          height: el.style.height,
          top: el.style.top,
          sub: sub?.textContent,
          offset: sub
            ? rect(sub).x +
              parseFloat(win.getComputedStyle(sub).paddingLeft) -
              rect(ct).x
            : null,
          font: sub && win.getComputedStyle(sub).fontSize,
          primary: ct?.textContent,
          clipped:
            sub &&
            (Math.max(rect(sub).bottom, rect(ct).bottom) >
              rect(el).bottom + 1 ||
              Math.min(rect(sub).top, rect(ct).top) < rect(el).top - 1 ||
              Math.min(rect(ct).bottom, rect(sub).bottom) -
                Math.max(rect(ct).top, rect(sub).top) >
                1),
          duplicates: el.querySelectorAll(".dual-row-translation").length > 1,
        };
      });
    qa.feed = rows(first);
    qa.calls = calls;
    function row(view, item) {
      return rows(view).find((r) => r.id === item.id);
    }
    function checkLines(view) {
      const items = rows(view).filter((r) => r.sub);
      verify(
        items.length > 0 &&
          items.every(
            (r) => !r.clipped && !r.duplicates && Math.abs(r.offset) < 1,
          ),
        JSON.stringify(items.slice(0, 4)),
      );
    }
    checkLines(first);
    verify(
      calls.length === 2 && !row(first, chinese).sub,
      "Unexpected translation requests",
    );
    verify(
      row(first, translated).sub === "空气质量 PM2.5",
      "Native subscript markup",
    );
    verify(
      row(first, missing).sub?.startsWith("自动翻译") &&
        row(first, bad).sub?.startsWith("自动翻译"),
      "Stored response missing from DOM",
    );
    qa.individualFeed = await first.collectionsView.selectLibrary(
      feed.libraryID,
    );
    await wait(350);
    checkLines(first);
    verify(
      qa.individualFeed && row(first, missing).sub?.startsWith("自动翻译"),
      "Individual feed",
    );
    await save("font");
    const command = (id) => {
      const el = win.document.getElementById("view-menuitem-" + id);
      verify(!!el, "Missing menu " + id);
      el.doCommand();
    };
    qa.zoom = [];
    for (const density of ["compact", "comfortable"]) {
      command("ui-density-" + density);
      await wait(120);
      verify(Zotero.Prefs.get("uiDensity") === density, "Density " + density);
      for (const action of [
        ...Array(6).fill("bigger"),
        ...Array(9).fill("smaller"),
        "reset",
      ]) {
        command("font-size-" + action);
        await wait(60);
        const tree = table(first);
        const size = Number(Zotero.Prefs.get("fontSize"));
        const height = tree._rowHeight;
        await wait(90);
        const font = parseFloat(row(first, translated)?.font);
        qa.zoom.push({
          density,
          action,
          size,
          native: tree._getRowHeight(),
          height,
          font,
        });
        verify(
          height === tree._rowHeight &&
            height === tree._jsWindow.itemHeight &&
            height === 2 * tree._getRowHeight(),
          "Font height " + JSON.stringify(qa.zoom.at(-1)),
        );
        verify(Math.abs(font - size * 12) < 0.06, "Subtitle scale " + font);
        checkLines(first);
      }
      verify(
        new Set(qa.zoom.filter((z) => z.density === density).map((z) => z.size))
          .size === 10,
        "Font menu did not exercise all sizes",
      );
    }
    pref("translationGap", 0);
    pref("rowHeightMultiplier", "1");
    pref("translationFontSize", 32);
    pref("titleOrder", "subtitle-first");
    await wait(140);
    checkLines(first);
    const stack =
      table(first)._jsWindow.innerElem.querySelector(".dual-row-lines");
    qa.largeSubtitle = {
      gap: win.getComputedStyle(stack).rowGap,
      direction: win.getComputedStyle(stack).flexDirection,
      height: table(first)._rowHeight,
    };
    verify(
      qa.largeSubtitle.gap === "0px" &&
        qa.largeSubtitle.direction === "column-reverse",
      "Gap or reversed order",
    );
    pref("translationGap", 2);
    pref("translationFontSize", 12);
    pref("rowHeightMultiplier", "2");
    pref("titleOrder", "original-first");
    pref("displayMode", "translated");
    await wait(150);
    qa.onlyTranslation = row(first, translated);
    verify(
      qa.onlyTranslation.primary === "空气质量 PM2.5" &&
        table(first)._rowHeight === 2 * qa.native,
      "Only translation",
    );
    pref("displayMode", "original");
    await wait(150);
    verify(
      row(first, translated).primary === "Air quality PM2.5" &&
        table(first)._rowHeight === 2 * qa.native,
      "Only original",
    );
    pref("displayMode", "original-translated");
    pref("feedTranslate", false);
    await wait(140);
    await save("new items");
    const oldFeed = await create("Old feed item");
    await wait(900);
    verify(calls.length === 2, "Library setting leaked to a feed");
    pref("feedTranslate", true);
    oldFeed.setField("extra", "titleTranslation: 已有");
    await oldFeed.saveTx();
    const fresh = await create("Fresh feed item");
    await until(() => fresh.getField("extra").includes("自动翻译"));
    await wait(300);
    verify(
      row(first, fresh).sub === "自动翻译 Fresh feed item" &&
        calls.length === 3,
      "Feed add",
    );
    pref("autoTranslate", false);
    pref("feedTranslate", false);
    await save("library tabs");
    const secondTab = win.Zotero_Tabs.addLibraryTab({ select: true });
    await until(
      () =>
        pane.libraryView?.tabID === secondTab &&
        pane.libraryView.itemsView?.tree?._jsWindow,
    );
    const second = pane.libraryView;
    await second.collectionsView.selectLibrary(Zotero.Libraries.userLibraryID);
    await until(() => row(second, original)?.sub === "中文标题");
    const originalIndex = second.itemsView.getRowIndexByID(original.id);
    second.itemsView.toggleOpenState(originalIndex);
    await until(() => row(second, attachment));
    verify(
      parseFloat(row(second, attachment).height) === qa.native,
      "fresh tab immediate height",
    );
    second.itemsView.toggleOpenState(originalIndex);
    await until(() => !row(second, attachment));
    qa.firstPaint = [];
    for (const mode of [
      "original",
      "translated",
      "original-translated",
      "original-remark",
    ]) {
      pref("displayMode", mode);
      await wait(150);
      for (let n = 0; n < 6; n++) {
        second.itemsView.toggleOpenState(originalIndex);
        await until(() => row(second, attachment));
        const px = parseFloat(row(second, attachment).height);
        qa.firstPaint.push([mode, px]);
        verify(px === qa.native, "first child paint " + mode);
        second.itemsView.toggleOpenState(originalIndex);
        await until(() => !row(second, attachment));
      }
    }
    pref("displayMode", "original-translated");
    await wait(160);
    second.itemsView.toggleOpenState(originalIndex);
    await until(() => row(second, attachment));
    qa.attachment = row(second, attachment);
    verify(
      parseFloat(qa.attachment.height) === qa.native,
      "Initial child height",
    );
    checkLines(second);
    command("font-size-bigger");
    await wait(280);
    qa.tabsZoom = lib().map((v) => ({
      base: table(v)._getRowHeight(),
      height: table(v)._rowHeight,
    }));
    verify(
      qa.tabsZoom.length === 2 &&
        qa.tabsZoom.every((e) => e.height === 2 * e.base),
      "Both library tabs",
    );
    verify(
      parseFloat(row(second, attachment).height) ===
        table(second)._getRowHeight(),
      "Scaled child height",
    );
    pref("childRowHeightMode", "follow");
    await wait(150);
    verify(
      parseFloat(row(second, attachment).height) === table(second)._rowHeight,
      "Follow child height",
    );
    pref("childRowHeightMode", "keep");
    command("font-size-reset");
    await wait(150);
    second.itemsView.toggleOpenState(originalIndex);
    await until(() => !row(second, attachment));
    pref("displayMode", "original-remark");
    await wait(150);
    verify(row(second, original).sub === "文库简记", "Remark mode");
    pref("displayMode", "original-translated");
    await wait(150);
    // Refresh while a different library tab is selected.
    missing.setField("extra", "DOI: test");
    await missing.saveTx();
    pref("feedTranslate", true);
    await wait(900);
    verify(calls.length === 3, "Hidden feed tab submitted an old title");
    qa.hiddenTabSkipped = true;
    win.Zotero_Tabs.close(secondTab);
    await until(() => lib().length === 1);
    await wait(260);
    qa.closed = lib().length;
    await wait(1100);
    verify(calls.length === 3, "Activating a feed tab swept old titles");
    await manualFeeds();
    await until(() => missing.getField("extra").includes("自动翻译"));
    verify(
      missing.getField("extra").includes("DOI: test"),
      "Preserve metadata",
    );
    pref("feedTranslate", false);
    win.dispatchEvent(new win.Event("focus"));
    await wait(350);
    checkLines(first);
    await save("virtual scrolling");
    await Zotero.DB.executeTransaction(async () => {
      for (let i = 0; i < 88; i++) {
        const it = new Zotero.FeedItem("journalArticle");
        it.guid = "qa-" + i;
        it.libraryID = feed.libraryID;
        it.setField("title", "Paper #" + i);
        it.setField("extra", "titleTranslation: 文章 " + i);
        await it.save();
      }
    });
    await until(() => first.itemsView.rowCount > 90);
    await wait(400);
    const list = table(first)._jsWindow;
    list.scrollToRow(42, true);
    await wait(300);
    const before = list.getFirstVisibleRow();
    const id = first.itemsView.getRow(before).ref.id;
    command("font-size-bigger");
    command("font-size-bigger");
    await wait(420);
    qa.scroll = {
      before,
      after: list.getFirstVisibleRow(),
      count: first.itemsView.rowCount,
    };
    verify(
      id === first.itemsView.getRow(qa.scroll.after).ref.id,
      "Lost scroll anchor " + JSON.stringify(qa.scroll),
    );
    checkLines(first);
    command("font-size-reset");
    await wait(200);
    verify(calls.length === 4, "Unexpected extra calls");
    const hiddenItem = first.itemsView.getRow(0).ref;
    hiddenItem.setField("extra", "remark: test");
    await hiddenItem.saveTx();
    pref("feedTranslate", true);
    await wait(900);
    verify(calls.length === 4, "Offscreen item translated");
    list.scrollToRow(0, true);
    await wait(900);
    verify(calls.length === 4, "Scrolling translated an old item");
    await manualFeeds();
    await until(() => hiddenItem.getField("extra").includes("自动翻译"));
    await wait(500);
    verify(calls.length === 5, "Scrolled title did not translate exactly once");
    qa.offscreenSkipped = true;
    pref("feedTranslate", false);
    await save("multiple windows");
    const other = win.ZoteroPane.newWindow();
    await until(
      () => other.ZoteroPane?.libraryView?.itemsView?.tree?._jsWindow,
      15000,
    );
    const mirror = other.ZoteroPane.libraryView;
    await mirror.collectionsView.selectFeeds();
    await until(() => mirror.itemsView.rowCount === first.itemsView.rowCount);
    table(mirror)._jsWindow.scrollToRow(0, true);
    await until(() => row(mirror, hiddenItem)?.sub);
    checkLines(mirror);
    const shared = first.itemsView.getRow(1).ref;
    shared.setField("extra", "remark: 保留双窗口的简记");
    await shared.saveTx();
    const n0 = calls.length;
    pref("feedTranslate", true);
    await manualFeeds();
    await until(() => row(first, shared)?.sub && row(mirror, shared)?.sub);
    await wait(600);
    qa.multiWindow = {
      windows: Zotero.getMainWindows().length,
      requests: calls.length - n0,
      same: row(first, shared).sub === row(mirror, shared).sub,
    };
    verify(
      qa.multiWindow.windows === 2 &&
        qa.multiWindow.requests === 1 &&
        qa.multiWindow.same,
      "Duplicate window request",
    );
    pref("feedTranslate", false);
    other.close();
    await until(() => Zotero.getMainWindows().length === 1);
    await save("preferences");
    const paneID = Zotero.PreferencePanes.pluginPanes.find(
      (p) => p.pluginID === plugin.id,
    ).id;
    const settings = Zotero.Utilities.Internal.openPreferences(paneID);
    const control = (k) =>
      settings.document.getElementById("zotero-prefpane-dualtitle-" + k);
    await until(
      () => control("feedTranslate")?.label && control("autoTranslate")?.label,
      12000,
    );
    qa.preferences = {
      personal: control("autoTranslate").label,
      feed: control("feedTranslate").label,
      oldHint: !!settings.document.querySelector(
        '[data-l10n-id$="pref-feed-hint"]',
      ),
    };
    verify(
      !qa.preferences.oldHint &&
        qa.preferences.personal === "自动翻译「我的文库」中的新增条目标题" &&
        qa.preferences.feed === "自动翻译「订阅」中的新增条目标题",
      "Localized labels",
    );
    const change = (key, value) => {
      const input = control(key);
      input.value = value;
      input.dispatchEvent(new settings.Event("change", { bubbles: true }));
    };
    const currentPref = (key) => Zotero.Prefs.get("dualtitle." + key);
    const cn = control("chineseRowHeightMode");
    await until(() => cn?.selectedItem?.label === "跟随主条目改变");
    qa.preferences.heightChoices = Array.from(
      cn.querySelectorAll("menuitem"),
      (i) => i.label,
    );
    verify(
      qa.preferences.heightChoices.join("/") === "跟随主条目改变/保持不变",
      "Chinese choices",
    );
    for (const key of ["childRowHeightMode", "chineseRowHeightMode"]) {
      for (const value of [
        "follow",
        "keep",
        key === "childRowHeightMode" ? "keep" : "follow",
      ]) {
        control(key).value = value;
        control(key).dispatchEvent(
          new settings.Event("command", { bubbles: true }),
        );
        verify(currentPref(key) === value, "Height preference " + key);
      }
    }
    for (const key of ["autoTranslate", "feedTranslate", "enableDualTitle"]) {
      const was = currentPref(key);
      const box = control(key);
      await until(() => box.checked === was);
      for (const value of [!was, was]) {
        box.scrollIntoView({ block: "center" });
        await wait(150);
        box.checked = value;
        box.doCommand();
        await wait(200);
        qa.preferences[key] = [was, value, box.checked, currentPref(key)];
        verify(
          currentPref(key) === value && box.checked === value,
          "toggle " + key,
        );
      }
    }
    qa.preferences.toggled = true;
    change("translationFontSize", "33");
    change("translationGap", "-1");
    change("rowHeightMultiplier", "7.2");
    verify(
      control("translationFontSize").value === "12" &&
        control("translationGap").value === "2" &&
        control("rowHeightMultiplier").value === "2",
      "Invalid inputs",
    );
    change("translationGap", "40");
    change("translationFontSize", "6");
    change("rowHeightMultiplier", "2.5");
    verify(
      currentPref("translationFontSize") === 6 &&
        currentPref("translationGap") === 40 &&
        currentPref("rowHeightMultiplier") === "2.5",
      "Number field bindings",
    );
    const weight = control("subtitleFontWeight");
    weight.value = "bold";
    weight.dispatchEvent(new settings.Event("command"));
    await wait(250);
    const sub = () =>
      table(first)._jsWindow.innerElem.querySelector(".dual-row-translation");
    verify(
      sub().style.fontWeight === "bold" && sub().style.fontSize === "6px",
      "Subtitle style",
    );
    for (const [key, defaultColor, css] of [
      ["translationColor", "#6b6b6b", "--dual-title-color"],
      ["translationColorDark", "#b9b9b9", "--dual-title-dark-color"],
    ]) {
      change(key + "Hex", "1234AB");
      await wait(110);
      verify(
        currentPref(key) === "#1234ab" &&
          sub().style.getPropertyValue(css) === "#1234ab",
        "Hex color",
      );
      change(key + "Hex", "invalid");
      verify(control(key + "Hex").value === "#1234ab", "Invalid color");
      change(key, "#456789");
      verify(
        currentPref(key) === "#456789" &&
          control(key + "Hex").value === "#456789",
        "Color picker",
      );
      control(key + "Reset").click();
      await wait(100);
      verify(
        currentPref(key) === defaultColor &&
          sub().style.getPropertyValue(css) === defaultColor,
        "Reset color",
      );
    }
    change("translationGap", "2");
    change("translationFontSize", "12");
    change("rowHeightMultiplier", "2");
    weight.value = "normal";
    weight.dispatchEvent(new settings.Event("command"));
    qa.preferences.validatedNumbersAndColors = true;
    control("autoTranslate").click();
    await until(() => Zotero.Prefs.get("dualtitle.autoTranslate") === true);
    settings.close();
    await wait(350);
    const updated = await create("New personal paper", "DOI: test", false);
    await until(() => updated.getField("extra").includes("自动翻译"));
    qa.newPersonal = updated.getField("extra").includes("DOI: test");
    verify(qa.newPersonal, "Personal metadata");
    pref("autoTranslate", false);
    pref("enableDualTitle", false);
    await wait(220);
    verify(
      !rows(first).some((r) => r.sub) && table(first)._rowHeight === qa.native,
      "Disable",
    );
    pref("enableDualTitle", true);
    await wait(220);
    checkLines(first);
    await save("uninstall");
    await plugin.uninstall();
    await wait(300);
    qa.detached = table(first)._rowHeight;
    verify(
      !win.document.getElementById("dualtitle-styles") &&
        !rows(first).some((r) => r.sub || r.duplicates) &&
        qa.detached === qa.native &&
        !Zotero.DualTitle,
      "Uninstall",
    );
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
