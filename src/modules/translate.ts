/**
 * translate.ts — Dual Title 翻译管理
 *
 * 翻译源：PDF Translate（通过其公开 API 翻译）
 *
 * 注意：不使用 ztoolkit（Zotero 9 中不兼容），直接使用 Zotero 原生 API 读写 extra 字段。
 */

export function detectSource(): string {
  // 翻译源固定使用 PDF Translate
  if (hasPDFTranslate()) return 'pdf-translate';
  return 'none';
}

function hasPDFTranslate(): boolean {
  return typeof (Zotero as any).PDFTranslate?.api?.translate === 'function';
}

// Only explicit failure messages qualify for replacement. Keep real translations,
 // including titles that happen to contain words like "error" or "failure".
const translationLine = /^\s*(title[\s_-]*translation|dual[\s_-]*row[\s_-]*translation)\s*[:：]\s*(.*)$/i;
function failure(text: string) {
  return /^(?:\[(?:PDF\s*Translate|Error|错误)\]\s*)?(?:翻译失败|翻譯失敗|翻译出错|翻译错误|translation failed|failed to translate|translation error|translate failed)(?:[!！.。]|[:：]\s*.*)?$/i.test(text.trim());
}

export function getTranslationFromExtra(item: Zotero.Item, extra = String(item.getField("extra") || "")): string | null {
  if (!extra || !/translation/i.test(extra)) return null;
  let fallback: string | null = null;
  for (const line of extra.split("\n")) {
    const match = line.match(translationLine);
    const value = match?.[2].trim();
    if (!match || !value || failure(value)) continue;
    if (/^title/i.test(match[1])) return value;
    fallback ??= value;
  }
  return fallback;
}

async function saveTranslation(item: Zotero.Item, value: string) {
  const before = String(item.getField("extra") || "");
  const lines = before ? before.split("\n") : [];
  const index = lines.findIndex(line => translationLine.test(line));
  if (index < 0) lines.push("titleTranslation: " + value);
  else lines[index] = lines[index].match(translationLine)![1] + ": " + value;
  const after = lines.join("\n");
  item.setField("extra", after);
  try { await item.saveTx(); }
  catch (e) {
    if (item.getField("extra") === after) item.setField("extra", before);
    throw e;
  }
}

export async function translateTitle(item: Zotero.Item, canSave?: () => boolean, stop?: Promise<null>): Promise<string | null> {
  if (!item.isRegularItem()) return null;
  const title = item.getField('title') as string;
  if (!title) return null;

  const existing = getTranslationFromExtra(item);
  if (existing) return existing;

  const source = detectSource();
  if (source === 'none') return null;

  let result: string | null = null;
  try {
    if (source === 'pdf-translate') {
      const request = translateViaPDFT(item, title);
      if (stop) {
        let timer: any;
        const timeout = new Promise<null>(resolve => {
          timer = setTimeout(() => resolve(null), 60000);
        });
        try { result = await Promise.race([request, stop, timeout]); }
        finally { clearTimeout(timer); }
      } else {
        result = await request;
      }
    }
  } catch (e: any) {
    Zotero.logError(new Error("[DualTitle] Translation failed: " + String(e?.message || e)));
    return null;
  }

  if (typeof result !== "string" || !result.trim()) return null;
  result = result.replace(/[\r\n]+/g, " ").trim();
  if (item.deleted || item.getField("title") !== title || getTranslationFromExtra(item) ||
      (canSave && !canSave())) return null;
  if (failure(result)) return null;
  await saveTranslation(item, result);
  return result;
}

export async function translateBatch(items: Zotero.Item[]): Promise<void> {
  const sourceType = detectSource();
  if (sourceType !== 'pdf-translate') return;
  await translateBatchViaPDFT(items);
}

async function translateViaPDFT(item: Zotero.Item, title: string): Promise<string | null> {
  const task = await (Zotero as any).PDFTranslate.api.translate(title, {
    pluginID: 'dualtitle@dual-title.zotero',
    itemID: item.id,
  });
  return task?.status === 'success' ? task.result : null;
}

async function translateBatchViaPDFT(items: Zotero.Item[]): Promise<void> {
  const tasks = items
    .filter(item => item.isRegularItem() && !getTranslationFromExtra(item))
    .map(item => ({
      id: `${Zotero.Utilities.randomString()}-${Date.now()}`,
      type: 'title' as const,
      raw: item.getField('title') as string,
      result: '', audio: [],
      service: '', candidateServices: [],
      itemId: item.id, status: 'waiting' as const,
      extraTasks: [], silent: true,
    }));
  if (tasks.length === 0) return;
  await (Zotero as any).PDFTranslate.hooks.onTranslateInBatch(tasks, {
    noDisplay: true, noCache: true,
  });
}

export function isChinese(text: string): boolean {
  const cjkChars = text.match(/[\u4e00-\u9FFF\u3400-\u4DBF]/g);
  if (!cjkChars) return false;
  return cjkChars.length / text.length > 0.3;
}
