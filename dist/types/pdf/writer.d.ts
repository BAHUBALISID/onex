import { type PdfObject, type PdfStream, type ParsedPdf } from './objects.js';
/** Serialize a single object to PDF syntax. */
export declare function serializeObject(obj: PdfObject): string;
export interface WriteOptions {
    /** Pack non-stream objects into object streams (needs PDF 1.5+). Default true. */
    objectStreams?: boolean;
    /** zlib level 0–9. Default 6. */
    compressionLevel?: number;
}
export interface WriteResult {
    bytes: Buffer;
    objectCount: number;
}
/**
 * Serialize a parsed PDF with a modern, compact layout:
 * object streams, recompressed streams, and an xref stream.
 */
export declare function writePdf(parsed: ParsedPdf, opts?: WriteOptions): WriteResult;
/** True when a stream's filter chain is already final binary image data. */
export declare function isPassthroughFilter(stm: PdfStream): boolean;
//# sourceMappingURL=writer.d.ts.map