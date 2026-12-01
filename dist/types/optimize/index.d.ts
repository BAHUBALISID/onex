import { type ParsedPdf } from '../pdf/objects.js';
export type OptimizationLevel = 'none' | 'fast' | 'balanced' | 'maximum';
export interface OptimizeOptions {
    level?: OptimizationLevel;
    /** Strip the document Info dictionary (title/author/etc.). Default false. */
    stripInfo?: boolean;
    /** Strip XMP metadata stream. Default true for fast+. */
    stripMetadata?: boolean;
}
export interface OptimizeReport {
    originalBytes: number;
    optimizedBytes: number;
    savedBytes: number;
    savedPercent: number;
    objectsBefore: number;
    objectsAfter: number;
    duplicateStreamsRemoved: number;
    streamsRecompressed: number;
    metadataStripped: boolean;
    level: OptimizationLevel;
}
/** Optimize a PDF buffer. Returns the new bytes and a report. */
export declare function optimizePdf(input: Buffer | ParsedPdf, opts?: OptimizeOptions): {
    bytes: Buffer;
    report: OptimizeReport;
};
//# sourceMappingURL=index.d.ts.map