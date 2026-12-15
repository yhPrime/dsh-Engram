/**
 * 被动注入质量闸门（纯函数，读侧与写侧共用）。
 * 只判明确坏结构：空洞占位、明显截断碎片、非法文本；不按字数或成败判质量。
 */

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u;

/** 明确空洞：带“当时”的未留存/未记录，或括号内出现未留存/未记录。 */
const EXPLICIT_HOLE_PATTERNS = [
  /当时未留存/u,
  /当时未记录/u,
  /(?:版本号|版本|名称|工具名|文件名|路径|链接|地址|命令名|库名|作者|日期|标识|id|ID)\s*(?:当时)?未(?:留存|记录)/u,
  /（[^（）]{0,120}?(?:未留存|未记录)[^（）]{0,120}?）/u,
  /\([^()]{0,120}?(?:未留存|未记录)[^()]{0,120}?\)/u,
  /【[^【】]{0,120}?(?:未留存|未记录)[^【】]{0,120}?】/u,
  /\[[^\[\]]{0,120}?(?:未留存|未记录)[^\[\]]{0,120}?\]/u,
];

/** 悬空结尾：明显半句（连接符、未完成的标点）。合法省略号与正常句末放行。 */
const DANGLING_END = /(?:→|->|=>|<-|←|，|,|、|：|:|；|;|（|\(|【|\[|\/|\\|\||&|=)\s*$/u;

const PAIRED_GROUPS = [
  ['（', '）'],
  ['【', '】'],
  ['「', '」'],
  ['『', '』'],
  ['“', '”'],
];

function countOf(haystack, needle) {
  let n = 0;
  for (const ch of haystack) if (ch === needle) n += 1;
  return n;
}

function hasFragmentStructure(text) {
  const trim = text.trim();
  // 未闭合代码围栏。
  const fenceCount = countOf(trim, '`') >= 3
    ? (trim.match(/```/gu) || []).length
    : 0;
  if (fenceCount % 2 !== 0) return true;
  const withoutFences = trim.replace(/```[\s\S]*?```/gu, '');
  if (countOf(withoutFences, '`') % 2 !== 0) return true;
  for (const [open, close] of PAIRED_GROUPS) {
    if (countOf(trim, open) !== countOf(trim, close)) return true;
  }
  if (DANGLING_END.test(trim)) return true;
  return false;
}

/**
 * 返回拒绝原因码，健康返回 null。
 * @param {unknown} text
 * @returns {'invalid'|'hole'|'fragment'|null}
 */
export function qualityReasonOf(text) {
  if (typeof text !== 'string') return 'invalid';
  const trimmed = text.trim();
  if (!trimmed) return 'invalid';
  if (CONTROL_CHARS.test(text)) return 'invalid';
  for (const re of EXPLICIT_HOLE_PATTERNS) {
    if (re.test(trimmed)) return 'hole';
  }
  if (hasFragmentStructure(trimmed)) return 'fragment';
  return null;
}

export function isPassiveQuality(text) {
  return qualityReasonOf(text) === null;
}
