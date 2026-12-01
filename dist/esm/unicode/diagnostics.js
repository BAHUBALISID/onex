import { detectScripts, splitIntoScriptRuns, SCRIPT_NAMES } from "./scripts.js";
import { findEmoji, segmentGraphemes } from "./emoji.js";
function analyzeText(text) {
  const scriptCounts = detectScripts(text);
  const emoji = findEmoji(text);
  const runs = splitIntoScriptRuns(text);
  const graphemes = emoji.length > 0 || /[^\x00-\x7f]/.test(text) ? countGraphemes(text) : [...text].length;
  const scripts = [...scriptCounts.entries()].filter(([s]) => s !== "Common" && s !== "Inherited" && s !== "Unknown").map(([script, charCount]) => ({
    script,
    name: SCRIPT_NAMES[script] ?? script,
    charCount,
    direction: runs.find((r) => r.script === script)?.direction ?? "ltr"
  })).sort((a, b) => b.charCount - a.charCount);
  const directions = new Set(runs.map((r) => r.direction));
  return {
    codePoints: [...text].length,
    graphemes,
    scripts,
    emoji: emoji.map((e) => ({ cluster: e.cluster, kind: e.kind, codePoints: e.codePoints })),
    runs: runs.map((r) => ({ script: r.script, direction: r.direction, text: text.slice(...indexRange(text, r.start, r.end)) })),
    hasMixedDirection: directions.has("ltr") && directions.has("rtl")
  };
}
function countGraphemes(text) {
  return segmentGraphemes(text).length;
}
function indexRange(text, cpStart, cpEnd) {
  let start = 0;
  let i = 0;
  while (i < cpStart) {
    start += text.codePointAt(start) > 65535 ? 2 : 1;
    i++;
  }
  let end = start;
  while (i < cpEnd) {
    end += text.codePointAt(end) > 65535 ? 2 : 1;
    i++;
  }
  return [start, end];
}
export {
  analyzeText
};
