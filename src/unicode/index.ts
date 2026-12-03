export { detectScript, detectScripts, splitIntoScriptRuns, isRtlScript, SCRIPT_NAMES } from './scripts.js';
export type { ScriptCode, ScriptRun, ScriptDirection } from './scripts.js';
export {
  segmentGraphemes,
  findEmoji,
  classifyEmoji,
  isEmojiCodePoint,
  isEmojiPresentation,
  isEmojiModifierBase,
  isEmojiComponent,
  isExtendedPictographic,
  isRegionalIndicator,
  isVariationSelector,
  isKeycapBase,
  VS15,
  VS16,
} from './emoji.js';
export type { EmojiSequenceKind, EmojiInfo } from './emoji.js';
export { analyzeText } from './diagnostics.js';
export type { TextDiagnostics, ScriptStats, EmojiStats } from './diagnostics.js';
export { krutiDevToUnicode, chanakyaToUnicode, normalizeLegacyIndicHtml } from './legacy-indic.js';
export type { LegacyFontEncoding } from './legacy-indic.js';
