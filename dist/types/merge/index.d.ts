export interface MergeOptions {
    /** Title for the merged document Info dictionary. */
    title?: string;
}
export interface MergeResult {
    bytes: Buffer;
    pageCount: number;
    documentCount: number;
}
/**
 * Merge PDF buffers. Pages appear in argument order.
 */
export declare function mergePdfs(inputs: Buffer[], opts?: MergeOptions): MergeResult;
//# sourceMappingURL=index.d.ts.map