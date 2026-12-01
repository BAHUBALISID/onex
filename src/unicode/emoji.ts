/**
 * ONEX — Emoji detection and grapheme cluster segmentation.
 * Implements extended grapheme cluster boundaries (UAX #29 GB1–GB999) over
 * per-property tables generated from Unicode 16.0 data, plus emoji
 * sequence classification (ZWJ, flags, skin tones, keycaps).
 */
import {
  EMOJI_HAS_EMOJI, EMOJI_PRESENTATION, EMOJI_MODIFIER, EMOJI_MODIFIER_BASE,
  EMOJI_COMPONENT, EMOJI_EXTPICT,
  GB_CR, GB_LF, GB_CONTROL, GB_EXTEND, GB_ZWJ, GB_RI, GB_PREPEND,
  GB_SPACINGMARK, GB_L, GB_V, GB_T, GB_LV, GB_LVT, GB_EXTPICT,
} from './emoji-data.js';

/** Binary search a flat [lo,hi,lo,hi,...] pair table. */
function inTable(t: readonly number[], cp: number): boolean {
  let lo = 0;
  let hi = t.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const base = mid * 2;
    if (cp < t[base]) hi = mid - 1;
    else if (cp > t[base + 1]) lo = mid + 1;
    else return true;
  }
  return false;
}

export function isEmojiCodePoint(cp: number): boolean { return inTable(EMOJI_HAS_EMOJI, cp); }
export function isEmojiPresentation(cp: number): boolean { return inTable(EMOJI_PRESENTATION, cp); }
export function isEmojiModifierBase(cp: number): boolean { return inTable(EMOJI_MODIFIER_BASE, cp); }
export function isEmojiComponent(cp: number): boolean { return inTable(EMOJI_COMPONENT, cp); }
export function isExtendedPictographic(cp: number): boolean { return inTable(EMOJI_EXTPICT, cp); }
export function isEmojiModifier(cp: number): boolean { return inTable(EMOJI_MODIFIER, cp); }
export function isRegionalIndicator(cp: number): boolean { return cp >= 0x1f1e6 && cp <= 0x1f1ff; }

export const VS15 = 0xfe0e;
export const VS16 = 0xfe0f;
export function isVariationSelector(cp: number): boolean { return cp === VS15 || cp === VS16; }
export function isKeycapBase(cp: number): boolean { return cp === 0x23 || cp === 0x2a || (cp >= 0x30 && cp <= 0x39); }

function isGcb(cp: number, t: readonly number[]): boolean { return inTable(t, cp); }

/** Segment text into extended grapheme clusters (user-perceived characters). */
export function segmentGraphemes(text: string): string[] {
  const cps = [...text].map((c) => c.codePointAt(0)!);
  const breaks: boolean[] = new Array(cps.length + 1).fill(false);
  breaks[0] = true;
  breaks[cps.length] = true;
  const g = (cp: number) => ({
    cr: isGcb(cp, GB_CR), lf: isGcb(cp, GB_LF), ctl: isGcb(cp, GB_CONTROL),
    ext: isGcb(cp, GB_EXTEND), zwj: isGcb(cp, GB_ZWJ), ri: isGcb(cp, GB_RI),
    pre: isGcb(cp, GB_PREPEND), sm: isGcb(cp, GB_SPACINGMARK),
    l: isGcb(cp, GB_L), v: isGcb(cp, GB_V), t: isGcb(cp, GB_T),
    lv: isGcb(cp, GB_LV), lvt: isGcb(cp, GB_LVT), pict: isGcb(cp, GB_EXTPICT),
  });
  const props = cps.map(g);
  for (let i = 1; i < cps.length; i++) {
    const p = props[i - 1];
    const c = props[i];
    if (p.cr && c.lf) continue; // GB3
    if (p.ctl || p.cr || p.lf) { breaks[i] = true; continue; } // GB4
    if (c.ctl || c.cr || c.lf) { breaks[i] = true; continue; } // GB5
    if (p.l && (c.l || c.v || c.lv || c.lvt)) continue; // GB6
    if ((p.lv || p.v) && (c.v || c.t)) continue; // GB7
    if ((p.lvt || p.t) && c.t) continue; // GB8
    if (c.ext || c.zwj) continue; // GB9
    if (c.sm) continue; // GB9a
    if (p.pre) continue; // GB9b
    if (p.zwj && c.pict) { // GB11: ExtPict Extend* ZWJ x ExtPict
      let j = i - 2;
      let ok = false;
      while (j >= 0) {
        if (props[j].ext) { j--; continue; }
        if (props[j].pict) ok = true;
        break;
      }
      if (ok) continue;
    }
    if (p.ri && c.ri) { // GB12/13: pair RIs
      let count = 1;
      let j = i - 2;
      while (j >= 0 && props[j].ri) { count++; j--; }
      if (count % 2 === 1) continue;
    }
    breaks[i] = true; // GB999
  }
  const clusters: string[] = [];
  let start = 0;
  for (let i = 1; i <= cps.length; i++) {
    if (breaks[i]) {
      clusters.push(cps.slice(start, i).map((cp) => String.fromCodePoint(cp)).join(''));
      start = i;
    }
  }
  return clusters;
}

export type EmojiSequenceKind =
  | 'simple' | 'emoji_text_presentation' | 'emoji_presentation'
  | 'skin_tone' | 'zwj_sequence' | 'flag' | 'keycap';

export interface EmojiInfo { cluster: string; kind: EmojiSequenceKind; codePoints: number[]; }

export function classifyEmoji(cluster: string): EmojiInfo | null {
  const cps = [...cluster].map((c) => c.codePointAt(0)!);
  if (cps.length === 0) return null;
  if (!isEmojiCodePoint(cps[0]) && !isExtendedPictographic(cps[0]) && !isRegionalIndicator(cps[0]) && !isKeycapBase(cps[0])) return null;
  let kind: EmojiSequenceKind = 'simple';
  if (isRegionalIndicator(cps[0])) kind = 'flag';
  else if (cps.length === 2 && cps[1] === VS16) kind = 'emoji_presentation';
  else if (cps.length === 2 && cps[1] === VS15) kind = 'emoji_text_presentation';
  else if (cps.length === 2 && isEmojiModifier(cps[1])) kind = 'skin_tone';
  else if (cps.includes(0x20e3)) kind = 'keycap';
  else if (cps.some((cp) => cp === 0x200d)) kind = 'zwj_sequence';
  else if (cps.length === 1 && isEmojiPresentation(cps[0])) kind = 'emoji_presentation';
  return { cluster, kind, codePoints: cps };
}

export function findEmoji(text: string): EmojiInfo[] {
  const out: EmojiInfo[] = [];
  for (const cluster of segmentGraphemes(text)) {
    const info = classifyEmoji(cluster);
    if (info) out.push(info);
  }
  return out;
}
