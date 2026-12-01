export interface PdfRef {
  kind: 'ref';
  num: number;
  gen: number;
}

export interface PdfString {
  kind: 'string';
  raw: Buffer;
}

export interface PdfName {
  kind: 'name';
  name: string;
}

export interface PdfStream {
  kind: 'stream';
  dict: PdfDict;
  raw: Buffer;
}

export interface PdfDict {
  kind: 'dict';
  map: Map<string, PdfObject>;
}

export interface PdfArray {
  kind: 'array';
  items: PdfObject[];
}

export type PdfObject =
  | null
  | boolean
  | number
  | string
  | PdfString
  | PdfName
  | PdfRef
  | PdfArray
  | PdfDict
  | PdfStream;

export function ref(num: number, gen = 0): PdfRef {
  return { kind: 'ref', num, gen };
}

export function name(n: string): PdfName {
  return { kind: 'name', name: n };
}

export function str(s: string): PdfString {
  return { kind: 'string', raw: Buffer.from(s, 'latin1') };
}

export function strUtf16(s: string): PdfString {
  const b = Buffer.alloc(2 + s.length * 2);
  b.writeUInt16BE(0xfeff, 0);
  for (let i = 0; i < s.length; i++) b.writeUInt16BE(s.charCodeAt(i), 2 + i * 2);
  return { kind: 'string', raw: b };
}

export function textString(s: string): PdfString {
  if (/^[\x00-\xff]*$/.test(s)) return str(s);
  return strUtf16(s);
}

export function dict(entries: Record<string, PdfObject> | Map<string, PdfObject>): PdfDict {
  const map = entries instanceof Map ? entries : new Map(Object.entries(entries));
  return { kind: 'dict', map };
}

export function array(items: PdfObject[]): PdfArray {
  return { kind: 'array', items };
}

export function isRef(o: PdfObject | undefined): o is PdfRef {
  return !!o && typeof o === 'object' && (o as PdfRef).kind === 'ref';
}

export function isStream(o: PdfObject | undefined): o is PdfStream {
  return !!o && typeof o === 'object' && (o as PdfStream).kind === 'stream';
}

export function isDict(o: PdfObject | undefined): o is PdfDict {
  return !!o && typeof o === 'object' && (o as PdfDict).kind === 'dict';
}

export function isArray(o: PdfObject | undefined): o is PdfArray {
  return !!o && typeof o === 'object' && (o as PdfArray).kind === 'array';
}

export function isName(o: PdfObject | undefined): o is PdfName {
  return !!o && typeof o === 'object' && (o as PdfName).kind === 'name';
}

export function isString(o: PdfObject | undefined): o is PdfString {
  return !!o && typeof o === 'object' && (o as PdfString).kind === 'string';
}

export function dget(d: PdfDict, key: string): PdfObject | undefined {
  return d.map.get(key);
}

export function dgetName(d: PdfDict, key: string): string | undefined {
  const v = d.map.get(key);
  return isName(v) ? v.name : undefined;
}

export function dgetArray(d: PdfDict, key: string): PdfArray | undefined {
  return isArray(d.map.get(key)) ? (d.map.get(key) as PdfArray) : undefined;
}

export function asStream(o: PdfObject | undefined): PdfStream | undefined {
  return isStream(o) ? o : undefined;
}

export interface IndirectObject {
  num: number;
  gen: number;
  object: PdfObject;
  offset?: number;
  inObjStream?: boolean;
}

export interface ParsedPdf {
  objects: Map<number, IndirectObject>;
  trailer: PdfDict;
  bytes: Buffer;
  maxObjNum: number;
  startXref: number;
}

export class PdfFormatError extends Error {}
