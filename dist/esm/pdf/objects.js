function ref(num, gen = 0) {
  return { kind: "ref", num, gen };
}
function name(n) {
  return { kind: "name", name: n };
}
function str(s) {
  return { kind: "string", raw: Buffer.from(s, "latin1") };
}
function strUtf16(s) {
  const b = Buffer.alloc(2 + s.length * 2);
  b.writeUInt16BE(65279, 0);
  for (let i = 0; i < s.length; i++) b.writeUInt16BE(s.charCodeAt(i), 2 + i * 2);
  return { kind: "string", raw: b };
}
function textString(s) {
  if (/^[\x00-\xff]*$/.test(s)) return str(s);
  return strUtf16(s);
}
function dict(entries) {
  const map = entries instanceof Map ? entries : new Map(Object.entries(entries));
  return { kind: "dict", map };
}
function array(items) {
  return { kind: "array", items };
}
function isRef(o) {
  return !!o && typeof o === "object" && o.kind === "ref";
}
function isStream(o) {
  return !!o && typeof o === "object" && o.kind === "stream";
}
function isDict(o) {
  return !!o && typeof o === "object" && o.kind === "dict";
}
function isArray(o) {
  return !!o && typeof o === "object" && o.kind === "array";
}
function isName(o) {
  return !!o && typeof o === "object" && o.kind === "name";
}
function isString(o) {
  return !!o && typeof o === "object" && o.kind === "string";
}
function dget(d, key) {
  return d.map.get(key);
}
function dgetName(d, key) {
  const v = d.map.get(key);
  return isName(v) ? v.name : void 0;
}
function dgetArray(d, key) {
  return isArray(d.map.get(key)) ? d.map.get(key) : void 0;
}
function asStream(o) {
  return isStream(o) ? o : void 0;
}
class PdfFormatError extends Error {
}
export {
  PdfFormatError,
  array,
  asStream,
  dget,
  dgetArray,
  dgetName,
  dict,
  isArray,
  isDict,
  isName,
  isRef,
  isStream,
  isString,
  name,
  ref,
  str,
  strUtf16,
  textString
};
