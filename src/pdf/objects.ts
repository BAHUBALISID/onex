/**
 * ONEX — PDF object model.
 *
 * A minimal, serializable representation of PDF objects (per ISO 32000-1
 * §7.3): null, booleans, integers/reals, strings (with the /FlateDecode
 * streams), names, arrays, dictionaries, references, and streams. The
 * parser and writer operate on these values; the optimizer mutates them.
 */

/** Reference to an indirect object: `R` in PDF syntax. */
export interface PdfRef {
  kind: 'ref';
  num: number;
  gen: number;
}

/** A literal string; raw keeps the original bytes (never decoded as text). */
export interface PdfString {
  kind: 'string';
  raw: Buffer;
}

/** A name object (/Foo). `name` is the decoded name without the slash. */
export interface PdfName {
  kind: 'name';
  name: string;
}

export interface PdfStream {
  kind: 'stream';
  dict: PdfDict;
  /** Raw (still encoded) bytes as stored in the file. */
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
  | string // convenience: treated as a text string when written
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
  // PDF text strings default to PDFDocEncoding; UTF-16BE with BOM for non-ASCII.
  const b = Buffer.alloc(2 + s.length * 2);
  b.writeUInt16BE(0xfeff, 0);
  for (let i = 0; i < s.length; i++) b.writeUInt16BE(s.charCodeAt(i), 2 + i * 2);
  return { kind: 'string', raw: b };
}

export function textString(s: string): PdfString {
  // Use UTF-16BE only when the value contains non-latin1 characters.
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

/** Get a dictionary value; looks up "N M R" references to `obj` itself. */
export function dget(d: PdfDict, key: string): PdfObject | undefined {
  return d.map.get(key);
}

/** Get a name value as a JS string, or undefined. */
export function dgetName(d: PdfDict, key: string): string | undefined {
  const v = d.map.get(key);
  return isName(v) ? v.name : undefined;
}

/** Get an array value. */
export function dgetArray(d: PdfDict, key: string): PdfArray | undefined {
  return isArray(d.map.get(key)) ? (d.map.get(key) as PdfArray) : undefined;
}

/** Get a stream from a ref/dict object. */
export function asStream(o: PdfObject | undefined): PdfStream | undefined {
  return isStream(o) ? o : undefined;
}

/** A parsed indirect object: `N 0 obj ... endobj`. */
export interface IndirectObject {
  num: number;
  gen: number;
  object: PdfObject;
  /** Byte offset in the original file, when known. */
  offset?: number;
  /** Object is stored inside an object stream (compressed). */
  inObjStream?: boolean;
}

/** The full parsed document. */
export interface ParsedPdf {
  /** Objects by number (index = object number, may have holes). */
  objects: Map<number, IndirectObject>;
  /** Trailer dictionary. */
  trailer: PdfDict;
  /** Raw file bytes. */
  bytes: Buffer;
  /** Highest object number seen. */
  maxObjNum: number;
  /** startxref offset from the original file. */
  startXref: number;
}

export class PdfFormatError extends Error {}
