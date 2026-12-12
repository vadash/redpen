// @ts-strict

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').WhyHit} WhyHit */
/** @typedef {import('../core/types.js').ScorchWhy} ScorchWhy */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/**
 * @typedef {Object} ExportSourceCut
 * @property {string} kind
 * @property {number} [score]
 * @property {string} removed
 * @property {Range} span
 * @property {ScorchWhy} [why]
 * @typedef {Object} ExportSourceRecord
 * @property {string} original
 * @property {string} [result] Post-cut text of the recorded swipe; never exported verbatim.
 * @property {ExportSourceCut[]} cuts
 * @property {Range[]} [spans] Actual removed ranges (merged model+scorch spans); preferred remainder omission when present, since report cuts can miss seam punctuation.
 * @typedef {Object} ExportItem
 * @property {number} messageIndex
 * @property {number} swipeIndex
 * @property {ExportSourceRecord | null} record Null on unrecorded messages; contributes nothing.
 * @typedef {Object} DebugExportInput
 * @property {ExportItem[]} items
 * @property {ExportSettings} settings Partial settings allowed: absent fields fall back to engine defaults in the settings line.
 * @property {number} messages Scanned message count, printed as-is.
 * @typedef {Partial<import('../core/types.js').Settings>} ExportSettings
 * @typedef {Object} NumberedCut
 * @property {number} num Global C# in span order per reply, input order across replies.
 * @property {string} kind
 * @property {number} [score]
 * @property {Range} span
 * @property {ScorchWhy} [why]
 * @property {WhyHit[]} hits Deduped why hits in stored order; empty on model cuts.
 * @typedef {Object} TagPiece
 * @property {number} start
 * @property {number} end
 * @property {'br' | 'block' | 'inline'} kind
 * @property {string} name Lowercase tag name.
 * @property {boolean} opaque Whether the tag is opaque (content lane-guarded).
 * @property {boolean} close Whether this piece is the closing tag.
 * @typedef {Object} HudTag
 * @property {string} name
 * @property {number} start Content start (openEnd).
 * @property {number} end Content end (closeStart, or tag end when unclosed).
 * @typedef {Object} PreparedReply
 * @property {number} messageIndex
 * @property {number} swipeIndex
 * @property {string} original
 * @property {Sentence[]} found Sentences of the scorch masked view; offsets are original coordinates.
 * @property {TagPiece[]} pieces Tag byte ranges of the original, in offset order.
 * @property {NumberedCut[]} numbered Cuts in span order with global numbers assigned.
 * @property {Range[]} spans Actual removed ranges; empty on legacy records without spans.
 * @property {number[]} priorMessages Message indexes of the five-prior window, oldest first.
 * @property {Array<string | null>} priorOriginals Recorded originals of the priors window, parallel to priorMessages; null where the prior item carries no record.
 * @property {HudTag[]} hudTags Opaque tag content ranges by tag name.
 * @typedef {Object} Tally
 * @property {Map<string, string>} dictionary Patterns used at least twice, Pn in first-use order.
 * @property {Map<string, number>} byKind
 * @property {Map<string, number>} guardCounts
 * @property {Map<string, number>} packCounts Distinct pack per cut.
 * @property {number} whole Scorch whole verdicts.
 * @property {number} partial Scorch partial verdicts.
 * @property {number} repeatGated Cuts carrying at least one repeat-gated hit.
 */

export {}
