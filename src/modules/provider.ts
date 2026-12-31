import { badOutput } from "./titleFields";

// All Dual Title entry points use this FIFO. PDF Translate's custom API has
// neither an AbortSignal nor noCache. A timed-out call keeps its physical slot
// until it actually settles, even when every listener has already cancelled.
type Listener = () => boolean;
type Reply = { text: string; current: () => boolean };
type Job = { listeners: Set<Listener>; result: Promise<Reply | null> };
const jobs = new Map<string, Job>();
let tail: Promise<unknown> = Promise.resolve();
let nextStart = 0;
let unavailable = false;
let closed = false;
let interrupt: (() => void) | undefined;
let consecutiveFailures = 0;
const recoverySequence = new WeakMap<Zotero.Item, number>();
// A change during a batch identifies a timeout or malformed GPT result, even if
// the subsequent repair request was rate-limited. No keys or text retained.
export function recoveryCount(item: Zotero.Item) {
  return recoverySequence.get(item) ?? 0;
}
let timedOut = false;
let generation = 0;

function selectedService() {
  try {
    const value = Zotero.Prefs.get("ZoteroPDFTranslate.translateSource");
    return typeof value === "string" ? value.trim() : "";
  } catch {
    return "";
  }
}

export function providerChanged() {
  // Even A -> B -> A invalidates the first A request. Never interrupt the
  // physical call: PDF Translate cannot abort an already dispatched task.
  generation++;
  consecutiveFailures = 0;
  nextStart = Math.min(nextStart, Date.now() + 350);
  if (!unavailable) interrupt?.();
}

export function providerStalled() {
  return timedOut && unavailable;
}

export function shutdownTranslations() {
  closed = true;
  jobs.clear();
  interrupt?.();
}

function waitOrTimeout(ms: number, request?: Promise<any>): Promise<any> {
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      interrupt = undefined;
    };
    const cancel = () => {
      done();
      resolve(null);
    };
    const timer = setTimeout(cancel, ms);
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
      },
    );
  });
}

function backoff() {
  const delay = Math.min(30000, 1000 * 2 ** Math.min(consecutiveFailures++, 5));
  nextStart = Math.max(nextStart, Date.now() + delay);
}

function transient(message: string) {
  return /\b(?:408|429|50[0234])\b|rate.?limit|too many requests|timed? ?out|network error|请求过于频繁|请求超时/i.test(
    message,
  );
}

async function execute(
  item: Zotero.Item,
  title: string,
  listeners: Set<Listener>,
) {
  const wanted = () =>
    !closed &&
    [...listeners].some((check) => {
      try {
        return check();
      } catch {
        return false;
      }
    });
  const timeout = (message: string) => {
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
    const api = (Zotero as any).PDFTranslate?.api;
    if (!api?.translate) return null;
    nextStart = Date.now() + 350;
    const version = generation;
    const service = selectedService();
    const current = () =>
      !closed && version === generation && service === selectedService();
    let task;
    let failure: unknown;
    try {
      timedOut = false;
      unavailable = true;
      const request = Promise.resolve()
        .then(() =>
          current() && wanted()
            ? api.translate(raw, {
                pluginID: "dualtitle@dual-title.zotero",
                itemID: item.id,
                ...(service ? { service } : {}),
              })
            : null,
        )
        .finally(() => {
          // Some services queue custom tasks internally before sending HTTP.
          // Pace from completion as well, including the first task after a switch.
          nextStart = Math.max(nextStart, Date.now() + 350);
          unavailable = false;
        });
      task = await waitOrTimeout(60000, request);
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
    if (
      !badOutput(value) &&
      !badOutput(flat) &&
      flat !== title &&
      !(
        /^zh\b/i.test(task.langto || "") &&
        /[a-z]{3}/i.test(title) &&
        !/[\u3400-\u9fff]/.test(flat)
      )
    ) {
      consecutiveFailures = 0;
      return { text: flat, current };
    }
    if (transient(value)) backoff();
    if (/^(chatgpt|customgpt\d+|azuregpt)$/i.test(task.service || "")) {
      // The provider template may contain empty delimiters in the system
      // message. Keep the complete title in user content and use a different
      // cache key for the sole retry. Never mutate the user's global prompt.
      const sequence = recoveryCount(item);
      if (attempt === 0) recoverySequence.set(item, sequence + 1);
      raw =
        "Source title follows on the next line. Translate only that line. Return only the translated title." +
        "\n".repeat(1 + (sequence % 3)) +
        title;
    } else if (!value || transient(value)) {
      raw = title;
    } else return null;
  }
  return null;
}

export async function requestTranslation(
  item: Zotero.Item,
  title: string,
  check: Listener,
  stop?: Promise<null>,
) {
  if (closed) return null;
  const key = JSON.stringify([item.libraryID, item.id, title]);
  let job = jobs.get(key);
  if (!job) {
    const listeners = new Set<Listener>();
    const result = tail
      .then(() => execute(item, title, listeners))
      .finally(() => {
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
