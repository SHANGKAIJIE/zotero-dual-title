// PDF Translate's item pane reads the literal titleTranslation key. Older
// releases and other add-ons also use spaced, localized and legacy aliases.
const field =
  /^\s*(title[\s_-]*translation|dual[\s_-]*row[\s_-]*translation)\s*[:：]\s*(.*)$/i;
export function isTitleField(line: string) {
  return field.test(line);
}
const explicitFailure =
  /^(?:\[(?:PDF\s*Translate|Error|错误)\]\s*)?(?:翻译失败|翻譯失敗|翻译出错|翻译错误|translation failed|failed to translate|translation error|translate failed)(?:[!！.。]|[:：]\s*.*)?$/i;
const reasoning =
  /<\/?(?:think(?:ing)?|analysis|reasoning)(?:\s[^>]*)?>|<\|(?:analysis|channel|im_start)\|>|^\s*(?:\*{0,2}(?:analysis|reasoning|thinking|思考过程|推理过程|分析过程)\*{0,2}\s*[:：]\s*(?:\*{0,2}\s*)?(?:the user|user |we (?:need|must)|i (?:need|should)|用户|我需要|首先|$)|(?:we|i) (?:need|have|want) (?:to )?(?:answer|translate|provide|respond to) (?:the |this )?(?:user|request|following|given|text|title|academic)|the user (?:asks|wants|is asking|has requested) (?:me |us )?(?:to (?:translate|provide)|(?:a |an )?(?:translation|academic translation))|(?:用户(?:要求|请求|希望|让我)|我需要|我们需要).{0,42}(?:翻译|译为|译成|译文))/i;
const echoedPrompt =
  /🔤\s*🔤|as an academic expert.{0,300}(?:translat|enclosed|specialized knowledge)|(?:please )?provide (?:the )?translated result without (?:any )?additional explanation|(?:text (?:is |to translate )?enclosed in|remove)\s*🔤|the enclosed text (?:appears|is|seems) empty|(?:^|\s)source title follows on the next line|请(?:只|仅)(?:输出|返回|提供)(?:翻译结果|译文)(?:，|。|,|$)|作为(?:一名|一个)?学术专家.{0,150}(?:翻译|译文)/i;

export function badOutput(value: string): boolean {
  const text = value.replace(/[\u200B\uFEFF]/g, "").trim();
  return (
    !text ||
    explicitFailure.test(text) ||
    reasoning.test(text) ||
    (/[\r\n\u2028\u2029]/.test(text) &&
      text
        .split(/[\r\n\u2028\u2029]+/)
        .some((line) => reasoning.test(line.trim()))) ||
    echoedPrompt.test(text) ||
    /^(?:translating|正在翻译)(?:\.{3}|…)$|^(?:\[?error\]?\s*[:：]\s*)?(?:HTTP\s*)?(?:429|50[0234])\s+(?:too many requests|service unavailable|bad gateway|gateway time.?out)/i.test(
      text,
    )
  );
}

export function parseTitles(extra: string) {
  let value: string | null = null;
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
      const priority = lines[i].startsWith("titleTranslation: ")
        ? 2
        : /^title/i.test(match[1])
          ? 1
          : 0;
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
  // A valid legacy value can repair the broken canonical field offline.
  return {
    value,
    dirty,
    signature,
    repair:
      !!value &&
      (dirtyRank > rank ||
        (dirtyRank === rank && rank === 2 && dirty < chosen)),
  };
}

export function getTranslationFromExtra(
  item: Zotero.Item,
  extra = String(item.getField("extra") || ""),
): string | null {
  return parseTitles(extra).value;
}

// Ethereal Style stores its metadata under a regular personal-library item.
// Its key is assigned after saveTx. Check it at dispatch and again at commit.
// The title "Addon Item" alone must never exclude a user's own publication.
export function isAddonStorage(item: Zotero.Item) {
  return (
    !!item.key &&
    item.libraryID === Zotero.Libraries.userLibraryID &&
    Zotero.Prefs.get("Zotero.AddonItem.key") === item.key
  );
}

export function needsTranslation(item: Zotero.Item) {
  if (isAddonStorage(item)) return false;
  const fields = parseTitles(String(item.getField("extra") || ""));
  return !fields.value || fields.repair;
}

export async function saveTranslation(item: Zotero.Item, value: string) {
  const before = String(item.getField("extra") || "");
  const eol = before.includes("\r\n") ? "\r\n" : "\n";
  const lines = before ? before.split(/\r?\n/) : [];
  const { dirty } = parseTitles(before);
  const line = "titleTranslation: " + value;
  if (dirty < 0) lines.push(line);
  else {
    // Extra has no general multiline boundary. Remove only unmistakable
    // continuation markers and never consume arbitrary notes or other keys.
    let end = dirty + 1;
    while (
      end < lines.length &&
      lines[end].trim() &&
      !/^\s*[\w .-]+\s*[:：]/.test(lines[end]) &&
      (reasoning.test(lines[end]) || echoedPrompt.test(lines[end]))
    )
      end++;
    lines.splice(dirty, end - dirty, line);
  }
  const after = lines.join(eol);
  item.setField("extra", after);
  try {
    if ((await item.saveTx()) === false) throw Error("Save rejected");
  } catch (e) {
    if (item.getField("extra") === after) item.setField("extra", before);
    throw e;
  }
}
