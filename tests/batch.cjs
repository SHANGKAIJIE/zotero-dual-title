const fs = require("fs"),
  assert = require("assert");
const values = [
  "paper",
  "中文论文",
  "another",
  "prev",
  "fails",
  "file",
  "last",
  "race",
].map((title, id) => ({
  id,
  title,
  libraryID: 1,
  language: id === 2 ? "zh-CN" : "en",
  extra: id === 3 ? "  titleTranslation: previous" : "DOI: 123",
  isRegularItem: () => id !== 5,
  getField(k) {
    return this[k];
  },
  setField(k, v) {
    this[k] = v;
  },
  async saveTx() {
    this.saved = true;
  },
}));
let calls = [],
  lib = { name: "Library", libraryID: 1, editable: true };
const z = {
  locale: "en-US",
  getMainWindow: () => ({ ZoteroPane: { getSelectedLibraryIDs: () => [1] } }),
  Libraries: { userLibraryID: 1, get: () => lib },
  Items: {
    getAll: async (...args) => {
      assert.deepEqual(args, [1, true, false, true]);
      return values.map((x) => x.id);
    },
    getAsync: async (ids) => ids.map((i) => values[i]),
    get: (i) => values[i],
  },
  logError() {},
  debug: console.log,
};
const code = fs
  .readFileSync(".local-build/dualtitle.js", "utf8")
  .replace(
    "// src/index.ts",
    "_globalThis.api={bindBatch,run:batches.library.run};return;",
  );
new Function("Zotero", "_globalThis", "setTimeout", "clearTimeout", code)(
  z,
  globalThis,
  (f, d) => setTimeout(f, d <= 350 ? 1 : d),
  clearTimeout,
);
function panel() {
  const els = {};
  for (const id of ["start", "feedback", "status", "progress"])
    els[id] = {
      getAttribute(k) {
        return this[k];
      },
      hasAttribute(k) {
        return k in this;
      },
      setAttribute(k, v) {
        this[k] = v;
      },
      removeAttribute(k) {
        delete this[k];
      },
      addEventListener(k, fn) {
        this[k] = fn;
      },
    };
  api.bindBatch({
    getElementById: (id) =>
      id.includes("-feed-") ? null : els[id.split("-").pop()],
  });
  return els;
}
async function test() {
  let ui = panel();
  assert(ui.feedback.hidden && ui.progress.hidden);
  assert.equal(ui.start["data-l10n-id"], "dualtitle-pref-batch-start");
  await api.run();
  assert.match(ui.status.textContent, /PDF Translate/);
  assert(!ui.feedback.hidden && ui.progress.hidden && !ui.start.disabled);
  z.PDFTranslate = {
    api: {
      translate: async (title) => {
        calls.push(title);
        if (title === "fails") throw Error();
        if (title === "race") values[7].extra = "titleTranslation: edited";
        return { status: "success", result: "new" };
      },
    },
  };
  lib.editable = false;
  await api.run();
  assert.equal(calls.length, 0);
  lib.editable = true;
  await Promise.all([api.run(), api.run()]);
  assert.deepEqual(calls, ["paper", "fails", "last", "race"]);
  assert.equal(ui.progress.value, 4);
  assert(ui.progress.hidden && !ui.feedback.hidden);
  assert.equal(ui.status.textContent, "Translated 2 · Failed 1");
  assert.match(ui.feedback.title, /Library.*4\/4.*100%.*Skipped 5/);
  assert.equal(ui.progress.max, 4);
  assert.equal(values[0].extra, "DOI: 123\ntitleTranslation: new");
  assert.equal(values[7].extra, "titleTranslation: edited");
  assert.equal(values[3].saved, undefined);
  console.log(ui.status.textContent);
  let resolve;
  z.PDFTranslate.api.translate = () => new Promise((r) => (resolve = r));
  const job = api.run();
  await new Promise((r) => setTimeout(r, 20));
  ui = panel();
  assert(!ui.start.disabled && !ui.progress.hidden);
  assert.equal(ui.start["data-l10n-id"], "dualtitle-pref-batch-stop");
  assert.match(ui.status.textContent, /Translating 0\/1/);
  ui.start.command();
  assert(ui.start.disabled);
  assert.match(ui.status.textContent, /Stopping/);
  await job;
  assert.match(ui.status.textContent, /Stopped/);
  assert(!ui.start.disabled && ui.progress.hidden);
  assert.equal(ui.start["data-l10n-id"], "dualtitle-pref-batch-start");
  resolve({ status: "success", result: "late" });
  await new Promise((r) => setTimeout(r, 5));
  assert(!values[4].saved);
  z.PDFTranslate.api.translate = async () => ({
    status: "success",
    result: "retry",
  });
  await api.run();
  assert(values[4].saved);
  assert.equal(ui.progress.max, 1);
  await api.run();
  assert.match(ui.status.textContent, /No titles/);
  assert(ui.progress.hidden && !ui.start.disabled);
  z.locale = "zh-CN";
  const scanning = api.run();
  assert.match(ui.status.textContent, /正在筛选/);
  assert(!ui.progress.hidden && ui.progress.value === undefined);
  ui.start.command();
  await scanning;
  assert.equal(ui.status.textContent, "已停止");
  assert(ui.progress.hidden && !ui.start.disabled);
  console.log("PASS");
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
