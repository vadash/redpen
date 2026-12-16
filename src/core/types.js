// @ts-strict

// Shared lane contracts.
/** @typedef {[number, number]} Range */
/** @typedef {readonly [number, number]} ReadonlyRange */
/** @typedef {{ text: string, start: number, end: number, word: boolean }} Piece */
/** @typedef {{ text: string, start: number, end: number, word: boolean, prob: number }} ScoredPiece */
/** @typedef {{ text: string, start: number, end: number, word: boolean, tags: string[], lemma: string, rawLemma?: string }} AnnotatedPiece */
/** @typedef {AnnotatedPiece} ScorchPiece */
/** @typedef {{ start: number, end: number }} Sentence */
/** @typedef {{ start: number, end: number }} Span */
/** @typedef {{ start: number, end: number, lead: number, trail: number }} Core */
/** @typedef {{ id: string, text: string, vector: string }} CustomPrototype */
/** @typedef {{ lawyermaxxing: number, counting_bookkeeping: number, meta_commentary: number, body_tic: number, spoken_slop: number }} SlopHeadProbs */
/** @typedef {{ enabled?: boolean, threshold: number, maxCutFraction: number, scorchFallback: number, useDefaultWords: boolean, customWords: string | string[], customPrototypes?: readonly CustomPrototype[], ignoredKeys?: readonly string[], ignoreMap?: IgnoreMap, opaqueTags?: string | string[], useDefaultOpaqueTags?: boolean, customOpaqueTags?: string | string[], scorchOpaque?: boolean, cleanTrackers?: boolean, protectSceneProps?: boolean, packClerical?: boolean, packLegal?: boolean, packCounting?: boolean, packQuips?: boolean, packMelodrama?: boolean, packBody?: boolean, packErotica?: boolean, ticExclusions?: readonly string[], alternateSwipes?: readonly string[], extendedPriors?: readonly string[] }} Settings User, alternate and extended-prior text are transient cut context. */
/** @typedef {{ kind: 'sentence' | 'tail' | 'head' | 'middle' | 'both', score: number, ranges: Range[] }} ModelDecision */
/** @typedef {{ near: { text: string, score: number }[], gated: string[], grammar: string[], budget: string[], guards?: Record<string, number> }} CutAudit */
/** @typedef {'word' | 'lemma' | 'regex' | 'structural'} MatchSource */
/** @typedef {{ gone: boolean, ts: number }} IgnoreEntry */
/** @typedef {Record<string, IgnoreEntry>} IgnoreMap */
/** @typedef {{ start: number, end: number, source?: MatchSource, entry?: string, lemma?: string, tier?: 'custom' | 'first' | 'repeat', pack?: string, gateKey?: string, safeTrim?: boolean, repeatFrom?: number, repeatInReply?: boolean, repeatSwipes?: number }} Match source and tier stay unset on range-only stand-ins inside verdicts. */
/** @typedef {{ whole: boolean, ranges: Range[], matches: Match[], guards: string[], fraction?: number, keptPieces?: number, keptContent?: number }} ScorchDecision */
/** @typedef {{ removedPieces: number, keptPieces: number, keptContent: number, fraction: number, fractionHit: boolean }} Remnant */
/** @typedef {{ pattern: RegExp, entry?: string, source: MatchSource }} Matcher */
/** @typedef {{ text: string, source: string, entry?: string, lemma?: string, pack?: string, repeatFrom?: number, repeatInReply?: boolean, repeatSwipes?: number }} WhyHit */
/** @typedef {{ hits: WhyHit[], verdict: 'partial' | 'whole', guards: string[], fraction?: number, keptPieces?: number, keptContent?: number }} ScorchWhy */
/** @typedef {{ kind: string, score?: number, removed: string, span: Range, why?: ScorchWhy }} Cut */
/** @typedef {{ masked: string, sentences: Sentence[], statuses: ReadonlyArray<readonly [number, number]>, quotes: ReadonlyArray<readonly [number, number]>, narration: string, guarded: ReadonlyArray<readonly [number, number]>, tokenRanges: ReadonlyArray<readonly [number, number]> }} ModelContext */
/** @typedef {{ masked: string, sentences: Sentence[], labels: ReadonlyArray<readonly [number, number]>, opaqueRanges: ReadonlyArray<readonly [number, number]>, cappedRanges: ReadonlyArray<readonly [number, number]>, quotes: ReadonlyArray<readonly [number, number]>, statuses: ReadonlyArray<readonly [number, number]>, matches: Match[], found: ScorchPiece[], fallback: number, guarded: ReadonlyArray<readonly [number, number]>, tokenRanges: ReadonlyArray<readonly [number, number]>, ud: UdToken[][], chatBodies: ReadonlyArray<ReadonlyRange>, protectSceneProps?: boolean }} ScorchContext */
/** @typedef {{ text: string, start: number, end: number, head: number, deprel: string, upos: string }} UdToken head 0 is the root; any other value is a 1-based token id. */
/** @typedef {((texts: string[]) => Promise<UdToken[][]>) & { embed?: (texts: string[]) => Promise<Float32Array[]> }} UdParse */
/** @typedef {((text: string) => Promise<ScoredPiece[]> | ScoredPiece[]) & { batch?: (texts: string[]) => Promise<ScoredPiece[][]>, prefetch?: (texts: string[]) => Promise<void>, udParse?: UdParse }} Score */
/** @typedef {{ extra?: Record<string, unknown> }} SwipeInfo */
/** @typedef {{ mes: string, is_user?: boolean, is_system?: boolean, swipes?: string[], swipe_id?: number, swipe_info?: SwipeInfo[], extra?: Record<string, unknown> }} ChatMessage */
/** @typedef {{ processButton: HTMLButtonElement | null, restoreButton: HTMLButtonElement | null, exportButton: HTMLButtonElement | null, exportRunning: boolean, statusEl: HTMLElement | null, ticsEl: HTMLElement | null, ignoreCountEl: HTMLElement | null, ignoreRowsEl: HTMLElement | null, ignoreInputEl: HTMLInputElement | null, vibeCountEl?: HTMLElement | null, vibeRowsEl?: HTMLElement | null, vibeInputEl?: HTMLInputElement | null, vibeAddEl?: HTMLButtonElement | null, wordsEl: HTMLTextAreaElement | null, batchRunning: boolean, batchCancelled: boolean, revertRunning: boolean, chatChanged: boolean, chatEpoch: number, context: () => SillyTavernContext, settings: () => Settings, trySave: () => Promise<boolean>, reportError: (error: unknown, message: string, toastText?: string) => void, loadedScorer: () => Promise<Score>, setStatus: (text: string) => void, errorToast: (text: string) => void, renderMessage: (id: number, message: ChatMessage) => void, refreshCounts: () => void }} RedpenDeps */

/** @typedef {{ name: string, rawName: string, start: number, openEnd: number, closeStart: number | null, closeEnd: number | null, end: number, selfClosing: boolean, unclosed: boolean, opaque: boolean, raw: boolean }} Tag */
/** @typedef {{ tags: Tag[], textRanges: Range[], markupRanges: Range[], opaqueRanges: Range[], rawRanges: Range[], strayCloses: number }} ScanResult */
/** @typedef {{ base: 'model' | 'scorch', blankStatuses: boolean, adjacentQuoteBreaks: boolean, guardQuotes: boolean, guardStatuses: boolean, labels: boolean, narration: boolean }} LanePolicy base: model blanks opaque contents; scorch blanks them only when scorchOpaque is false. */
/** @typedef {{ masked: string, narration: string, statuses: ReadonlyArray<readonly [number, number]>, quotes: ReadonlyArray<readonly [number, number]>, labels: ReadonlyArray<readonly [number, number]>, cappedRanges: ReadonlyArray<readonly [number, number]>, guarded: ReadonlyArray<readonly [number, number]>, tokenRanges: ReadonlyArray<readonly [number, number]>, opaqueRanges: ReadonlyArray<readonly [number, number]>, skipRanges: ReadonlyArray<readonly [number, number]>, chatBodies: ReadonlyArray<ReadonlyRange> }} Lane */
/** @typedef {{ text: string, dropped: Range[] }} Removal */
/**
 * @typedef {{ from: number, to: number, out: string }
 * } TextPart
 */
/**
 * @typedef {{ kind: 'sentence', score: number }
 *   | { kind: 'tail' | 'head' | 'middle', score: number, start: number, end: number }
 *   | { kind: 'both', score: number, head: { start: number, end: number }, tail: { start: number, end: number } }} SentenceDecision
 */
/**
 * @typedef {{ tier: 'custom' | 'first' | 'repeat', pack: string }
 * } TierInfo
 */
/**
 * @typedef {{ regexByEntry: Map<string, TierInfo>, plainByNormalized: Map<string, TierInfo>, authoredPatterns: Set<string>, customLemmas: Set<string>, firstLemmaPack: Map<string, string>, repeatLemmaPack: Map<string, string> }
 * } TierLookup
 */
/**
 * @typedef {{ counts: Remnant, commaTrim: boolean, below: boolean, dangling: boolean, falls: boolean, remainderFails: boolean, whole: boolean }
 * } PartialVerdict
 */
/**
 * @typedef {{ start: number, end: number, marker: string, canOpen: boolean, canClose: boolean, before: string }
 * } MarkerRun
 */
/**
 * @typedef {{ origStart: number, interStart: number, interEnd: number }
 * } KeptSegment
 */
/**
 * @typedef {{ newline?: boolean, punctuation?: boolean, carriageReturn?: boolean }
 * } GapOptions
 */
/**
 * @typedef {{ code?: string }
 * } CodedError
 */
/** @typedef {{ lane: (policy: LanePolicy) => Lane }} ParsedMarkup */
/** @typedef {{ opaqueTags?: string | string[], scorchOpaque?: boolean, cleanTrackers?: boolean, cuts?: number[] }} MarkupOptions */
/** @typedef {{ model: LanePolicy, scorch: LanePolicy, tic: LanePolicy }} Lanes */
/** @typedef {{ start: number, lineEnd: number }} FenceLine */
/** @typedef {{ legal: boolean, body: boolean }} StructuralPacks */
/** @typedef {{ entry: string, pack: string }} TieredEntry */
/** @typedef {{ key: string, settingKey: string, title: string, first: string[], repeat: string[], structural: boolean, note?: string }} Pack */
/**
 * @typedef {{ text: string, start: number, end: number, word: boolean, tags: string[], lemma: string, pos: string, winkLemma: string, aligned: boolean, head: boolean }
 * } Term
 */
/**
 * @typedef {{ start: number, end: number, tags: string[], lemma: string, rawLemma?: string }
 * } Annotation
 */
/** @typedef {{ start: number, end: number, pack: string, family: string, tier: 'first' | 'repeat', safeTrim?: boolean, repeatKey?: string, minPriors?: number, cluster?: boolean, narrationOnly?: boolean }} FrameHit */
/** @typedef {{ counting: boolean, legal: boolean, clerical: boolean, quips: boolean, melodrama: boolean, body?: boolean }} FramePacks */
/**
 * @typedef {{ start: number, end: number, kind?: 'legal' | 'body', trope?: string }
 * } MatchRange
 */
/**
 * @typedef {{ annotations: Annotation[], structural: MatchRange[] }
 * } CachedSentence
 */
/**
 * @typedef {{ text: string, start: number, end: number, pos: string, winkLemma: string, aligned: boolean }
 * } RawToken
 */
/**
 * @typedef {{ text: string, start: number, end: number }
 * } Word
 */
/**
 * @typedef {{ words: Word[], ids: number[], spans: Array<[number, number]> }
 * } Prepared
 */
/**
 * @typedef {{ labels: string[], upos_labels: string[], arc_dep_weight: number[][], arc_dep_bias: number[], arc_head_weight: number[][], arc_head_bias: number[], arc_U: number[][], arc_wdep: number[], arc_whead: number[], arc_b: number, arc_root: number[], rel_dep_weight: number[][], rel_dep_bias: number[], rel_head_weight: number[][], rel_head_bias: number[], rel_U: number[][][], rel_wdep: number[][], rel_whead: number[][], rel_b: number[], rel_root: number[], upos_weight: number[][], upos_bias: number[] }
 * } UdHeads
 */
/**
 * @typedef {{ head: number, deprel: string, upos?: string }
 * } DecodedToken
 */
/** @typedef {{ text: string, cuts: Cut[], spans: Range[], failed: boolean }} ApplyResult */
/** @typedef {{ regexByEntry: Map<string, TierInfo>, plainByNormalized: Map<string, TierInfo>, authoredPatterns: Set<string> }} TierMaps */
/** @typedef {{ entry: string, pack: string }} PackEntry */

/** @typedef {{ original: string, result: string, cuts: Cut[], spans: Range[], fingerprint?: string }} HistoryRecord */

/** @typedef {{ cancelled?: () => boolean, onProgress?: (done: number, total: number) => void }} ProcessHooks */

/** @typedef {{ cut: number, clean: number, failed: number, recorded: number, stopped: boolean, error?: Error & { code?: string }, total: number }} ProcessCounts */

/** @typedef {{ restored: number, skippedChanged: number, clearedClean: number }} RevertCounts */

/** @typedef {{ restorable: number, diverged: number, clean: number }} RestorableCounts */

/** @typedef {'none' | 'clean' | 'clean-rescan' | 'cut-rescan' | 'continued' | 'restorable' | 'diverged'} RecordStateName */

/** @typedef {{ record: HistoryRecord | null, swipeIndex: number, cutCount: number, appended: string, state: RecordStateName }} RecordState */

/** @typedef {{ messageIndex: number, swipeIndex: number, record: HistoryRecord | null, cutCount: number, appended: string, state: RecordStateName, priorText: string }} RecordEntry */

/** @typedef {{ index: number, message: ChatMessage, record: HistoryRecord }} RecutTarget */

export {}
