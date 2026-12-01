import { SCRIPT_LIST, SCRIPT_RANGES, SCRIPT_NAMES } from "./script-data.js";
const RTL_SCRIPTS = new Set(
  [
    "Arabic",
    "Hebrew",
    "Thaana",
    "Nko",
    "Samaritan",
    "Mandaic",
    "Syriac",
    "Phoenician",
    "Imperial_Aramaic",
    "Nabataean",
    "Palmyrene",
    "Manichaean",
    "Old_Hungarian",
    "Old_Italic",
    "Old_Turkic",
    "Old_North_Arabian",
    "Old_South_Arabian",
    "Cypriot",
    "Adlam",
    "Hanifi_Rohingya",
    "Yezidi",
    "Garay"
  ].filter((s) => SCRIPT_LIST.includes(s))
);
function isRtlScript(script) {
  return RTL_SCRIPTS.has(script);
}
function detectScript(cp) {
  if (cp < 0 || cp > 1114111) return "Unknown";
  if (cp >= 65 && cp <= 90) return "Latin";
  if (cp >= 97 && cp <= 122) return "Latin";
  if (cp >= 48 && cp <= 57) return "Common";
  const t = SCRIPT_RANGES;
  let lo = 0;
  let hi = t.length / 3 - 1;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    const base = mid * 3;
    if (cp < t[base]) hi = mid - 1;
    else if (cp > t[base + 1]) lo = mid + 1;
    else return SCRIPT_LIST[t[base + 2]];
  }
  if (cp >= 768 && cp <= 879 || // combining diacritical marks
  cp >= 6832 && cp <= 6911 || cp >= 7616 && cp <= 7679 || cp >= 8400 && cp <= 8447 || cp >= 65024 && cp <= 65039 || // variation selectors
  cp >= 65056 && cp <= 65071 || cp >= 8204 && cp <= 8205) {
    return "Inherited";
  }
  return "Common";
}
function splitIntoScriptRuns(text) {
  const cps = [...text].map((ch) => ch.codePointAt(0));
  const n = cps.length;
  if (n === 0) return [];
  const raw = new Array(n);
  for (let i = 0; i < n; i++) raw[i] = detectScript(cps[i]);
  const resolved = raw.slice();
  for (let i = 0; i < n; i++) {
    if (raw[i] !== "Common" && raw[i] !== "Inherited") continue;
    let before;
    for (let j = i - 1; j >= 0; j--) {
      if (raw[j] !== "Common" && raw[j] !== "Inherited" && raw[j] !== "Unknown") {
        before = raw[j];
        break;
      }
    }
    let after;
    for (let j = i + 1; j < n; j++) {
      if (raw[j] !== "Common" && raw[j] !== "Inherited" && raw[j] !== "Unknown") {
        after = raw[j];
        break;
      }
    }
    if (before && before === after) resolved[i] = before;
    else if (before && !after) resolved[i] = before;
    else if (!before && after) resolved[i] = after;
  }
  const runs = [];
  let start = 0;
  for (let i = 1; i <= n; i++) {
    if (i === n || resolved[i] !== resolved[start]) {
      const script = resolved[start];
      runs.push({
        script,
        start,
        end: i,
        direction: isRtlScript(script) ? "rtl" : "ltr"
      });
      start = i;
    }
  }
  return runs;
}
function detectScripts(text) {
  const map = /* @__PURE__ */ new Map();
  for (const ch of text) {
    const s = detectScript(ch.codePointAt(0));
    map.set(s, (map.get(s) ?? 0) + 1);
  }
  return map;
}
export {
  SCRIPT_NAMES,
  detectScript,
  detectScripts,
  isRtlScript,
  splitIntoScriptRuns
};
