const KRUTIDEV_PAIRS: Array<[string, string]> = [
  ['vkS', 'औ'],
  ['vks', 'ओ'],
  ['v:', 'अः'],
  ['va', 'अं'],
  ['vk', 'आ'],
  ['bZ', 'ई'],
  ['mQ', 'ऊ'],
  [',s', 'ऐ'],
  ['[k', 'ख'],
  ['?k', 'घ'],
  ['.k', 'ण'],
  ['Fk', 'थ'],
  ['/k', 'ध'],
  ['Hk', 'भ'],
  ['\'k', 'श'],
  ['"k', 'ष'],
  ['{k', 'क्ष'],
  ['=k', 'त्र'],
  ['Jq', 'श्र'],
  ['Ø', 'क्र'],
  ['Á', 'प्र'],
  ['xz', 'ग्र'],
  ['æ', 'द्र'],
  ['Vª', 'ट्र'],
  ['Mª', 'ड्र'],
  ['<ª', 'ढ्र'],
  ['n~', 'द्'],
  ['}k', 'द'],
  ['nk', 'दा'],
  ['kS', 'ौ'],
  ['ks', 'ो'],
  ['d', 'क'],
  ['D', 'क्'],
  ['[', 'ख्'],
  ['x', 'ग'],
  ['X', 'ग्'],
  ['?', 'घ्'],
  ['³', 'ङ'],
  ['p', 'च'],
  ['P', 'च्'],
  ['N', 'छ'],
  ['t', 'ज'],
  ['T', 'ज्'],
  ['>', 'झ'],
  ['×', 'ञ्'],
  ['V', 'ट'],
  ['B', 'ठ'],
  ['M', 'ड'],
  ['<', 'ढ'],
  ['.', 'ण्'],
  ['r', 'त'],
  ['R', 'त्'],
  ['F', 'थ्'],
  ['n', 'द'],
  ['/', 'ध्'],
  ['u', 'न'],
  ['U', 'न्'],
  ['i', 'प'],
  ['I', 'प्'],
  ['Q', 'फ'],
  ['¶', 'फ्'],
  ['c', 'ब'],
  ['C', 'ब्'],
  ['H', 'भ्'],
  ['e', 'म'],
  ['E', 'म्'],
  [';', 'य'],
  ['j', 'र'],
  ['y', 'ल'],
  ['Y', 'ल्'],
  ['o', 'व'],
  ['O', 'व्'],
  ['\'', 'श्'],
  ['"', 'ष्'],
  ['l', 'स'],
  ['L', 'स्'],
  ['g', 'ह'],
  ['G', 'ह्'],
  ['{', 'क्ष्'],
  ['=', 'त्र्'],
  ['K', 'ज्ञ'],
  ['J', 'श्र्'],
  ['v', 'अ'],
  ['b', 'इ'],
  ['m', 'उ'],
  ['Å', 'ऊ'],
  [',', 'ए'],
  ['_', 'ऋ'],
  ['k', 'ा'],
  ['h', 'ी'],
  ['q', 'ु'],
  ['w', 'ू'],
  ['s', 'े'],
  ['S', 'ै'],
  ['`', 'ृ'],
  ['~', '्'],
  ['a', 'ं'],
  ['¡', 'ँ'],
  [':', 'ः'],
  ['+', '़'],
  ['A', '।'],
  ['|', '।'],
];

const CHANAKYA_PAIRS: Array<[string, string]> = [
  ['¥', 'क'],
  ['¦', 'ख'],
  ['§', 'ग'],
  ['¨', 'घ'],
  ['©', 'ङ'],
  ['ª', 'च'],
  ['«', 'छ'],
  ['¬', 'ज'],
  ['­', 'झ'],
  ['®', 'ञ'],
  ['¯', 'ट'],
  ['°', 'ठ'],
  ['±', 'ड'],
  ['²', 'ढ'],
  ['³', 'ण'],
  ['´', 'त'],
  ['µ', 'थ'],
  ['¶', 'द'],
  ['·', 'ध'],
  ['¸', 'न'],
  ['¹', 'प'],
  ['º', 'फ'],
  ['»', 'ब'],
  ['¼', 'भ'],
  ['½', 'म'],
  ['¾', 'य'],
  ['¿', 'र'],
  ['À', 'ल'],
  ['Á', 'व'],
  ['Â', 'श'],
  ['Ã', 'ष'],
  ['Ä', 'स'],
  ['Å', 'ह'],
  ['Æ', 'क्ष'],
  ['Ç', 'त्र'],
  ['È', 'ज्ञ'],
  ['É', 'श्र'],
  ['à', 'अ'],
  ['á', 'आ'],
  ['â', 'इ'],
  ['ã', 'ई'],
  ['ä', 'उ'],
  ['å', 'ऊ'],
  ['æ', 'ा'],
  ['è', 'ी'],
  ['é', 'ु'],
  ['ê', 'ू'],
  ['ë', 'े'],
  ['ì', 'ै'],
  ['í', 'ो'],
  ['î', 'ौ'],
  ['ï', '्'],
  ['¢', 'ं'],
  ['¡', 'ँ'],
  ['¤', 'ः'],
  ['÷', '।'],
];

const SHORT_I_MARK = '\uE001';
const REPH_MARK = '\uE002';

function isDevanagariConsonant(ch: string): boolean {
  const c = ch.codePointAt(0) ?? 0;
  return (c >= 0x0915 && c <= 0x0939) || (c >= 0x0958 && c <= 0x095f);
}

function isDevanagariMatraOrSign(ch: string): boolean {
  const c = ch.codePointAt(0) ?? 0;
  return (c >= 0x093e && c <= 0x094c) || c === 0x0901 || c === 0x0902 || c === 0x0903 || c === 0x093c;
}

function reorderDevanagariVisualMarks(raw: string): string {
  const step1: string[] = [];
  const chars = [...raw];
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === SHORT_I_MARK && i + 1 < chars.length) {
      let j = i + 1;
      if (isDevanagariConsonant(chars[j])) {
        j++;
        if (chars[j] === '\u093c') j++;
        while (chars[j] === '\u094d' && j + 1 < chars.length && isDevanagariConsonant(chars[j + 1])) {
          j += 2;
          if (chars[j] === '\u093c') j++;
        }
        for (let k = i + 1; k < j; k++) step1.push(chars[k]);
        step1.push('\u093f');
        i = j;
        continue;
      }
      step1.push('\u093f');
      i++;
      continue;
    }
    step1.push(chars[i]);
    i++;
  }

  for (let p = 0; p < step1.length; p++) {
    if (step1[p] !== REPH_MARK) continue;
    let anchor = p - 1;
    while (anchor >= 0 && isDevanagariMatraOrSign(step1[anchor])) anchor--;
    if (anchor >= 0 && isDevanagariConsonant(step1[anchor])) {
      while (anchor - 2 >= 0 && step1[anchor - 1] === '\u094d' && isDevanagariConsonant(step1[anchor - 2])) {
        anchor -= 2;
      }
      step1.splice(p, 1);
      step1.splice(anchor, 0, '\u0930', '\u094d');
      p++;
    } else {
      step1[p] = '\u0930\u094d';
    }
  }

  return step1
    .join('')
    .replace(/अा/g, 'आ')
    .replace(/आे/g, 'ओ')
    .replace(/आै/g, 'औ')
    .replace(/एै/g, 'ऐ')
    .replace(/इर्/g, 'ई')
    .replace(/ाे/g, 'ो')
    .replace(/ाै/g, 'ौ')
    .replace(/्ा/g, '')
    .normalize('NFC');
}

function applyPairs(input: string, pairs: Array<[string, string]>, shortITokens: Set<string>, rephTokens: Set<string>): string {
  const sorted = [...pairs].sort((a, b) => b[0].length - a[0].length);
  let out = '';
  let i = 0;
  while (i < input.length) {
    let matched = false;
    for (const [k, v] of sorted) {
      if (input.startsWith(k, i)) {
        out += v;
        i += k.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    const ch = input[i];
    if (shortITokens.has(ch)) {
      out += SHORT_I_MARK;
    } else if (rephTokens.has(ch)) {
      out += REPH_MARK;
    } else {
      out += ch;
    }
    i++;
  }
  return reorderDevanagariVisualMarks(out);
}

export function krutiDevToUnicode(text: string): string {
  if (!text) return '';
  return applyPairs(text, KRUTIDEV_PAIRS, new Set(['f']), new Set(['Z']));
}

export function chanakyaToUnicode(text: string): string {
  if (!text) return '';
  return applyPairs(text, CHANAKYA_PAIRS, new Set(['ç', 'f']), new Set(['Ù', 'Z']));
}

export type LegacyFontEncoding = 'auto' | 'krutidev' | 'chanakya';

const KRUTI_STYLE_RE = /kruti\s*dev|devlys|kundan/i;
const CHANAKYA_STYLE_RE = /chanakya/i;

function detectTagFontMode(attrs: string): 'krutidev' | 'chanakya' | null {
  if (KRUTI_STYLE_RE.test(attrs)) return 'krutidev';
  if (CHANAKYA_STYLE_RE.test(attrs)) return 'chanakya';
  return null;
}

export function normalizeLegacyIndicHtml(html: string, mode: LegacyFontEncoding = 'auto'): string {
  if (!html) return html;
  if (mode === 'krutidev' || mode === 'chanakya') {
    const fn = mode === 'krutidev' ? krutiDevToUnicode : chanakyaToUnicode;
    let out = '';
    const tagRe = /(<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>|<[^>]+>)/gi;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(html))) {
      if (m.index > last) out += fn(html.slice(last, m.index));
      out += m[0].replace(/(font-family\s*:\s*)([^;"'<>]+)/gi, '$1"Noto Sans Devanagari", sans-serif');
      last = m.index + m[0].length;
    }
    if (last < html.length) out += fn(html.slice(last));
    return out;
  }

  const stack: Array<'krutidev' | 'chanakya' | null> = [];
  let out = '';
  const tokenRe = /(<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>|<\/?[A-Za-z][^>]*>)/gi;
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(html))) {
    if (m.index > last) {
      const seg = html.slice(last, m.index);
      const active = [...stack].reverse().find((x) => x !== null) ?? null;
      if (active === 'krutidev') out += krutiDevToUnicode(seg);
      else if (active === 'chanakya') out += chanakyaToUnicode(seg);
      else out += seg;
    }
    const tok = m[0];
    if (tok.startsWith('</')) {
      if (stack.length > 0) stack.pop();
      out += tok;
    } else if (/^<(?:script|style)\b/i.test(tok)) {
      out += tok;
    } else {
      const selfClosing = /\/>$/.test(tok) || /^<(?:br|hr|img|input|meta|link)\b/i.test(tok);
      const detected = detectTagFontMode(tok);
      if (!selfClosing) stack.push(detected);
      out += detected
        ? tok
            .replace(KRUTI_STYLE_RE, 'Noto Sans Devanagari')
            .replace(CHANAKYA_STYLE_RE, 'Noto Sans Devanagari')
        : tok;
    }
    last = m.index + tok.length;
  }
  if (last < html.length) {
    const seg = html.slice(last);
    const active = [...stack].reverse().find((x) => x !== null) ?? null;
    if (active === 'krutidev') out += krutiDevToUnicode(seg);
    else if (active === 'chanakya') out += chanakyaToUnicode(seg);
    else out += seg;
  }
  return out;
}
