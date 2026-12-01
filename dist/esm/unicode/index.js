import { detectScript, detectScripts, splitIntoScriptRuns, isRtlScript, SCRIPT_NAMES } from "./scripts.js";
import {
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
  VS16
} from "./emoji.js";
import { analyzeText } from "./diagnostics.js";
export {
  SCRIPT_NAMES,
  VS15,
  VS16,
  analyzeText,
  classifyEmoji,
  detectScript,
  detectScripts,
  findEmoji,
  isEmojiCodePoint,
  isEmojiComponent,
  isEmojiModifierBase,
  isEmojiPresentation,
  isExtendedPictographic,
  isKeycapBase,
  isRegionalIndicator,
  isRtlScript,
  isVariationSelector,
  segmentGraphemes,
  splitIntoScriptRuns
};
