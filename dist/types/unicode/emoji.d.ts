export declare function isEmojiCodePoint(cp: number): boolean;
export declare function isEmojiPresentation(cp: number): boolean;
export declare function isEmojiModifierBase(cp: number): boolean;
export declare function isEmojiComponent(cp: number): boolean;
export declare function isExtendedPictographic(cp: number): boolean;
export declare function isEmojiModifier(cp: number): boolean;
export declare function isRegionalIndicator(cp: number): boolean;
export declare const VS15 = 65038;
export declare const VS16 = 65039;
export declare function isVariationSelector(cp: number): boolean;
export declare function isKeycapBase(cp: number): boolean;
/** Segment text into extended grapheme clusters (user-perceived characters). */
export declare function segmentGraphemes(text: string): string[];
export type EmojiSequenceKind = 'simple' | 'emoji_text_presentation' | 'emoji_presentation' | 'skin_tone' | 'zwj_sequence' | 'flag' | 'keycap';
export interface EmojiInfo {
    cluster: string;
    kind: EmojiSequenceKind;
    codePoints: number[];
}
export declare function classifyEmoji(cluster: string): EmojiInfo | null;
export declare function findEmoji(text: string): EmojiInfo[];
//# sourceMappingURL=emoji.d.ts.map