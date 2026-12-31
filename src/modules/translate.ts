import {
  isAddonStorage,
  parseTitles,
  saveTranslation,
  needsTranslation,
} from "./titleFields";
import { requestTranslation } from "./provider";
export { shutdownTranslations } from "./provider";
export { getTranslationFromExtra, needsTranslation } from "./titleFields";

// Use the language field only. Never infer language from the title or change metadata.
export function isChineseLanguage(item: Zotero.Item): boolean {
  try {
    const code = String(item.getField("language") || "").trim();
    return /^(?:zh|zho|chi)(?:[-_][a-z0-9]+)*$/i.test(code);
  } catch {
    return false;
  }
}

export function detectSource(): string {
  // 翻译源固定使用 PDF Translate
  if (hasPDFTranslate()) return "pdf-translate";
  return "none";
}

function hasPDFTranslate(): boolean {
  return typeof (Zotero as any).PDFTranslate?.api?.translate === "function";
}

export async function translateTitle(
  item: Zotero.Item,
  canSave?: () => boolean,
  stop?: Promise<null>,
): Promise<string | null> {
  if (
    !item.isRegularItem() ||
    item.deleted ||
    item.isEditable?.() === false ||
    isAddonStorage(item)
  )
    return null;
  const source = item.getField("title");
  const title = String(source || "")
    .replace(/[\u200b\ufeff]|🔤/g, "")
    .trim();
  if (!title || !title.replace(/<[^>]+>|🔤|\s/g, "")) return null;
  const fields = () => parseTitles(String(item.getField("extra") || ""));
  const initial = fields();
  if (initial.value && !initial.repair) return initial.value;
  const current = () =>
    !item.deleted &&
    !isAddonStorage(item) &&
    item.isEditable?.() !== false &&
    item.getField("title") === source &&
    fields().signature === initial.signature &&
    (!canSave || canSave());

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
  // The service is side-effect free for custom tasks. Re-read the current
  // fields before committing, including manual edits made during a retry.
  if (!result || !current()) return null;
  await saveTranslation(item, result);
  return result;
}

let selecting = false;
export async function translateBatch(items: Zotero.Item[]) {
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

export function isChinese(text: string): boolean {
  const cjkChars = text.match(/[\u4e00-\u9FFF\u3400-\u4DBF]/g);
  if (!cjkChars) return false;
  return cjkChars.length / text.length > 0.3;
}
