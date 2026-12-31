function install() {}
function shutdown() {}
function uninstall() {}
function startup() {
  setTimeout(run, 100);
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, ms = 9000) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (fn()) return;
    await wait(50);
  }
  throw Error("Timeout " + fn);
}
function check(truth, message) {
  if (!truth) throw Error(message);
}
async function run() {
  const q = { version: Zotero.version, states: {} };
  const save = async (phase) => {
    q.phase = phase;
    await Zotero.File.putContentsAsync(
      ROOT + "\\qa.json",
      JSON.stringify(q, null, 2),
    );
  };
  try {
    await Zotero.uiReadyPromise;
    check(
      Zotero.DataDirectory.dir === ROOT + "\\data" &&
        Services.dirsvc.get("ProfD", Ci.nsIFile).path === ROOT + "\\profile" &&
        Zotero.version === "11.0",
      "Isolation",
    );
    q.isolated = true;
    await save("prepare");
    const win = Zotero.getMainWindow(),
      view = win.ZoteroPane.libraryView;
    await until(() => view?.itemsView?.tree?._jsWindow);
    await view.collectionsView.selectLibrary(Zotero.Libraries.userLibraryID);
    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    const plugin = await AddonManager.installTemporaryAddon(
      Zotero.File.pathToFile(ROOT + "\\candidate.xpi"),
    );
    await until(
      () =>
        Zotero.DualTitle &&
        Zotero.PreferencePanes.pluginPanes.some(
          (p) => p.pluginID === plugin.id,
        ),
    );
    q.addonVersion = plugin.version;
    const paneID = Zotero.PreferencePanes.pluginPanes.find(
      (p) => p.pluginID === plugin.id,
    ).id;
    const items = [];
    for (let i = 0; i < 4; i++) {
      const item = new Zotero.Item("journalArticle");
      item.setField("title", "Batch row test " + i);
      item.setField(
        "extra",
        i === 3 ? "titleTranslation: 保留译名" : "DOI: test",
      );
      await item.saveTx();
      items.push(item);
    }
    let w;
    const get = (id) => w.document.getElementById(id);
    const find = (key) => get("dualtitle-batch-" + key);
    const start = () => find("start");
    const status = () => find("status").textContent;
    const open = async () => {
      w = Zotero.Utilities.Internal.openPreferences(paneID);
      await until(
        () => start()?.getAttribute("data-bound") === "true" && start().label,
      );
      await wait(250);
      find("row").scrollIntoView({ block: "center" });
    };
    const measure = async (name) => {
      await wait(120);
      const rect = (node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return [x, y, width, height];
      };
      const auto = get("zotero-prefpane-dualtitle-autoTranslate");
      const startup = get("zotero-prefpane-dualtitle-startupTranslate");
      const feed = get("zotero-prefpane-dualtitle-feedTranslate");
      const row = find("row");
      const info = (q.states[name] = {
        label: start().label,
        disabled: start().disabled,
        auto: auto.label,
        status: status(),
        tooltip: find("feedback").title,
        row: rect(row),
        feedLabel: feed.label,
        newTitles: rect(auto),
        check: rect(auto),
        feed: rect(feed),
        feedButton: rect(get("dualtitle-feed-batch-start")),
        button: rect(start()),
        feedback: rect(find("feedback")),
        bar: rect(find("progress")),
        statusRect: rect(find("status")),
        overflow: row.scrollWidth - row.clientWidth,
      });
      await save(name);
      try {
        const canvas = w.document.createElementNS(
          "http://www.w3.org/1999/xhtml",
          "canvas",
        );
        const ctx = canvas.getContext("2d");
        const y0 = Math.max(0, Math.floor(info.row[1] - 6)),
          x0 = Math.max(0, Math.round(info.row[0] - 5));
        canvas.width = Math.ceil(info.row[2]) + 10;
        canvas.height =
          Math.ceil(feed.parentElement.getBoundingClientRect().bottom - y0) + 6;
        ctx.drawWindow(
          w,
          x0,
          y0,
          canvas.width,
          canvas.height,
          "rgb(245,245,245)",
        );
        const bytes = Uint8Array.from(
          w.atob(canvas.toDataURL().split(",")[1]),
          (c) => c.charCodeAt(0),
        );
        await IOUtils.write(ROOT + "\\" + name + ".png", bytes);
      } catch (error) {
        q.captureError = String(error);
      }
      check(
        !find("stop") &&
          !startup &&
          row.contains(auto) &&
          row.contains(start()),
        "unexpected second control",
      );
      check(info.auto === "自动翻译「我的文库」中的新增条目标题", "label");
      check(
        info.feedLabel === "自动翻译「订阅」中的新增条目标题" &&
          row.nextElementSibling === feed.parentElement &&
          get("dualtitle-feed-batch-start").label === "一键补译" &&
          feed.parentElement.contains(get("dualtitle-feed-batch-start")) &&
          info.check[1] < info.feed[1],
        "general option order",
      );
      check(
        !w.document.querySelector(
          '[data-l10n-id="dualtitle-pref-batch-heading"], [data-l10n-id="dualtitle-pref-batch-hint"]',
        ),
        "obsolete batch settings",
      );
      check(info.overflow <= 1, "overflow");
      if (info.bar[2]) {
        check(
          info.statusRect[2] > 0 &&
            info.bar[0] > info.statusRect[0] + info.statusRect[2],
          "progress bar must follow the status text",
        );
      }
      check(
        Math.abs(
          info.check[1] +
            info.check[3] / 2 -
            info.button[1] -
            info.button[3] / 2,
        ) < 2,
        "button wrapped",
      );
      check(
        info.button[0] >= info.check[0] + info.check[2],
        "checkbox overlap",
      );
      if (
        info.feedback[2] &&
        info.feedback[1] < info.button[1] + info.button[3]
      ) {
        check(
          info.feedback[0] >= info.button[0] + info.button[2],
          "feedback overlap",
        );
      }
      return info;
    };
    // Match the user's two checked options. Set these after creating the
    // fixtures so that a manual batch, not the add notifier, owns the test.
    Zotero.Prefs.set("dualtitle.autoTranslate", true);
    Zotero.Prefs.set("dualtitle.feedTranslate", true);
    await open();
    if (OPTIONS.locale === "en-US") {
      const feedStart = get("dualtitle-feed-batch-start");
      q.english = [
        start().label,
        feedStart.label,
        get("zotero-prefpane-dualtitle-feedTranslate").label,
      ];
      check(
        start().label === "Translate now" &&
          feedStart.label === "Translate now" &&
          q.english[2].includes("new items in Feeds"),
        "English labels",
      );
      for (const row of w.document.querySelectorAll(".dualtitle-batch-row")) {
        check(row.scrollWidth <= row.clientWidth + 1, "English overflow");
      }
      start().click();
      await until(() => status().includes("PDF Translate"));
      q.noProvider = status();
      Zotero.PDFTranslate = {
        api: {
          translate: async (title) => {
            await wait(100);
            return { status: "success", result: "Translated " + title };
          },
        },
      };
      start().click();
      await until(() => start().label === "Stop");
      await until(() => status() === "Translated 3");
      feedStart.click();
      await until(
        () =>
          get("dualtitle-feed-batch-status").textContent ===
          "No titles to translate",
      );
      q.pass = true;
      w.close();
      delete Zotero.PDFTranslate;
      await plugin.uninstall();
      await save("done");
      return;
    }
    const initial = await measure("idle");
    check(
      Math.abs(initial.feedButton[0] - initial.button[0]) < 2,
      "buttons misaligned",
    );
    check(
      initial.label === "一键补译" && !initial.feedback[2] && !initial.bar[2],
      "not idle",
    );
    let release,
      blocked = true,
      calls = 0;
    Zotero.PDFTranslate = {
      api: {
        translate: async (title) => {
          calls++;
          if (calls === 2 && blocked)
            await new Promise((res) => (release = res));
          else await wait(150);
          return { status: "success", result: "测试译名 " + title };
        },
      },
    };
    start().click();
    await until(() => release && start().label === "停止");
    const live = await measure("translating");
    check(
      !live.disabled &&
        live.bar[2] > 0 &&
        live.status.includes("1/3") &&
        find("progress").value === 1 &&
        find("progress").max === 3,
      "missing progress",
    );
    check(
      Math.abs(live.button[2] - initial.button[2]) <= 1,
      "button width changed",
    );
    check(
      live.feedback[0] >= live.button[0] + live.button[2],
      "feedback wrapped on normal width",
    );
    const row = find("row");
    row.style.width = "350px";
    row.style.maxWidth = "350px";
    const narrow = await measure("narrow");
    check(narrow.bar[2] > 0, "narrow progress");
    row.style.removeProperty("width");
    row.style.removeProperty("max-width");
    w.close();
    await until(() => w.closed);
    await wait(300);
    await open();
    await until(() => start().label === "停止");
    const restored = await measure("reopened");
    check(restored.status.includes("1/3"), "missing progress on reopen");
    start().click();
    await until(
      () => start().label === "一键补译" && status().includes("已停止"),
    );
    const stopped = await measure("stopped");
    check(
      !stopped.disabled &&
        !stopped.bar[2] &&
        stopped.status.includes("已补译 1 条"),
      "stop",
    );
    blocked = false;
    release();
    await wait(350);
    const saved = () =>
      items.filter((it) => it.getField("extra").includes("测试译名")).length;
    check(saved() === 1, "late result");
    start().click();
    await until(
      () => start().label === "一键补译" && status() === "已补译 2 条",
    );
    const finished = await measure("finished");
    check(
      !finished.bar[2] &&
        saved() === 3 &&
        !finished.disabled &&
        finished.tooltip.includes("跳过 2"),
      "resume",
    );
    start().click();
    await until(() => status() === "无需补译");
    const empty = await measure("empty");
    check(
      calls === 4 &&
        !empty.bar[2] &&
        items[3].getField("extra") === "titleTranslation: 保留译名",
      "empty batch",
    );
    check(
      Zotero.Prefs.get("dualtitle.autoTranslate") &&
        Zotero.Prefs.get("dualtitle.feedTranslate") &&
        !Zotero.Prefs.get("dualtitle.startupTranslate"),
      "manual changed settings",
    );
    delete Zotero.PDFTranslate;
    start().click();
    await until(() => status().includes("PDF Translate"));
    const error = await measure("noProvider");
    check(!error.bar[2] && !error.disabled, "missing provider");
    w.close();
    await plugin.uninstall();
    q.pass = true;
    await save("done");
  } catch (error) {
    q.error = String(error);
    q.stack = error.stack;
    await save("failure " + q.phase);
  } finally {
    if (q.isolated)
      setTimeout(() => Services.startup.quit(Ci.nsIAppStartup.eForceQuit), 300);
  }
}
