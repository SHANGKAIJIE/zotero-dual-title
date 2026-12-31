// A real loopback HTTP service, virtualized delays in the plugin only.
// No Zotero installation, account or external provider is involved.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  http = require("node:http");
const { once } = require("node:events");
const bundled = fs
  .readFileSync(".local-build/dualtitle.js", "utf8")
  .replace(
    "// src/index.ts",
    "_globalThis.test={enqueueAdded,batches,translateBatch,shutdownBatch,shutdownAutomatic,shutdownTranslations,translateTitle, getTranslationFromExtra,idle:()=>!busy&&!added.size&&!jobs.size};return;",
  );
const total = 2000,
  personal = 1400;
const items = Array.from({ length: total }, (_, i) => ({
  id: i + 1,
  libraryID: i < personal ? 1 : 2,
  isFeedItem: i >= personal,
  title: "Stress title " + (i + 1),
  extra: "DOI: " + (i + 1),
  saves: 0,
  language: "en",
  isRegularItem: () => true,
  isEditable: () => true,
  getField(k) {
    return this[k];
  },
  setField(k, v) {
    this[k] = v;
  },
  async saveTx() {
    this.saves++;
  },
}));
const ids = items.map((it) => it.id),
  lookup = (id) => items[id - 1];
const calls = new Map(),
  starts = [];
let live = 0,
  peak = 0,
  clock = 1000,
  scans = 0,
  injected = 0;
const server = http.createServer(async (req, res) => {
  live++;
  peak = Math.max(peak, live);
  let text = "";
  for await (const chunk of req) text += chunk;
  const { title, id } = JSON.parse(text);
  assert.equal(title, lookup(id).title);
  const n = (calls.get(id) || 0) + 1;
  calls.set(id, n);
  const limited = id % 100 === 0 && n === 1;
  if (limited) injected++;
  await new Promise(setImmediate);
  res.writeHead(limited ? 429 : 200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify(
      limited
        ? { status: "fail", result: "HTTP 429" }
        : { status: "success", result: "压力译名 " + id },
    ),
  );
  live--;
});
const prefs = {
  autoTranslate: true,
  feedTranslate: true,
  enableDualTitle: true,
  displayMode: "translated",
};
const z = {
  locale: "zh-CN",
  Prefs: { get: (key) => prefs[key.split(".").pop()] },
  Libraries: {
    userLibraryID: 1,
    get: (id) => ({ libraryID: id, editable: true, name: "Stress" }),
  },
  Feeds: { getAll: () => [{ libraryID: 2 }] },
  Items: {
    get: lookup,
    getAsync: async (x) => (Array.isArray(x) ? x.map(lookup) : lookup(x)),
    getAll: async (id) => {
      scans++;
      return id === 1 ? ids.slice(0, personal) : ids.slice(personal);
    },
  },
  getActiveZoteroPane: () => ({ getSelectedLibraryIDs: () => [1] }),
  debug() {},
  PDFTranslate: {
    api: {
      translate(title, { itemID }) {
        starts.push(clock);
        return new Promise((resolve, reject) => {
          const req = http.request(
            {
              hostname: "127.0.0.1",
              port: server.address().port,
              method: "POST",
            },
            (res) => {
              let data = "";
              res.on("data", (chunk) => (data += chunk));
              res.on("end", () => resolve(JSON.parse(data)));
            },
          );
          req.on("error", reject);
          req.end(JSON.stringify({ title, id: itemID }));
        });
      },
    },
  },
};
function schedule(fn, ms) {
  // Keep the service watchdog on wall time. Only accelerate pacing/UX timers.
  if (ms === 60000) return setTimeout(fn, ms);
  const due = clock + ms;
  return setImmediate(() => {
    clock = Math.max(due, clock);
    fn();
  });
}
const scope = {};
new Function(
  "Zotero",
  "_globalThis",
  "setTimeout",
  "clearTimeout",
  "Date",
  "addon",
  bundled,
)(
  z,
  scope,
  schedule,
  (t) => {
    if (t.constructor.name === "Immediate") clearImmediate(t);
    else clearTimeout(t);
  },
  { now: () => clock },
  { data: { alive: true } },
);
async function main() {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const a = scope.test;
  const begun = Date.now();
  a.enqueueAdded([...ids, ...ids]);
  a.enqueueAdded(ids);
  const selected = a.translateBatch(items.slice(0, personal).reverse());
  await new Promise(setImmediate);
  // A second manual start must not start a second scan.
  await Promise.all([
    a.batches.library.run(),
    a.batches.library.run(),
    a.batches.feeds.run(),
    a.batches.feeds.run(),
    selected,
  ]);
  while (!a.idle()) {
    assert(Date.now() - begun < 90000, "stress run stalled");
    await new Promise(setImmediate);
  }
  const saved = items.filter(
    (i) => a.getTranslationFromExtra(i) === "压力译名 " + i.id,
  ).length;
  const report = {
    total,
    personal,
    feed: total - personal,
    libraryScans: scans,
    requests: starts.length,
    distinct: calls.size,
    peak,
    expectedRateLimitRetries: injected,
    unexpectedDuplicates: starts.length - injected - calls.size,
    saved,
    missing: total - saved,
    duplicateSaves: items.filter((it) => it.saves > 1).length,
    minVirtualStartIntervalMs: Math.min(
      ...starts.slice(1).map((t, i) => t - starts[i]),
    ),
    wallMs: Date.now() - begun,
  };
  console.log(report);
  assert.equal(scans, 2);
  assert.equal(peak, 1);
  assert.equal(injected, 20);
  assert.equal(report.unexpectedDuplicates, 0);
  assert.equal(report.duplicateSaves, 0);
  assert.equal(saved, total);
  assert(report.minVirtualStartIntervalMs >= 350);
  fs.writeFileSync(".local-build/stress.json", JSON.stringify(report, null, 2));
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    scope.test.shutdownAutomatic();
    scope.test.shutdownBatch();
    scope.test.shutdownTranslations();
    server.close();
    server.closeAllConnections();
  });
