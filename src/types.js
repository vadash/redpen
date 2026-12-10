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
 * @typedef {Object} ScorchPiece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @property {string[]} tags
 * @property {string} lemma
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
 * @property {number} threshold
 * @property {number} maxCutFraction
 * @property {boolean} cutSentences
 * @property {boolean} cutTails
 * @property {number} scorchFallback
 * @property {boolean} useDefaultWords
 * @property {string | string[]} customWords
 * @property {string | string[]} opaqueTags
 * @property {boolean} [scorchOpaque]
 * @property {boolean} [packQuotes]
 * @property {boolean} [packBody]
 * @property {boolean} [packErotica]
 * @property {boolean} [packAggressive]
 * @typedef {Object} ModelDecision
 * @property {'sentence' | 'tail' | 'head' | 'both'} kind
 * @property {number} score
 * @property {Range[]} ranges
 * @typedef {'word' | 'lemma' | 'regex' | 'structural'} MatchSource
 * @typedef {Object} Match
 * @property {number} start
 * @property {number} end
 * @property {MatchSource} [source] How the match was found; unset on range-only stand-ins built inside verdicts.
 * @property {string} [lemma] Typed piece lemma, present only on lemma matches.
 * @typedef {Object} ScorchDecision
 * @property {boolean} whole
 * @property {Range[]} ranges
 * @property {Match[]} matches Contributing matches in registration order.
 * @property {string[]} guards Guard names the decision verdicts raised.
 * @typedef {Object} Remnant
 * @property {number} removedPieces
 * @property {number} keptPieces
 * @property {number} keptContent
 * @property {boolean} fractionHit
 * @typedef {Object} PartialVerdict
 * @property {Remnant} counts Kept pieces, kept content, and removed share.
 * @property {boolean} commaTrim Whether the cut trims a comma-led clause that stays partial.
 * @property {boolean} below Whether the remnant drops below the kept-word or content-word floors.
 * @property {boolean} dangling Whether the cut strands a dangling function word.
 * @property {boolean} verbStranded Whether the cut deletes a verb between its subject and object.
 * @property {boolean} falls Quote verdict: the removed fraction, floor, or dangling check fails on the quote alone.
 * @property {boolean} remainderFails Remainder verdict: the sentence remnant after fallen quotes is no sentence at all.
 * @property {boolean} whole Sentence verdict: the removed share passes the fallback fraction (a comma-clause trim exempted), or the remnant fails a floor, dangles, or strands a verb.
 * @typedef {Object} Matcher
 * @property {RegExp} pattern
 * @property {MatchSource} source
 * @typedef {Object} WhyHit
 * @property {string} text
 * @property {string} source
 * @property {string} [lemma]
 * @typedef {Object} ScorchWhy
 * @property {WhyHit[]} hits
 * @property {'partial' | 'whole'} verdict
 * @property {string[]} guards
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
 * @property {Match[]} matches
 * @property {ScorchPiece[]} found
 * @property {number} fallback
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @property {ReadonlyArray<readonly [number, number]>} tokenRanges
 * @typedef {ModelContext | ScorchContext} LaneContext
 * @typedef {ModelDecision | ScorchDecision} Decision
 * @typedef {Object} Lane
 * @property {(text: string, settings: Settings) => LaneContext | null | Promise<LaneContext | null>} context
 * @property {(sentence: Sentence, context: LaneContext, settings: Settings) => Promise<Decision | Decision[] | null> | Decision | Decision[] | null} decide
 * @typedef {((text: string) => Promise<ScoredPiece[]> | ScoredPiece[]) & { batch?: (texts: string[]) => Promise<ScoredPiece[][]> }} Score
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
 */

export {}
