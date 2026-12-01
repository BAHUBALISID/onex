import {
  EMOJI_HAS_EMOJI,
  EMOJI_PRESENTATION,
  EMOJI_MODIFIER,
  EMOJI_MODIFIER_BASE,
  EMOJI_COMPONENT,
  EMOJI_EXTPICT,
  GB_CR,
  GB_LF,
  GB_CONTROL,
  GB_EXTEND,
  GB_ZWJ,
  GB_RI,
  GB_PREPEND,
  GB_SPACINGMARK,
  GB_L,
  GB_V,
  GB_T,
  GB_LV,
  GB_LVT,
  GB_EXTPICT
} from "./emoji-data.js";
function inTable(t, cp) {
  let lo = 0;
  let hi = t.length / 2 - 1;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    const base = mid * 2;
    if (cp < t[base]) hi = mid - 1;
    else if (cp > t[base + 1]) lo = mid + 1;
    else return true;
  }
  return false;
}
function isEmojiCodePoint(cp) {
  return inTable(EMOJI_HAS_EMOJI, cp);
}
function isEmojiPresentation(cp) {
  return inTable(EMOJI_PRESENTATION, cp);
}
function isEmojiModifierBase(cp) {
  return inTable(EMOJI_MODIFIER_BASE, cp);
}
function isEmojiComponent(cp) {
  return inTable(EMOJI_COMPONENT, cp);
}
function isExtendedPictographic(cp) {
  return inTable(EMOJI_EXTPICT, cp);
}
function isEmojiModifier(cp) {
  return inTable(EMOJI_MODIFIER, cp);
}
function isRegionalIndicator(cp) {
  return cp >= 127462 && cp <= 127487;
}
const VS15 = 65038;
const VS16 = 65039;
function isVariationSelector(cp) {
  return cp === VS15 || cp === VS16;
}
function isKeycapBase(cp) {
  return cp === 35 || cp === 42 || cp >= 48 && cp <= 57;
}
function isGcb(cp, t) {
  return inTable(t, cp);
}
function segmentGraphemes(text) {
  const cps = [...text].map((c) => c.codePointAt(0));
  const breaks = new Array(cps.length + 1).fill(false);
  breaks[0] = true;
  breaks[cps.length] = true;
  const g = (cp) => ({
    cr: isGcb(cp, GB_CR),
    lf: isGcb(cp, GB_LF),
    ctl: isGcb(cp, GB_CONTROL),
    ext: isGcb(cp, GB_EXTEND),
    zwj: isGcb(cp, GB_ZWJ),
    ri: isGcb(cp, GB_RI),
    pre: isGcb(cp, GB_PREPEND),
    sm: isGcb(cp, GB_SPACINGMARK),
    l: isGcb(cp, GB_L),
    v: isGcb(cp, GB_V),
    t: isGcb(cp, GB_T),
    lv: isGcb(cp, GB_LV),
    lvt: isGcb(cp, GB_LVT),
    pict: isGcb(cp, GB_EXTPICT)
  });
  const props = cps.map(g);
  for (let i = 1; i < cps.length; i++) {
    const p = props[i - 1];
    const c = props[i];
    if (p.cr && c.lf) continue;
    if (p.ctl || p.cr || p.lf) {
      breaks[i] = true;
      continue;
    }
    if (c.ctl || c.cr || c.lf) {
      breaks[i] = true;
      continue;
    }
    if (p.l && (c.l || c.v || c.lv || c.lvt)) continue;
    if ((p.lv || p.v) && (c.v || c.t)) continue;
    if ((p.lvt || p.t) && c.t) continue;
    if (c.ext || c.zwj) continue;
    if (c.sm) continue;
    if (p.pre) continue;
    if (p.zwj && c.pict) {
      let j = i - 2;
      let ok = false;
      while (j >= 0) {
        if (props[j].ext) {
          j--;
          continue;
        }
        if (props[j].pict) ok = true;
        break;
      }
      if (ok) continue;
    }
    if (p.ri && c.ri) {
      let count = 1;
      let j = i - 2;
      while (j >= 0 && props[j].ri) {
        count++;
        j--;
      }
      if (count % 2 === 1) continue;
    }
    breaks[i] = true;
  }
  const clusters = [];
  let start = 0;
  for (let i = 1; i <= cps.length; i++) {
    if (breaks[i]) {
      clusters.push(cps.slice(start, i).map((cp) => String.fromCodePoint(cp)).join(""));
      start = i;
    }
  }
  return clusters;
}
function classifyEmoji(cluster) {
  const cps = [...cluster].map((c) => c.codePointAt(0));
  if (cps.length === 0) return null;
  if (!isEmojiCodePoint(cps[0]) && !isExtendedPictographic(cps[0]) && !isRegionalIndicator(cps[0]) && !isKeycapBase(cps[0])) return null;
  let kind = "simple";
  if (isRegionalIndicator(cps[0])) kind = "flag";
  else if (cps.length === 2 && cps[1] === VS16) kind = "emoji_presentation";
  else if (cps.length === 2 && cps[1] === VS15) kind = "emoji_text_presentation";
  else if (cps.length === 2 && isEmojiModifier(cps[1])) kind = "skin_tone";
  else if (cps.includes(8419)) kind = "keycap";
  else if (cps.some((cp) => cp === 8205)) kind = "zwj_sequence";
  else if (cps.length === 1 && isEmojiPresentation(cps[0])) kind = "emoji_presentation";
  return { cluster, kind, codePoints: cps };
}
function findEmoji(text) {
  const out = [];
  for (const cluster of segmentGraphemes(text)) {
    const info = classifyEmoji(cluster);
    if (info) out.push(info);
  }
  return out;
}
export {
  VS15,
  VS16,
  classifyEmoji,
  findEmoji,
  isEmojiCodePoint,
  isEmojiComponent,
  isEmojiModifier,
  isEmojiModifierBase,
  isEmojiPresentation,
  isExtendedPictographic,
  isKeycapBase,
  isRegionalIndicator,
  isVariationSelector,
  segmentGraphemes
};
