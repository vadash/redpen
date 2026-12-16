// @ts-strict

// Scorch matching: listed-word, lemma, and structural matches assembled
// into the per-reply context the guard verdicts decide on.
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */
/** @typedef {import('../core/types.js').Score} Score */
/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').CutAudit} CutAudit */

import { splitList, structuralPacks, tieredBuiltinWords } from '../lists/lists.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { pieces as textPieces } from '../core/text.js'
import { copyUdEmbeddings } from '../scorch/ud-embeddings.js'
import { addSnowballTics } from './cut-snowball.js'
import { protectDialogue } from './cut-dialogue.js'
import { addDialogueFusion } from './cut-dialogue-fusion.js'
import { addSemanticMatches } from './cut-prototypes.js'
import { addFormulas } from './cut-formulas.js'
import { addReconstruction } from './cut-reconstruction.js'
import { addRhythmMatches } from './cut-rhythm.js'
import { addSpeechTics } from './cut-speech-tics.js'
import { addUdFrames } from './cut-ud-frames.js'
import { protectUserVocabulary } from './cut-vocabulary.js'
import { matchersFor, tierMaps } from './cut-scorch-matchers.js'
import {
  bareLemmaOf,
  scanScorchCandidates,
  repeatGateKeys,
  tierLemmaSets,
} from './cut-scorch-gates.js'

/** @typedef {import('../core/types.js').TierLookup} TierLookup */

const PRIOR_QUOTES = /["“”«»]/gu

/**
 * One batched UD parse for deciding sentences holding a kept match.
 * Sentences without a match never parse, and with no match anywhere
 * the parser stays optional. A match in a deciding sentence with no
 * parser is fatal: skipping the arc guard would leave broken remnants.
 * @param {Sentence[]} allSentences
 * @param {Sentence[]} ranges
 * @param {Match[]} kept
 * @param {string} masked
 * @param {UdParse} [udParse]
 * @returns {Promise<UdToken[][]>}
 */
async function udForSentences(allSentences, ranges, kept, masked, udParse, preParsed = []) {
  /** @type {UdToken[][]} */
  const ud = allSentences.map((_, at) => preParsed[at] ?? [])
  const deciding = new Set(ranges)
  const parseSentences = allSentences.filter(
    (sentence, at) =>
      ud[at].length === 0 &&
      deciding.has(sentence) &&
      kept.some((match) => match.start < sentence.end && sentence.start < match.end),
  )
  if (parseSentences.length > 0) {
    if (!udParse)
      throw new Error('redpen: score.udParse is required for a deciding sentence with a match')
    const parsed = await udParse(
      parseSentences.map((sentence) => masked.slice(sentence.start, sentence.end)),
    )
    parseSentences.forEach((sentence, at) => {
      const base = allSentences.indexOf(sentence)
      const local = parsed[at] ?? []
      const shifted = local.map((token) => ({
        ...token,
        start: token.start + sentence.start,
        end: token.end + sentence.start,
      }))
      copyUdEmbeddings(local, shifted)
      ud[base] = shifted
    })
  }
  return ud
}

/**
 * @param {Map<string, number>} indices
 * @param {string} key
 * @param {string | undefined} alias
 */
function gateIndex(indices, key, alias) {
  return indices.get(key) ?? (alias ? indices.get(alias) : undefined)
}

/**
 * Count distinct alternate swipes that matched either `key` or its lemma `alias`.
 * @param {ReadonlyArray<ReadonlySet<string>>} swipeHits
 * @param {string} key
 * @param {string | undefined} alias
 * @returns {number}
 */
function swipeVoteCount(swipeHits, key, alias) {
  let votes = 0
  for (const hit of swipeHits) {
    if (hit.has(key) || (alias !== undefined && hit.has(alias))) votes++
  }
  return votes
}

/**
 * @param {Match} match
 * @param {number | undefined} from
 */
function markRepeat(match, from) {
  if (match.tier !== 'repeat') return
  if (from === undefined) match.repeatInReply = true
  else match.repeatFrom = from
}

/**
 * First-hit family members count as evidence, but never wait for a repeat.
 * A nested match of the first beat cannot make that same beat a repeat.
 */
async function resolveGate({
  matches,
  tagged,
  lookup,
  priorTexts,
  settings,
  matchers,
  masked,
  audit,
}) {
  /** @type {Set<string>} */
  const neededGateKeys = new Set()
  /** @type {Map<Match, string>} */
  const gateAliases = new Map()
  /** @type {Array<[string, string | undefined]>} */
  const keyPairs = []
  for (const match of matches) {
    if (match.tier !== 'repeat' || !match.gateKey) continue
    neededGateKeys.add(match.gateKey)
    /** @type {string | undefined} */
    let alias
    if (match.source === 'word') {
      const piece = tagged.find(
        (candidate) =>
          candidate.lemma && candidate.start < match.end && match.start < candidate.end,
      )
      if (piece?.lemma) {
        alias = `${match.pack}|word:${bareLemmaOf(piece.lemma)}`
        gateAliases.set(match, alias)
        neededGateKeys.add(alias)
      }
    }
    keyPairs.push([match.gateKey, alias])
  }
  if (neededGateKeys.size === 0) return matches
  const { gate, swipeHits } = await repeatGateKeys(
    priorTexts,
    settings,
    matchers,
    lookup,
    neededGateKeys,
    keyPairs,
  )
  /** @type {Map<string, number>} */
  const firstEnds = new Map()
  matches.sort((a, b) => a.start - b.start || b.end - a.end)
  return matches.filter((match) => {
    const key = match.gateKey
    if (!key) return true
    const alias = gateAliases.get(match)
    const from = gateIndex(gate, key, alias)
    const end = gateIndex(firstEnds, key, alias)
    if (from !== undefined || (end !== undefined && end <= match.start)) {
      markRepeat(match, from)
      return true
    }
    const votes = swipeVoteCount(swipeHits, key, alias)
    if (match.tier === 'repeat' && votes >= 2) {
      match.repeatSwipes = votes
      return true
    }
    const through = Math.max(end ?? 0, match.end)
    firstEnds.set(key, through)
    if (alias) firstEnds.set(alias, through)
    if (match.tier !== 'repeat') return true
    if (end === undefined) audit?.gated.push(masked.slice(match.start, match.end))
    return false
  })
}

/**
 * @param {Match[]} resolved
 * @param {import('../core/types.js').Lane} lane
 * @param {Settings} settings
 * @param {string[]} priorTexts
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} patterns
 * @param {import('../core/types.js').AnnotatedPiece[]} tagged
 * @param {string} text
 * @param {UdParse | undefined} udParse
 */
async function addBuiltins(
  resolved,
  lane,
  settings,
  priorTexts,
  ignored,
  patterns,
  tagged,
  text,
  allSentences,
  udParse,
  score,
) {
  const udBySentence = await addUdFrames({
    resolved,
    lane,
    settings,
    priors: priorTexts,
    ignored,
    authoredPatterns: patterns,
    tagged,
    allSentences,
    udParse,
  })
  if (settings.packBody) {
    await addSnowballTics({
      kept: resolved,
      lane,
      settings,
      priors: priorTexts,
      ignored,
      authoredPatterns: patterns,
      tagged,
      allSentences,
      udParse,
      udBySentence,
    })
  }
  if (settings.packMelodrama) {
    await addRhythmMatches(
      resolved,
      lane,
      settings,
      priorTexts,
      ignored,
      patterns,
      tagged,
      udParse,
      udBySentence,
    )
    await addReconstruction(resolved, lane, settings, priorTexts, ignored, patterns, tagged)
  }
  if (lane.quotes.length > 0) {
    addSpeechTics(resolved, lane, settings, priorTexts, ignored, patterns, tagged, text)
    if (score) {
      await addDialogueFusion({
        resolved,
        lane,
        settings,
        priors: priorTexts,
        ignored,
        authoredPatterns: patterns,
        tagged,
        allSentences,
        udParse,
        udBySentence,
        score,
      })
    }
  }
  await addSemanticMatches({
    resolved,
    lane,
    settings,
    ignored,
    authoredPatterns: patterns,
    tagged,
    allSentences,
    udParse,
    udBySentence,
    score,
  })
  addFormulas(resolved, lane)
  return udBySentence
}

/**
 * Wrap one prior thought string as a single quoted speaker utterance for dialogue rules.
 * @param {string} prior
 * @returns {string}
 */
function wrapPriorQuote(prior) {
  return `“${prior.replace(PRIOR_QUOTES, ' ')}”`
}

/**
 * Treat the whole thought as one speaker for dialogue rules. Only commentary
 * backed by prior replies qualifies, even when several endings appear together.
 * @param {Match[]} resolved
 * @param {Lane} lane
 * @param {Settings} settings
 * @param {string[]} priors
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} patterns
 * @param {AnnotatedPiece[]} tagged
 * @param {Sentence[]} allSentences
 * @param {UdParse | undefined} udParse
 */
async function thoughtBuiltins(
  resolved,
  lane,
  settings,
  priors,
  ignored,
  patterns,
  tagged,
  allSentences,
  udParse,
) {
  await addUdFrames({
    resolved,
    lane,
    settings,
    priors,
    ignored,
    authoredPatterns: patterns,
    tagged,
    allSentences,
    udParse,
    thought: true,
  })
  const dialogue = settings.packQuips ? priors.map(wrapPriorQuote) : []
  const speechSettings =
    settings.packQuips && settings.extendedPriors?.length
      ? { ...settings, extendedPriors: settings.extendedPriors.map(wrapPriorQuote) }
      : settings
  addSpeechTics(resolved, lane, speechSettings, dialogue, ignored, patterns, tagged, lane.masked)
  addFormulas(resolved, lane)
}

/**
 * Parse one mask lane, treating the whole thought field as quoted in thought mode.
 * @param {string} text
 * @param {Settings} settings
 * @param {boolean} thought
 * @returns {Lane}
 */
function scorchLane(text, settings, thought) {
  const parsed = parseMarkup(text, {
    opaqueTags: settings.opaqueTags,
    scorchOpaque: settings.scorchOpaque,
    cleanTrackers: settings.cleanTrackers,
  }).lane(LANES.scorch)
  return thought ? { ...parsed, quotes: [[0, text.length]] } : parsed
}

/**
 * Run either thought builtins or the narration/dialogue builtins into `resolved`.
 * @param {Match[]} resolved
 * @param {Lane} lane
 * @param {Settings} settings
 * @param {string[]} priorTexts
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {AnnotatedPiece[]} tagged
 * @param {string} text
 * @param {Sentence[]} allSentences
 * @param {boolean} thought
 * @param {UdParse | undefined} udParse
 * @returns {Promise<(UdToken[] | undefined)[]>}
 */
async function builtinMatches(
  resolved,
  lane,
  settings,
  priorTexts,
  ignored,
  authoredPatterns,
  tagged,
  text,
  allSentences,
  thought,
  udParse,
  score,
) {
  if (!settings.useDefaultWords) {
    if (!thought && (settings.customPrototypes?.length ?? 0) > 0) {
      /** @type {(UdToken[] | undefined)[]} */
      const udBySentence = []
      await addSemanticMatches({
        resolved,
        lane,
        settings,
        ignored,
        authoredPatterns,
        tagged,
        allSentences,
        udParse,
        udBySentence,
        score,
      })
      return udBySentence
    }
    return []
  }
  if (thought) {
    await thoughtBuiltins(
      resolved,
      lane,
      settings,
      priorTexts,
      ignored,
      authoredPatterns,
      tagged,
      allSentences,
      udParse,
    )
    return []
  }
  return addBuiltins(
    resolved,
    lane,
    settings,
    priorTexts,
    ignored,
    authoredPatterns,
    tagged,
    text,
    allSentences,
    udParse,
    score,
  )
}

/**
 * Structural patterns follow structural pack settings; piece tags
 * guard every partial cut below.
 * @param {string} text
 * @param {Settings} settings
 * @param {string[]} [priors] Windowed by caller.
 * @param {CutAudit} [audit]
 * @param {boolean} [thought]
 * @param {UdParse} [udParse]
 * @param {Score} [score]
 */
async function scorchMatches(
  text,
  settings,
  priors,
  audit,
  thought = false,
  udParse = undefined,
  score = undefined,
) {
  const priorTexts = priors ?? []
  const custom = splitList(settings.customWords)
  const tiers = tieredBuiltinWords(settings)
  const firstWords = tiers.first.map(({ entry }) => entry)
  const repeatWords = tiers.repeat.map(({ entry }) => entry)
  const packs = structuralPacks(settings)
  const needStructural = packs.legal || packs.body
  const hasCustomPrototypes = (settings.customPrototypes?.length ?? 0) > 0
  if (
    custom.length === 0 &&
    firstWords.length === 0 &&
    repeatWords.length === 0 &&
    !needStructural &&
    !hasCustomPrototypes
  )
    return null
  const matchers = [custom, firstWords, repeatWords].flatMap((words) => matchersFor(words))
  const maps = tierMaps(custom, tiers.first, tiers.repeat)

  const lane = scorchLane(text, settings, thought)
  const { masked } = lane
  const found = textPieces(masked).filter((piece) => piece.word)
  const wantLemmas = found.length > 0
  const { customLemmas, firstLemmaPack, repeatLemmaPack, unionLemmas } = await tierLemmaSets(
    custom,
    tiers,
    wantLemmas,
  )
  /** @type {TierLookup} */
  const lookup = { ...maps, customLemmas, firstLemmaPack, repeatLemmaPack }
  const ignored = new Set(settings.ignoredKeys ?? [])
  const scanned = await scanScorchCandidates(lane, found, {
    matchers,
    lookup,
    unionLemmas,
    packs,
    ignored,
    narration: (settings.useDefaultWords && settings.packMelodrama) || hasCustomPrototypes,
    dialogue:
      settings.useDefaultWords &&
      Boolean(
        settings.packCounting ||
          settings.packQuips ||
          settings.packLegal ||
          settings.packClerical ||
          settings.packMelodrama ||
          settings.packBody,
      ),
  })
  if (!scanned) return null
  const { matches, tagged, allSentences, ranges } = scanned
  const resolved = await resolveGate({
    matches: settings.ticExclusions?.length
      ? await protectUserVocabulary(matches, tagged, lane, settings)
      : matches,
    tagged,
    lookup,
    priorTexts,
    settings,
    matchers,
    masked,
    audit,
  })
  const udBySentence = await builtinMatches(
    resolved,
    lane,
    settings,
    priorTexts,
    ignored,
    maps.authoredPatterns,
    tagged,
    text,
    allSentences,
    thought,
    udParse,
    score,
  )
  const kept = protectDialogue(resolved, lane, settings).filter(
    (match) => !match.safeTrim || !lane.guarded.some(([a, b]) => a < match.end && match.start < b),
  )
  return kept.length > 0 ? { lane, kept, tagged, allSentences, ranges, udBySentence } : null
}

/**
 * @param {string} text
 * @param {Settings} settings
 * @param {string[]} [priors]
 * @param {UdParse} [udParse]
 * @param {CutAudit} [audit]
 * @param {Score} [score]
 * @returns {Promise<ScorchContext | null>}
 */
async function scorchContext(text, settings, priors, udParse, audit, score) {
  const result = await scorchMatches(text, settings, priors, audit, false, udParse, score)

  if (!result) return null
  const { lane, kept, tagged, allSentences, ranges, udBySentence } = result
  const { masked } = lane
  const ud = await udForSentences(allSentences, ranges, kept, masked, udParse, udBySentence)

  return {
    masked,
    sentences: allSentences,
    labels: lane.labels,
    ud,
    opaqueRanges: lane.opaqueRanges,
    chatBodies: lane.chatBodies,
    cappedRanges: lane.cappedRanges,
    quotes: lane.quotes,
    statuses: lane.statuses,
    matches: kept,
    found: tagged,
    fallback: settings.scorchFallback,
    guarded: lane.guarded,
    tokenRanges: lane.tokenRanges,
    protectSceneProps: Boolean(settings.protectSceneProps),
  }
}

export { scorchContext, scorchMatches }
