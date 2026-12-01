/**
 * Unicode module tests: script detection, grapheme segmentation, emoji
 * classification, bidi run detection. All against generated Unicode 16 data.
 */
import { describe, expect, it } from 'vitest';
import {
  detectScript,
  detectScripts,
  splitIntoScriptRuns,
  isRtlScript,
  segmentGraphemes,
  findEmoji,
  classifyEmoji,
  analyzeText,
} from '../src/unicode/index.js';

describe('script detection', () => {
  it('detects Latin, Devanagari, Arabic, CJK', () => {
    expect(detectScript('A'.codePointAt(0)!)).toBe('Latin');
    expect(detectScript('क'.codePointAt(0)!)).toBe('Devanagari');
    expect(detectScript('م'.codePointAt(0)!)).toBe('Arabic');
    expect(detectScript('中'.codePointAt(0)!)).toBe('Han');
    expect(detectScript('あ'.codePointAt(0)!)).toBe('Hiragana');
    expect(detectScript('한'.codePointAt(0)!)).toBe('Hangul');
    expect(detectScript('א'.codePointAt(0)!)).toBe('Hebrew');
    expect(detectScript('ก'.codePointAt(0)!)).toBe('Thai');
    expect(detectScript('₹'.codePointAt(0)!)).toBe('Common');
  });

  it('detects every script named in the product requirements', () => {
    const samples: Array<[string, string]> = [
      ['क', 'Devanagari'], // Hindi/Marathi/Nepali
      ['A', 'Latin'], // English
      ['م', 'Arabic'], // Arabic/Urdu/Persian
      ['আ', 'Bengali'], // Bengali
      ['க', 'Tamil'],
      ['క', 'Telugu'],
      ['ಕ', 'Kannada'],
      ['ക', 'Malayalam'],
      ['ક', 'Gujarati'],
      ['ਕ', 'Gurmukhi'], // Punjabi
      ['ก', 'Thai'],
      ['ע', 'Hebrew'],
      ['α', 'Greek'],
      ['я', 'Cyrillic'],
      ['中', 'Han'], // Chinese/Japanese Kanji
      ['あ', 'Hiragana'],
      ['ア', 'Katakana'],
      ['한', 'Hangul'],
      ['ገ', 'Ethiopic'], // African scripts
      ['Ꮳ', 'Cherokee'],
      ['ᐁ', 'Canadian_Aboriginal'],
    ];
    for (const [ch, script] of samples) {
      expect(detectScript(ch.codePointAt(0)!), `U+${ch.codePointAt(0)!.toString(16)} ${ch}`).toBe(script);
    }
  });

  it('reports per-script counts', () => {
    const counts = detectScripts('कख A م');
    expect(counts.get('Devanagari')).toBe(2);
    expect(counts.get('Latin')).toBe(1);
    expect(counts.get('Arabic')).toBe(1);
  });

  it('marks Arabic, Hebrew, Thaana as RTL', () => {
    expect(isRtlScript('Arabic')).toBe(true);
    expect(isRtlScript('Hebrew')).toBe(true);
    expect(isRtlScript('Latin')).toBe(false);
    expect(isRtlScript('Devanagari')).toBe(false);
  });

  it('splits mixed text into script runs with resolved direction', () => {
    const runs = splitIntoScriptRuns('Hello कख ممر World');
    expect(runs.length).toBeGreaterThanOrEqual(4);
    const arabicRun = runs.find((r) => r.script === 'Arabic');
    expect(arabicRun?.direction).toBe('rtl');
    const latinRun = runs.find((r) => r.script === 'Latin');
    expect(latinRun?.direction).toBe('ltr');
    // common chars between same-script neighbours resolve to that script
    const mixed = splitIntoScriptRuns('क १२३ क');
    expect(mixed.every((r) => r.script === 'Devanagari')).toBe(true);
  });
});

describe('grapheme segmentation (UAX #29)', () => {
  it('treats ASCII as one cluster per char', () => {
    expect(segmentGraphemes('abc')).toEqual(['a', 'b', 'c']);
  });

  it('keeps Devanagari clusters together', () => {
    // क + ा is one user-perceived character
    const g = segmentGraphemes('का');
    expect(g.length).toBe(1);
    // NOTE: क्ष is 2 extended grapheme clusters (virama does not merge in UAX #29);
    // shaping engines join it visually, but it is 2 clusters by definition.
    expect(segmentGraphemes('क्ष').length).toBe(2);
  });

  it('splits emoji ZWJ sequences into single clusters', () => {
    expect(segmentGraphemes('👨‍👩‍👧‍👦')).toHaveLength(1);
    expect(segmentGraphemes('🏳️‍🌈')).toHaveLength(1);
  });

  it('pairs regional indicators into flag clusters', () => {
    expect(segmentGraphemes('🇮🇳')).toHaveLength(1);
    expect(segmentGraphemes('🇮🇳🇺🇸')).toHaveLength(2);
  });

  it('keeps skin-tone modifiers attached', () => {
    expect(segmentGraphemes('👍🏽')).toHaveLength(1);
  });

  it('keeps keycap sequences together', () => {
    expect(segmentGraphemes('3️⃣')).toHaveLength(1);
  });

  it('handles combining marks and variation selectors', () => {
    // e + combining acute
    expect(segmentGraphemes('e\u0301')).toHaveLength(1);
    // ❤ + VS16
    expect(segmentGraphemes('❤️')).toHaveLength(1);
  });

  it('separates CJK and emoji correctly in mixed text', () => {
    const g = segmentGraphemes('こんにちは😀世界');
    expect(g.filter((x) => x === '😀')).toHaveLength(1);
    expect(g.length).toBe(8);
  });
});

describe('emoji classification', () => {
  it('classifies simple emoji', () => {
    const info = classifyEmoji('😀');
    expect(info?.kind).toBe('emoji_presentation');
  });

  it('classifies ZWJ family sequences', () => {
    const info = classifyEmoji('👨‍👩‍👧‍👦');
    expect(info?.kind).toBe('zwj_sequence');
  });

  it('classifies flags', () => {
    const info = classifyEmoji('🇮🇳');
    expect(info?.kind).toBe('flag');
  });

  it('classifies skin tones', () => {
    const info = classifyEmoji('👍🏽');
    expect(info?.kind).toBe('skin_tone');
  });

  it('classifies keycaps', () => {
    const info = classifyEmoji('3️⃣');
    expect(info?.kind).toBe('keycap');
  });

  it('finds all emoji in mixed text', () => {
    const found = findEmoji('a 😀 b 👨‍👩‍👧‍👦 c 🇮🇳 d ❤️');
    expect(found).toHaveLength(4);
  });

  it('returns null for plain text', () => {
    expect(classifyEmoji('A')).toBeNull();
    expect(classifyEmoji('क')).toBeNull();
  });
});

describe('text diagnostics', () => {
  it('analyzes the ONEX showcase string', () => {
    const d = analyzeText('माँ गायत्री ज्वेलर्स — Invoice ₹१२,३४५.५० — مرحبا — こんにちは — 😀');
    const scriptNames = d.scripts.map((s) => s.script);
    expect(scriptNames).toContain('Devanagari');
    expect(scriptNames).toContain('Latin');
    expect(scriptNames).toContain('Arabic');
    expect(scriptNames).toContain('Hiragana');
    expect(d.emoji.length).toBeGreaterThanOrEqual(1);
    expect(d.hasMixedDirection).toBe(true);
    expect(d.graphemes).toBeGreaterThan(0);
  });

  it('counts code points vs graphemes differently for emoji text', () => {
    const d = analyzeText('👨‍👩‍👧‍👦');
    // 4 emoji + 3 ZWJ code points, but ONE grapheme cluster
    expect(d.codePoints).toBe(7); // 4 emoji + 3 ZWJ
    expect(d.graphemes).toBe(1);
  });
});
