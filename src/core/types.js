// @ts-strict

// Shared lane contracts. One owner so the copies cannot drift again.
/**
 * @typedef {[number, number]} Range
 * @typedef {readonly [number, number]} ReadonlyRange
 * @typedef {Object} Piece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @typedef {Object} ScoredPiece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @property {number} prob
 * @typedef {Object} AnnotatedPiece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @property {string[]} tags UPOS label only; older readings derive through the pos-tags predicates
 * @property {string} lemma
 * @typedef {AnnotatedPiece} ScorchPiece
 * @typedef {Object} Sentence
 * @property {number} start
 * @property {number} end
 * @typedef {Object} Span
 * @property {number} start
 * @property {number} end
 * @typedef {Object} Core
 * @property {number} start
 * @property {number} end
 * @property {number} lead
 * @property {number} trail
 * @typedef {Object} Settings
 * @property {boolean} [enabled] Master toggle; absent counts as on for the direct API.
 * @property {number} threshold
 * @property {number} maxCutFraction
 * @property {boolean} cutSentences
 * @property {boolean} cutTails
 * @property {number} scorchFallback
 * @property {boolean} useDefaultWords
 * @property {string | string[]} customWords
 * @property {readonly string[]} [ignoredKeys] Effective ignore keys in the ignore-store key formats; unset counts as empty.
 * @property {IgnoreMap} [ignoreMap] Global ignore replica; unset counts as empty.
 * @property {string | string[]} [opaqueTags] Explicit effective list (direct API); stored settings use the two fields below instead.
 * @property {boolean} [useDefaultOpaqueTags]
 * @property {string | string[]} [customOpaqueTags]
 * @property {boolean} [scorchOpaque]
 * @property {boolean} [packClerical]
 * @property {boolean} [packLegal]
 * @property {boolean} [packCounting]
 * @property {boolean} [packQuips]
 * @property {boolean} [packMelodrama]
 * @property {boolean} [packBody]
 * @property {boolean} [packErotica]
 * @typedef {Object} ModelDecision
 * @property {'sentence' | 'tail' | 'head' | 'both'} kind
 * @property {number} score
 * @property {Range[]} ranges
 * @typedef {'word' | 'lemma' | 'regex' | 'structural'} MatchSource

 * @typedef {Object} IgnoreEntry
 * @property {boolean} gone
 * @property {number} ts
 * @typedef {Record<string, IgnoreEntry>} IgnoreMap
 * @typedef {Object} Match
 * @property {number} start
 * @property {number} end
 * @property {MatchSource} [source] How the match was found; unset on range-only stand-ins built inside verdicts.
 * @property {string} [entry] Primary ignore key for this match.
 * @property {string} [lemma] Typed piece lemma, present only on lemma matches.
 * @property {'custom' | 'first' | 'repeat'} [tier] Frequency tier resolved for this match; unset on verdict stand-ins.
 * @property {string} [pack] Built-in pack that owns the entry, or `custom`.
 * @property {string} [gateKey] Repeat-gate identity (pack plus entry) for repeat-tier matches.
 * @property {number} [repeatFrom] Index into the priors array whose text first opened the gate for this hit.
 * @typedef {Object} ScorchDecision
 * @property {boolean} whole
 * @property {Range[]} ranges
 * @property {Match[]} matches Contributing matches in registration order.
 * @property {string[]} guards Guard names the decision verdicts raised.
 * @property {number} [fraction] Removed share ratio from the verdict counts; stored whenever counts exist, even when no fraction guard fired.
 * @property {number} [keptPieces] Kept word pieces from the verdict counts.
 * @property {number} [keptContent] Kept content segments from the verdict counts.
 * @typedef {Object} Remnant
 * @property {number} removedPieces
 * @property {number} keptPieces
 * @property {number} keptContent
 * @property {number} fraction Removed share ratio; 0 when the range holds no segments.
 * @property {boolean} fractionHit
 * @typedef {Object} Matcher
 * @property {RegExp} pattern
 * @property {string} [entry] Exact list entry as written; present on regex matchers.
 * @property {MatchSource} source
 * @typedef {Object} WhyHit
 * @property {string} text
 * @property {string} source
 * @property {string} [entry] Primary ignore key that produced this hit.
 * @property {string} [lemma]
 * @property {string} [pack] Pack that owns the entry, or `custom`; unset on legacy stored hits and unclassified matches.
 * @property {number} [repeatFrom] Priors index that opened the frequency gate for this hit; present only on repeat-gated hits.
 * @typedef {Object} ScorchWhy
 * @property {WhyHit[]} hits
 * @property {'partial' | 'whole'} verdict
 * @property {string[]} guards
 * @property {number} [fraction] Removed share ratio; stored whenever verdict counts exist, even when no fraction guard fired.
 * @property {number} [keptPieces] Kept word pieces from the verdict counts.
 * @property {number} [keptContent] Kept content segments from the verdict counts.
 * @typedef {Object} Cut
 * @property {string} kind
 * @property {number} [score]
 * @property {string} removed
 * @property {Range} span
 * @property {ScorchWhy} [why]
 * @typedef {Object} ModelContext
 * @property {string} masked
 * @property {Sentence[]} sentences
 * @property {ReadonlyArray<readonly [number, number]>} statuses
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {string} narration
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @property {ReadonlyArray<readonly [number, number]>} tokenRanges
 * @typedef {Object} ScorchContext
 * @property {string} masked
 * @property {Sentence[]} sentences
 * @property {ReadonlyArray<readonly [number, number]>} labels
 * @property {ReadonlyArray<readonly [number, number]>} opaqueRanges
 * @property {ReadonlyArray<readonly [number, number]>} cappedRanges
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {ReadonlyArray<readonly [number, number]>} statuses
 * @property {Match[]} matches
 * @property {ScorchPiece[]} found
 * @property {number} fallback
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @property {ReadonlyArray<readonly [number, number]>} tokenRanges
 * @property {UdToken[][]} ud UD tokens parallel to `sentences`, rebased to full-text offsets; empty where no parse ran.
 * @typedef {Object} UdToken
 * @property {string} text
 * @property {number} start Character offset in the input text.
 * @property {number} end Character offset in the input text.
 * @property {number} head 0 is root. Any other value is a 1-based token id.
 * @property {string} deprel
 * @property {string} upos
 * @typedef {(texts: string[]) => Promise<UdToken[][]>} UdParse
 * @typedef {((text: string) => Promise<ScoredPiece[]> | ScoredPiece[]) & { batch?: (texts: string[]) => Promise<ScoredPiece[][]>, udParse?: UdParse }} Score
 * @typedef {Object} SwipeInfo
 * @property {Record<string, unknown>} [extra]
 * @typedef {Object} ChatMessage
 * @property {string} mes
 * @property {boolean} [is_user]
 * @property {boolean} [is_system]
 * @property {string[]} [swipes]
 * @property {number} [swipe_id]
 * @property {SwipeInfo[]} [swipe_info]
 * @property {Record<string, unknown>} [extra]
 *
 * Shared state owned by the host entry and passed to the extracted app
 * modules, which read and write fields as `deps.x` and call host-facing
 * helpers through the callback fields.
 * @typedef {Object} RedpenDeps
 * @property {HTMLButtonElement | null} processButton
 * @property {HTMLButtonElement | null} restoreButton
 * @property {HTMLButtonElement | null} exportButton
 * @property {HTMLElement | null} statusEl
 * @property {HTMLElement | null} ticsEl
 * @property {HTMLElement | null} ignoreCountEl
 * @property {HTMLElement | null} ignoreRowsEl
 * @property {HTMLInputElement | null} ignoreInputEl
 * @property {HTMLTextAreaElement | null} wordsEl
 * @property {boolean} batchRunning
 * @property {boolean} batchCancelled
 * @property {boolean} revertRunning
 * @property {boolean} chatChanged
 * @property {number} chatEpoch
 * @property {() => SillyTavernContext} context
 * @property {() => Settings} settings
 * @property {() => Promise<boolean>} trySave
 * @property {(error: unknown, message: string, toastText?: string) => void} reportError
 * @property {() => Promise<Score>} loadedScorer
 * @property {(text: string) => void} setStatus
 * @property {(text: string) => void} errorToast
 * @property {(id: number, message: ChatMessage) => void} renderMessage
 * @property {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 * @property {() => void} refreshCounts
 * @property {() => IgnoreMap} syncIgnoreReplicas
 *
 * @typedef {Object} Tag
 * @property {string} name
 * @property {string} rawName
 * @property {number} start
 * @property {number} openEnd
 * @property {number | null} closeStart
 * @property {number | null} closeEnd
 * @property {number} end
 * @property {boolean} selfClosing
 * @property {boolean} unclosed
 * @property {boolean} opaque
 * @property {boolean} raw
 * @typedef {Object} ScanResult
 * @property {Tag[]} tags
 * @property {Range[]} textRanges
 * @property {Range[]} markupRanges
 * @property {Range[]} opaqueRanges
 * @property {Range[]} rawRanges
 * @property {number} strayCloses Close tags matching no open tag on the stack.
 * @typedef {Object} LanePolicy
 * @property {'model' | 'scorch'} base Which base masking the lane starts from: model blanks opaque contents, scorch blanks them only when scorchOpaque is false.
 * @property {boolean} blankStatuses Blank status lines out of masked.
 * @property {boolean} adjacentQuoteBreaks Turn the gap between adjacent quotes into a sentence break in masked.
 * @property {boolean} guardQuotes Add dialogue ranges to guarded.
 * @property {boolean} guardStatuses Add status ranges to guarded.
 * @property {boolean} labels Compute HUD labels and capped ranges from masked.
 * @property {boolean} narration Blank statuses and dialogue out of masked into narration.
 * @typedef {Object} Lane
 * @property {string} masked
 * @property {string} narration
 * @property {ReadonlyArray<readonly [number, number]>} statuses
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {ReadonlyArray<readonly [number, number]>} labels
 * @property {ReadonlyArray<readonly [number, number]>} cappedRanges
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @property {ReadonlyArray<readonly [number, number]>} tokenRanges
 * @property {ReadonlyArray<readonly [number, number]>} opaqueRanges
 * @property {ReadonlyArray<readonly [number, number]>} skipRanges
 * @typedef {Object} Removal
 * @property {string} text
 * @property {Range[]} dropped
 * @typedef {Object} ParsedMarkup
 * @property {(policy: LanePolicy) => Lane} lane Build the masked lane view for one policy row, cached per row.
 * @typedef {Object} MarkupOptions
 * @property {string | string[]} [opaqueTags]
 * @property {boolean} [scorchOpaque] When false the scorch lane hides opaque contents like the model lane; default false keeps trackers untouched unless opted in.
 * @property {number[]} [cuts] Collapse points in the text where a cut removed content (`pruneEmptyTagsMapped` only): when present, only tags containing a point may prune.
 */

export {}
