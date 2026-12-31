const assert = require("assert"),
  fs = require("fs");
const code = fs
  .readFileSync(".local-build/dualtitle.js", "utf8")
  .replace(
    "// src/index.ts",
    "_globalThis.api={shutdownBatch,run:batches.library.run};return;",
  );
const items = [
  "titleTranslation: 翻译失败",
  "dualRowTranslation: Translation failed: 429",
  "titleTranslation: Normal translation",
  "titleTranslation: 翻译失败的原因",
  "titleTranslation: 翻译失败\ndualRowTranslation: preserved",
  "titleTranslation: ",
  "",
  "",
].map((extra, id) => ({
  id,
  extra,
  libraryID: 1,
  title: "book" + id,
  isRegularItem: () => true,
  getField(k) {
    return this[k];
  },
  setField(k, v) {
    this[k] = v;
  },
  async saveTx() {
    if (id === 6) throw Error("write");
  },
}));
let calls = [],
  n = 0,
  timers = new Map(),
  scans = 0;
const z = {
  locale: "zh-CN",
  Prefs: { get: () => undefined },
  Libraries: {
    userLibraryID: 1,
    get(id) {
      assert.equal(id, 1);
      return { libraryID: 1, editable: true, name: "Personal" };
    },
  },
  getMainWindow() {
    throw Error("unexpected group access");
  },
  Items: {
    getAll: async () => {
      scans++;
      return items.map((x) => x.id);
    },
    getAsync: async (ids) => ids.map((i) => items[i]),
    get: (i) => items[i],
  },
  debug: console.log,
  PDFTranslate: {
    api: {
      translate: async (title) => {
        calls.push(title);
        return {
          status: "success",
          result: title === "book7" ? "翻译失败" : "译文",
        };
      },
    },
  },
};
const scope = {};
new Function(
  "Zotero",
  "_globalThis",
  "setTimeout",
  "clearTimeout",
  "Date",
  code,
)(
  z,
  scope,
  (f, d) => {
    if (d < 60000) {
      queueMicrotask(f);
      return 0;
    }
    timers.set(++n, { f, d });
    return n;
  },
  (i) => timers.delete(i),
  { now: () => 5000 },
);
(async () => {
  assert.equal(scans, 0);
  await scope.api.run();
  assert.equal(scans, 1);
  assert.deepEqual(calls, ["book0", "book1", "book5", "book6", "book7"]);
  assert.equal(items[0].extra, "titleTranslation: 译文");
  assert.equal(items[1].extra, "titleTranslation: 译文");
  assert.equal(
    items[4].extra,
    "titleTranslation: preserved\ndualRowTranslation: preserved",
  );
  assert.equal(items[6].extra, "");
  assert.equal(items[7].extra, "");
  calls = [];
  await scope.api.run();
  assert.deepEqual(calls, ["book6", "book7"]);
  // Any number of malformed GPT results must stop after a single extra
  // pass. Successful and manually edited titles stay out of that pass.
  const attempts = new Map();
  z.PDFTranslate.api.translate = async (text, { itemID }) => {
    const n = (attempts.get(itemID) || 0) + 1;
    attempts.set(itemID, n);
    return {
      status: "success",
      service: "chatgpt",
      raw: text,
      result: itemID === 7 && n === 4 ? "最后一次恢复" : "<think>bad</think>",
    };
  };
  await scope.api.run();
  assert.equal(attempts.get(6), 4);
  assert.equal(attempts.get(7), 4);
  assert.equal(items[6].extra, "");
  assert.equal(items[7].extra, "titleTranslation: 最后一次恢复");
  calls.length = 0;
  z.PDFTranslate.api.translate = async (raw, { itemID }) => {
    calls.push(itemID);
    if (itemID === 6) throw new Error("HTTP 408 timeout");
    return { raw, status: "success", result: "后续正常" };
  };
  items[7].extra = "";
  await scope.api.run();
  assert.deepStrictEqual(
    calls,
    [6, 7, 6],
    "manual timeout retries once after the other item",
  );
  assert.equal(items[7].extra, "titleTranslation: 后续正常");
  scope.api.shutdownBatch();
  assert.equal(timers.size, 0);
  console.log("personal scope, retry, rollback and shutdown PASS");
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
