// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Small, safe XML parser for SVG import. It never fetches anything, never executes anything,
 * expands only the five predefined entities and numeric character references, and rejects DTD
 * entity declarations (no XXE, no billion-laughs).
 */

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

export class XmlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XmlError';
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    }
    return ENTITIES[e] ?? m;
  });
}

export interface XmlLimits {
  maxBytes: number;
  maxElements: number;
  maxDepth: number;
}

export const DEFAULT_XML_LIMITS: XmlLimits = { maxBytes: 50 * 1024 * 1024, maxElements: 500_000, maxDepth: 256 };

export function parseXml(src: string, limits: XmlLimits = DEFAULT_XML_LIMITS): XmlElement {
  if (src.length > limits.maxBytes) throw new XmlError('File is too large');
  let i = 0;
  const n = src.length;
  const root: XmlElement = { name: '#document', attrs: {}, children: [], text: '' };
  const stack: XmlElement[] = [root];
  let count = 0;
  while (i < n) {
    const lt = src.indexOf('<', i);
    const top = stack[stack.length - 1]!;
    if (lt < 0) {
      top.text += decodeEntities(src.slice(i));
      break;
    }
    if (lt > i) top.text += decodeEntities(src.slice(i, lt));
    i = lt;
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      if (end < 0) throw new XmlError('Unterminated comment');
      i = end + 3;
    } else if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i + 9);
      if (end < 0) throw new XmlError('Unterminated CDATA');
      top.text += src.slice(i + 9, end);
      i = end + 3;
    } else if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i + 2);
      if (end < 0) throw new XmlError('Unterminated processing instruction');
      i = end + 2;
    } else if (src.startsWith('<!DOCTYPE', i) || src.startsWith('<!doctype', i)) {
      // Allow a plain DOCTYPE, reject internal subsets with entity declarations.
      let depth = 0;
      let j = i;
      for (; j < n; j++) {
        const ch = src[j];
        if (ch === '[') depth++;
        else if (ch === ']') depth--;
        else if (ch === '>' && depth <= 0) break;
      }
      const decl = src.slice(i, j);
      if (/<!ENTITY/i.test(decl)) throw new XmlError('DTD entity declarations are not allowed');
      i = j + 1;
    } else if (src.startsWith('</', i)) {
      const end = src.indexOf('>', i);
      if (end < 0) throw new XmlError('Unterminated end tag');
      const name = src.slice(i + 2, end).trim();
      const el = stack.pop();
      if (!el || el === root || el.name !== name) throw new XmlError(`Mismatched end tag </${name}>`);
      i = end + 1;
    } else {
      // Start tag
      const m = /^<([A-Za-z_][\w:.-]*)/.exec(src.slice(i, i + 256));
      if (!m) throw new XmlError(`Invalid tag at position ${i}`);
      const el: XmlElement = { name: m[1]!, attrs: {}, children: [], text: '' };
      i += m[0].length;
      const attrRe = /\s*([A-Za-z_][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/y;
      for (;;) {
        attrRe.lastIndex = i;
        const a = attrRe.exec(src);
        if (!a) break;
        el.attrs[a[1]!] = decodeEntities(a[3] ?? a[4] ?? '');
        i = attrRe.lastIndex;
      }
      while (i < n && /\s/.test(src[i]!)) i++;
      let selfClose = false;
      if (src[i] === '/' && src[i + 1] === '>') {
        selfClose = true;
        i += 2;
      } else if (src[i] === '>') i += 1;
      else throw new XmlError(`Malformed tag <${el.name}>`);
      if (++count > limits.maxElements) throw new XmlError('Too many elements');
      top.children.push(el);
      if (!selfClose) {
        stack.push(el);
        if (stack.length > limits.maxDepth) throw new XmlError('Elements nested too deeply');
      }
    }
  }
  if (stack.length !== 1) throw new XmlError(`Unclosed element <${stack[stack.length - 1]!.name}>`);
  const first = root.children[0];
  if (!first) throw new XmlError('No root element');
  return first;
}
