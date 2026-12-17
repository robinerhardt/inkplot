// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Character classes and line-breaking rules for mixed Latin and Japanese text.
 * The kinsoku sets follow common Japanese typesetting practice (JIS X 4051).
 */

export type CharClass =
  /** Latin, digits and other space-separated scripts: break only at spaces. */
  | 'latin'
  /** Kanji (CJK ideographs, including 々 〆 〇). */
  | 'han'
  /** Hiragana, katakana (also half-width), ー and ・. */
  | 'kana'
  /** CJK symbols and punctuation (、。「」 and the like). */
  | 'cjk-punct'
  /** Full-width forms of ASCII characters and brackets (Ａ１！（）). */
  | 'fullwidth'
  /** U+3000, a blank the width of one character cell. */
  | 'ideographic-space';

const RE_HAN = /^\p{Script=Han}/u;
const RE_KANA = /^[\p{Script=Hiragana}\p{Script=Katakana}]/u;

export function charClass(g: string): CharClass {
  const cp = g.codePointAt(0) ?? 0;
  if (cp === 0x3000) return 'ideographic-space';
  if (RE_HAN.test(g) || cp === 0x3006) return 'han';
  if (RE_KANA.test(g) || cp === 0x30fc || cp === 0x30fb || cp === 0x309b || cp === 0x309c) return 'kana';
  if ((cp >= 0x3000 && cp <= 0x303f) || (cp >= 0xfe30 && cp <= 0xfe4f)) return 'cjk-punct';
  if (cp >= 0xff01 && cp <= 0xff60) return 'fullwidth';
  if (cp >= 0xff61 && cp <= 0xff9f) return 'kana';
  return 'latin';
}

/** Characters that are laid out in square cells and can break anywhere (subject to kinsoku). */
export function isCellClass(c: CharClass): boolean {
  return c !== 'latin';
}

/** Japanese small kana (捨て仮名). */
export const SMALL_KANA = new Set([...'ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ']);

/** Must not start a line (行頭禁則). */
export const NO_LINE_START = new Set([
  ...'）〕］｝〉》」』】〙〗〟’”｠»)]}',
  ...'‐゠–〜～',
  ...'？！‼⁇⁈⁉?!',
  ...'・：；:;',
  ...'。．、，.,',
  ...'ヽヾゝゞ々〻',
  'ー',
  ...SMALL_KANA,
]);

/** Must not end a line (行末禁則). */
export const NO_LINE_END = new Set([...'（〔［｛〈《「『【〘〖〝‘“｟«([{']);

/** May hang past the line end instead of being pushed to the next line (ぶら下げ). */
export const HANGING = new Set([...'、。，．,.']);

/**
 * Where punctuation leaves the blank half of its cell (JLREQ): opening brackets before the
 * mark, closing brackets, commas and full stops after it, middle dots a quarter on each side.
 */
const OPENING_PUNCT = new Set([...'「『（〔［｛〈《【〘〖〝｟（［｛']);
const CLOSING_PUNCT = new Set([...'」』）〕］｝〉》】〙〗〟｠、。，．']);
const MIDDLE_PUNCT = new Set([...'・：；']);

export function punctuationSpace(g: string): 'open' | 'close' | 'middle' | null {
  if (OPENING_PUNCT.has(g)) return 'open';
  if (CLOSING_PUNCT.has(g)) return 'close';
  if (MIDDLE_PUNCT.has(g)) return 'middle';
  return null;
}

/**
 * How much of a cell (0–0.5) two adjacent punctuation marks give up between them (約物の詰め,
 * after JLREQ 3.1.4): 。」, 」「, 「『, 」・ and ・「 lose the blank that would otherwise
 * double the gap. Anything else keeps its full cells.
 */
export function punctuationSqueeze(a: string, b: string): number {
  const pa = punctuationSpace(a);
  const pb = punctuationSpace(b);
  if (!pa || !pb) return 0;
  if (pa === 'close') return 0.5;
  if (pb === 'open') return 0.5;
  return 0;
}

/** Pairs of these must not be split (……, ——). */
const INSEPARABLE = new Set([...'…‥—―']);

/**
 * Whether a line may break between two adjacent graphemes that have no whitespace
 * between them. Latin words never break inside; cell characters break anywhere except
 * where kinsoku rules forbid it.
 */
export function canBreakBetween(a: string, b: string): boolean {
  if (!isCellClass(charClass(a)) && !isCellClass(charClass(b))) return false;
  if (NO_LINE_START.has(b) || NO_LINE_END.has(a)) return false;
  if (INSEPARABLE.has(a) && a === b) return false;
  return true;
}

/** Typographic forms that a plain captured character may stand in for (reported as equivalent). */
const TYPOGRAPHIC: Record<string, string> = {
  '’': "'",
  '‘': "'",
  '‚': "'",
  '′': "'",
  '“': '"',
  '”': '"',
  '„': '"',
  '″': '"',
  '–': '-',
  '—': '-',
  '―': '-',
  '‐': '-',
  '‑': '-',
  '−': '-',
};

/** Characters that may stand in for `g`, best first: the other width, then the plain typographic form. */
export function equivalents(g: string): string[] {
  const out: string[] = [];
  const w = widthVariant(g);
  if (w) out.push(w);
  const plain = TYPOGRAPHIC[g];
  if (plain) {
    out.push(plain);
    const pw = widthVariant(plain);
    if (pw) out.push(pw);
  }
  return out;
}

/** Full-width ⇄ ASCII equivalent of a character (Ａ ⇄ A, ！ ⇄ !), or null. Same character, other width. */
export function widthVariant(g: string): string | null {
  if ([...g].length !== 1) return null;
  const cp = g.codePointAt(0)!;
  if (cp >= 0xff01 && cp <= 0xff5e) return String.fromCodePoint(cp - 0xfee0);
  if (cp >= 0x21 && cp <= 0x7e) return String.fromCodePoint(cp + 0xfee0);
  if (cp === 0x3000) return null;
  if (cp >= 0xff61 && cp <= 0xff9f) {
    const n = g.normalize('NFKC');
    return n !== g ? n : null;
  }
  return null;
}

/**
 * How a character is set in vertical text, after Unicode UAX #50 (Vertical_Orientation):
 * - `U`: upright in its cell (kanji, kana, full-width forms, most symbols)
 * - `R`: sideways, turned 90° clockwise together with its run (Latin words, longer numbers)
 * - `Tu`: upright but moved to the upper right of its cell (small kana, 、。)
 * - `Tr`: turned 90° clockwise inside its cell (brackets, ー, 〜, …)
 * Handwriting has no separate vertical glyphs, so `Tu` and `Tr` are made by moving and
 * turning the horizontal ones, as typesetters do with their vertical forms.
 */
export type VerticalOrientation = 'U' | 'R' | 'Tu' | 'Tr';

const TURNED = new Set([...'〈〉《》「」『』【】〔〕〖〗〘〙〚〛（）［］｛｝｟｠＜＞＝ー〜～゠〰：；｜＿…‥—―']);
const SHIFTED = new Set([...SMALL_KANA, ...'、。，．']);

export function verticalOrientation(g: string): VerticalOrientation {
  if (TURNED.has(g)) return 'Tr';
  if (SHIFTED.has(g)) return 'Tu';
  if (isCellClass(charClass(g))) return 'U';
  return isUprightSymbol(g.codePointAt(0) ?? 0) ? 'U' : 'R';
}

/** Symbols that stay upright in vertical text (UAX #50 `U` outside the CJK blocks). */
function isUprightSymbol(cp: number): boolean {
  if ([0xa7, 0xa9, 0xae, 0xb1, 0xbc, 0xbd, 0xbe, 0xd7, 0xf7, 0x2016, 0x2020, 0x2021, 0x2030, 0x2031, 0x203b, 0x203c, 0x2042, 0x2047, 0x2048, 0x2049, 0x2051].includes(cp)) return true;
  return (
    (cp >= 0x2100 && cp <= 0x218f) || // letterlike symbols, number forms (℃ № Ⅻ)
    (cp >= 0x2460 && cp <= 0x24ff) || // enclosed alphanumerics (①)
    (cp >= 0x25a0 && cp <= 0x27bf) || // geometric shapes, miscellaneous symbols, dingbats (○ ☆ ♪)
    (cp >= 0x3200 && cp <= 0x33ff) || // enclosed CJK letters, CJK compatibility (㈱ ㌔)
    (cp >= 0xfe10 && cp <= 0xfe19) || // vertical forms
    (cp >= 0x1f000 && cp <= 0x1faff) // emoji and pictographs
  );
}

/** Ruby base characters that need no ｜ marker: a run of these before 《 takes the reading. */
export function isRubyBase(g: string): boolean {
  return charClass(g) === 'han' || g === 'ヶ' || g === 'ヵ';
}
