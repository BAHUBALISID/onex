import { type PdfDict, type PdfObject, type ParsedPdf } from './objects.js';
export declare class PdfFormatError extends Error {
}
export declare class Lexer {
    buf: Buffer;
    pos: number;
    constructor(buf: Buffer, pos?: number);
    peekByte(): number;
    readByte(): number;
    skipWhitespace(): void;
    skipWsAndComments(): void;
    /** Read a token: '/Name', '<<', '>>', single delimiters, or regular words. */
    readToken(): string | null;
    /** Expect a specific token, throwing on mismatch. */
    expect(tok: string): void;
}
/** Parse one PDF object at the lexer position. */
export declare function parseObject(lex: Lexer, level?: number): PdfObject;
/** Apply a filter chain (with per-filter decode parms) to raw stream bytes. */
export declare function decodeStream(raw: Buffer, d: PdfDict): Buffer;
/** Parse a complete PDF file. */
export declare function parsePdf(buf: Buffer): ParsedPdf;
/** Resolve an object that may sit behind one or more references. */
export declare function deref(parsed: ParsedPdf, obj: PdfObject | undefined): PdfObject | undefined;
/** Decode a stream object's data (following refs). */
export declare function getStreamData(parsed: ParsedPdf, obj: PdfObject | undefined): Buffer | undefined;
//# sourceMappingURL=parser.d.ts.map