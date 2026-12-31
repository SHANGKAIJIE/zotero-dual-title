const assert = require("assert");
const fs = require("fs");

const code = fs
  .readFileSync(".local-build/dualtitle.js", "utf8")
  .replace(
    "// src/index.ts",
    "_globalThis.feedTest = { attach, preferences, metrics }; return;",
  );

function makeItem(
  id,
  { feed = false, regular = true, language = "en-US", extra = "" } = {},
) {
  return {
    id,
    isFeedItem: feed,
    isRegularItem: () => regular,
    getField(field) {
      if (field === "language") return language;
      if (field === "extra") return extra;
      if (field === "title") return `Item ${id}`;
      return "";
    },
  };
}

function run(displayMode, items, fullMatrix = false) {
  const prefs = {
    enableDualTitle: true,
    displayMode,
    rowHeightMultiplier: "2",
    childRowHeightMode: "keep",
  };
  const scope = {};
  const Zotero = {
    Prefs: {
      get(key) {
        if (key === "fontSize") return prefs.scale ?? "1.0";
        return prefs[key.slice("extensions.zotero.dualtitle.".length)];
      },
    },
    debug() {},
  };
  const Services = {
    prefs: {
      PREF_STRING: 32,
      getPrefType: () => 32,
      getStringPref: () => prefs.rowHeightMultiplier,
    },
  };
  new Function(
    "Zotero",
    "Services",
    "_globalThis",
    "setTimeout",
    "clearTimeout",
    code,
  )(Zotero, Services, scope, setTimeout, clearTimeout);
  const tree = {
    _rowHeight: 28,
    _renderItem() {
      return null;
    },
    _customRowHeightMap: {},
    _jsWindow: {
      itemHeight: 28,
      customRowHeights: [],
      update(options = {}) {
        Object.assign(this, options);
      },
      invalidate() {},
    },
    updateCustomRowHeights(heights) {
      this.heights = heights;
      this._customRowHeightMap = Object.fromEntries(heights);
      this._jsWindow.customRowHeights = heights;
    },
  };
  const view = {
    rowCount: items.length,
    rowProvider: { _rows: items },
    getRow: (index) => ({ ref: items[index] }),
  };
  let native = 28;
  tree._getRowHeight = () => native;
  const update = (tree.updateFontSize = function () {
    this._rowHeight = native;
    this._jsWindow.update({ itemHeight: native, customRowHeights: [] });
  });
  const state = scope.feedTest.attach(view, tree);
  if (fullMatrix) {
    const flags = ["follow", "keep"];
    const modes = [
      "original",
      "translated",
      "original-translated",
      "original-remark",
    ];
    let checked = 0;
    for (const mode of modes)
      for (const child of flags)
        for (const chinese of flags)
          for (let n = 10; n <= 50; ++n)
            for (const scale of [0.8, 1, 1.5]) {
              const mult = n / 10;
              native = Math.round(28 * scale);
              const fontSize = ((n + checked) % 27) + 6,
                gap = n - 10;
              Object.assign(prefs, {
                scale,
                rowHeightMultiplier: String(mult),
                displayMode: mode,
                translationFontSize: fontSize,
                translationGap: gap,
                childRowHeightMode: child,
                chineseRowHeightMode: chinese,
              });
              scope.feedTest.preferences.clear();
              state.sync(true);
              const dual = mode.startsWith("original-");
              const scaled = Math.round(native * mult);
              const min = dual
                ? Math.ceil(17 * scale) +
                  Math.ceil((Math.round(fontSize * scale * 10) / 10) * 1.3) +
                  Math.round(gap * scale) +
                  4
                : native;
              const main = Math.max(scaled, min);
              assert.equal(tree._rowHeight, main);
              const overrides = Object.fromEntries(tree.heights || []);
              const seen = items.map((x, i) => overrides[i] ?? main);
              assert.deepEqual(seen, [
                main,
                chinese === "keep" ? native : main,
                chinese === "keep" ? Math.max(native, min) : main,
                child === "keep" ? native : main,
                main,
              ]);
              checked++;
            }
    prefs.enableDualTitle = false;
    scope.feedTest.preferences.clear();
    state.sync(true);
    assert.equal(tree._rowHeight, native);
    assert.equal(tree.heights.length, 0);
    state.detach();
    assert.equal(checked, 1968);
    const cached = scope.feedTest.preferences;
    let numeric = 0;
    for (const scale of [0.8, 1, 1.5]) {
      prefs.scale = scale;
      for (let fontSize = 6; fontSize <= 32; fontSize++) {
        cached.set("translationFontSize", fontSize);
        for (let gap = 0; gap <= 40; gap++) {
          cached.set("translationGap", gap);
          for (let n = 10; n <= 50; n++) {
            cached.set("rowHeightMultiplier", String(n / 10));
            const raw = Math.round(28 * (n / 10));
            const safe =
              Math.ceil(17 * scale) +
              Math.ceil((Math.round(fontSize * scale * 10) / 10) * 1.3) +
              Math.round(gap * scale) +
              4;
            for (const dual of [true, false]) {
              const out = scope.feedTest.metrics(tree, 28, dual, true);
              assert.equal(out.height, dual ? Math.max(raw, safe) : raw);
              assert.equal(out.font, Math.round(fontSize * scale * 10) / 10);
              assert.equal(out.gap, Math.round(gap * scale));
              numeric++;
            }
          }
        }
      }
    }
    assert.equal(numeric, 272322);
    console.log(
      "All font/gap/multiplier steps x 3 scales x single/dual",
      numeric,
      "PASS",
    );
    console.log(
      "Row height matrix",
      checked,
      "configurations /",
      checked * items.length,
      "heights PASS",
    );
    return;
  }
  state.sync(true);
  const heights = Object.fromEntries(tree.heights || []);
  const appliedHeight = tree._rowHeight;
  const dual = displayMode.startsWith("original-");
  for (const [scale, height] of [
    [1.85, 42],
    [0.77, 24],
    [1, 28],
    [1, 28],
  ]) {
    prefs.scale = scale;
    native = height;
    tree.updateFontSize();
    assert.equal(tree._rowHeight, height * 2);
    assert.equal(tree._jsWindow.itemHeight, tree._rowHeight);
    assert.deepEqual(tree._jsWindow.customRowHeights, [[6, height]]);
  }
  state.detach();
  assert.equal(tree.updateFontSize, update);
  assert.equal(tree._rowHeight, native);
  assert.deepEqual(tree._jsWindow.customRowHeights, []);
  return { heights, appliedHeight };
}

const items = [
  makeItem(1),
  makeItem(2, { feed: true }),
  makeItem(3, { feed: true, language: "zh-CN" }),
  makeItem(4, { feed: true, extra: "titleTranslation: 订阅译名" }),
  makeItem(5, { feed: true, extra: "remark: 订阅简记" }),
  makeItem(6, { language: "zh-CN" }),
  makeItem(7, { regular: false }),
];

for (const mode of ["original-translated", "original-remark"]) {
  const result = run(mode, items);
  assert.equal(result.appliedHeight, 56);
  for (let index = 0; index < 6; index++) {
    assert.equal(
      result.heights[index],
      undefined,
      `Regular row ${index} must keep dual-row height in ${mode}`,
    );
  }
  assert.equal(
    result.heights[6],
    28,
    "Child row height behavior must remain unchanged",
  );
}
for (const mode of ["original", "translated"]) {
  assert.equal(run(mode, items).appliedHeight, 56);
}
console.log(
  "Regular and Feed dual-row heights with child-row compatibility PASS",
);

function titleItem(title, extra = "") {
  return {
    ...makeItem(800),
    getField: (k) => (k === "title" ? title : k === "extra" ? extra : ""),
  };
}
run(
  "translated",
  [
    titleItem("Solar"),
    titleItem("新型遥感技术"),
    titleItem("AI 模型分析", "titleTranslation: Remote\nremark: 备注"),
    makeItem(801, { regular: false }),
    titleItem("Solar radiation and remote sensing 中国"),
  ],
  true,
);
