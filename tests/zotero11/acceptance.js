function install() {}
function shutdown() {}
function uninstall() {}
function startup() {
  setTimeout(test, 100);
}
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
function check(x, msg) {
  if (!x) throw Error(msg);
}
async function until(f, ms = 10000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (f()) return;
    await wait(90);
  }
  throw Error("Timeout " + f);
}
async function test() {
  const restart = await IOUtils.exists(ROOT + "\\restart");
  const mode = OPTIONS.mode;
  const q = {
    mode,
    version: Zotero.version,
    pid: Services.appinfo.processID,
    restart,
  };
  const save = async (phase) => {
    q.phase = phase;
    await IOUtils.writeJSON(
      ROOT + (restart ? "\\restart.json" : "\\first.json"),
      q,
      { flush: true },
    );
  };
  try {
    await Zotero.uiReadyPromise;
    check(
      Zotero.version === "11.0" &&
        Zotero.DataDirectory.dir === ROOT + "\\data" &&
        Services.dirsvc.get("ProfD", Ci.nsIFile).path === ROOT + "\\profile",
      "isolation",
    );
    q.isolated = true;
    const win = Zotero.getMainWindow(),
      pane = win.ZoteroPane;
    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    const addon = await AddonManager.getAddonByID(
      "dualtitle@dual-title.zotero",
    );
    q.plugin = addon?.version;
    await save("startup");
    await wait(500);
    await until(
      () => Zotero.DualTitle && pane.libraryView?.itemsView?.tree?._jsWindow,
    );
    const view = pane.libraryView,
      v = view.itemsView,
      tree = () => v.tree;
    const pref = (key, value) => Zotero.Prefs.set("dualtitle." + key, value);
    const get = (key) => Zotero.Prefs.get("dualtitle." + key);
    const user = Zotero.Libraries.userLibraryID;
    const make = async (title, extra = "", language = "en") => {
      const i = new Zotero.Item("journalArticle");
      i.setField("title", title);
      i.setField("language", language);
      if (extra) i.setField("extra", extra);
      await i.saveTx();
      return i;
    };
    const state = ROOT + "\\profile\\dualtitle-pending-v1.json";
    const translated = (i) => i.getField("extra").includes("titleTranslation:");
    const status = async () =>
      (await IOUtils.exists(state)) ? await IOUtils.readJSON(state) : [];
    const original = {
      enableDualTitle: true,
      displayMode: "original-translated",
      titleOrder: "original-first",
      translationGap: 2,
      translationFontSize: 12,
      subtitleFontWeight: "normal",
      translationColor: "#6b6b6b",
      translationColorDark: "#b9b9b9",
      autoTranslate: true,
      feedTranslate: false,
      rowHeightMultiplier: "2",
      childRowHeightMode: "keep",
      chineseRowHeightMode: "follow",
    };
    q.prefs = Object.fromEntries(Object.keys(original).map((k) => [k, get(k)]));
    if (mode.startsWith("upgrade")) {
      const on = mode.endsWith("-on");
      if (!restart) {
        pref("feedTranslate", on);
        pref("displayMode", on ? "remark-original" : "translated-original");
        pref("translationColor", "");
        const key = "extensions.zotero.dualtitle.rowHeightMultiplier";
        Services.prefs.clearUserPref(key);
        Services.prefs.setStringPref(key, "3");
        Services.prefs.savePrefFile(null);
        q.requested = on;
        q.feed = get("feedTranslate");
        check(q.feed === on, "old preferences");
      } else {
        check(
          q.plugin === "0.1.9" && get("feedTranslate") === on,
          "upgrade feed",
        );
        check(
          get("displayMode") ===
            (on ? "original-remark" : "original-translated") &&
            get("titleOrder") === "subtitle-first",
          "old display",
        );
        check(
          get("translationColor") === "#6b6b6b" &&
            get("rowHeightMultiplier") === "3",
          "legacy types",
        );
        await addon.disable();
        await until(() => !Zotero.DualTitle);
        await addon.enable();
        await until(() => Zotero.DualTitle);
        check(get("feedTranslate") === on, "re-enable");
        q.reEnabled = true;
        await addon.uninstall();
        await until(() => !Zotero.DualTitle);
        q.uninstalled = true;
      }
    } else if (mode === "dpi") {
      await view.collectionsView.selectLibrary(user);
      pref("autoTranslate", false);

      const paper = await make(
        "Effect of PM<sub>2.5</sub>",
        "titleTranslation: PM<sub>2.5</sub> 的影响\nremark: 校对",
      );
      const note = new Zotero.Item("note");
      note.parentID = paper.id;
      note.setNote("<p>Reading note</p>");
      await note.saveTx();
      const other = await make("中文论文");
      await v.selectItem(other.id);
      await wait(350);
      v.toggleOpenState(v.getRowIndexByID(paper.id));
      const row = (i) =>
        tree()._jsWindow._renderedRows.get(v.getRowIndexByID(i.id));
      await until(() => row(note));
      const r = (n) => n.getBoundingClientRect();
      q.samples = [];
      for (const ratio of [1, 1.25, 1.5, 2]) {
        Services.prefs.setStringPref(
          "layout.css.devPixelsPerPx",
          String(ratio),
        );
        await wait(630);
        await save("scale " + ratio);
        for (const theme of [0, 1]) {
          Services.prefs.setIntPref("ui.systemUsesDarkTheme", theme);
          await wait(350);
          for (const mode of [
            "original",
            "translated",
            "original-translated",
            "original-remark",
          ]) {
            pref("displayMode", mode);
            pref("rowHeightMultiplier", "2.5");
            pref("chineseRowHeightMode", "keep");
            pref("childRowHeightMode", theme ? "follow" : "keep");
            await wait(200);
            const reveal = async (item) => {
              if (!row(item)) {
                tree()._jsWindow.scrollToRow(v.getRowIndexByID(item.id), true);
                await until(() => row(item), 1500);
              }
              return row(item);
            };
            const actual = [];
            for (const i of [paper, other, note])
              actual.push(r(await reveal(i)).height);
            const line = await reveal(paper),
              sub = line.querySelector(".dual-row-translation");
            const b = tree()._getRowHeight(),
              main = Math.round(b * 2.5);

            const dark = win.matchMedia("(prefers-color-scheme: dark)").matches;
            const color = sub && win.getComputedStyle(sub).color;
            const css = actual.map(
              (n) => Math.round(n * win.devicePixelRatio * 100) / 100,
            );
            q.samples.push({
              ratio,
              dpr: win.devicePixelRatio,
              mode,
              b,
              actual,
              devicePixels: css,
              dark,
              color,
            });
            check(
              main === actual[0] &&
                actual[1] === b &&
                actual[2] === (theme ? main : b),
              "note or title height",
            );
            check(
              Math.abs(win.devicePixelRatio - ratio) < 0.02,
              "ratio " + win.devicePixelRatio,
            );
            if (sub)
              check(
                color ===
                  (dark ? "rgb(185, 185, 185)" : "rgb(107, 107, 107)") &&
                  r(sub).bottom <= r(line).bottom + 1,
                "theme " + color,
              );
          }
        }
      }
      check(
        q.samples.some((s) => s.dark) && q.samples.some((s) => !s.dark),
        "theme switch",
      );
      Services.prefs.setStringPref("layout.css.devPixelsPerPx", "1");
      Services.prefs.setIntPref("ui.systemUsesDarkTheme", 0);
      pref("chineseRowHeightMode","follow");
      pref("childRowHeightMode","keep");
      pref("rowHeightMultiplier","2");
      await wait(900);
      const paneID = Zotero.PreferencePanes.pluginPanes.find(
        (p) => p.pluginID === addon.id,
      ).id;
      const w = Zotero.Utilities.Internal.openPreferences(paneID);
      const el = (k) =>
        w.document.getElementById("zotero-prefpane-dualtitle-" + k);
      await until(() => el("chineseRowHeightMode")?.selectedItem?.label);
      const group = el("chineseRowHeightMode").closest("groupbox");
      w.resizeTo(1020,880);
      await wait(800);
      group.scrollIntoView({ block: "center",behavior:"instant" });
      await wait(480);
      const rect = r(group);
      q.settingsRect=[rect.x,rect.y,rect.width,rect.height,w.innerWidth,w.innerHeight];
      const canvas = w.document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "canvas",
      );
      canvas.width = Math.ceil(rect.width);
      canvas.height = Math.ceil(rect.height);
      canvas
        .getContext("2d")
        .drawWindow(
          w,
          rect.x,
          rect.y,
          canvas.width,
          canvas.height,
          "rgb(255,255,255)",
        );
      await IOUtils.write(
        ROOT + "\\settings.png",
        Uint8Array.from(w.atob(canvas.toDataURL().split(",")[1]), (c) =>
          c.charCodeAt(0),
        ),
      );
      w.close();
    } else if (mode === "extras") {
      pref("autoTranslate", false);
      await save("Zotero RDF");
      const extra = "titleTranslation: 数据导入测试\nremark: 保留简记";
      const article = await make("Migration study", extra);
      const rdf = "14763d24-8ba0-45df-8f52-b8d1108e7ac9";
      await Zotero.Translators.init();
      const exp = new Zotero.Translate.Export();
      exp.setItems([article]);
      exp.setTranslator(rdf);
      await exp.translate();
      q.exportLength = exp.string.length;
      check(exp.string.includes("数据导入测试"), "RDF export");
      const imp = new Zotero.Translate.Import();
      imp.setString(exp.string);
      imp.setTranslator("5e3ad958-ac79-463d-812b-a86a9235c28f");
      const inserted = await imp.translate({ libraryID: user });
      q.roundtrip = inserted[0].getField("extra");
      check(
        q.roundtrip.includes("数据导入测试") &&
          q.roundtrip.includes("保留简记"),
        "RDF import",
      );
      await save("manual timeout");
      const title = await make("Alpha timeout");
      await make("Beta ordinary");
      q.seq = [];
      Zotero.PDFTranslate = {
        api: {
          translate: async (raw) => {
            q.seq.push(raw);
            if (raw === "Alpha timeout")
              return { raw, status: "fail", result: "HTTP 408 timeout" };
            return { raw, status: "success", result: "工作正常" };
          },
        },
      };
      const paneID = Zotero.PreferencePanes.pluginPanes.find(
        (p) => p.pluginID === addon.id,
      ).id;
      const w = Zotero.Utilities.Internal.openPreferences(paneID);
      const elem = (k) => w.document.getElementById("dualtitle-batch-" + k);
      await until(() => elem("start")?.label === "一键补译");
      elem("start").click();
      await until(() => q.seq.length === 3);
      await wait(900);
      q.summary = elem("status").textContent;
      check(
        q.seq.filter((a) => a === "Alpha timeout").length === 2 &&
          q.seq.at(-1) === "Alpha timeout" &&
          !translated(title) &&
          q.summary.includes("失败"),
        "manual retry",
      );
      w.close();
      await wait(400);
      delete Zotero.PDFTranslate;
      pref("autoTranslate", true);
      await make("Uninstall queue");
      await wait(500);
      q.pendingBefore = (await status()).length;
      check(q.pendingBefore === 1, "pending before removal");
      await addon.uninstall();
      await until(() => !Zotero.DualTitle);
      await wait(700);
      q.pendingAfter = (await status()).length;
      check(q.pendingAfter === 0, "pending after removal");
      check(article.getField("extra") === extra, "preserve titles");
    } else if (mode === "matrix") {
      for (const [k, val] of Object.entries(original))
        check(get(k) === val, k + " default = " + get(k));
      await view.collectionsView.selectLibrary(user);
      pref("autoTranslate", false);
      const extra = "titleTranslation: 译名示例\nremark: 测试简记";
      const eng = await make("Air quality", extra, "zh-CN");
      const child = await Zotero.Attachments.linkFromURL({
        url: "https://example.invalid/doc.pdf",
        contentType: "application/pdf",
        title: "PDF",
        parentItemID: eng.id,
      });
      const items = [
        eng,
        child,
        await make("城市空气质量"),
        await make("AI 在城市中的应用"),
        await make("Air quality in cities 城市"),
        await make("中文论文", extra),
      ];
      await until(() => v.getRowIndexByID(eng.id) !== false);
      v.toggleOpenState(v.getRowIndexByID(eng.id));
      await wait(500);
      const row = (it) =>
        tree()._jsWindow._renderedRows.get(v.getRowIndexByID(it.id));
      const rect = (el) => el.getBoundingClientRect();
      const cmd = (k) =>
        win.document.getElementById("view-menuitem-" + k).doCommand();
      const capture = async (name) => {
        const a = items.map((i) => rect(row(i))),
          x = Math.min(...a.map((r) => r.left)),
          y = Math.min(...a.map((r) => r.top));
        const canvas = win.document.createElementNS(
          "http://www.w3.org/1999/xhtml",
          "canvas",
        );
        canvas.width = Math.min(1000, Math.ceil(a[0].width));
        canvas.height = Math.ceil(Math.max(...a.map((r) => r.bottom)) - y);
        canvas
          .getContext("2d")
          .drawWindow(
            win,
            x,
            y,
            canvas.width,
            canvas.height,
            "rgb(255,255,255)",
          );
        await IOUtils.write(
          ROOT + "\\" + name + ".png",
          Uint8Array.from(win.atob(canvas.toDataURL().split(",")[1]), (c) =>
            c.charCodeAt(0),
          ),
        );
      };
      q.rows = [];
      q.order = items.map((i) => i.getField("title"));
      for (const [density, action] of [
        ["comfortable", "reset"],
        ["compact", "bigger"],
        ["comfortable", "smaller"],
      ]) {
        cmd("ui-density-" + density);
        cmd("font-size-reset");
        await wait(180);
        cmd("font-size-" + action);
        await wait(350);
        await save("matrix " + action);
        for (const m of [
          "original",
          "translated",
          "original-translated",
          "original-remark",
        ])
          for (const mult of [1, 2.5, 5])
            for (const cm of ["follow", "keep"])
              for (const ch of ["follow", "keep"]) {
                pref("displayMode", m);
                pref("rowHeightMultiplier", String(mult));
                pref("chineseRowHeightMode", cm);
                pref("childRowHeightMode", ch);
                await wait(210);
                const b = tree()._getRowHeight(),
                  scale = Number(Zotero.Prefs.get("fontSize"));
                const dual = m.includes("-");
                const min = dual
                  ? Math.ceil((tree()._renderedTextHeight || 17) * scale) +
                    Math.ceil((Math.round(120 * scale) / 10) * 1.3) +
                    Math.round(2 * scale) +
                    4
                  : b;
                const main = Math.max(Math.round(b * mult), min);
                const expected = [
                  main,
                  ch === "follow" ? main : b,
                  cm === "keep" ? b : main,
                  cm === "keep" ? b : main,
                  main,
                  cm === "keep" ? Math.max(b, min) : main,
                ];
                const reveal = async (it) => {
                  if (!row(it)) {
                    tree()._jsWindow.scrollToRow(
                      v.getRowIndexByID(it.id),
                      true,
                    );
                    await until(() => row(it), 1200);
                  }
                  return row(it);
                };
                const actual = [],
                  positions = [];
                for (const it of items) {
                  const el = await reveal(it);
                  actual.push(rect(el).height);
                  positions.push({
                    top: parseFloat(el.style.top),
                    bottom: parseFloat(el.style.top) + rect(el).height,
                  });
                }
                const rec = {
                  density,
                  scale,
                  m,
                  mult,
                  cm,
                  ch,
                  b,
                  min,
                  expected,
                  actual,
                };
                q.rows.push(rec);
                check(
                  actual.every((h, k) => h === expected[k]),
                  JSON.stringify(rec),
                );
                const sorted = positions.sort((a, b) => a.top - b.top);
                check(
                  sorted
                    .slice(1)
                    .every((r, k) => Math.abs(r.top - sorted[k].bottom) < 1),
                  "offsets " + JSON.stringify(rec),
                );
                for (const it of [eng, items[5]]) {
                  const el = await reveal(it),
                    sub = el.querySelector(".dual-row-translation"),
                    ct = el.querySelector(".cell-text");
                  check(
                    !!sub === dual &&
                      (dual
                        ? sub.textContent ===
                          (m === "original-remark" ? "测试简记" : "译名示例")
                        : ct.textContent ===
                          (m === "original"
                            ? it.getField("title")
                            : "译名示例")),
                    "title " + m,
                  );
                  for (const node of [ct, sub].filter(Boolean))
                    check(
                      rect(node).top >= rect(el).top - 1 &&
                        rect(node).bottom <= rect(el).bottom + 1,
                      "clipping " + JSON.stringify(rec),
                    );
                }
                if (
                  action === "reset" &&
                  mult === 2.5 &&
                  ch === "keep" &&
                  cm === "keep"
                )
                  await capture(m);
              }
      }
      await save("edit and roundtrip");
      cmd("font-size-reset");
      pref("displayMode", "original");
      pref("rowHeightMultiplier", "3");
      await wait(320);
      items[2].setField("title", "Edited English");
      await items[2].saveTx();
      tree()._jsWindow.scrollToRow(v.getRowIndexByID(items[2].id), true);
      await until(
        () =>
          row(items[2]) &&
          rect(row(items[2])).height === tree()._getRowHeight() * 3,
      );
      const clone = new Zotero.Item("journalArticle");
      const json = JSON.parse(JSON.stringify(eng.toJSON()));
      delete json.key;
      delete json.version;
      clone.fromJSON(json);
      await clone.saveTx();
      q.roundtrip = clone.getField("extra");
      check(q.roundtrip === extra, "extra roundtrip");
      Zotero.PDFTranslate = {
        api: {
          translate: async (raw) => ({
            raw,
            status: "success",
            result: "选中翻译",
          }),
        },
      };
      await v.selectItem(items[2].id);
      await wait(220);
      Zotero.DualTitle.hooks.onShortcuts("unknown");
      await wait(400);
      check(!translated(items[2]), "unknown shortcut");
      Zotero.DualTitle.hooks.onShortcuts("translate");
      await until(() => translated(items[2]));
      q.shortcut = items[2].getField("extra");
    } else if (mode === "timeout") {
      await save("faults");
      const received = [],
        start = Date.now();
      q.received = received;
      let live = 0;
      q.peak = 0;
      const api = async (raw) => {
        live++;
        q.peak = Math.max(live, q.peak);
        received.push([raw, Date.now() - start]);
        const n = received.filter(([s]) => s === raw).length;
        try {
          if (raw === "Slow" && n === 1) {
            await wait(61500);
            return { raw, status: "success", result: "迟到结果" };
          }
          if (raw === "Overload" && n === 1) throw Error("HTTP 503");
          if (raw === "Never") return { status: "error", result: "HTTP 408" };
          if (raw === "Lost" && n === 1) throw Error("Network Error");
          return { raw, status: "success", result: "有效译名" };
        } finally {
          live--;
        }
      };
      Zotero.PDFTranslate = { api: { translate: api } };
      Services.io.offline = true;
      const items = [];
      for (const s of ["Slow", "Other", "Never", "Overload", "Lost"])
        items.push(await make(s));
      await wait(1600);
      check(!received.length, "offline dispatch");
      q.offline = (await status()).length;
      check(q.offline === 5, "offline checkpoint");
      Services.io.offline = false;
      await until(() => received.length);
      await save("60s watchdog");
      await until(() => received.some(([s]) => s === "Other"), 76000);
      await until(
        () =>
          received.filter(([s]) => s === "Never").length === 3 &&
          items.every((i, k) => k === 2 || translated(i)),
        48000,
      );
      await wait(1100);
      q.final = items.map((i) => i.getField("extra"));
      q.pending = await status();
      check(
        !q.pending.length &&
          q.peak === 1 &&
          !translated(items[2]) &&
          q.final[0] === "titleTranslation: 有效译名",
        "fault recovery",
      );
    } else {
      const snapshot = ROOT + "\\seed.json";
      const calls = [];
      q.calls = calls;
      if (!restart) {
        pref("feedTranslate", true);
        pref("autoTranslate", true);
        Services.prefs.savePrefFile(null);
        await save("journal imports");
        const items = [];
        for (const title of ["One paper", "Two papers", "Three papers"])
          items.push(await make(title));
        q.counts = {};
        for (const name of OPTIONS.sources) {
          const f = new Zotero.Feed({ name, url: OPTIONS.url + name });
          await f.saveTx();
          await wait(450);
          await view.collectionsView.selectLibrary(user);
          await f.updateFeed();
          const entries = await Zotero.Items.getAsync(
            await Zotero.Items.getAll(f.libraryID, true, false, true),
          );
          q.counts[name] = entries.length;
          items.push(...entries);
        }
        q.before = (await status()).length;
        check(
          Object.values(q.counts).every((n) => n >= 2),
          "journal count " + JSON.stringify(q.counts),
        );
        check(
          q.before === items.length,
          "checkpoint " + q.before + " expected " + items.length,
        );
        await IOUtils.writeJSON(
          snapshot,
          items.map((i) => [i.id, i.key, i.libraryID]),
          { flush: true },
        );
        Zotero.PDFTranslate = {
          api: {
            translate: async (raw, opt) => {
              calls.push(opt.itemID);
              if (calls.length > 1) await wait(55000);
              return { raw, status: "success", result: "首条已保存" };
            },
          },
        };
        await until(() => calls.length === 2 && items.some(translated), 18000);
        q.saved = items.filter(translated).map((i) => i.id);
        check(q.saved.length === 1, "first commit");
      } else {
        const info = await IOUtils.readJSON(snapshot);
        const items = await Zotero.Items.getAsync(info.map((a) => a[0]));
        const complete = items
          .filter((i) => i.libraryID === user && translated(i))
          .map((i) => i.id);
        check(
          complete.length === 1 &&
            items.every((it, k) => it.key === info[k][1]),
          "committed keys",
        );
        const failed = new Set(),
          t = Date.now();
        q.timeouts = [];
        q.elapsed = [];
        Zotero.PDFTranslate = {
          api: {
            translate: async (raw, opt) => {
              const it = Zotero.Items.get(opt.itemID);
              calls.push(it.id);
              q.elapsed.push(Date.now() - t);
              if (!failed.has(it.libraryID)) {
                failed.add(it.libraryID);
                q.timeouts.push(it.id);
                throw Error("HTTP 408 timeout");
              }
              return { raw, status: "success", result: "重启译名 " + it.id };
            },
          },
        };
        await save("resume");
        await until(
          () => calls.length >= items.length - 1 + OPTIONS.sources.length + 1,
          43000,
        );
        await until(() => items.every(translated), 6000);
        await wait(750);
        q.durable = items.length;
        q.pending = await status();
        check(
          !q.pending.length &&
            failed.size === OPTIONS.sources.length + 1 &&
            items.every(
              (it) =>
                calls.filter((id) => id === it.id).length ===
                (complete.includes(it.id)
                  ? 0
                  : q.timeouts.includes(it.id)
                    ? 2
                    : 1),
            ),
          "retry or duplicate",
        );
      }
    }
    q.pass = true;
    await save("done");
    if (!restart && mode === "force") return;
    if (!restart && mode === "crash") {
      await wait(700);
      Cc["@mozilla.org/xpcom/debug;1"]
        .getService(Ci.nsIDebug2)
        .abort("Dual Title isolated test", 1);
      throw Error("test abort returned");
    }
  } catch (e) {
    q.pass = false;
    q.error = String(e);
    q.stack = e.stack;
    await save("error " + q.phase);
  }
  if (q.isolated)
    setTimeout(() => Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit), 300);
}
