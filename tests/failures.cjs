const assert = require("node:assert/strict"),
  fs = require("node:fs");
const code = fs
  .readFileSync(".local-build/dualtitle.js", "utf8")
  .replace(
    "// src/index.ts",
    "_globalThis.api={translateTitle,shutdownTranslations,badOutput,parseTitles,protectFeedRefresh,unprotectFeedRefresh,providerChanged,enqueueAdded,automaticPrefsChanged,shutdownAutomatic};return;",
  );
function setup() {
  let clock = 10,
    uid = 0,
    reply = async (text) => ({ status: "success", result: "翻译 " + text }),
    inflight = 0,
    peak = 0;
  const timers = new Map(),
    calls = [],
    scope = {};
  const tick = async () => {
    const job = [...timers.entries()].sort((a, b) => a[1].due - b[1].due)[0];
    assert(job, "No pending timer");
    timers.delete(job[0]);
    clock = job[1].due;
    job[1].fn();
    await pump();
  };
  const pump = () => new Promise(setImmediate);
  function set(fn, ms) {
    timers.set(++uid, { fn, due: clock + ms });
    return uid;
  }
  class Row {
    constructor(id, extra = "") {
      Object.assign(this, {
        id,
        extra,
        libraryID: 5,
        title: "Paper " + id,
        saves: 0,
        guid: "g" + id,
        isFeedItem: true,
      });
    }
    getField(k) {
      return this[k];
    }
    setField(k, v) {
      this[k] = v;
    }
    isEditable() {
      return true;
    }
    isRegularItem() {
      return true;
    }
    async saveTx() {
      this.saves++;
    }
    fromJSON({ title, extra }) {
      this.title = title;
      this.extra = extra || "";
      return 77;
    }
  }
  const feed = { updating: true };
  const z = {
    FeedItem: Row,
    Feeds: { get: () => feed },
    Prefs: { get: (k) => (k.endsWith("feedTranslate") ? true : undefined) },
    Items: { getAsync: async () => z.row },
    debug() {},
    PDFTranslate: {
      api: {
        async translate(raw, { itemID, service }) {
          calls.push({ raw, id: itemID, clock, service });
          peak = Math.max(++inflight, peak);
          try {
            return await reply(raw, itemID);
          } finally {
            inflight--;
          }
        },
      },
    },
  };
  new Function(
    "Zotero",
    "_globalThis",
    "Date",
    "setTimeout",
    "clearTimeout",
    code,
  )(z, scope, { now: () => clock }, set, (i) => timers.delete(i));
  return {
    ...scope.api,
    z,
    Row,
    feed,
    calls,
    tick,
    pump,
    timers,
    respond: (fn) => (reply = fn),
    peak: () => peak,
    advance: (ms) => {
      clock += ms;
    },
    async flush() {
      await pump();
      let max = 30;
      while (timers.size) {
        assert(--max > 0);
        await tick();
      }
    },
  };
}
const ok = (result, props = {}) => ({ status: "success", result, ...props });
async function main() {
  const s = setup();
  // An API payload is one translation. In stored Extra a separate Analysis
  // key is independent metadata, and cannot invalidate a valid title above.
  const multiline = "前言\nAnalysis: The user wants a translation of the title";
  assert(s.badOutput(multiline));
  assert.equal(s.parseTitles("titleTranslation: " + multiline).value, "前言");
  const echo =
    "We need answer user's request. They ask: As an academic expert, please translate the text enclosed in 🔤 🔤.";
  for (const t of [
    echo,
    "<think>plan</think>\n空气质量",
    "思考过程：用户要求我把文字翻译为中文",
    "Analysis: The user wants a translation of a paper",
    "翻译失败",
    "Translating...",
    "Please provide the translated result without any additional explanation.",
    "作为一名学术专家，请把这段话翻译成中文",
    "The enclosed text appears empty.",
    "答案 <analysis>model</analysis>",
    "🔤 🔤",
  ]) {
    assert(s.badOutput(t), t);
    assert.equal(s.parseTitles("titleTranslation: " + t).value, null);
  }
  for (const t of [
    "Thinking, Fast and Slow",
    "Analysis: The economics of translation",
    "翻译失败的原因",
    "Error handling in failure analysis",
    "AI 思考过程对教育的影响",
    "PM<sub>2.5</sub>的时空分布",
  ]) {
    assert(!s.badOutput(t), t);
  }
  const a = new s.Row(
    1,
    "DOI: 42\r\ntitleTranslation: " +
      echo +
      "\r\nPlease provide the translated result without any additional explanation.\r\nMy free text\r\nremark: keep\r\nOther: 3",
  );
  const translate = async (r, api = s) => {
    const action = api.translateTitle(r);
    action.catch(() => {});
    await api.flush();
    return action;
  };
  await translate(a);
  assert.equal(
    a.extra,
    "DOI: 42\r\ntitleTranslation: 翻译 Paper 1\r\nMy free text\r\nremark: keep\r\nOther: 3",
  );
  const b = new s.Row(
    2,
    "titleTranslation: 翻译失败\nTitle translation: Manual\nremark: keep",
  );
  assert.equal(await translate(b), "Manual");
  assert.equal(s.calls.length, 1);
  assert.equal(
    b.extra,
    "titleTranslation: Manual\nTitle translation: Manual\nremark: keep",
  );
  const duplicate = new s.Row(
    30,
    "titleTranslation: 翻译失败\ntitleTranslation: 已有正确译名",
  );
  await translate(duplicate);
  assert.equal(s.calls.length, 1);
  assert(duplicate.extra.startsWith("titleTranslation: 已有正确译名"));
  const empty = new s.Row(3);
  empty.title = " \n🔤 🔤 <i></i>\u200b";
  assert.equal(await translate(empty), null);
  assert.equal(s.calls.length, 1);
  empty.title = "🔤Full text🔤";
  await translate(empty);
  assert.equal(s.calls.at(-1).raw, "Full text");
  const cached = new s.Row(4);
  s.respond(async (t) =>
    ok(t === cached.title ? echo : "补译成功", {
      service: "chatgpt",
      raw: t,
      langto: "zh-CN",
    }),
  );
  assert.equal(await translate(cached), "补译成功");
  assert.equal(s.calls.at(-1).raw.trim().split("\n").at(-1), cached.title);
  assert.equal(s.calls.filter((t) => t.id === 4).length, 2);
  s.respond(async (t) =>
    ok("I need to translate the following", {
      service: "chatgpt",
      langto: "zh-CN",
    }),
  );
  const contaminated = new s.Row(5);
  assert.equal(await translate(contaminated), null);
  assert.equal(contaminated.extra, "");
  const changed = new s.Row(6);
  s.respond(async () => {
    changed.extra = "titleTranslation: 手写译名";
    return ok("bad");
  });
  await translate(changed);
  assert.equal(changed.extra, "titleTranslation: 手写译名");
  assert(!changed.saves);
  const concurrent = new s.Row(7);
  s.respond(async () => {
    concurrent.extra = "DOI: 8\nremark: added";
    return ok("译名");
  });
  await translate(concurrent);
  assert.equal(
    concurrent.extra,
    "DOI: 8\nremark: added\ntitleTranslation: 译名",
  );
  const saveError = new s.Row(8, "remark: original");
  saveError.saveTx = async () => false;
  await assert.rejects(translate(saveError));
  assert.equal(saveError.extra, "remark: original");
  saveError.saveTx = async () => {
    saveError.extra = "remark: edited";
    throw Error("disk");
  };
  await assert.rejects(translate(saveError));
  assert.equal(saveError.extra, "remark: edited");
  const invalid = new s.Row(9);
  for (const result of [
    ok("wrong", { raw: "" }),
    ok(" "),
    ok({}),
    ok(invalid.title),
    ok("English response", { langto: "zh-CN" }),
    { status: "fail", result: "auth" },
  ]) {
    s.respond(async () => result);
    assert.equal(await translate(invalid), null);
    assert(!invalid.saves);
  }
  const native = s.Row.prototype.fromJSON;
  s.protectFeedRefresh();
  s.protectFeedRefresh();
  const rss = new s.Row(
    10,
    "DOI: old\nremark: keep\ntitleTranslation: 手写译名",
  );
  assert.equal(rss.fromJSON({ title: rss.title, extra: "DOI: new" }), 77);
  assert.equal(rss.extra, "DOI: new\nremark: keep\ntitleTranslation: 手写译名");
  rss.fromJSON({ title: "Revised paper" });
  assert.equal(rss.extra, "DOI: new\nremark: keep");
  s.feed.updating = false;
  rss.fromJSON({ title: rss.title });
  assert.equal(rss.extra, "");
  s.unprotectFeedRefresh();
  assert.equal(s.Row.prototype.fromJSON, native);

  const r = setup();
  r.respond(async () => ({ status: "fail", result: "HTTP 429" }));
  await translate(new r.Row(1), r);
  await translate(new r.Row(2), r);
  assert.equal(r.calls.length, 4);
  assert.deepEqual(
    r.calls.slice(1).map((v, i) => v.clock - r.calls[i].clock),
    [1000, 2000, 4000],
  );
  const t = setup(),
    late = new t.Row(11),
    later = new t.Row(12);
  let release;
  t.respond(() => new Promise((res) => (release = res)));
  const timeout = t.translateTitle(late);
  await t.pump();
  await t.tick();
  assert.equal(await timeout, null);
  assert.equal(await t.translateTitle(later), null);
  assert.equal(t.calls.length, 1, "orphan provider still owns physical slot");
  release(ok("Too late"));
  await t.pump();
  assert(!late.saves);
  t.respond(async () => ok("Recovered"));
  await translate(later, t);
  assert.equal(later.saves, 1);
  assert.equal(t.peak(), 1);
  let cancel;
  const shared = new t.Row(13);
  t.respond(() => new Promise((res) => (release = res)));
  const wait1 = t.translateTitle(
      shared,
      undefined,
      new Promise((res) => (cancel = res)),
    ),
    wait2 = t.translateTitle(shared);
  await t.pump();
  await t.tick();
  cancel(null);
  assert.equal(await wait1, null);
  release(ok("Shared"));
  assert.equal(await wait2, "Shared");
  assert.equal(shared.saves, 1);
  const hidden = new t.Row(14);
  let visible = true;
  const action = t.translateTitle(hidden, () => visible);
  await t.pump();
  visible = false;
  await t.flush();
  assert.equal(await action, null);
  assert(!t.calls.find((c) => c.id === 14));
  // A cache that repeats a previous malformed "success" must not trap
  // the same item indefinitely. Do not modify any service preferences.
  const cache = setup(),
    cacheItem = new cache.Row(101);
  const records = new Map();
  cache.respond(async (raw) => {
    if (!records.has(raw))
      records.set(raw, records.size < 2 ? echo : "缓存恢复");
    return ok(records.get(raw), { raw, service: "chatgpt", langto: "zh-CN" });
  });
  assert.equal(await translate(cacheItem, cache), null);
  assert.equal(cacheItem.extra, "");
  assert.equal(await translate(cacheItem, cache), "缓存恢复");
  assert.equal(records.size, 3);
  assert.equal(cacheItem.saves, 1);

  // Fast off/on while waiting cannot revive a cancelled request.
  const switches = setup();
  switches.z.row = new switches.Row(102);
  let enabled = true;
  switches.z.Prefs.get = (k) =>
    k.endsWith("feedTranslate") ? enabled : undefined;
  switches.respond(() => new Promise((res) => (release = res)));
  switches.enqueueAdded([102]);
  await switches.tick();
  enabled = false;
  switches.automaticPrefsChanged();
  enabled = true;
  switches.automaticPrefsChanged();
  await switches.pump();
  release(ok("Cancelled while off"));
  await switches.pump();
  assert.equal(switches.z.row.extra, "");
  switches.respond(async () => ok("重新翻译"));
  switches.enqueueAdded([102]);
  await switches.flush();
  assert.equal(switches.z.row.extra, "titleTranslation: 重新翻译");

  // Check edits and write permission again at commit.
  for (const state of ["unchanged", "deleted", "readonly", "change title"]) {
    const delayed = setup(),
      row = new delayed.Row(103);
    delayed.respond(() => new Promise((res) => (release = res)));
    const promise = delayed.translateTitle(row);
    await delayed.pump();
    if (state === "deleted") row.deleted = true;
    if (state === "readonly") row.isEditable = () => false;
    if (state === "change title") row.title = "Different title";
    release(ok("Returned"));
    await promise;
    assert.equal(row.saves, state === "unchanged" ? 1 : 0, state);
  }
  for (const sequence of [["B"], ["B", "A"]]) {
    const sw = setup(),
      row = new sw.Row(104);
    let service = "A";
    sw.z.Prefs.get = (k) =>
      k.endsWith("translateSource") ? service : undefined;
    sw.respond(() => new Promise((res) => (release = res)));
    const result = sw.translateTitle(row);
    await sw.pump();
    for (const next of sequence) {
      service = next;
      sw.providerChanged();
    }
    sw.respond(async () => ok("当前译名", { service }));
    release(ok("过期译名", { service: "A" }));
    await sw.flush();
    assert.equal(await result, "当前译名");
    assert.equal(sw.calls.length, 2);
    assert.deepEqual(
      sw.calls.map((c) => c.service),
      ["A", service],
    );
    assert.equal(sw.peak(), 1);
    assert.equal(row.extra, "titleTranslation: 当前译名");
  }
  const mismatch = setup(),
    staleTask = new mismatch.Row(107);
  mismatch.z.Prefs.get = (k) =>
    k.endsWith("translateSource") ? "B" : undefined;
  mismatch.respond(async () => ok("Stale cached value", { service: "A" }));
  assert.equal(await translate(staleTask, mismatch), null);
  assert.equal(staleTask.saves, 0);
  const f = setup();
  f.z.row = new f.Row(15);
  f.respond(async () => ok("<think>bad</think>"));
  for (let i = 0; i < 180; i++) {
    f.enqueueAdded([15]);
  }
  await f.flush();
  assert.equal(f.calls.length, 3, "stationary retry budget");
  f.advance(20000);
  f.respond(async () => ok("恢复"));
  f.enqueueAdded([15]);
  await f.flush();
  assert.equal(f.z.row.saves, 1);
  console.log(
    "Provider, Extra, RSS, timeout, backoff, cancellation and retry budgets PASS",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
