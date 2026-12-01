/**
 * ONEX — PDF inspection and text extraction.
 *
 * `inspectPdf` walks the document structure (catalog → pages → resources)
 * and reports pages, fonts, images, and sizes.
 *
 * `extractText` decodes content streams and reconstructs text from
 * Tj/TJ/'/" operators, resolving ToUnicode CMaps for non-ASCII fonts —
 * the same mechanism pdftotext uses, implemented locally so ONEX can
 * verify text integrity without external tools.
 */
import { type ParsedPdf } from '../pdf/objects.js';
import { parsePdf, decodeStream, deref, getStreamData } from '../pdf/parser.js';
export interface FontEntry {
    baseName: string;
    subtype: string;
    embedded: boolean;
    subset: boolean;
    toUnicode: boolean;
    type3: boolean;
}
export interface ImageEntry {
    width: number;
    height: number;
    filter: string;
    colorSpace: string;
    bytes: number;
}
export interface PageEntry {
    number: number;
    width: number;
    height: number;
    rotation: number;
    textLength: number;
}
export interface PdfInspection {
    pageCount: number;
    pdfVersion: string;
    pageSize: {
        width: number;
        height: number;
    } | null;
    fileSize: number;
    objects: number;
    streams: number;
    fonts: FontEntry[];
    images: ImageEntry[];
    pages: PageEntry[];
    metadata: Record<string, string>;
    encrypted: boolean;
    hasXrefStream: boolean;
    hasObjectStreams: boolean;
}
/** Inspect a PDF buffer (or pre-parsed document). */
export declare function inspectPdf(input: Buffer | ParsedPdf): PdfInspection;
/** Decode a PDF text string (PDFDocEncoding or UTF-16BE with BOM). */
export declare function decodePdfText(raw: Buffer): string;
/** Extract text from a parsed PDF, one string per page. */
export declare function extractText(input: Buffer | ParsedPdf): string[];
/**
 * Normalize extracted text for comparison with source text: NFKC folds
 * Arabic/Indic presentation forms to logical code points, and all
 * whitespace is removed so glyph-run splits cannot break matching.
 */
export declare function normalizeForCompare(text: string): string;
/** Structural validation result. */
export interface ValidationIssue {
    level: 'error' | 'warning' | 'info';
    message: string;
}
export interface ValidationResult {
    valid: boolean;
    errors: number;
    warnings: number;
    issues: ValidationIssue[];
}
export declare function validatePdf(input: Buffer | ParsedPdf): ValidationResult;
export { parsePdf, decodeStream, deref, getStreamData };
//# sourceMappingURL=index.d.ts.map