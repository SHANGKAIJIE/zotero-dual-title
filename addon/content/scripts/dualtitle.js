"use strict";
(() => {
  // package.json
  var config = {
    addonName: "Dual Title",
    addonID: "dualtitle@dual-title.zotero",
    addonRef: "dualtitle",
    addonInstance: "DualTitle",
    prefsPrefix: "extensions.zotero.dualtitle"
  };

  // src/modules/titleFields.ts
  var field = /^\s*(title[\s_-]*translation|dual[\s_-]*row[\s_-]*translation)\s*[:：]\s*(.*)$/i;
  function isTitleField(line) {
    return field.test(line);
  }
  var explicitFailure = /^(?:\[(?:PDF\s*Translate|Error|错误)\]\s*)?(?:翻译失败|翻譯失敗|翻译出错|翻译错误|translation failed|failed to translate|translation error|translate failed)(?:[!！.。]|[:：]\s*.*)?$/i;
  var reasoning = /<\/?(?:think(?:ing)?|analysis|reasoning)(?:\s[^>]*)?>|<\|(?:analysis|channel|im_start)\|>|^\s*(?:\*{0,2}(?:analysis|reasoning|thinking|思考过程|推理过程|分析过程)\*{0,2}\s*[:：]\s*(?:\*{0,2}\s*)?(?:the user|user |we (?:need|must)|i (?:need|should)|用户|我需要|首先|$)|(?:we|i) (?:need|have|want) (?:to )?(?:answer|translate|provide|respond to) (?:the |this )?(?:user|request|following|given|text|title|academic)|the user (?:asks|wants|is asking|has requested) (?:me |us )?(?:to (?:translate|provide)|(?:a |an )?(?:translation|academic translation))|(?:用户(?:要求|请求|希望|让我)|我需要|我们需要).{0,42}(?:翻译|译为|译成|译文))/i;
  var echoedPrompt = /🔤\s*🔤|as an academic expert.{0,300}(?:translat|enclosed|specialized knowledge)|(?:please )?provide (?:the )?translated result without (?:any )?additional explanation|(?:text (?:is |to translate )?enclosed in|remove)\s*🔤|the enclosed text (?:appears|is|seems) empty|(?:^|\s)source title follows on the next line|请(?:只|仅)(?:输出|返回|提供)(?:翻译结果|译文)(?:，|。|,|$)|作为(?:一名|一个)?学术专家.{0,150}(?:翻译|译文)/i;
  function badOutput(value) {
    const text = value.replace(/[\u200B\uFEFF]/g, "").trim();
    return !text || explicitFailure.test(text) || reasoning.test(text) || /[\r\n\u2028\u2029]/.test(text) && text.split(/[\r\n\u2028\u2029]+/).some((line) => reasoning.test(line.trim())) || echoedPrompt.test(text) || /^(?:translating|正在翻译)(?:\.{3}|…)$|^(?:\[?error\]?\s*[:：]\s*)?(?:HTTP\s*)?(?:429|50[0234])\s+(?:too many requests|service unavailable|bad gateway|gateway time.?out)/i.test(
      text
    );
  }
  function parseTitles(extra) {
    let value = null;
    let rank = -1;
    let chosen = -1;
    let dirty = -1;
    let dirtyRank = -1;
    let signature = "";
    if (extra && /translation/i.test(extra)) {
      const lines = extra.split(/\r?\n/);
      for (let i = 0; i < lines.length; ++i) {
        const match = lines[i].match(field);
        if (!match) continue;
        signature += "\n" + lines[i];
        const priority = lines[i].startsWith("titleTranslation: ") ? 2 : /^title/i.test(match[1]) ? 1 : 0;
        const candidate = match[2].trim();
        if (badOutput(candidate)) {
          if (priority > dirtyRank) {
            dirty = i;
            dirtyRank = priority;
          }
        } else if (priority > rank) {
          chosen = i;
          value = candidate;
          rank = priority;
        }
      }
    }
    return {
      value,
      dirty,
      signature,
      repair: !!value && (dirtyRank > rank || dirtyRank === rank && rank === 2 && dirty < chosen)
    };
  }
  function getTranslationFromExtra(item, extra = String(item.getField("extra") || "")) {
    return parseTitles(extra).value;
  }
  function isAddonStorage(item) {
    return !!item.key && item.libraryID === Zotero.Libraries.userLibraryID && Zotero.Prefs.get("Zotero.AddonItem.key") === item.key;
  }
  function needsTranslation(item) {
    if (isAddonStorage(item)) return false;
    const fields = parseTitles(String(item.getField("extra") || ""));
    return !fields.value || fields.repair;
  }
  async function saveTranslation(item, value) {
    const before = String(item.getField("extra") || "");
    const eol = before.includes("\r\n") ? "\r\n" : "\n";
    const lines = before ? before.split(/\r?\n/) : [];
    const { dirty } = parseTitles(before);
    const line = "titleTranslation: " + value;
    if (dirty < 0) lines.push(line);
    else {
      let end = dirty + 1;
      while (end < lines.length && lines[end].trim() && !/^\s*[\w .-]+\s*[:：]/.test(lines[end]) && (reasoning.test(lines[end]) || echoedPrompt.test(lines[end])))
        end++;
      lines.splice(dirty, end - dirty, line);
    }
    const after = lines.join(eol);
    item.setField("extra", after);
    try {
      if (await item.saveTx() === false) throw Error("Save rejected");
    } catch (e) {
      if (item.getField("extra") === after) item.setField("extra", before);
      throw e;
    }
  }

  // src/modules/provider.ts
  var jobs = /* @__PURE__ */ new Map();
  var tail = Promise.resolve();
  var nextStart = 0;
  var unavailable = false;
  var closed = false;
  var interrupt;
  var consecutiveFailures = 0;
  var recoverySequence = /* @__PURE__ */ new WeakMap();
  function recoveryCount(item) {
    return recoverySequence.get(item) ?? 0;
  }
  var timedOut = false;
  var generation = 0;
  function selectedService() {
    try {
      const value = Zotero.Prefs.get("ZoteroPDFTranslate.translateSource");
      return typeof value === "string" ? value.trim() : "";
    } catch {
      return "";
    }
  }
  function providerChanged() {
    generation++;
    consecutiveFailures = 0;
    nextStart = Math.min(nextStart, Date.now() + 350);
    if (!unavailable) interrupt?.();
  }
  function providerStalled() {
    return timedOut && unavailable;
  }
  function shutdownTranslations() {
    closed = true;
    jobs.clear();
    interrupt?.();
  }
  function waitOrTimeout(ms, request) {
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer3);
        interrupt = void 0;
      };
      const cancel = () => {
        done();
        resolve(null);
      };
      const timer3 = setTimeout(cancel, ms);
      interrupt = cancel;
      request?.then(
        (value) => {
          if (interrupt === cancel) {
            done();
            resolve(value);
          }
        },
        (error) => {
          if (interrupt === cancel) {
            done();
            reject(error);
          }
        }
      );
    });
  }
  function backoff() {
    const delay = Math.min(3e4, 1e3 * 2 ** Math.min(consecutiveFailures++, 5));
    nextStart = Math.max(nextStart, Date.now() + delay);
  }
  function transient(message) {
    return /\b(?:408|429|50[0234])\b|rate.?limit|too many requests|timed? ?out|network error|请求过于频繁|请求超时/i.test(
      message
    );
  }
  async function execute(item, title, listeners) {
    const wanted = () => !closed && [...listeners].some((check) => {
      try {
        return check();
      } catch {
        return false;
      }
    });
    const timeout = (message) => {
      if (!/\b408\b|timed?[\s_-]?out|超时/i.test(message)) return false;
      recoverySequence.set(item, recoveryCount(item) + 1);
      backoff();
      return true;
    };
    let raw = title;
    let switches = 0;
    for (let attempt = 0; attempt < 2 && wanted(); attempt++) {
      if (unavailable) return null;
      const delay = nextStart - Date.now();
      const lastGeneration = generation;
      if (delay > 0) await waitOrTimeout(delay);
      if (generation !== lastGeneration) {
        if (++switches > 3) return null;
        raw = title;
        attempt = -1;
        continue;
      }
      if (!wanted()) return null;
      const api = Zotero.PDFTranslate?.api;
      if (!api?.translate) return null;
      nextStart = Date.now() + 350;
      const version = generation;
      const service = selectedService();
      const current = () => !closed && version === generation && service === selectedService();
      let task;
      let failure;
      try {
        timedOut = false;
        unavailable = true;
        const request = Promise.resolve().then(
          () => current() && wanted() ? api.translate(raw, {
            pluginID: "dualtitle@dual-title.zotero",
            itemID: item.id,
            ...service ? { service } : {}
          }) : null
        ).finally(() => {
          nextStart = Math.max(nextStart, Date.now() + 350);
          unavailable = false;
        });
        task = await waitOrTimeout(6e4, request);
      } catch (error) {
        failure = error;
      }
      if (!current()) {
        if (unavailable) timedOut = true;
        if (closed || unavailable || ++switches > 3) return null;
        raw = title;
        attempt = -1;
        continue;
      }
      if (failure) {
        if (timeout(String(failure)) || !transient(String(failure))) return null;
        backoff();
        continue;
      }
      if (!task) {
        timedOut = unavailable;
        if (timedOut) timeout("timeout");
        return null;
      }
      if (service && task.service && service !== task.service) return null;
      if (closed || !listeners.size) return null;
      const value = typeof task.result === "string" ? task.result.trim() : "";
      if (task.status !== "success") {
        if (timeout(value || String(task.error ?? ""))) return null;
        if (value && !transient(value)) return null;
        backoff();
        continue;
      }
      if (typeof task.raw === "string" && task.raw.trim() !== raw.trim())
        return null;
      const flat = value.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
      if (!badOutput(value) && !badOutput(flat) && flat !== title && !(/^zh\b/i.test(task.langto || "") && /[a-z]{3}/i.test(title) && !/[\u3400-\u9fff]/.test(flat))) {
        consecutiveFailures = 0;
        return { text: flat, current };
      }
      if (transient(value)) backoff();
      if (/^(chatgpt|customgpt\d+|azuregpt)$/i.test(task.service || "")) {
        const sequence = recoveryCount(item);
        if (attempt === 0) recoverySequence.set(item, sequence + 1);
        raw = "Source title follows on the next line. Translate only that line. Return only the translated title." + "\n".repeat(1 + sequence % 3) + title;
      } else if (!value || transient(value)) {
        raw = title;
      } else return null;
    }
    return null;
  }
  async function requestTranslation(item, title, check, stop) {
    if (closed) return null;
    const key = JSON.stringify([item.libraryID, item.id, title]);
    let job = jobs.get(key);
    if (!job) {
      const listeners = /* @__PURE__ */ new Set();
      const result = tail.then(() => execute(item, title, listeners)).finally(() => {
        jobs.delete(key);
      });
      tail = result.catch(() => null);
      job = { listeners, result };
      jobs.set(key, job);
    }
    job.listeners.add(check);
    try {
      return await (stop ? Promise.race([job.result, stop]) : job.result);
    } finally {
      job.listeners.delete(check);
    }
  }

  // src/modules/translate.ts
  function isChineseLanguage(item) {
    try {
      const code = String(item.getField("language") || "").trim();
      return /^(?:zh|zho|chi)(?:[-_][a-z0-9]+)*$/i.test(code);
    } catch {
      return false;
    }
  }
  function detectSource() {
    if (hasPDFTranslate()) return "pdf-translate";
    return "none";
  }
  function hasPDFTranslate() {
    return typeof Zotero.PDFTranslate?.api?.translate === "function";
  }
  async function translateTitle(item, canSave, stop) {
    if (!item.isRegularItem() || item.deleted || item.isEditable?.() === false || isAddonStorage(item))
      return null;
    const source = item.getField("title");
    const title = String(source || "").replace(/[\u200b\ufeff]|🔤/g, "").trim();
    if (!title || !title.replace(/<[^>]+>|🔤|\s/g, "")) return null;
    const fields = () => parseTitles(String(item.getField("extra") || ""));
    const initial = fields();
    if (initial.value && !initial.repair) return initial.value;
    const current = () => !item.deleted && !isAddonStorage(item) && item.isEditable?.() !== false && item.getField("title") === source && fields().signature === initial.signature && (!canSave || canSave());
    let result = initial.value;
    if (!result) {
      if (detectSource() === "none") return null;
      try {
        const reply = await requestTranslation(item, title, current, stop);
        if (!reply?.current()) return null;
        result = reply.text;
      } catch {
        Zotero.debug("[DualTitle] Provider request failed");
        return null;
      }
    }
    if (!result || !current()) return null;
    await saveTranslation(item, result);
    return result;
  }
  var selecting = false;
  async function translateBatch(items) {
    if (selecting) return;
    selecting = true;
    try {
      for (const item of items) {
        if (!addon.data.alive || detectSource() === "none") break;
        try {
          if (needsTranslation(item))
            await translateTitle(item, () => addon.data.alive);
        } catch {
          Zotero.debug("[DualTitle] Selected title could not be saved");
        }
      }
    } finally {
      selecting = false;
    }
  }
  function isChinese(text) {
    const cjkChars = text.match(/[\u4e00-\u9FFF\u3400-\u4DBF]/g);
    if (!cjkChars) return false;
    return cjkChars.length / text.length > 0.3;
  }

  // src/modules/batch.ts
  function createBatch(scope) {
    const feeds = scope === "feeds";
    const prefix = feeds ? "dualtitle-feed-batch-" : "dualtitle-batch-";
    let panel;
    let running = false;
    let cancelled = false;
    let stopRequest;
    let total = 0, done = 0, saved = 0, failed = 0, skipped = 0;
    let message = "";
    let name = "";
    let chinese = true;
    const tr = (cn, en) => chinese ? cn : en;
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    function draw() {
      if (!panel) return;
      try {
        const button = panel.getElementById(
          prefix + "start"
        );
        const feedback = panel.getElementById(
          prefix + "feedback"
        );
        const bar = panel.getElementById(
          prefix + "progress"
        );
        const status = panel.getElementById(prefix + "status");
        if (!button || !feedback || !bar || !status) return;
        const label = running ? "dualtitle-pref-batch-stop" : feeds ? "dualtitle-pref-feed-batch-start" : "dualtitle-pref-batch-start";
        if (button.getAttribute("data-l10n-id") !== label) {
          button.setAttribute("data-l10n-id", label);
        }
        button.disabled = running && cancelled;
        feedback.hidden = !message;
        bar.hidden = !running || cancelled;
        bar.max = total || 1;
        if (running && !total) bar.removeAttribute("value");
        else bar.value = done;
        const counts = tr(
          "\u6210\u529F " + saved + " \xB7 \u5931\u8D25 " + failed + " \xB7 \u8DF3\u8FC7 " + skipped,
          "Saved " + saved + " \xB7 Failed " + failed + " \xB7 Skipped " + skipped
        );
        const progress = total ? " " + done + "/" + total : "";
        const percent = total ? " (" + Math.floor(100 * done / total) + "%)" : "";
        const summary = message + (running && !cancelled ? progress : "");
        if (status.textContent !== summary) status.textContent = summary;
        const detail = total ? done + "/" + total + percent : message;
        feedback.title = [name, detail, name ? counts : ""].filter(Boolean).join("  \xB7  ");
        feedback.setAttribute("tooltiptext", feedback.title);
      } catch {
        panel = void 0;
      }
    }
    function finishMessage() {
      const result = tr("\u5DF2\u8865\u8BD1 " + saved + " \u6761", "Translated " + saved);
      const errors = failed ? tr(" \xB7 \u5931\u8D25 " + failed + " \u6761", " \xB7 Failed " + failed) : "";
      if (cancelled)
        return tr("\u5DF2\u505C\u6B62", "Stopped") + (done ? " \xB7 " + result + errors : "");
      if (!total) return tr("\u65E0\u9700\u8865\u8BD1", "No titles to translate");
      return result + errors;
    }
    function stopBatch() {
      if (!running || cancelled) return;
      cancelled = true;
      stopRequest?.();
      message = tr("\u6B63\u5728\u505C\u6B62\u2026", "Stopping\u2026");
      draw();
    }
    function eligible2(item, id) {
      if (!item || item.libraryID !== id || !!item.isFeedItem !== feeds || item.deleted || !item.isRegularItem() || isChineseLanguage(item) || item.isEditable?.() === false)
        return false;
      const title = String(item.getField("title") || "").trim();
      return !!title && !isChinese(title) && needsTranslation(item);
    }
    async function startBatch() {
      if (running) return;
      running = true;
      chinese = String(Zotero.locale || "zh").startsWith("zh");
      cancelled = false;
      total = done = saved = failed = skipped = 0;
      name = "";
      try {
        const personal = Zotero.Libraries.userLibraryID;
        const libraries = feeds ? Zotero.Feeds.getAll().map((f) => f.libraryID) : [personal];
        const userLibrary = !feeds && Zotero.Libraries.get(personal);
        if (!feeds && (!userLibrary || !userLibrary.editable)) {
          message = tr("\u65E0\u6CD5\u7F16\u8F91\u6211\u7684\u6587\u5E93", "My Library is read-only");
          return;
        }
        if (detectSource() === "none") {
          message = tr(
            "\u8BF7\u5148\u5B89\u88C5\u5E76\u542F\u7528 PDF Translate\u3002",
            "Install and enable PDF Translate first."
          );
          return;
        }
        name = feeds ? tr("\u8BA2\u9605", "Feeds") : tr("\u6211\u7684\u6587\u5E93", "My Library");
        message = tr("\u6B63\u5728\u7B5B\u9009\u2026", "Scanning\u2026");
        draw();
        const queue = /* @__PURE__ */ new Map();
        let scanned = 0;
        for (const id of libraries) {
          if (cancelled) break;
          if (feeds) await Zotero.Libraries.get?.(id)?.waitForDataLoad?.("item");
          const ids = await Zotero.Items.getAll(id, true, false, true);
          for (let i = 0; i < ids.length && !cancelled; i += 100) {
            const group = await Zotero.Items.getAsync(ids.slice(i, i + 100));
            for (const item of Array.isArray(group) ? group : [group]) {
              if (eligible2(item, id)) queue.set(item.id, id);
              else skipped++;
              scanned++;
            }
            if (!cancelled) {
              message = tr("\u6B63\u5728\u7B5B\u9009 ", "Scanning ") + scanned;
              draw();
              await pause(0);
            }
          }
        }
        total = queue.size;
        if (!cancelled) message = tr("\u8865\u8BD1\u4E2D", "Translating");
        draw();
        const retry = /* @__PURE__ */ new Map();
        const originals = /* @__PURE__ */ new Map();
        for (const pass of [queue, retry]) {
          for (const [key, id] of pass) {
            if (cancelled) break;
            for (let wait = 0; !cancelled && providerStalled() && wait < 20; wait++) await pause(500);
            if (cancelled) break;
            if (providerStalled()) {
              message = tr(
                "\u7FFB\u8BD1\u670D\u52A1\u8D85\u65F6\uFF0C\u7B49\u5F85\u670D\u52A1\u6062\u590D\u540E\u8BF7\u91CD\u65B0\u5F00\u59CB\u3002",
                "Provider timed out. Restart the batch after recovery."
              );
              return;
            }
            try {
              const item = Zotero.Items.get(key);
              if (!eligible2(item, id) || pass === retry && item.getField("title") !== originals.get(key))
                skipped++;
              else {
                const stop = new Promise((resolve) => {
                  stopRequest = () => resolve(null);
                });
                const sequence = recoveryCount(item);
                const title = item.getField("title");
                const result = await translateTitle(
                  item,
                  () => !cancelled && eligible2(item, id),
                  stop
                );
                stopRequest = void 0;
                if (result) saved++;
                else if (cancelled) break;
                else if (!eligible2(item, id)) skipped++;
                else if (pass === queue && recoveryCount(item) !== sequence && item.getField("title") === title) {
                  retry.set(key, id);
                  originals.set(key, title);
                  continue;
                } else failed++;
              }
            } catch {
              failed++;
            }
            done++;
            draw();
            if (done < total && !cancelled) await pause(300);
          }
        }
        message = finishMessage();
      } catch (e) {
        message = tr(
          "\u6279\u91CF\u7FFB\u8BD1\u4E2D\u65AD\uFF0C\u8BF7\u68C0\u67E5\u6587\u5E93\u548C\u7FFB\u8BD1\u670D\u52A1\u3002",
          "Interrupted. Check the library and translation service."
        );
        Zotero.debug("[DualTitle] batch: " + e);
      } finally {
        stopRequest = void 0;
        running = false;
        draw();
      }
    }
    function bind(doc) {
      const start = doc.getElementById(prefix + "start");
      if (!start) return;
      panel = doc;
      chinese = String(Zotero.locale || "zh").startsWith("zh");
      if (!start.hasAttribute("data-bound")) {
        start.setAttribute("data-bound", "true");
        start.addEventListener("command", () => {
          if (running) stopBatch();
          else void startBatch();
        });
        doc.defaultView?.addEventListener(
          "unload",
          () => {
            if (panel === doc) panel = void 0;
          },
          { once: true }
        );
      }
      draw();
    }
    function shutdown() {
      cancelled = true;
      stopRequest?.();
      panel = void 0;
    }
    return { bind, shutdown, run: startBatch };
  }
  var batches = {
    library: createBatch("library"),
    feeds: createBatch("feeds")
  };
  function bindBatch(doc) {
    for (const batch of Object.values(batches)) batch.bind(doc);
  }
  function shutdownBatch() {
    for (const batch of Object.values(batches)) batch.shutdown();
  }

  // src/modules/feedRefresh.ts
  var revisions = /* @__PURE__ */ new WeakMap();
  function takeUpdatedTitles(ids) {
    const changed = [];
    for (const id of ids) {
      try {
        const item = Zotero.Items.get(Number(id));
        if (item && revisions.has(item)) {
          const title = revisions.get(item);
          revisions.delete(item);
          if (title === item.getField("title")) changed.push(item.id);
        }
      } catch {
      }
    }
    return changed;
  }
  var restore;
  function mergeExtra(before, after, sameTitle) {
    const lines = before.split(/\r?\n/);
    if (!lines.some(
      (line) => isTitleField(line) || /^\s*remark\s*[:：]/i.test(line)
    ))
      return after;
    const key = (line) => isTitleField(line) ? "titletranslation" : line.match(/^\s*([^:：]+?)\s*[:：]/)?.[1].toLowerCase();
    const incoming = after ? after.split(/\r?\n/) : [];
    const keys = new Set(incoming.map(key).filter(Boolean));
    const extra = lines.filter((line) => {
      if (!sameTitle && isTitleField(line)) return false;
      return !keys.has(key(line)) && !incoming.includes(line);
    });
    return [...incoming, ...extra].join(before.includes("\r\n") ? "\r\n" : "\n");
  }
  function protectFeedRefresh() {
    const proto = Zotero.FeedItem?.prototype;
    if (restore || typeof proto?.fromJSON !== "function") return;
    const original = proto.fromJSON;
    function importFeed(...args) {
      let before = "", title = "";
      try {
        if (restore && this.id && this.guid && !this.isTranslated && Zotero.Feeds.get(this.libraryID)?.updating) {
          title = this.getField("title");
          before = this.getField("extra") || "";
        }
      } catch {
      }
      const result = original.apply(this, args);
      if (before || title) {
        try {
          const updated = this.getField("title");
          if (title && updated && title !== updated) revisions.set(this, updated);
          const current = this.getField("extra") || "";
          const merged = mergeExtra(
            before,
            current,
            !!title && this.getField("title") === title
          );
          if (merged !== current) this.setField("extra", merged);
        } catch {
          Zotero.debug(
            "[DualTitle] Could not preserve feed Extra during refresh"
          );
        }
      }
      return result;
    }
    proto.fromJSON = importFeed;
    restore = () => {
      if (proto.fromJSON === importFeed) proto.fromJSON = original;
    };
  }
  function unprotectFeedRefresh() {
    restore?.();
    restore = void 0;
  }

  // src/utils/locale.ts
  var _l10n = null;
  function initLocale() {
    try {
      _l10n = new Localization([`${config.addonRef}-addon.ftl`], true);
      addon.data.locale = { current: _l10n };
    } catch {
      try {
        const L10n = Zotero[Symbol.for("Localization")] || Localization;
        _l10n = new L10n([`${config.addonRef}-addon.ftl`], true);
        addon.data.locale = { current: _l10n };
      } catch {
      }
    }
  }

  // src/utils/prefs.ts
  var PREFS_PREFIX = config.prefsPrefix;
  var DEFAULT_VALUES = {
    enableDualTitle: true,
    displayMode: "original-translated",
    titleOrder: "original-first",
    subtitleFontWeight: "normal",
    translationFontSize: 12,
    translationColor: "#6b6b6b",
    translationColorDark: "#b9b9b9",
    translationGap: 2,
    rowHeightMultiplier: "2",
    childRowHeightMode: "keep",
    chineseRowHeightMode: "follow",
    autoTranslate: true,
    feedTranslate: false
  };
  function getPref(key) {
    const fullKey = `${PREFS_PREFIX}.${key}`;
    if (key === "rowHeightMultiplier") {
      try {
        const prefType = Services.prefs.getPrefType(fullKey);
        if (prefType === Services.prefs.PREF_STRING) {
          return Services.prefs.getStringPref(fullKey);
        } else if (prefType === Services.prefs.PREF_INT) {
          const intVal = Services.prefs.getIntPref(fullKey);
          Services.prefs.clearUserPref(fullKey);
          Services.prefs.setStringPref(fullKey, String(intVal));
          return String(intVal);
        }
        return DEFAULT_VALUES[key];
      } catch (e) {
        return DEFAULT_VALUES[key];
      }
    }
    const val = Zotero.Prefs.get(fullKey, true);
    if (val === void 0 || val === null) {
      return DEFAULT_VALUES[key];
    }
    return val;
  }

  // src/modules/itemTreePatch.ts
  var windows = /* @__PURE__ */ new Set();
  var tables = /* @__PURE__ */ new Map();
  var timer;
  var refreshTimer;
  var layoutTimer;
  var idleDelay = 500;
  function requestLayout() {
    if (layoutTimer != null || refreshTimer != null) return;
    layoutTimer = setTimeout(() => {
      layoutTimer = void 0;
      scan();
    }, 16);
  }
  var preferences = /* @__PURE__ */ new Map();
  function getPref2(key) {
    if (!preferences.has(key)) preferences.set(key, getPref(key));
    return preferences.get(key);
  }
  function setDocument(doc) {
    if (doc.defaultView) windows.add(doc.defaultView);
  }
  function uiScale() {
    const scale = Number(Zotero.Prefs.get("fontSize"));
    return scale >= 0.5 && scale <= 4 ? scale : 1;
  }
  function numericPref(key, min, max, fallback) {
    const value = Number(getPref2(key));
    return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
  }
  function metrics(tree, base, dual, enabled = false) {
    const scale = uiScale();
    const font = Math.round(numericPref("translationFontSize", 6, 32, 12) * scale * 10) / 10;
    const gap = Math.round(numericPref("translationGap", 0, 40, 2) * scale);
    const originalLine = Math.ceil(
      (Number(tree._renderedTextHeight) || 17) * scale
    );
    const minimum = dual ? originalLine + Math.ceil(font * 1.3) + gap + 4 : base;
    const scaled = Math.round(base * numericPref("rowHeightMultiplier", 1, 5, 2));
    return {
      font,
      gap,
      minimum,
      height: enabled ? Math.max(scaled, minimum) : base
    };
  }
  function attach(view, tree, library) {
    const original = tree._renderItem;
    const hadOwn = Object.prototype.hasOwnProperty.call(tree, "_renderItem");
    let base = tree._rowHeight;
    let applied = base;
    let layout = metrics(tree, base, false);
    let list;
    let active = true;
    let count = -1;
    let custom = [];
    let dirty = true;
    let pending;
    let generation2 = 0;
    let enabledForView = false;
    let keepChildHeight = false;
    let keepChinese = false;
    function overrideHeight(item) {
      if (!item) return 0;
      if (!item.isRegularItem?.()) return keepChildHeight ? base : 0;
      if (!keepChinese) return 0;
      const title = String(item.getField("title") || "").replace(/<[^>]+>/g, "").trim();
      if (!isChinese(title)) return 0;
      const mode = getPref2("displayMode");
      const second = mode === "original-remark" ? getRemark(item) : mode === "original-translated" && getTranslation(item);
      return second ? Math.max(base, layout.minimum) : base;
    }
    let lastBase = base;
    let rows;
    let cursor = 0;
    let result = [];
    const provider = view.rowProvider;
    const toggle = provider?.toggleOpenState;
    const mutate = provider?._toggleOpenState;
    const ownsToggle = provider && Object.prototype.hasOwnProperty.call(provider, "toggleOpenState");
    const ownsMutate = provider && Object.prototype.hasOwnProperty.call(provider, "_toggleOpenState");
    let interactive = false;
    function publicToggle(...args) {
      if (active && !interactive && (keepChildHeight || keepChinese)) {
        try {
          sync();
        } catch {
          dirty = true;
        }
      }
      const previous = interactive;
      interactive = true;
      try {
        return toggle.apply(this, args);
      } finally {
        interactive = previous;
      }
    }
    function changeRows(index, ...args) {
      const track = active && interactive && (keepChildHeight || keepChinese) && !dirty && rows === provider._rows && count === view.rowCount && list === tree._jsWindow;
      const value = mutate.call(this, index, ...args);
      if (!track || count === view.rowCount) return value;
      try {
        const start = index + 1;
        const delta = view.rowCount - count;
        const removedEnd = start + Math.max(0, -delta);
        const inserted = [];
        for (let i = start; i < start + delta; i++) {
          const item = view.getRow(i)?.ref;
          const height = overrideHeight(item);
          if (height) inserted.push([i, height]);
        }
        const adjust = (heights) => [
          ...heights.filter(([i]) => i < start),
          ...inserted,
          ...heights.filter(([i]) => i >= removedEnd).map(([i, h]) => [i + delta, h])
        ];
        custom = adjust(custom);
        if (pending != null && start <= cursor) {
          result = adjust(result);
          cursor = Math.max(start, cursor + delta);
        }
        count = view.rowCount;
        tree.updateCustomRowHeights(custom);
      } catch (e) {
        dirty = true;
        Zotero.debug("[DualTitle] toggle: " + e);
      }
      return value;
    }
    if (typeof toggle === "function" && typeof mutate === "function" && typeof tree.updateCustomRowHeights === "function") {
      provider.toggleOpenState = publicToggle;
      provider._toggleOpenState = changeRows;
    }
    function cancelWork() {
      generation2++;
      if (pending != null) clearTimeout(pending);
      pending = void 0;
    }
    function render(index, old) {
      const node = original.call(tree, index, old);
      if (!active || !node) return node;
      try {
        node.classList.remove("dual-row-item");
        if (!enabledForView) return node;
        const item = view.getRow(index)?.ref;
        const compact = overrideHeight(item);
        if (item?.isRegularItem?.()) {
          injectTranslation(node, item, layout);
        }
        if (Number(tree._customRowHeightMap?.[index] || 0) !== compact) {
          node.style.height = (compact || applied) + "px";
          if (pending == null) dirty = true;
        }
        if (dirty || tree._rowHeight !== applied || tree._jsWindow !== list || count !== view.rowCount || rows !== view.rowProvider?._rows)
          requestLayout();
      } catch (e) {
        Zotero.debug("[DualTitle] row: " + e);
      }
      return node;
    }
    const bound = render.bind(tree);
    tree._renderItem = render;
    function sync(force = false) {
      const next = tree._jsWindow;
      if (!next || !active) return;
      const enabled = getPref2("enableDualTitle") !== false;
      const dual = enabled && getPref2("displayMode") !== "original" && getPref2("displayMode") !== "translated";
      const compactChinese = enabled && getPref2("chineseRowHeightMode") === "keep";
      const keepChildren = enabled && getPref2("childRowHeightMode") === "keep";
      const currentRows = view.rowProvider?._rows;
      const changed = next !== list || tree._rowHeight !== applied || next.itemHeight !== applied;
      const rebuild = enabled !== enabledForView || keepChildren !== keepChildHeight || keepChinese !== compactChinese || compactChinese && (force || changed) || enabled && (dirty || count !== view.rowCount || rows !== currentRows || next !== list);
      if (!force && !changed && !rebuild && (!enabled || next.customRowHeights === custom))
        return;
      const native = tree._getRowHeight?.();
      if (Number.isFinite(native) && native > 0) base = native;
      else if (tree._rowHeight !== applied && tree._rowHeight > 10)
        base = tree._rowHeight;
      layout = metrics(tree, base, dual, enabled);
      applied = layout.height;
      tree._rowHeight = applied;
      count = view.rowCount;
      rows = currentRows;
      enabledForView = enabled;
      keepChildHeight = keepChildren;
      keepChinese = compactChinese;
      list = next;
      dirty = false;
      if (rebuild || base !== lastBase) {
        cancelWork();
        lastBase = base;
        const token = generation2;
        result = [];
        cursor = 0;
        const collect = (end) => {
          for (; cursor < end; cursor++) {
            const item = view.getRow(cursor)?.ref;
            const height = overrideHeight(item);
            if (height) result.push([cursor, height]);
          }
        };
        if (keepChildren || compactChinese) collect(Math.min(count, 64));
        custom = result.slice();
        if ((keepChildren || compactChinese) && cursor < count) {
          const step = () => {
            if (!active || token !== generation2) return;
            pending = void 0;
            if (tree._jsWindow !== next || view.rowCount !== count || view.rowProvider?._rows !== rows) {
              dirty = true;
              return;
            }
            try {
              const start = Date.now();
              const limit = Math.min(count, cursor + 2048);
              do {
                collect(Math.min(limit, cursor + 128));
              } while (cursor < limit && Date.now() - start < 4);
              if (cursor < count) {
                pending = setTimeout(step, 8);
                return;
              }
              if (result.length === custom.length && result.every(
                ([i, h], k) => i === custom[k][0] && h === custom[k][1]
              ))
                return;
              let firstChange = 0;
              while (firstChange < custom.length && firstChange < result.length && custom[firstChange][0] === result[firstChange][0] && custom[firstChange][1] === result[firstChange][1])
                firstChange++;
              const affected = Math.min(
                custom[firstChange]?.[0] ?? Infinity,
                result[firstChange]?.[0] ?? Infinity
              );
              custom = result;
              tree.updateCustomRowHeights?.(custom);
              next.update();
              const mounted = next._renderedRows;
              if (!mounted?.size || typeof mounted.keys !== "function" || Array.from(mounted.keys()).some(
                (i) => i >= affected
              )) {
                next.invalidate();
              }
            } catch (e) {
              Zotero.debug("[DualTitle] heights: " + e);
            }
          };
          pending = setTimeout(step, 24);
        }
      }
      const heightChanged = next.itemHeight !== applied;
      const customChanged = next.customRowHeights !== custom;
      if (customChanged && (enabled || next.customRowHeights?.length)) {
        tree.updateCustomRowHeights?.(custom);
      }
      next.update({
        itemHeight: applied,
        renderItem: tree._renderItem === render ? bound : tree._renderItem.bind(tree)
      });
      if (heightChanged && custom.length) next.update();
      next.invalidate();
      idleDelay = 500;
    }
    const updateFontSize = tree.updateFontSize;
    const ownFontUpdate = Object.prototype.hasOwnProperty.call(
      tree,
      "updateFontSize"
    );
    function fontChanged(...args) {
      const before = tree._jsWindow;
      const anchor = before?.getFirstVisibleRow?.();
      const result2 = updateFontSize.apply(this, args);
      if (active && getPref2("enableDualTitle") !== false) {
        try {
          sync(true);
          if (before && before === tree._jsWindow && anchor > 0 && anchor < view.rowCount) {
            before.scrollToRow?.(anchor, true);
          }
        } catch (e) {
          requestLayout();
          Zotero.debug("[DualTitle] font: " + e);
        }
      }
      return result2;
    }
    if (typeof updateFontSize === "function") tree.updateFontSize = fontChanged;
    const bindings = [view.onRefresh, view.onRowCountChange].filter(
      (event) => typeof event?.addListener === "function" && typeof event.removeListener === "function"
    );
    const onViewChange = () => {
      if (keepChinese) dirty = true;
      if (active) requestLayout();
    };
    for (const event of bindings) {
      try {
        event.addListener(onViewChange);
      } catch (e) {
        Zotero.debug("[DualTitle] listener: " + e);
      }
    }
    function detach() {
      for (const event of bindings) {
        try {
          event.removeListener(onViewChange);
        } catch {
        }
      }
      cancelWork();
      active = false;
      if (tree.updateFontSize === fontChanged) {
        if (ownFontUpdate) tree.updateFontSize = updateFontSize;
        else delete tree.updateFontSize;
      }
      if (provider?.toggleOpenState === publicToggle) {
        if (ownsToggle) provider.toggleOpenState = toggle;
        else delete provider.toggleOpenState;
      }
      if (provider?._toggleOpenState === changeRows) {
        if (ownsMutate) provider._toggleOpenState = mutate;
        else delete provider._toggleOpenState;
      }
      if (tree._renderItem === render) {
        if (hadOwn) tree._renderItem = original;
        else delete tree._renderItem;
      }
      if (!tree._jsWindow) return;
      if (tree._rowHeight === applied) tree._rowHeight = base;
      tree.updateCustomRowHeights?.(tree.props?.customRowHeights ?? []);
      tree._jsWindow.update({
        itemHeight: tree._rowHeight,
        renderItem: tree._renderItem.bind(tree)
      });
      for (const row of tree._jsWindow._renderedRows?.values?.() ?? []) {
        row.classList?.remove("dual-row-item");
      }
      tree._jsWindow.invalidate();
    }
    return { sync, detach };
  }
  var unloaded = /* @__PURE__ */ new WeakSet();
  var libraryTrees = /* @__PURE__ */ new WeakMap();
  function release(tree) {
    const state = tables.get(tree);
    tables.delete(tree);
    try {
      state?.detach();
    } catch (e) {
      Zotero.debug("[DualTitle] detach: " + e);
    }
  }
  function removeWindow(win) {
    windows.delete(win);
    win.document.getElementById("dualtitle-styles")?.remove();
    const pane = win.ZoteroPane;
    for (const library of pane?.libraryViews ?? (pane ? [pane] : [])) {
      const tree = libraryTrees.get(library);
      if (tree) release(tree);
      libraryTrees.delete(library);
    }
  }
  function removeLibrary(library) {
    unloaded.add(library);
    release(libraryTrees.get(library));
    libraryTrees.delete(library);
  }
  function connect(library, force) {
    if (!library || unloaded.has(library)) return;
    const view = library.itemsView;
    const tree = view?.tree;
    if (!tree?._jsWindow || !tree._renderItem || !tree._rowHeight) return;
    const previous = libraryTrees.get(library);
    if (previous && previous !== tree) release(previous);
    libraryTrees.set(library, tree);
    try {
      if (!tables.has(tree)) tables.set(tree, attach(view, tree, library));
      tables.get(tree).sync(force);
    } catch (e) {
      Zotero.debug("[DualTitle] table: " + e);
    }
    return tree;
  }
  function attachLibrary(library) {
    unloaded.delete(library);
    if (!connect(library, false)) requestLayout();
  }
  function scan(force = false) {
    const seen = /* @__PURE__ */ new Set();
    let waiting = false;
    for (const win of windows) {
      if (win.closed) {
        windows.delete(win);
        continue;
      }
      const pane = win.ZoteroPane;
      for (const library of pane?.libraryViews ?? (pane ? [pane] : [])) {
        if (library?.loaded === false) continue;
        const tree = connect(library, force);
        if (tree) seen.add(tree);
        else if (library) waiting = true;
      }
    }
    for (const tree of tables.keys()) if (!seen.has(tree)) release(tree);
    if (waiting) idleDelay = 500;
  }
  function patch() {
    if (timer != null) return;
    function check() {
      try {
        scan();
      } finally {
        timer = setTimeout(check, idleDelay);
        idleDelay = Math.min(4e3, idleDelay * 2);
      }
    }
    check();
  }
  function unpatch() {
    if (timer != null) clearTimeout(timer);
    timer = void 0;
    idleDelay = 500;
    if (layoutTimer != null) clearTimeout(layoutTimer);
    layoutTimer = void 0;
    if (refreshTimer != null) clearTimeout(refreshTimer);
    refreshTimer = void 0;
    preferences.clear();
    for (const tree of Array.from(tables.keys())) release(tree);
    for (const win of windows)
      win.document?.getElementById("dualtitle-styles")?.remove();
    windows.clear();
  }
  function refresh() {
    preferences.clear();
    if (refreshTimer != null) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = void 0;
      scan(true);
    }, 16);
  }
  function restoreAfterWindowActivation() {
    if (getPref2("enableDualTitle") === false) return;
    scan(true);
  }
  function renderTitle(target, value) {
    const internal = Zotero.Utilities?.Internal;
    if (typeof internal?.renderItemTitle === "function") {
      internal.renderItemTitle(value, target);
    } else {
      target.textContent = value;
    }
  }
  function injectTranslation(div, item, layout) {
    const mode = getPref2("displayMode");
    if (mode === "original") return;
    const remark = mode === "original-remark";
    const subtitle = remark ? getRemark(item) : getTranslation(item);
    if (!subtitle) return;
    const cell = div.querySelector(".cell.primary");
    const title = cell?.querySelector(".cell-text");
    const doc = div.ownerDocument;
    if (!cell || !title || !doc || cell.querySelector(".dual-row-lines")) return;
    if (mode === "translated") {
      for (const node of Array.from(title.childNodes)) {
        if (node && (node.nodeType === 3 || /^(?:i|b|sub|sup|em|strong)$/i.test(node.nodeName)))
          title.removeChild(node);
      }
      const replacement = doc.createElement("span");
      renderTitle(replacement, subtitle);
      title.prepend(replacement);
      title.setAttribute("aria-label", replacement.textContent || subtitle);
      return;
    }
    if (!remark && !title.childElementCount && /^[\u3400-\u9fff]{3}/.test(subtitle)) {
      const text = title.textContent || "";
      const prefix = text.slice(0, -subtitle.length);
      if (text.endsWith(subtitle) && /[a-z0-9]$/i.test(prefix) && !/[\u3400-\u9fff]/.test(prefix)) {
        title.textContent = prefix;
      }
    }
    const lines = doc.createElement("span");
    lines.className = "dual-row-lines";
    lines.classList.toggle(
      "translation-first",
      getPref2("titleOrder") === "subtitle-first"
    );
    lines.style.gap = layout.gap + "px";
    const second = doc.createElement("span");
    second.className = "dual-row-translation";
    if (remark) second.textContent = subtitle;
    else renderTitle(second, subtitle);
    second.style.fontSize = layout.font + "px";
    second.style.fontWeight = String(getPref2("subtitleFontWeight") || "normal");
    second.style.setProperty(
      "--dual-title-color",
      String(getPref2("translationColor") || "#6b6b6b")
    );
    second.style.setProperty(
      "--dual-title-dark-color",
      String(getPref2("translationColorDark") || "#b9b9b9")
    );
    div.classList.add("dual-row-item");
    title.replaceWith(lines);
    lines.append(title, second);
  }
  var renderedTranslations = /* @__PURE__ */ new WeakMap();
  function getTranslation(item) {
    const extra = String(item.getField("extra") || "");
    if (!extra) return null;
    const cached = renderedTranslations.get(item);
    if (cached?.extra === extra) return cached.value;
    const value = getTranslationFromExtra(item, extra);
    if (extra.length <= 4096) renderedTranslations.set(item, { extra, value });
    else renderedTranslations.delete(item);
    return value;
  }
  function getRemark(item) {
    return getFieldFromExtra(item, ["remark"]);
  }
  function getFieldFromExtra(item, keys) {
    const extra = item.getField("extra");
    if (!extra) return null;
    const lines = extra.split("\n");
    for (const line of lines) {
      const match = line.trim().match(/^([a-zA-Z][a-zA-Z _-]+)\s*[:：]\s*(.+)$/);
      if (!match) continue;
      const key = match[1].trim().replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase().replace(/[\s_]+/g, "-");
      if (keys.includes(key)) {
        return match[2].trim();
      }
    }
    return null;
  }

  // src/modules/automatic.ts
  var added = /* @__PURE__ */ new Map();
  var timer2;
  var wakeAt = Infinity;
  var busy = false;
  var stopped = false;
  var cancelRequest;
  var activeFeed = false;
  var disk = typeof _globalThis !== "undefined" && _globalThis.dualQueue || void 0;
  var restoring;
  var finished = 0;
  async function checkpoint() {
    if (!disk || stopped) return;
    if (restoring) await restoring;
    if (stopped) return;
    finished = 0;
    const rows = [];
    for (const [id, e] of added) {
      if (e.key && e.libraryID)
        rows.push([
          id,
          e.libraryID,
          e.key,
          e.library,
          e.feeds,
          e.attempts,
          e.due
        ]);
    }
    try {
      await disk.write(rows);
    } catch {
      Zotero.debug("[DualTitle] Could not checkpoint automatic translations");
    }
  }
  function restoreAutomatic() {
    if (!disk) return;
    restoring = (async () => {
      try {
        const rows = await disk.read();
        if (stopped || !Array.isArray(rows)) return;
        for (const row of rows) {
          if (!Array.isArray(row)) continue;
          const [id, libraryID, key, personal, feed, attempts, due] = row;
          if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(libraryID) || typeof key !== "string" || !key || added.has(id) || !Number.isInteger(attempts) || attempts < 0 || attempts >= 3)
            continue;
          const library = personal === true && !!getPref("autoTranslate");
          const feeds = feed === true && !!getPref("feedTranslate");
          if (library || feeds)
            added.set(id, {
              key,
              libraryID,
              library,
              feeds,
              attempts,
              loads: 0,
              due: Number.isFinite(due) ? Math.min(due, Date.now() + 2e4) : 0
            });
        }
        if (rows.length && !added.size) await disk.write([]);
      } catch {
        Zotero.debug("[DualTitle] Could not restore automatic translations");
      } finally {
        restoring = void 0;
        schedule(1e3);
      }
    })();
  }
  function schedule(ms) {
    if (restoring || stopped || busy || !added.size || Date.now() + ms >= wakeAt)
      return;
    if (timer2 != null) clearTimeout(timer2);
    wakeAt = Date.now() + ms;
    timer2 = setTimeout(() => {
      timer2 = void 0;
      wakeAt = Infinity;
      void drain();
    }, ms);
  }
  function matches(item, entry) {
    return item.isFeedItem ? entry.feeds && getPref("feedTranslate") : entry.library && getPref("autoTranslate") && item.libraryID === Zotero.Libraries.userLibraryID;
  }
  function enqueueAdded(ids, revised = false) {
    if (stopped || !ids.length) return;
    const library = !!getPref("autoTranslate"), feeds = !!getPref("feedTranslate");
    if (!library && !feeds) return;
    let changed = false;
    for (const id of ids) {
      const key = Number(id);
      if (!Number.isSafeInteger(key) || key <= 0 || !revised && added.has(key))
        continue;
      const entry = { library, feeds, attempts: 0, loads: 0, due: 0 };
      try {
        const identity = Zotero.Items.getLibraryAndKeyFromID?.(key);
        const current = identity || Zotero.Items.get?.(key);
        if (current?.key) {
          entry.key = current.key;
          entry.libraryID = current.libraryID;
        }
        if (identity) {
          if (current.libraryID === Zotero.Libraries.userLibraryID)
            entry.feeds = false;
          else if (!Zotero.Feeds.get(current.libraryID)) continue;
          else entry.library = false;
          if (!entry.library && !entry.feeds) continue;
        } else if (current) {
          if (!matches(current, entry)) continue;
          if (current.isFeedItem) entry.library = false;
          else entry.feeds = false;
        }
      } catch {
      }
      changed = true;
      added.set(key, entry);
    }
    schedule(500);
    if (changed && disk) return checkpoint();
  }
  function eligible(item) {
    if (item.deleted || !item.isRegularItem() || item.isEditable?.() === false)
      return false;
    const title = String(item.getField("title") || "").trim();
    return !!title && !isChineseLanguage(item) && !isChinese(title) && needsTranslation(item);
  }
  async function drain() {
    if (busy || stopped) return;
    busy = true;
    let delay = 0;
    let processing;
    try {
      if (providerStalled() || typeof Services !== "undefined" && Services.io?.offline) {
        delay = 5e3;
        return;
      }
      if (detectSource() === "none") {
        delay = 5e3;
        return;
      }
      const now = Date.now();
      let next = Infinity;
      for (const [id, entry] of added) {
        if (entry.due > now) {
          next = Math.min(next, entry.due);
          continue;
        }
        const item = await (async () => {
          if (entry.libraryID) {
            await Zotero.Libraries.get?.(entry.libraryID)?.waitForDataLoad?.("item");
          }
          return Zotero.Items.getAsync(id);
        })().catch(() => null);
        if (stopped || added.get(id) !== entry) return;
        processing = [id, entry];
        if (!item) {
          if (++entry.loads < 3) {
            entry.due = Date.now() + 500;
            processing = void 0;
          }
          return;
        }
        if (entry.key && (item.key !== entry.key || item.libraryID !== entry.libraryID))
          return;
        const enabled = () => !stopped && added.get(id) === entry && matches(item, entry);
        if (!entry.key && item.key) {
          entry.key = item.key;
          entry.libraryID = item.libraryID;
          await checkpoint();
        }
        if (!enabled() || !eligible(item)) return;
        activeFeed = !!item.isFeedItem;
        const title = item.getField("title");
        const stop = new Promise((resolve) => {
          cancelRequest = () => {
            entry.feeds = entry.library = false;
            resolve(null);
          };
        });
        delay = 350;
        const result = await translateTitle(
          item,
          () => enabled() && eligible(item),
          stop
        );
        if (!result && enabled() && eligible(item) && item.getField("title") === title && ++entry.attempts < 3) {
          entry.due = Date.now() + (entry.attempts === 1 ? 4e3 : 2e4);
          added.delete(id);
          added.set(id, entry);
          processing = void 0;
          await checkpoint();
        }
        return;
      }
      delay = Math.max(0, next - Date.now());
    } catch {
      Zotero.debug("[DualTitle] Automatic translation failed");
    } finally {
      if (!stopped && processing && added.get(processing[0]) === processing[1]) {
        added.delete(processing[0]);
        if (!added.size || processing[1].attempts >= 3 || ++finished >= 32)
          await checkpoint();
      }
      cancelRequest = void 0;
      busy = false;
      schedule(delay);
    }
  }
  function automaticPrefsChanged() {
    const library = !!getPref("autoTranslate"), feeds = !!getPref("feedTranslate");
    if (activeFeed ? !feeds : !library) cancelRequest?.();
    for (const [id, entry] of added) {
      entry.library &&= library;
      entry.feeds &&= feeds;
      if (!entry.library && !entry.feeds) added.delete(id);
    }
    if (disk) void checkpoint();
    if (!added.size && timer2 != null) {
      clearTimeout(timer2);
      timer2 = void 0;
      wakeAt = Infinity;
    }
  }
  function shutdownAutomatic() {
    stopped = true;
    if (timer2 != null) clearTimeout(timer2);
    timer2 = void 0;
    added.clear();
    cancelRequest?.();
  }

  // src/hooks.ts
  var DEFAULT_PREFS = {
    enableDualTitle: true,
    displayMode: "original-translated",
    titleOrder: "original-first",
    subtitleFontWeight: "normal",
    translationFontSize: 12,
    translationGap: 2,
    rowHeightMultiplier: "2",
    autoTranslate: true,
    feedTranslate: false,
    childRowHeightMode: "keep",
    chineseRowHeightMode: "follow",
    translationColor: "#6b6b6b",
    translationColorDark: "#b9b9b9"
  };
  var _prefObserverRegistered = false;
  var _prefObserverRefs = [];
  var _resumeCleanups = /* @__PURE__ */ new Map();
  function registerWindowResumeHandlers(win) {
    if (_resumeCleanups.has(win)) return;
    let pending = null;
    let wasMinimized = false;
    const isMinimized = () => {
      const w = win;
      return typeof w.STATE_MINIMIZED === "number" && w.windowState === w.STATE_MINIMIZED;
    };
    const scheduleRepair = () => {
      if (isMinimized()) return;
      if (pending !== null) clearTimeout(pending);
      pending = setTimeout(() => {
        pending = null;
        if (win.closed || isMinimized()) return;
        try {
          restoreAfterWindowActivation();
        } catch (e) {
          Zotero.debug("[DualTitle] Window restore failed: " + e);
        }
      }, 200);
    };
    const onSizeModeChange = () => {
      if (isMinimized()) {
        wasMinimized = true;
        return;
      }
      if (wasMinimized) {
        wasMinimized = false;
        scheduleRepair();
      }
    };
    const onFocus = () => scheduleRepair();
    const onVisibilityChange = () => {
      if (!win.document.hidden) scheduleRepair();
    };
    win.addEventListener("sizemodechange", onSizeModeChange);
    win.addEventListener("focus", onFocus);
    win.document.addEventListener("visibilitychange", onVisibilityChange);
    _resumeCleanups.set(win, () => {
      if (pending !== null) clearTimeout(pending);
      win.removeEventListener("sizemodechange", onSizeModeChange);
      win.removeEventListener("focus", onFocus);
      win.document.removeEventListener("visibilitychange", onVisibilityChange);
    });
  }
  function unregisterWindowResumeHandlers(win) {
    _resumeCleanups.get(win)?.();
    _resumeCleanups.delete(win);
  }
  async function onStartup() {
    Zotero.debug("[DualTitle] onStartup: initializing...");
    try {
      initLocale();
    } catch (e) {
      Zotero.debug("[DualTitle] Locale init failed: " + e);
    }
    ensureDefaultPrefs();
    migrateLegacyDisplayMode();
    restoreAutomatic();
    registerNotifier();
    protectFeedRefresh();
    registerPrefObserver();
    try {
      await Promise.all([
        Zotero.initializationPromise,
        Zotero.unlockPromise,
        Zotero.uiReadyPromise
      ]);
    } catch (e) {
    }
    if (!addon.data.alive) return;
    protectFeedRefresh();
    for (const win of Zotero.getMainWindows()) {
      registerStyleSheet(win);
      setDocument(win.document);
      registerWindowResumeHandlers(win);
      for (const library of win.ZoteroPane?.libraryViews ?? []) {
        if (library.loaded) attachLibrary(library);
      }
    }
    try {
      Zotero.PreferencePanes.register({
        pluginID: addon.data.config.addonID,
        src: `chrome://${addon.data.config.addonRef}/content/preferences.xhtml`,
        label: "Dual Title",
        image: "chrome://dualtitle/content/icons/icon-auto.svg"
      });
      Zotero.debug("[DualTitle] Preferences registered");
    } catch (e) {
      Zotero.debug("[DualTitle] Prefs registration failed: " + e);
    }
    try {
      patch();
    } catch (e) {
      Zotero.debug("[DualTitle] Patch failed: " + e);
    }
    Zotero.debug("[DualTitle] Startup complete");
  }
  function ensureDefaultPrefs() {
    const prefix = addon.data.config.prefsPrefix;
    for (const [key, value] of Object.entries(DEFAULT_PREFS)) {
      const fullKey = `${prefix}.${key}`;
      try {
        const existing = Zotero.Prefs.get(fullKey, true);
        if (existing === void 0 || existing === null) {
          Zotero.Prefs.set(fullKey, value, true);
        }
      } catch (e) {
      }
    }
    const colorDefaults = [
      ["translationColor", "#6b6b6b"],
      ["translationColorDark", "#b9b9b9"]
    ];
    for (const [key, def] of colorDefaults) {
      try {
        const fullKey = `${prefix}.${key}`;
        if (Zotero.Prefs.get(fullKey, true) === "") {
          Zotero.Prefs.set(fullKey, def, true);
        }
      } catch (e) {
      }
    }
  }
  function migrateLegacyDisplayMode() {
    const prefix = addon.data.config.prefsPrefix;
    try {
      const dm = String(Zotero.Prefs.get(`${prefix}.displayMode`, true) ?? "");
      if (dm === "translated-original" || dm === "remark-original") {
        const newDm = dm === "translated-original" ? "original-translated" : "original-remark";
        Zotero.Prefs.set(`${prefix}.displayMode`, newDm, true);
        Zotero.Prefs.set(`${prefix}.titleOrder`, "subtitle-first", true);
        Zotero.debug(
          `[DualTitle] Migrated displayMode: ${dm} \u2192 ${newDm} + titleOrder=subtitle-first`
        );
      }
    } catch (e) {
      Zotero.debug("[DualTitle] migrateLegacyDisplayMode error: " + e);
    }
  }
  function registerPrefObserver() {
    if (_prefObserverRegistered) return;
    _prefObserverRegistered = true;
    const prefix = addon.data.config.prefsPrefix;
    const watchedKeys = [
      "enableDualTitle",
      "displayMode",
      "titleOrder",
      "subtitleFontWeight",
      "translationFontSize",
      "translationColor",
      "translationColorDark",
      "translationGap",
      "rowHeightMultiplier",
      "childRowHeightMode",
      "chineseRowHeightMode",
      "feedTranslate",
      "autoTranslate"
    ];
    for (const key of ["fontSize", "uiDensity"]) {
      try {
        _prefObserverRefs.push(Zotero.Prefs.registerObserver(key, refresh));
      } catch (e) {
        Zotero.debug("[DualTitle] UI prefs: " + e);
      }
    }
    for (const key of ["translateSource", "sourceLanguage", "targetLanguage"]) {
      try {
        _prefObserverRefs.push(Zotero.Prefs.registerObserver("ZoteroPDFTranslate." + key, providerChanged));
      } catch (e) {
        Zotero.debug("[DualTitle] Provider prefs: " + e);
      }
    }
    for (const key of watchedKeys) {
      try {
        const ref = Zotero.Prefs.registerObserver(
          `${prefix}.${key}`,
          () => {
            if (key === "autoTranslate" || key === "feedTranslate") automaticPrefsChanged();
            try {
              refresh();
            } catch (e) {
            }
          },
          true
        );
        if (ref) _prefObserverRefs.push(ref);
      } catch (e) {
        Zotero.debug("[DualTitle] Pref observer register failed for " + key + ": " + e);
      }
    }
  }
  function unregisterPrefObserver() {
    for (const ref of _prefObserverRefs) {
      try {
        Zotero.Prefs.unregisterObserver(ref);
      } catch (e) {
      }
    }
    _prefObserverRefs = [];
    _prefObserverRegistered = false;
  }
  function registerStyleSheet(win) {
    try {
      const doc = win.document;
      if (doc.getElementById("dualtitle-styles")) return;
      const link = doc.createElementNS("http://www.w3.org/1999/xhtml", "link");
      link.id = "dualtitle-styles";
      link.type = "text/css";
      link.rel = "stylesheet";
      link.href = `chrome://${addon.data.config.addonRef}/content/zoteroPane.css`;
      doc.documentElement?.appendChild(link);
    } catch (e) {
      Zotero.debug("[DualTitle] CSS injection failed: " + e);
    }
  }
  async function onMainWindowLoad(win) {
    setDocument(win.document);
    registerStyleSheet(win);
    registerWindowResumeHandlers(win);
    try {
      win.MozXULElement.insertFTLIfNeeded(
        `${addon.data.config.addonRef}-mainWindow.ftl`
      );
    } catch (e) {
      Zotero.debug("[DualTitle] FTL loading failed: " + e);
    }
    try {
      patch();
    } catch (e) {
    }
    Zotero.debug("[DualTitle] Main window loaded");
  }
  function onLibraryViewLoad(win, library) {
    registerStyleSheet(win);
    setDocument(win.document);
    attachLibrary(library);
  }
  function onLibraryViewUnload(win, library) {
    removeLibrary(library);
  }
  function onMainWindowUnload(win) {
    unregisterWindowResumeHandlers(win);
    removeWindow(win);
  }
  function onShutdown() {
    for (const cleanup of _resumeCleanups.values()) cleanup();
    _resumeCleanups.clear();
    shutdownAutomatic();
    shutdownBatch();
    shutdownTranslations();
    unprotectFeedRefresh();
    unregisterPrefObserver();
    unregisterNotifier();
    unpatch();
    addon.data.alive = false;
    delete Zotero[addon.data.config.addonInstance];
    Zotero.debug("[DualTitle] Shutdown complete");
  }
  async function onNotify(event, type, ids, _extraData) {
    if (event === "add" && type === "item") await enqueueAdded(ids);
    if (event === "modify" && type === "item") await enqueueAdded(takeUpdatedTitles(ids), true);
  }
  function onPrefsEvent(type, data) {
    if (type === "load") {
      if (data.window?.document) bindBatch(data.window.document);
      bindPrefPaneUI(data.window);
      return;
    }
    try {
      refresh();
    } catch (e) {
    }
  }
  function bindPrefPaneUI(win) {
    if (!win?.document) return;
    const doc = win.document;
    const prefix = addon.data.config.prefsPrefix;
    const ref = addon.data.config.addonRef;
    const checkboxBindings = [
      { id: `zotero-prefpane-${ref}-enableDualTitle`, key: "enableDualTitle" },
      { id: `zotero-prefpane-${ref}-autoTranslate`, key: "autoTranslate" }
    ];
    for (const { id, key } of checkboxBindings) {
      const cb = doc.getElementById(id);
      if (!cb) continue;
      cb.addEventListener("command", () => {
        if (key === "enableDualTitle") {
          try {
            refresh();
          } catch (e) {
          }
        }
      });
    }
    const menulistBindings = [
      { id: `zotero-prefpane-${ref}-displayMode`, key: "displayMode" },
      { id: `zotero-prefpane-${ref}-titleOrder`, key: "titleOrder" },
      { id: `zotero-prefpane-${ref}-subtitleFontWeight`, key: "subtitleFontWeight" },
      { id: `zotero-prefpane-${ref}-childRowHeightMode`, key: "childRowHeightMode" },
      { id: `zotero-prefpane-${ref}-chineseRowHeightMode`, key: "chineseRowHeightMode" }
    ];
    for (const { id, key } of menulistBindings) {
      const sel = doc.getElementById(id);
      if (!sel) continue;
      const fullKey = `${prefix}.${key}`;
      try {
        const val = String(Zotero.Prefs.get(fullKey, true));
        sel.value = val;
      } catch (e) {
      }
      sel.addEventListener("command", () => {
        try {
          Zotero.Prefs.set(fullKey, sel.value, true);
          try {
            refresh();
          } catch (e) {
          }
        } catch (e) {
        }
      });
    }
    const inputBindings = [
      { id: `zotero-prefpane-${ref}-translationFontSize`, key: "translationFontSize" },
      { id: `zotero-prefpane-${ref}-translationGap`, key: "translationGap" },
      { id: `zotero-prefpane-${ref}-rowHeightMultiplier`, key: "rowHeightMultiplier" }
    ];
    for (const { id, key } of inputBindings) {
      const inp = doc.getElementById(id);
      if (!inp) continue;
      const fullKey = `${prefix}.${key}`;
      try {
        if (key === "rowHeightMultiplier") {
          try {
            inp.value = Services.prefs.getStringPref(fullKey) ?? "";
          } catch (e) {
            try {
              const v = Services.prefs.getIntPref(fullKey);
              inp.value = String(v);
              Services.prefs.clearUserPref(fullKey);
              Services.prefs.setStringPref(fullKey, String(v));
            } catch (e2) {
              inp.value = "2";
            }
          }
        } else {
          inp.value = String(Zotero.Prefs.get(fullKey, true) ?? "");
        }
      } catch (e) {
      }
      inp.addEventListener("change", () => {
        try {
          if (!inp.value.trim() || !inp.checkValidity()) {
            inp.value = String(Zotero.Prefs.get(fullKey, true) ?? DEFAULT_PREFS[key]);
            return;
          }
          if (key === "rowHeightMultiplier") {
            Services.prefs.setStringPref(fullKey, inp.value);
          } else {
            Zotero.Prefs.set(fullKey, Number(inp.value), true);
          }
          Zotero.debug("[DualTitle] Pref " + key + " = " + inp.value);
          try {
            refresh();
          } catch (e) {
          }
        } catch (e) {
          Zotero.debug("[DualTitle] input handler error: " + e);
        }
      });
    }
    bindColorRow(doc, ref, prefix, "translationColor", "#6b6b6b");
    bindColorRow(doc, ref, prefix, "translationColorDark", "#b9b9b9");
  }
  function bindColorRow(doc, ref, prefix, suffix, defaultColor) {
    const picker = doc.getElementById(`zotero-prefpane-${ref}-${suffix}`);
    const hexInput = doc.getElementById(`zotero-prefpane-${ref}-${suffix}Hex`);
    const resetBtn = doc.getElementById(`zotero-prefpane-${ref}-${suffix}Reset`);
    if (!picker) return;
    const fullKey = `${prefix}.${suffix}`;
    const syncFromPref = () => {
      let stored = "";
      try {
        stored = String(Zotero.Prefs.get(fullKey, true) ?? "");
      } catch (e) {
      }
      const m = stored.trim().match(/^#?([0-9a-fA-F]{6})$/);
      if (m) {
        const hex = "#" + m[1].toLowerCase();
        picker.value = hex;
        if (hexInput) hexInput.value = hex;
      } else {
        if (!stored.trim()) {
          try {
            Zotero.Prefs.set(fullKey, defaultColor, true);
          } catch (e) {
          }
        }
        picker.value = defaultColor;
        if (hexInput) hexInput.value = defaultColor;
      }
    };
    const syncToPref = () => {
      const raw = String(hexInput?.value ?? "").trim();
      const m = raw.match(/^#?([0-9a-fA-F]{6})$/);
      if (m) {
        const hex = "#" + m[1].toLowerCase();
        picker.value = hex;
        if (hexInput && hexInput.value !== hex) hexInput.value = hex;
        try {
          Zotero.Prefs.set(fullKey, hex, true);
        } catch (e) {
        }
      } else {
        syncFromPref();
      }
      try {
        refresh();
      } catch (e) {
      }
    };
    syncFromPref();
    const onPickerChange = () => {
      const hex = picker.value || defaultColor;
      if (hexInput) hexInput.value = hex;
      try {
        Zotero.Prefs.set(fullKey, hex, true);
      } catch (e) {
      }
      try {
        refresh();
      } catch (e) {
      }
    };
    picker.addEventListener("input", onPickerChange);
    picker.addEventListener("change", onPickerChange);
    if (hexInput) {
      hexInput.addEventListener("input", () => {
        if (/^#?[0-9a-f]{6}$/i.test(hexInput.value.trim())) syncToPref();
      });
      hexInput.addEventListener("change", syncToPref);
    }
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        try {
          Zotero.Prefs.set(fullKey, defaultColor, true);
        } catch (e) {
        }
        picker.value = defaultColor;
        if (hexInput) hexInput.value = defaultColor;
        Zotero.debug(`[DualTitle] ${suffix} reset to ${defaultColor}`);
        try {
          refresh();
        } catch (e) {
        }
      });
    }
  }
  function onShortcuts(type) {
    if (type === "translate") {
      const items = Zotero.getMainWindow()?.ZoteroPane?.getSelectedItems();
      if (items?.length) {
        void translateBatch(items);
      }
    }
  }
  var _notifierID = null;
  function registerNotifier() {
    if (_notifierID) return;
    const callback = {
      notify: async (event, type, ids, extraData) => {
        if (!addon?.data?.alive) {
          unregisterNotifier();
          return;
        }
        await onNotify(event, type, ids, extraData);
      }
    };
    _notifierID = Zotero.Notifier.registerObserver(callback, ["item"]);
  }
  function unregisterNotifier() {
    if (_notifierID) {
      try {
        Zotero.Notifier.unregisterObserver(_notifierID);
      } catch (e) {
      }
      _notifierID = null;
    }
  }
  var hooks_default = {
    onStartup,
    onShutdown,
    onMainWindowLoad,
    onMainWindowUnload,
    onLibraryViewLoad,
    onLibraryViewUnload,
    onNotify,
    onPrefsEvent,
    onShortcuts
  };

  // src/addon.ts
  var Addon = class {
    data;
    hooks;
    api;
    constructor() {
      this.data = {
        alive: true,
        config,
        env: "production"
      };
      this.hooks = hooks_default;
      this.api = {};
    }
  };
  var addon_default = Addon;

  // src/index.ts
  if (!Zotero[config.addonInstance]) {
    _globalThis.addon = new addon_default();
    Zotero[config.addonInstance] = addon;
  }
})();
