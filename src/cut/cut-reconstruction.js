// @ts-strict

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {{ verbs: string[], nouns: string[], verbObjs: [string, string][], locNouns: string[], hasConcreteNoun: boolean }} LemmaInfo */
/** @typedef {Sentence & { text: string, actions: string[], pairs: string[], lemmas: LemmaInfo }} Beat */
/** @typedef {{ actions: Set<string>, pairs: Set<string>, verbs: Set<string>, nouns: Set<string>, verbToObjs: Map<string, Set<string>>, objToVerbs: Map<string, Set<string>> }} UserProfile */

import { hitMatchesIgnore } from '../core/ignore-store.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { contains, overlaps, sentences } from '../core/text.js'
import { analyzeSentences } from '../scorch/pos.js'
import { isPreposition, isPronoun } from '../scorch/pos-tags.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'

const EMPHASIS =
  /\byou(?:['’](?:re|ve|ll|d))? (?:actually|really|literally|seriously|genuinely)\b/iu
const CAPS_EMPHASIS = /\b[A-Z]{3,}\b/u
const INCREDULOUS =
  /^(?:who (?:even )?are you|who (?:even )?does that|how (?:even )?is that possible|are you (?:serious|kidding me)|what is wrong with you)\?!*$/iu
const RHETORICAL_CUE =
  /\b(?:who|what|how|seriously|really|kidding|for real|insane|unbelievable|audacity|excuse me)\b/iu
const PRACTICAL_QUESTION = /\b(?:where|when|which|whose|key|keys|time|name|address|number)\b/iu
const CLOSER_PUNCT = /[?!]+$/u
const WORD_SPLIT = /\s+/u
const UNSAFE =
  /\b(?:not|never|no|if|unless|but|because|must|should|would|could|will|may|might|need|permission|consent|privacy|recording|instead|without)\b|[;:\n?]/iu
const ARTICLE = /^(?:a|an|the)$/u
const PRONOUN = /^(?:my|your|me|you|it)$/u
const PERSPECTIVE = new Map([
  ['your', 'my'],
  ['my', 'your'],
  ['you', 'me'],
  ['me', 'you'],
])
const JOIN = /^(?:and|then)$/iu
const PERSONAL =
  /^(?:i|me|my|mine|you|your|yours|he|him|his|she|her|hers|it|its|we|us|our|ours|they|them|their|theirs)$/iu
const INDEFINITE = /^(?:everything|something|anything|nothing)$/iu
const LIGHT_VERB = new Set(['V:be', 'V:have', 'V:do', 'V:get'])
const LOC_PREP = /^(?:in|on|at|to|into|onto|under|over|beside|near|behind|from)$/iu
const VOCATIVE = String.raw`(?:(?:[\p{L}'’-]+(?:[ \t]+[\p{L}'’-]+)*)[,!][ \t]+)?`
const FIRST_PERSON = new RegExp(String.raw`^${VOCATIVE}i(?:['’][a-z]+)?\b`, 'iu')
const SECOND_PERSON = new RegExp(String.raw`^${VOCATIVE}you(?:['’][a-z]+)?\b`, 'iu')
const DECLARATION = /[.!]$/u
const ACQUISITION = /^V:(?:buy|bring|get) me (N:\S+)$/u
const LOCATION = / (on|in|at) my /u
const YOU = /\byou\b/iu
const OPEN = /^["“«]/u
const CLOSE = /["”»]$/u

/** @returns {LemmaInfo} */
function emptyLemmas() {
  return { verbs: [], nouns: [], verbObjs: [], locNouns: [], hasConcreteNoun: false }
}

/** @param {Lane} lane @param {number} start @param {number} end */
function continuous(lane, start, end) {
  /** @param {import('../core/types.js').ReadonlyRange} range */
  const touches = ([a, b]) => overlaps(start, end, a, b)
  return (
    !lane.skipRanges.some(touches) &&
    !lane.statuses.some(touches) &&
    !lane.labels.some(touches) &&
    !lane.opaqueRanges.some(touches) &&
    !lane.quotes.some(([a, b]) => overlaps(start, end, a, b) && !contains(start, end, a, b))
  )
}

/**
 * Keep modifiers, quantities and locations attached to their verb. An unordered
 * bag of shared lemmas also matches a changed destination or swapped objects.
 * @param {AnnotatedPiece[]} words
 * @param {boolean} user
 */
function action(words, user) {
  const verb = words[0]?.lemma
  if (!verb?.startsWith('V:')) return ''
  const terms = [verb]
  let concrete = false
  for (let i = 1; i < words.length; i++) {
    const piece = words[i]
    const word = piece.text.toLowerCase()
    if (ARTICLE.test(word)) continue
    if (PRONOUN.test(word)) {
      concrete = true
      terms.push(user ? (PERSPECTIVE.get(word) ?? word) : word)
    } else if (isPronoun(piece)) {
      concrete = true
      terms.push(piece.lemma || word)
    } else {
      concrete ||= piece.lemma.startsWith('N:')
      terms.push(piece.lemma || word)
    }
  }
  return concrete ? terms.join(' ') : ''
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function objectNoun(piece) {
  return Boolean(piece.lemma?.startsWith('N:')) && !PERSONAL.test(piece.text)
}

/**
 * Ordered verb and content terms tolerate unmentioned modifiers, quantities
 * and destinations while keeping every stated object and location.
 * @param {AnnotatedPiece[]} words
 * @param {boolean} user
 */
function pairOf(words, user) {
  const verb = words[0]?.lemma
  if (!verb?.startsWith('V:')) return ''
  const terms = [verb]
  let concrete = false
  for (let i = 1; i < words.length; i++) {
    const piece = words[i]
    const word = piece.text.toLowerCase()
    if (ARTICLE.test(word)) continue
    if (PRONOUN.test(word)) {
      terms.push(user ? (PERSPECTIVE.get(word) ?? word) : word)
    } else {
      terms.push(piece.lemma || word)
      concrete ||= objectNoun(piece)
    }
  }
  return concrete ? terms.join(' ') : ''
}

/**
 * Extract a concrete noun key for a chunk token, allowing noun-compound location heads.
 * @param {AnnotatedPiece} piece
 * @param {boolean} inLoc
 * @returns {string}
 */
function chunkNounKey(piece, inLoc) {
  const word = piece.text.toLowerCase()
  if (ARTICLE.test(word) || PERSONAL.test(word) || INDEFINITE.test(word)) return ''
  if (!objectNoun(piece) && !(inLoc && !isPronoun(piece) && piece.lemma)) return ''
  return piece.lemma.startsWith('N:') ? piece.lemma : `N:${word}`
}

/**
 * Extract one action chunk's content verb, object nouns, and prepositional destinations into `info`.
 * @param {AnnotatedPiece[]} part
 * @param {LemmaInfo} info
 */
function addChunkLemmas(part, info) {
  const verb = part[0]?.lemma
  if (!verb?.startsWith('V:')) return
  const contentVerb = !LIGHT_VERB.has(verb)
  if (contentVerb) info.verbs.push(verb)
  let inLoc = false
  for (let i = 1; i < part.length; i++) {
    const piece = part[i]
    if (isPreposition(part, i) && LOC_PREP.test(piece.text)) {
      inLoc = true
      continue
    }
    const nounKey = chunkNounKey(piece, inLoc)
    if (!nounKey) continue
    info.hasConcreteNoun = true
    info.nouns.push(nounKey)
    if (inLoc) info.locNouns.push(nounKey)
    else if (contentVerb) info.verbObjs.push([verb, nounKey])
  }
}

/**
 * Extract content verbs, concrete nouns, verb-object pairs and prepositional destinations
 * from verb-led action chunks for order-tolerant lemma overlap matching.
 * @param {AnnotatedPiece[][]} chunks
 * @returns {LemmaInfo}
 */
function lemmasOf(chunks) {
  const info = emptyLemmas()
  for (const part of chunks) addChunkLemmas(part, info)
  return info
}

/** @param {AnnotatedPiece[]} words @param {string} text */
function actionChunks(words, text) {
  const first = words.findIndex((piece) => piece.lemma?.startsWith('V:'))
  if (first < 0) return []
  const chunks = []
  let from = first
  for (let i = first + 1; i < words.length; i++) {
    const piece = words[i]
    if (!piece.lemma?.startsWith('V:')) continue
    const previous = words[i - 1]
    const joined = JOIN.test(previous?.text ?? '')
    if (!joined && !text.slice(previous?.end ?? 0, piece.start).includes(',')) continue
    chunks.push(words.slice(from, joined ? i - 1 : i))
    from = i
  }
  chunks.push(words.slice(from))
  return chunks.filter(
    (part) => part[0]?.lemma !== 'V:go' || part.length !== 2 || part[1].text !== 'out',
  )
}

/** @param {AnnotatedPiece[]} words @param {string} text @param {boolean} user */
function actionsOf(words, text, user) {
  const chunks = actionChunks(words, text)
  const actions = chunks.map((part) => action(part, user))
  const pairs = chunks.map((part) => pairOf(part, user))
  const lemmas = lemmasOf(chunks)
  return actions.every(Boolean) && pairs.every(Boolean)
    ? { actions, pairs, lemmas }
    : { actions: [], pairs: [], lemmas: emptyLemmas() }
}

/** @param {Lane} lane @param {AnnotatedPiece[]} tagged @param {boolean} user */
function beats(lane, tagged, user) {
  /** @type {Beat[]} */
  const found = []
  let at = 0
  for (const range of sentences(lane.masked)) {
    const start = range.start + Number(OPEN.test(lane.masked[range.start]))
    const end = range.end - Number(CLOSE.test(lane.masked[range.end - 1]))
    const text = lane.masked.slice(start, end)
    const beat = {
      start,
      end,
      text,
      actions: /** @type {string[]} */ ([]),
      pairs: /** @type {string[]} */ ([]),
      lemmas: emptyLemmas(),
    }
    found.push(beat)
    if (!(user ? FIRST_PERSON : SECOND_PERSON).test(text) || UNSAFE.test(text)) continue
    if (!user && !DECLARATION.test(text)) continue
    if (!continuous(lane, start, end)) continue
    while (at < tagged.length && tagged[at].start < start) at++
    const first = at
    while (at < tagged.length && tagged[at].start < end) at++
    const parsed = actionsOf(tagged.slice(first, at), lane.masked, user)
    beat.actions = parsed.actions
    beat.pairs = parsed.pairs
    beat.lemmas = parsed.lemmas
  }
  return found
}

/**
 * Build the user-turn action and lemma index used by strict and overlap matching.
 * @param {Beat[]} userBeats
 * @returns {UserProfile}
 */
function buildUserProfile(userBeats) {
  const actions = new Set(userBeats.flatMap((line) => line.actions))
  const pairs = new Set(userBeats.flatMap((line) => line.pairs))
  const verbs = new Set(userBeats.flatMap((line) => line.lemmas.verbs))
  const nouns = new Set(userBeats.flatMap((line) => line.lemmas.nouns))
  /** @type {Map<string, Set<string>>} */
  const verbToObjs = new Map()
  /** @type {Map<string, Set<string>>} */
  const objToVerbs = new Map()
  for (const line of userBeats) {
    for (const [verb, obj] of line.lemmas.verbObjs) {
      const objs = verbToObjs.get(verb) ?? new Set()
      objs.add(obj)
      verbToObjs.set(verb, objs)
      const vs = objToVerbs.get(obj) ?? new Set()
      vs.add(verb)
      objToVerbs.set(obj, vs)
    }
  }
  return { actions, pairs, verbs, nouns, verbToObjs, objToVerbs }
}

/**
 * Generalized incredulous / rhetorical closer beyond a fixed phrase list.
 * @param {string} text
 * @returns {boolean}
 */
function isRhetoricalCloser(text) {
  const trimmed = text.trim()
  if (INCREDULOUS.test(trimmed)) return true
  if (!CLOSER_PUNCT.test(trimmed) || PRACTICAL_QUESTION.test(trimmed)) return false
  const words = trimmed.split(WORD_SPLIT)
  return words.length <= 7 && RHETORICAL_CUE.test(trimmed)
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function hasEmphasis(text) {
  return EMPHASIS.test(text) || CAPS_EMPHASIS.test(text)
}

/**
 * A doubled acquisition may introduce the object of a later pronoun. Only
 * accept it when the user supplies the entire placement, including location.
 * @param {string[]} actions @param {Set<string>} user
 */
function acquisition(actions, user) {
  const [first, second, placement] = actions
  if (actions.length !== 3 || first !== second || !placement.startsWith('V:put it ')) return false
  const object = ACQUISITION.exec(first)?.[1]
  if (!object) return false
  const full = placement.replace(' it ', ` my ${object} `)
  return user.has(full) || user.has(full.replace(LOCATION, ' $1 '))
}

/**
 * A reply may add details the user omitted, but must repeat every term the user stated in order.
 * @param {string} wanted
 * @param {string} reply
 */
function pairMatches(wanted, reply) {
  const expected = wanted.split(' ')
  const actual = reply.split(' ')
  if (expected[0] !== actual[0]) return false
  let at = 0
  for (const term of actual) {
    if (term !== expected[at]) continue
    at++
    if (at === expected.length) return true
  }
  return false
}

/**
 * @param {string[]} actions
 * @param {string[]} pairs
 * @param {Set<string>} user
 * @param {Set<string>} userPairs
 */
function recapsActions(actions, pairs, user, userPairs) {
  if (actions.every((key) => user.has(key))) return true
  if (pairs.length !== actions.length) return false
  for (const reply of pairs) {
    let matched = false
    for (const wanted of userPairs) {
      if (!pairMatches(wanted, reply)) continue
      matched = true
      break
    }
    if (!matched) return false
  }
  return true
}

/**
 * Reject swapped verb-object roles (`opened the bags, carried the door`)
 * and changed prepositional destinations (`on the floor` vs `on the counter`).
 * @param {Beat[]} slice
 * @param {UserProfile} profile
 * @returns {boolean}
 */
function rolesConsistent(slice, profile) {
  for (const beat of slice) {
    if (!beat.lemmas.hasConcreteNoun) return false
    for (const loc of beat.lemmas.locNouns) {
      if (!profile.nouns.has(loc)) return false
    }
    for (const [verb, obj] of beat.lemmas.verbObjs) {
      const expectedObjs = profile.verbToObjs.get(verb)
      const expectedVerbs = profile.objToVerbs.get(obj)
      if (expectedObjs && expectedVerbs && !expectedObjs.has(obj)) return false
    }
  }
  return true
}

/**
 * Content-lemma overlap check for rephrased or reordered 2nd-person recaps of the user turn.
 * Requires high shared verb+noun overlap, zero novel concrete nouns, at most one novel verb,
 * and consistent verb-object and destination roles.
 * @param {Beat[]} slice
 * @param {UserProfile} profile
 * @returns {boolean}
 */
function recapsByLemmas(slice, profile) {
  if (!rolesConsistent(slice, profile)) return false
  const replyVerbs = new Set(slice.flatMap((beat) => beat.lemmas.verbs))
  const replyNouns = new Set(slice.flatMap((beat) => beat.lemmas.nouns))
  let matchedVerbs = 0
  let novelVerbs = 0
  for (const verb of replyVerbs) {
    if (profile.verbs.has(verb)) matchedVerbs++
    else novelVerbs++
  }
  let matchedNouns = 0
  let novelNouns = 0
  for (const noun of replyNouns) {
    if (profile.nouns.has(noun)) matchedNouns++
    else novelNouns++
  }
  return (
    matchedVerbs >= 1 &&
    matchedNouns >= 1 &&
    matchedVerbs + matchedNouns >= 2 &&
    novelNouns === 0 &&
    novelVerbs <= 1
  )
}

/**
 * @param {Lane} lane
 * @param {Beat[]} lines
 * @param {number} at
 * @param {UserProfile} profile
 */
function recap(lane, lines, at, profile) {
  const first = lines[at]
  if (first.actions.length === 0) return
  /** @type {string[]} */
  const actions = []
  /** @type {string[]} */
  const pairs = []
  let emphasis = false
  let end
  for (let i = at; i < lines.length && lines[i].actions.length > 0; i++) {
    const line = lines[i]
    if (!continuous(lane, first.start, line.end)) break
    actions.push(...line.actions)
    pairs.push(...line.pairs)
    emphasis ||= hasEmphasis(line.text)
    if (actions.length < 2) continue
    const next = lines[i + 1]
    const closer = next && isRhetoricalCloser(next.text) && continuous(lane, first.start, next.end)
    if (!emphasis && !closer) continue
    const slice = lines.slice(at, i + 1)
    if (
      recapsActions(actions, pairs, profile.actions, profile.pairs) ||
      recapsByLemmas(slice, profile) ||
      (closer && emphasis && acquisition(actions, profile.actions))
    )
      end = i
    else break
  }
  return end
}

/**
 * @param {Match[]} kept
 * @param {Lane} lane
 * @param {Settings} settings
 * @param {string[]} _priors
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {AnnotatedPiece[]} tagged
 */
export async function addReconstruction(
  kept,
  lane,
  settings,
  _priors,
  ignored,
  authoredPatterns,
  tagged,
) {
  const latest = settings.ticExclusions?.[0]
  if (!settings.useDefaultWords || !settings.packMelodrama || !latest || !YOU.test(lane.masked))
    return
  const lines = beats(lane, tagged, false)
  if (lines.every((line) => line.actions.length === 0)) return
  if (!lines.some((line) => hasEmphasis(line.text) || isRhetoricalCloser(line.text))) return
  const source = parseMarkup(latest, { opaqueTags: settings.opaqueTags }).lane(LANES.tic)
  const { pieces } = await analyzeSentences(source.masked, undefined, { structural: false })
  const userBeats = beats(
    source,
    pieces.filter((p) => p.word),
    true,
  )
  const profile = buildUserProfile(userBeats)
  if (profile.actions.size === 0) return
  for (let i = 0; i < lines.length; i++) {
    const last = recap(lane, lines, i, profile)
    if (last === undefined) continue
    const { start } = lines[i]
    const { end } = lines[last]
    i = last
    if (kept.some((other) => overlaps(start, end, other.start, other.end))) continue
    const surface = lane.masked.slice(start, end)
    const hit = tropeHit(start, end, 'reconstruction')
    if (matchIgnored(hit, surface, ignored, authoredPatterns, { text: lane.masked })) continue
    if (
      ignored.size > 0 &&
      tagged.some(
        (p) =>
          p.start >= start &&
          p.end <= end &&
          p.lemma &&
          hitMatchesIgnore({ source: 'lemma', lemma: p.lemma, text: p.text }, ignored),
      )
    )
      continue
    hit.pack = 'melodrama'
    hit.tier = 'first'
    kept.push(hit)
  }
}
