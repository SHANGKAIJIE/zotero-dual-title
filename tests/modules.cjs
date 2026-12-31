// Exercise optional source modules outside the shipping registration path.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  ts = require("typescript");
const pkg = require("../package.json");
function load(file, environment = {}, deps = {}) {
  const js = ts.transpileModule(
    fs.readFileSync("src/" + file + ".ts", "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2021,
      },
    },
  ).outputText;
  const out = {};
  const requireLocal = (k) => (k === "../../package.json" ? pkg : deps[k]);
  new Function("exports", "require", ...Object.keys(environment), js)(
    out,
    requireLocal,
    ...Object.values(environment),
  );
  return out;
}
async function run() {
  const win = load("utils/window", {
    Components: { utils: { isDeadWrapper: (w) => w.dead } },
  });
  assert.ok(
    !win.isWindowAlive(null) &&
      !win.isWindowAlive({ closed: true }) &&
      !win.isWindowAlive({ dead: true }) &&
      win.isWindowAlive({}),
  );
  const prefs = new Map(),
    prefix = "extensions.zotero.dualtitle.";
  const z = {
    Prefs: {
      set: (k, v) => prefs.set(k, v),
      get: (k) => prefs.get(k),
      clear: (k) => prefs.delete(k),
    },
  };
  const config = load("utils/prefs", {
    Zotero: z,
    Services: {
      prefs: {
        PREF_INT: 64,
        PREF_STRING: 32,
        getPrefType: () => 64,
        getIntPref: () => 3,
        clearUserPref: (k) => prefs.delete(k),
        setStringPref: (k, v) => prefs.set(k, v),
      },
    },
  });
  assert.equal(config.getPref("rowHeightMultiplier"), "3");
  assert.equal(prefs.get(prefix + "rowHeightMultiplier"), "3");
  config.setPref("feedTranslate", true);
  assert.equal(config.getPref("feedTranslate"), true);
  config.clearPref("feedTranslate");
  assert.equal(config.getPref("feedTranslate"), false);
  const addon = { data: {} };
  const locale = load("utils/locale", {
    Zotero: z,
    addon,
    Localization: class {
      formatMessagesSync([{ id, args }]) {
        return [
          id.endsWith("missing")
            ? null
            : {
                value: "label",
                attributes: [{ name: "title", value: args?.n || "ok" }],
              },
        ];
      }
    },
  });
  assert.equal(locale.getString("hello"), "hello");
  locale.initLocale();
  assert.equal(locale.getString("hello"), "label");
  assert.equal(locale.getString("missing"), locale.getLocaleID("missing"));
  assert.equal(locale.getString("hello", "title"), "ok");
  assert.equal(
    locale.getString("hello", { branch: "title", args: { n: "123" } }),
    "123",
  );
  assert.equal(
    load("modules/preferenceScript").registerPrefsScripts({}),
    undefined,
  );
  const events = [];
  let menu;
  z.log = () => {};
  const opt = load(
    "modules/menu",
    { Zotero: z },
    { "./translate": { translateBatch: (list) => events.push(list.length) } },
  );
  opt.registerMenu();
  z.MenuManager = {
    registerMenu(opts) {
      menu = opts.menus[0];
      return opts.menuID;
    },
    unregisterMenu(id) {
      events.push(id);
    },
  };
  opt.registerMenu();
  opt.registerMenu();
  for (const items of [
    [],
    [{ isRegularItem: () => true }],
    [{ isRegularItem: () => false }],
  ]) {
    menu.onShowing(null, {
      items,
      setVisible: (v) => assert.equal(v, items[0]?.isRegularItem() ?? false),
    });
  }
  await menu.onCommand(null, { items: [] });
  await menu.onCommand(null, { items: [{}] });
  opt.unregisterMenu();
  opt.unregisterMenu();
  assert.deepEqual(events, [
    "dualtitle-translate-title",
    1,
    "dualtitle-translate-title",
  ]);
  class Toolkit {
    basicOptions = { api: {}, log: {} };
    UI = { basicOptions: { ui: {} } };
    ProgressWindow = { setIconURI: (k, v) => (this.icon = v) };
  }
  for (const env of ["development", "production"]) {
    const kit = load(
      "utils/ztoolkit",
      { __env__: env },
      {
        "zotero-plugin-toolkit": {
          ZoteroToolkit: Toolkit,
          BasicTool: class {},
        },
      },
    ).createZToolkit();
    assert.equal(kit.basicOptions.api.pluginID, pkg.config.addonID);
    assert.equal(kit.basicOptions.log.disableConsole, env === "production");
    assert.ok(
      fs.existsSync("addon/content/icons/" + kit.icon.split("/").pop()),
    );
  }
  console.log(
    "Locale, preference fallbacks, integer migration, window, dormant menu, pane stub and toolkit PASS",
  );
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
