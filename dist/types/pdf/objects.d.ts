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
export type PdfObject = null | boolean | number | string | PdfString | PdfName | PdfRef | PdfArray | PdfDict | PdfStream;
export declare function ref(num: number, gen?: number): PdfRef;
export declare function name(n: string): PdfName;
export declare function str(s: string): PdfString;
export declare function strUtf16(s: string): PdfString;
export declare function textString(s: string): PdfString;
export declare function dict(entries: Record<string, PdfObject> | Map<string, PdfObject>): PdfDict;
export declare function array(items: PdfObject[]): PdfArray;
export declare function isRef(o: PdfObject | undefined): o is PdfRef;
export declare function isStream(o: PdfObject | undefined): o is PdfStream;
export declare function isDict(o: PdfObject | undefined): o is PdfDict;
export declare function isArray(o: PdfObject | undefined): o is PdfArray;
export declare function isName(o: PdfObject | undefined): o is PdfName;
export declare function isString(o: PdfObject | undefined): o is PdfString;
/** Get a dictionary value; looks up "N M R" references to `obj` itself. */
export declare function dget(d: PdfDict, key: string): PdfObject | undefined;
/** Get a name value as a JS string, or undefined. */
export declare function dgetName(d: PdfDict, key: string): string | undefined;
/** Get an array value. */
export declare function dgetArray(d: PdfDict, key: string): PdfArray | undefined;
/** Get a stream from a ref/dict object. */
export declare function asStream(o: PdfObject | undefined): PdfStream | undefined;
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
export declare class PdfFormatError extends Error {
}
//# sourceMappingURL=objects.d.ts.map