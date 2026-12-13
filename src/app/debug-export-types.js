// @ts-strict

// Export record types. Actual merged `spans` win over report cuts because report cuts miss seam punctuation.
// `result` is post-cut text and never exports verbatim. `found` offsets index the original although sentences come from the masked view.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').WhyHit} WhyHit */
/** @typedef {import('../core/types.js').ScorchWhy} ScorchWhy */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {{ kind: string, score?: number, removed: string, span: Range, why?: ScorchWhy }} ExportSourceCut */
/** @typedef {{ original: string, result?: string, cuts: ExportSourceCut[], spans?: Range[] }} ExportSourceRecord */
/** @typedef {{ messageIndex: number, swipeIndex: number, record: ExportSourceRecord | null, priorText: string }} ExportItem */
/** @typedef {{ items: ExportItem[], settings: ExportSettings, messages: number }} DebugExportInput */
/** @typedef {Partial<import('../core/types.js').Settings>} ExportSettings */
/** @typedef {{ num: number, kind: string, score?: number, span: Range, why?: ScorchWhy, hits: WhyHit[] }} NumberedCut */
/** @typedef {{ start: number, end: number, kind: 'br' | 'block' | 'inline', name: string, opaque: boolean, close: boolean }} TagPiece */
/** @typedef {{ name: string, start: number, end: number }} HudTag */
/** @typedef {{ messageIndex: number, swipeIndex: number, original: string, found: Sentence[], pieces: TagPiece[], numbered: NumberedCut[], spans: Range[], priorMessages: number[], priorOriginals: Array<string | null>, quotes: ReadonlyArray<ReadonlyRange>, hudTags: HudTag[] }} PreparedReply */
/** @typedef {{ dictionary: Map<string, string>, byKind: Map<string, number>, guardCounts: Map<string, number>, packCounts: Map<string, number>, whole: number, partial: number, repeatGated: number }} Tally */
/** @typedef {{ start: number, text: string }} StreamGroup */

export {}
