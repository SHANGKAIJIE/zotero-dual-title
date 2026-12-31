const assert = require("node:assert/strict");
const fs = require("node:fs");
const code = fs
  .readFileSync(".local-build/dualtitle.js", "utf8")
  .replace(
    "// src/index.ts",
    "_globalThis.test = {restoreAutomatic,enqueueAdded,automaticPrefsChanged,shutdownAutomatic,shutdownTranslations,translateTitle,getTranslationFromExtra};return;",
  );

const prefs = {
  autoTranslate: true,
  feedTranslate: false,
  displayMode: "original-translated",
};
const items = new Map();
function add(id, fields = {}) {
  const item = {
    id,
    title: "Title " + id,
    language: "en",
    isFeedItem: true,
    libraryID: 4,
    extra: "",
    isRegularItem: () => true,
    isEditable: () => true,
    getField(k) {
      return this[k];
    },
    setField(k, v) {
      this[k] = v;
    },
    async saveTx() {
      this.saves = (this.saves || 0) + 1;
    },
    ...fields,
  };
  items.set(id, item);
  return item;
}

const calls = [],
  timers = new Map();
let nextID = 0;
let now = 1000;
const set = (fn, ms) => {
  const id = ++nextID;
  timers.set(id, { fn, at: now + ms });
  return id;
};
async function tick() {
  const job = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
  assert(job, "expected pending job");
  timers.delete(job[0]);
  now = job[1].at;
  job[1].fn();
  await new Promise(setImmediate);
}
async function flush() {
  let n = 0;
  while (timers.size) {
    assert(++n <= 50, "unbounded queue");
    await tick();
  }
}
const success = (result) => ({ status: "success", result });
let reply = async (title) => success("译名 " + title);
const service = {
  api: {
    translate(title, options) {
      calls.push(options.itemID);
      assert.equal(options.pluginID, "dualtitle@dual-title.zotero");
      return reply(title);
    },
  },
};
const z = {
  Libraries: { userLibraryID: 1 },
  Prefs: { get: (key) => prefs[key.split(".").pop()] },
  Items: {
    get: (id) => items.get(id),
    getAsync: async (id) => {
      if (id === 99) throw Error("not yet cached");
      return items.get(id);
    },
  },
  debug() {},
  logError() {},
  PDFTranslate: service,
};
const scope = {};
new Function(
  "Zotero",
  "_globalThis",
  "setTimeout",
  "clearTimeout",
  "Date",
  code,
)(z, scope, set, (id) => timers.delete(id), { now: () => now });
const api = scope.test;
async function main() {
  const a = add(1, {
    extra:
      "DOI: x\r\ntitleTranslation: We need answer user's request. They ask: ...\r\nremark: keep",
  });
  const b = add(2, {
    extra: "titleTranslation: 翻译失败\ndualRowTranslation：已有译名",
  });
  const c = add(3);
  add(4, { language: "zh-Hant" });
  add(5, { isEditable: () => false });
  add(6, { deleted: true });
  add(7, { title: "中文文章" });
  add(8, { isRegularItem: () => false });
  assert.equal(api.getTranslationFromExtra(b), "已有译名");
  api.enqueueAdded([a.id]);
  assert.equal(timers.size, 0, "old feeds must be opt-in");
  prefs.feedTranslate = true;
  api.enqueueAdded([a.id]);
  api.enqueueAdded([a.id]);
  api.enqueueAdded([b.id]);
  api.enqueueAdded([1, "1", 2, 4, 5, 6, 7, 8, 99]);
  await flush();
  assert.deepEqual(calls, [1]);
  assert.equal(
    a.extra,
    "DOI: x\r\ntitleTranslation: 译名 Title 1\r\nremark: keep",
  );
  assert.equal(
    b.extra,
    "titleTranslation: 已有译名\ndualRowTranslation：已有译名",
  );
  assert.equal(c.extra, "", "unrelated old item");
  prefs.displayMode = "original";
  api.enqueueAdded([c.id]);
  assert.equal(timers.size, 1);
  prefs.displayMode = "translated";
  api.enqueueAdded([c.id]);
  prefs.feedTranslate = false;
  api.automaticPrefsChanged();
  assert.equal(timers.size, 0, "disable cancels pending work");

  api.enqueueAdded([3]);
  await flush();
  assert.equal(
    c.extra,
    "",
    "the personal-library switch cannot enqueue a feed",
  );
  c.isFeedItem = false;
  c.libraryID = 1;
  delete z.PDFTranslate;
  api.enqueueAdded([99, 3, 3]);
  await tick();
  assert.deepEqual(calls, [1]);
  z.PDFTranslate = service;
  await flush();
  assert.equal(c.saves, 1, "service lazy startup and one failed ID");
  assert.deepEqual(calls, [1, 3]);

  prefs.feedTranslate = true;
  const d = add(9);
  reply = async () => success("<think>Internal text</think>");
  api.enqueueAdded([d.id]);
  await flush();
  assert.equal(d.saves, undefined);
  assert.deepEqual(calls, [1, 3, 9, 9, 9], "invalid output budget");
  now += 301000;
  reply = async () => success("正常译名");
  api.enqueueAdded([d.id]);
  await flush();
  assert.equal(d.saves, 1);

  let finish;
  reply = () =>
    new Promise((ok) => {
      finish = ok;
    });
  const e = add(10);
  const x = api.translateTitle(e),
    y = api.translateTitle(e);
  await new Promise(setImmediate);
  if (!finish) await tick();
  finish(success("shared"));
  await Promise.all([x, y]);
  assert.equal(calls.filter((id) => id === 10).length, 1);
  assert.equal(e.saves, 1);
  const f = add(11, { isFeedItem: false, libraryID: 1 });
  api.enqueueAdded([11]);
  await tick();
  f.title = "Manual edit";
  finish(success("stale"));
  await new Promise(setImmediate);
  assert(!f.saves);
  const edited = add(67);
  api.enqueueAdded([67]);
  await tick();
  edited.title = "Newly revised study";
  api.enqueueAdded([67], true);
  finish(success("Old answer"));
  await new Promise(setImmediate);
  reply = async () => success("Revised answer");
  await flush();
  assert.equal(edited.extra, "titleTranslation: Revised answer");
  assert.equal(edited.saves, 1);
  // A large cross-scope notification must schedule just one drain.
  const startCount = calls.length;
  for (const i of [20, 21, 22]) add(i, { isFeedItem: false, libraryID: 3 });
  api.enqueueAdded([20, 21, 22, 0, -1, "not-an-id"]);
  assert.equal(timers.size, 0, "Group libraries should not be enqueued");
  const burst = Array.from({ length: 10000 }, (_, i) => add(1000 + i).id);
  api.enqueueAdded(burst);
  api.enqueueAdded(burst);
  assert.equal(timers.size, 1);
  prefs.feedTranslate = false;
  api.automaticPrefsChanged();
  assert.equal(timers.size, 0);
  assert.equal(calls.length, startCount);
  const store = add(51, {
    isFeedItem: false,
    libraryID: 1,
    key: "METADATA",
    title: "Addon Item",
  });
  const paper = add(52, {
    isFeedItem: false,
    libraryID: 1,
    key: "PAPERKEY",
    title: "Addon Item",
  });
  const notPersonal = add(53, {
    isFeedItem: true,
    libraryID: 2,
    key: "METADATA",
    title: "Another title",
  });
  prefs.feedTranslate = true;
  api.enqueueAdded([51, 52, 53]);
  prefs.key = "METADATA";
  reply = async (title) => success("译文 " + title);
  await flush();
  assert.equal(store.saves, undefined);
  assert.equal(paper.saves, 1);
  assert.equal(notPersonal.saves, 1);
  assert.equal(await api.translateTitle(store), null);
  assert(!calls.includes(51));
  reply = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const g = add(12, { isFeedItem: false, libraryID: 1 });
  api.enqueueAdded([12]);
  await tick();
  api.shutdownAutomatic();
  api.shutdownTranslations();
  await new Promise(setImmediate);
  assert.equal(
    timers.size,
    0,
    "cancel clears timeouts before the provider returns",
  );
  finish(success("late"));
  await new Promise(setImmediate);
  assert(!g.saves);
  assert.equal(timers.size, 0);
  const records = [
    [70, 4, "K70", false, true, 1, 0],
    [71, 4, "old", false, true, 0, 0],
    [72, 4, "K72", false, true, 0, 0],
    [73, 4, "K73", false, true, 0, 0],
    [74, 4, "K74", false, true, 3, 0],
    null,
    "ignored",
    [0, 4, "K0", false, true, 0, 0],
  ];
  for (const n of [70, 71, 72, 73, 74]) add(n, { key: "K" + n });
  items.get(72).deleted = true;
  items.get(73).extra = "titleTranslation: Preserved";
  const backups = [];
  const recovered = {
    dualQueue: {
      read: async () => records,
      write: async (rows) => backups.push(rows),
    },
  };
  new Function(
    "Zotero",
    "_globalThis",
    "setTimeout",
    "clearTimeout",
    "Date",
    code,
  )(z, recovered, set, (id) => timers.delete(id), { now: () => now });
  reply = async () => success("重启译文");
  calls.length = 0;
  recovered.test.restoreAutomatic();
  await new Promise(setImmediate);
  await flush();
  assert.deepEqual(calls, [70]);
  assert.deepEqual(backups.at(-1), []);
  prefs.feedTranslate = false;
  recovered.test.restoreAutomatic();
  await new Promise(setImmediate);
  await flush();
  assert.deepEqual(calls, [70]);
  console.log(
    "Checkpoint key/deletion/exhausted/disabled/duplicate entries PASS",
  );
  console.log(
    "Subscription opt-in, queue, retries, shared requests, edits and unload PASS",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
