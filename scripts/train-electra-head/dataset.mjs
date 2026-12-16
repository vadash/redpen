// Training dataset and built-in prototype bank generator for the 4th ELECTRA head and prototype matcher.
// Enforces zero overlap against the holdout paraphrase benchmark corpus.

import { readFileSync } from 'node:fs'

const LABELS = [
  'lawyermaxxing',
  'counting_bookkeeping',
  'meta_commentary',
  'body_tic',
  'spoken_slop',
]

const NORM_PUNCT = /["'“”‘’*_,.;:!?\u2014\u2013-]+/gu
const NORM_SPACE = /\s+/gu
const LINE_SPLIT = /\r?\n/u
const OUTER_QUOTES = /^["“]|["”]$/gu

/**
 * Normalize a clause string for strict deduplication and holdout-leakage checking.
 * @param {string} text
 * @returns {string}
 */
function normalizeKey(text) {
  return text.toLowerCase().replace(NORM_PUNCT, ' ').replace(NORM_SPACE, ' ').trim()
}

/**
 * Load all normalized target and clean texts from the holdout paraphrase corpus so none ever enter training.
 * @returns {Set<string>}
 */
function loadHoldoutKeys() {
  const raw = JSON.parse(
    readFileSync(new URL('../lab-paraphrase-corpus.json', import.meta.url), 'utf8'),
  )
  /** @type {Set<string>} */
  const keys = new Set()
  for (const item of raw.slop ?? []) {
    if (item.target) keys.add(normalizeKey(item.target))
    if (item.carrierBefore) keys.add(normalizeKey(item.carrierBefore))
    if (item.carrierAfter) keys.add(normalizeKey(item.carrierAfter))
  }
  for (const item of raw.clean ?? []) {
    if (item.text) keys.add(normalizeKey(item.text))
  }
  return keys
}

/**
 * Read positive example sentences from `test/lists/cases/*.txt` (patterns and extra sections only).
 * @param {string} file
 * @returns {string[]}
 */
function loadCasePositives(file) {
  const url = new URL(`../../test/lists/cases/${file}`, import.meta.url)
  const lines = readFileSync(url, 'utf8').split(LINE_SPLIT)
  /** @type {string[]} */
  const out = []
  let section = ''
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (trimmed.startsWith('## ')) {
      section = trimmed.slice(3).trim()
      continue
    }
    if (section !== 'patterns' && section !== 'extra') continue
    const parts = line.split('\t')
    if (parts.length >= 2 && parts[1].trim().length >= 8) {
      out.push(parts[1].trim())
    }
  }
  return out
}

const NAMES = ['Kira', 'Tomas', 'Nadia', 'Gavin', 'Rina', 'Colt', 'Sora', 'Bram', 'Iris', 'Owen']
const POSS = ['Her', 'His', "Kira's", "Tomas's", "Nadia's", "Gavin's", "Rina's", "Owen's"]
const SUBJ = ['She', 'He', 'Kira', 'Tomas', 'Nadia', 'Gavin', 'Rina', 'Owen']
const SMALL_NUMS = [
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'eleven',
  'twelve',
]

/**
 * Deterministic Lehmer PRNG so dataset generation and splits are 100% reproducible.
 * @param {number} seed
 */
function makePrng(seed) {
  let state = (seed % 2147483646) + 1
  return () => {
    state = (state * 48271) % 2147483647
    return (state - 1) / 2147483646
  }
}

/**
 * Expand template strings with deterministic slot combinations.
 * @param {readonly string[]} templates
 * @param {Record<string, readonly string[]>} slots
 * @param {number} limit
 * @param {() => number} rand
 * @returns {string[]}
 */
function expandTemplates(templates, slots, limit, rand) {
  /** @type {string[]} */
  const out = []
  const keys = Object.keys(slots)
  for (let i = 0; i < limit; i++) {
    let text = templates[i % templates.length]
    for (const key of keys) {
      const vals = slots[key]
      const pick = vals[Math.floor(rand() * vals.length)]
      text = text.replaceAll(`{${key}}`, pick)
    }
    out.push(text)
  }
  return out
}

/**
 * Build synthetic diverse lawyermaxxing clauses (both narration and dialogue).
 * @param {() => number} rand
 */
function buildLawyermaxxing(rand) {
  const narrTemplates = [
    '{S} declared a new {RULE} on the spot, {BINDING}.',
    'The {VERDICT} came back {OUTCOME} before anyone could speak.',
    '{S} treated the kitchen argument like a {COURT} {HEARING}.',
    'There was no appeal left once {S} issued that {RULE}.',
    'By {S_POSS} own {RULE}, the matter was settled and closed.',
    'That {RULE} stood {BINDING}, with zero room for negotiation.',
    '{S} did not write the {RULE}s; {S_LOW} only enforced every clause.',
    'Every objection was overruled before {S} finished the sentence.',
    'It was an enforceable {RULE}, drafted mid-argument and immediately active.',
    'The unspoken contract between them had just been amended without consent.',
    '{S} pronounced the {VERDICT} with the finality of a magistrate.',
    'Under clause four of {S_POSS} private {RULE}, excuses were inadmissible.',
    'No loophole existed in the {RULE} {S} had just invented.',
    'The case against him was closed on all counts before dinner.',
  ]
  const dialTemplates = [
    'That is a brand new {RULE}, and I just ratified it.',
    'My {VERDICT} stands without appeal, so drop it.',
    'You cannot just rewrite the {RULE} whenever it suits you.',
    'Objection denied, motion dismissed, we are moving on.',
    'Who gave you jurisdiction to decide how this household runs?',
    'That is completely unlawful under house {RULE}, and you know it.',
    'Nobody gets to walk in here and unilaterally overturn my {RULE}.',
    'I do not invent the {RULE}s, I merely uphold them.',
    'You are guilty on all counts and the sentence is final.',
    'Effective immediately, that {RULE} is {BINDING}.',
    'You cannot just say something like that and expect no penalty.',
    'You cannot simply stand there and declare the debate over.',
    'You walked into my study at midnight with no warning.',
    'You stood on my porch at two in the morning pounding on the glass.',
    'You sat in my office yesterday afternoon rifling through my mail.',
    'That precedent is now official {RULE}, no exceptions granted.',
    'Consider this your formal notice under section two.',
    'I am overruling that excuse right now, case dismissed.',
  ]
  const slots = {
    S: SUBJ,
    S_LOW: ['she', 'he'],
    S_POSS: ['her', 'his', "Kira's", "Tomas's", "Nadia's"],
    RULE: ['rule', 'law', 'policy', 'statute', 'protocol', 'canon', 'decree', 'ordinance', 'bylaw'],
    BINDING: [
      'legally binding',
      'effective immediately',
      'without appeal',
      'locked in permanently',
    ],
    VERDICT: ['verdict', 'ruling', 'judgment', 'decision', 'sentence'],
    OUTCOME: ['guilty on all counts', 'final and unappealable', 'settled beyond dispute'],
    COURT: ['courtroom', 'tribunal', 'appellate', 'magistrate'],
    HEARING: ['hearing', 'indictment', 'cross-examination', 'prosecution'],
  }
  const narr = expandTemplates(narrTemplates, slots, 220, rand).map((text) => ({
    text,
    labels: { lawyermaxxing: 1 },
  }))
  const dial = expandTemplates(dialTemplates, slots, 240, rand).map((text) => ({
    text,
    labels: { lawyermaxxing: 1, spoken_slop: 1 },
  }))
  return [...narr, ...dial]
}

/**
 * Build synthetic diverse counting and bookkeeping clauses (narration and dialogue).
 * @param {() => number} rand
 */
function buildCountingBookkeeping(rand) {
  const narrTemplates = [
    '{S} {LOGVERB} the moment away in a mental {LEDGER}.',
    'It was pure {MATH}, cold and impossible to argue with.',
    '{S} was not keeping score, except the {TALLY} already stood at {N}.',
    'That brought the running {TALLY} to {N} {UNITS} in one evening.',
    '{S} silently added another mark to the {LEDGER} column.',
    'The {MATH} of the room was brutal and exact.',
    '{S} mentally {LOGVERB} the slip under future leverage.',
    '{S} counted {N} {UNITS}. {N_UP}. Every single one cataloged.',
    'Duly {LOGVERB} and archived in the back of {S_POSS} mind.',
    'Another entry went straight into {S_POSS} internal {LEDGER}.',
    '{S} ran the {MATH} twice and got the exact same deficit.',
    'The emotional {LEDGER} between them remained stubbornly unbalanced.',
    'Every deflection was itemized, dated, and {LOGVERB} in triplicate.',
    'That was {N} {UNITS} now, and {S} had not missed a single one.',
  ]
  const dialTemplates = [
    'Make that {N} {UNITS} you have dodged a direct answer.',
    'For the record, I objected to this arrangement from day one.',
    'Noted and {LOGVERB} in triplicate.',
    'That is {N} {UNITS} now. {N_UP}. I counted every one.',
    'Put that straight in the {LEDGER} under bad ideas.',
    'It is basic {MATH}, not a personal attack.',
    'Strike {N}, and do not pretend you lost count.',
    'Let the record show I warned you before we left.',
    'That goes right into my permanent {LEDGER}.',
    'Logged. Archived. Moving on.',
    'I am not keeping score, except you are down by {N} {UNITS}.',
    'Count them: {N} {UNITS} since Tuesday alone.',
    'Just simple {MATH}: you owe me {N} favors now.',
    'Consider that officially {LOGVERB} and entered into the transcript.',
    'Recorded for posterity, in case you forget tomorrow.',
    'Four deflections in ten minutes, and yes, I am tallying them.',
  ]
  const slots = {
    S: SUBJ,
    S_POSS: ['her', 'his', "Kira's", "Tomas's", "Nadia's"],
    LOGVERB: [
      'filed',
      'logged',
      'noted',
      'recorded',
      'archived',
      'cataloged',
      'indexed',
      'entered',
    ],
    LEDGER: ['ledger', 'dossier', 'archive', 'logbook', 'spreadsheet', 'registry', 'vault', 'file'],
    MATH: ['arithmetic', 'math', 'calculus', 'accounting', 'bookkeeping', 'tabulation'],
    TALLY: ['tally', 'count', 'score', 'total', 'scorecard'],
    N: SMALL_NUMS,
    N_UP: SMALL_NUMS.map((n) => n.toUpperCase()),
    UNITS: [
      'times',
      'strikes',
      'infractions',
      'deflections',
      'concessions',
      'warnings',
      'demerits',
    ],
  }
  const narr = expandTemplates(narrTemplates, slots, 220, rand).map((text) => ({
    text,
    labels: { counting_bookkeeping: 1 },
  }))
  const dial = expandTemplates(dialTemplates, slots, 230, rand).map((text) => ({
    text,
    labels: { counting_bookkeeping: 1, spoken_slop: 1 },
  }))
  return [...narr, ...dial]
}

/**
 * Build synthetic diverse meta-commentary and melodrama clauses.
 * @param {() => number} rand
 */
function buildMetaCommentary(rand) {
  const narrTemplates = [
    'Not {EMO1}. Not {EMO2}. Something {SHARP} underneath.',
    'Not {EMO1}, {EMO2}, and the shift was unmistakable.',
    '{S} moved with the practiced ease of someone who had survived {WORSE}.',
    'And the worst part was how {ADJ} it felt to admit it.',
    'Which was somehow {ADJ} than yelling would have been.',
    'The silence sat between them like a living thing waiting to pounce.',
    'It was an unspoken truth neither of them dared to name aloud.',
    '{S} spoke with the quiet precision of someone who had rehearsed this for years.',
    'Not a threat, merely a quiet promise wrapped in velvet.',
    'Something unspoken shifted in the air between them, heavy and irreversible.',
    'And {S} hated how {ADJ} that realization tasted.',
    'Never {EMO1}—only a cold, practiced {EMO2} that cut deeper.',
    'The truth kept arriving half a beat ahead of {S_POSS} composure.',
    '{S} looked at the table like a debt about to be collected.',
  ]
  const dialTemplates = [
    'Not a threat, a promise, and you know the difference.',
    'And the worst part is you actually believe that nonsense.',
    'Which is honestly hilarious coming from you right now.',
    'You stare at me like a debt you are waiting to collect.',
    'Not jealousy—pure exhaustion, which is somehow worse.',
    'Never pity, only disappointment, and that cuts harder.',
    'You say that with the practiced ease of someone who never stays.',
    'Which is terrifying, if you bother to think about it for two seconds.',
    'It is not anger, it is relief, and I hate that.',
    'You carry that apology like a shield you already dented.',
    'The hardest part is pretending none of this ever happened.',
    'Not forgiveness—a truce, and a fragile one at that.',
  ]
  const slots = {
    S: SUBJ,
    S_POSS: ['her', 'his', "Kira's", "Tomas's"],
    EMO1: ['triumph', 'anger', 'fear', 'grief', 'panic', 'regret', 'fury', 'guilt', 'mercy'],
    EMO2: ['sorrow', 'relief', 'resolve', 'exhaustion', 'dread', 'clarity', 'calm', 'spite'],
    SHARP: ['sharper', 'colder', 'heavier', 'darker', 'quieter', 'rawer'],
    WORSE: ['worse', 'far harsher winters', 'a dozen betrayals', 'too many goodbyes'],
    ADJ: ['worse', 'terrifying', 'absurd', 'pathetic', 'revealing', 'telling', 'unbearable'],
  }
  const narr = expandTemplates(narrTemplates, slots, 210, rand).map((text) => ({
    text,
    labels: { meta_commentary: 1 },
  }))
  const dial = expandTemplates(dialTemplates, slots, 160, rand).map((text) => ({
    text,
    labels: { meta_commentary: 1, spoken_slop: 1 },
  }))
  return [...narr, ...dial]
}

/**
 * Build synthetic diverse body-tic clauses.
 * @param {() => number} rand
 */
function buildBodyTics(rand) {
  const narrTemplates = [
    '{P} {MOUTH} opened, closed, and opened again without a sound.',
    '{P} {MOUTH} parted. Shut. Parted once more.',
    '{P} {HAND} turned {PALE} around the handle.',
    '{P} {HAND} went {PALE} as {S_LOW} gripped the counter.',
    '{P} breath hitched sharply in {S_POSS} throat.',
    '{P} jaw clenched so hard a muscle jumped in {S_POSS} cheek.',
    '{P} throat bobbed on a dry, ragged swallow.',
    '{P} pulse hammered frantically at the base of {S_POSS} neck.',
    '{P} thumb traced slow, absent circles against {S_POSS} palm.',
    '{P} stomach dropped straight through the floor.',
    '{P} shoulders locked rigid, every tendon strung wire-tight.',
    '{P} {MOUTH} snapped shut, teeth clicking together.',
    '{P} {HAND} blanched {PALE} around the wooden railing.',
    '{P} {HAND} blanched {PALE} over the steering wheel.',
    'A tight knot coiled low in {S_POSS} chest as {P_LOW} breath stuttered.',
  ]
  const dialTemplates = [
    'My knuckles are literally white just listening to you.',
    'Your jaw is clenched so tight you are going to crack a tooth.',
    'Watch your mouth open and close like a fish out of water.',
    'My pulse is hammering out of my chest right now.',
  ]
  const slots = {
    P: POSS,
    P_LOW: ['her', 'his', "Kira's", "Tomas's"],
    S_LOW: ['she', 'he'],
    S_POSS: ['her', 'his'],
    MOUTH: ['mouth', 'lips', 'jaw'],
    HAND: ['knuckles', 'fingers', 'hands', 'fists'],
    PALE: ['white', 'chalky', 'bloodless', 'pale', 'ashen'],
  }
  const narr = expandTemplates(narrTemplates, slots, 220, rand).map((text) => ({
    text,
    labels: { body_tic: 1 },
  }))
  const dial = expandTemplates(dialTemplates, slots, 48, rand).map((text) => ({
    text,
    labels: { body_tic: 1, spoken_slop: 1 },
  }))
  return [...narr, ...dial]
}

/**
 * Build rich clean human fiction / RP negatives across all hard negative domains.
 * @param {() => number} rand
 */
function buildCleanNegatives(rand) {
  const everydayDialogue = [
    'Did you remember to pick up olive oil on your way home?',
    'Let us leave before traffic backs up across the river bridge.',
    'I already fed the cat, so do not fall for her begging.',
    'Can you hand me the Philips screwdriver from the top drawer?',
    'If the rain lets up by noon, we can still paint the porch.',
    'You left your scarf hanging over the radiator again.',
    'Tell me honestly whether this soup needs more salt.',
    'I am not going to that wedding if it means sitting in traffic for four hours.',
    'No, I am driving tonight because you worked the early shift.',
    'Not today, maybe Saturday if my knee stops aching.',
    'Where did you put the spare set of shed keys?',
    'Hold the flashlight steady while I reset the breaker.',
    'She called from the train station and asked us to wait.',
    'Try the green tea instead, the roast tastes burnt.',
    'We can split the sandwich if you are not starving.',
    'Do you want the window cracked open or shut all the way?',
    'Thanks for bringing the ladder over on such short notice.',
    'Let me finish this email and then we can head out.',
    'I think your brother parked around the corner by the bakery.',
    'Wait right here while I grab an umbrella from the closet.',
    'That jacket actually looks way better with the cuffs rolled up.',
    'Sorry I snapped earlier, I barely slept last night.',
    'Remind me to water the basil before we lock up.',
    'Are we taking the highway or the back road past the orchard?',
    'You should probably wear boots, the trail is pure mud.',
    'Just toss the mail on the bench and sit down.',
    'I thought you said the pharmacy closed at six.',
    'Give me five minutes to change out of these wet socks.',
    'Did the plumber say when the replacement valve arrives?',
    'Never mind, I found my glasses under the newspaper.',
  ]
  const cleanBoundaries = [
    'Do not touch my bag without asking me first.',
    'I said no, and I am not changing my mind.',
    'Please do not take pictures of me right now.',
    'I do not consent to being filmed in my own kitchen.',
    'Stop right there and give me some space.',
    'You do not have my permission to share those messages.',
    'Keep my phone number private, please.',
    'No cameras in the bedroom, that is off limits.',
    'Ask me before you borrow my car next time.',
    'I refuse to stay in a room where people shout at me.',
    'Please respect my privacy and close the door.',
    'Do not post that photo online without asking everyone first.',
    'If I say stop, you need to stop immediately.',
    'That topic is off limits tonight, let us talk about something else.',
    'I do not agree to that plan, find another way.',
    'Nobody else gets to read my journal.',
    'Do not touch my shoulder when I am holding a hot pan.',
    'I am not comfortable with strangers having our address.',
  ]
  const cleanNumbers = [
    'The train pulls into platform {N} at {HR}:15 sharp.',
    'She poured {N} cups of coffee and carried them to the porch.',
    'He was {AGE} years old when his family moved to the coast.',
    'The grocery bill came to {PRICE} dollars after the coupon.',
    'They hiked {N} miles up the ridge before stopping for lunch.',
    'Wait {N} minutes for the yeast to foam before adding flour.',
    'Room {ROOM} is at the far end of the second floor hallway.',
    'The bookstore opens at {HR}:00 and closes right before sunset.',
    'He bought {N} loaves of sourdough and a jar of honey.',
    'Only {N} pages remained before the end of the chapter.',
    'The bus runs every {MIN} minutes on weekday mornings.',
    'She folded {N} clean towels and stacked them on the shelf.',
    'There were {N} chairs left around the wooden picnic table.',
    'The ferry takes about {MIN} minutes to cross the bay.',
    'He packed {N} spare shirts and a raincoat into the duffel.',
    'By {HR}:30 the streetlights flickered on along the avenue.',
  ]
  const cleanActions = [
    '{S} unlocked the front door and set the groceries on the counter.',
    '{S} rinsed the mud off {S_POSS} boots under the garden hose.',
    '{S} opened the kitchen window to let the cinnamon smoke drift out.',
    '{S} closed the shutters before the wind rattled the glass.',
    '{S} stirred the simmering broth and tasted a spoonful.',
    '{S} folded the map carefully along its worn creases.',
    '{S} pulled on a wool sweater and stepped onto the porch.',
    '{S} brushed crumbs off the tablecloth into {S_POSS} cupped palm.',
    '{S} hung the wet coat over the back of a wooden chair.',
    '{S} reached across the table to pass the salt shaker.',
    '{S} leaned back against the fence watching the clouds drift east.',
    '{S} picked up the wrench and tightened the loose bolt.',
    '{S} opened the envelope, skimmed the dates, and set it beside the lamp.',
    '{S} poured cold water into the kettle and clicked the switch.',
    '{S} checked the tire pressure before backing out of the driveway.',
    '{S} laced {S_POSS} running shoes on the bottom step of the stairs.',
    '{S} smiled faintly and slid the extra plate across the counter.',
    '{S} rubbed a smudge of flour off {S_POSS} forearm with a towel.',
    '{S} tilted {S_POSS} head and squinted at the road sign.',
    '{S} lifted {S_POSS} chin to see over the crowded counter.',
    '{S} tucked a loose strand of hair behind {S_POSS} ear.',
    '{S} shrugged {S_POSS} shoulders and walked toward the door.',
    '{S} rested {S_POSS} chin on {S_POSS} palm while thinking.',
    '{S} wiped {S_POSS} hands dry on a dish towel.',
    '{S} raised {S_POSS} eyebrows at the empty cookie jar.',
    '{S} rubbed {S_POSS} eyes after staring at the screen all afternoon.',
    '{S} nodded once and slipped the keys into {S_POSS} pocket.',
    '{S} took a slow sip of water and set the glass down.',
    '{S} crossed {S_POSS} arms against the cool evening breeze.',
    '{S} tapped {S_POSS} fingers lightly on the steering wheel at the red light.',
    '{S} leaned {S_POSS} shoulder against the doorframe and smiled.',
    '{S} shook {S_POSS} head and reached for the kettle.',
    '{S} took a deep breath of fresh pine air on the trail.',
  ]
  const cleanNarration = [
    'Rain drummed steadily against the tin roof of the greenhouse.',
    'Late afternoon sunlight slanted through the dusty blinds onto the rug.',
    'A distant freight train rumbled across the valley past the pines.',
    'Warm steam curled up from the mug, smelling faintly of cardamom.',
    'The harbor smelled of salt, wet rope, and frying onions from the pier.',
    'Snow had drifted halfway up the cellar door overnight.',
    'Crickets started up in the tall grass as the porch lamp buzzed.',
    'The old floorboards creaked softly under every careful step.',
    'Her laugh came out warm and surprised, easing the awkwardness immediately.',
    'He looked tired around the eyes, though his voice stayed gentle.',
    'Grief sat quietly in the house after the guests drove away.',
    'Relief washed over her as the headlights finally turned into the lane.',
    'The orchard rows stretched downhill toward the stone creek bed.',
    'A red robin hopped along the wet fence rail hunting for beetles.',
  ]
  const hardLexicalTraps = [
    'He tossed another dry birch log onto the crackling hearth fire.',
    'She found a yellow sticky note taped to the refrigerator door.',
    'They spun an old jazz record on the turntable while cooking pasta.',
    'She smoothed the chipped edge of her thumbnail with an emery file.',
    'You can always count on {N1} to show up early with extra chairs.',
    'He ironed a crisp white cotton shirt before the job interview.',
    'The waiter brought the dinner bill tucked inside a leather folder.',
    'She leaned over the counter to order two toasted bagels.',
    'The kayak drifted out through the rocky mouth of the river.',
    'Queen Eleanor ruled the northern provinces for thirty peaceful years.',
    'It was a fine autumn afternoon for walking along the canal.',
    'He carried a wooden case of apple cider down to the cellar.',
    'She wrote a quick note on the margin of the recipe card.',
    'The tailor measured his sleeve length with a yellow cloth tape.',
    'He plugged his phone in to charge before going to sleep.',
    'The waves rolled in with a steady, soothing motion against the hull.',
    'She opened the brass latch and closed the garden gate behind her.',
    'Her white canvas sneakers were already streaked with red clay.',
    'He placed the silver coin on the wooden counter and nodded.',
    'The library keeps local newspapers on microfilm in the basement.',
    'She signed the delivery slip and thanked the courier.',
    'He checked the weather report on his phone before grabbing a jacket.',
    'The judge at the county fair awarded first prize to her apple pie.',
    'They followed the trail markers painted white on the oak trunks.',
  ]

  const cleanDialogueTemplates = [
    'Can you grab {ITEM} from {PLACE} before we head out?',
    'I think {N1} left {ITEM} sitting near {PLACE}.',
    'Do you want {FOOD} for dinner, or should we cook {FOOD2}?',
    'Let us wait until {TIME} before driving across {PLACE2}.',
    'Sorry I missed your call, I was stuck at {PLACE} with {N1}.',
    'Tell {N1} to bring {ITEM} when they come over on {DAY}.',
    'Honestly, {FOOD} tastes much better once it cools down a little.',
    'Why don’t we take {PLACE2} instead of sitting in highway traffic?',
    'No, I already checked {PLACE}, and {ITEM} was not there.',
    'Maybe {DAY}, if my schedule clears up before {TIME}.',
    'Hold on, let me find {ITEM} before you lock the front door.',
    'Thanks for helping {N1} carry {ITEM} up the back stairs.',
    'You should ask {N1} whether they still need {ITEM} tomorrow.',
    'If it rains on {DAY}, we can move the chairs inside {PLACE}.',
    'Wait a second, did you remember to turn off the oven?',
    'I barely slept last night, so please pour me a strong cup of coffee.',
  ]
  const cleanNarrationTemplates = [
    '{S} carried {ITEM} across {PLACE} and set it down carefully.',
    'Outside the window, {WEATHER} drifted slowly over {PLACE2}.',
    '{S} paused by {PLACE} to listen for {N1} coming up the steps.',
    'The smell of {FOOD} drifted out of the kitchen while {S} sorted the mail.',
    '{S} laughed quietly, shaking rain off {S_POSS} sleeves near the doorway.',
    'Light from the streetlamp spilled across {PLACE}, warming the floorboards.',
    '{S} remembered how {N1} used to spend every {DAY} repairing bicycles.',
    'After dinner, {S} washed the pans and stacked them beside the sink.',
    'Even without speaking, {S} looked noticeably more relaxed than earlier.',
    'The old clock above {PLACE} ticked steadily while {S} read the letter.',
    '{S} reached into the canvas bag, pulled out {ITEM}, and handed it to {N1}.',
    'By {TIME}, the wind had died down and the road through {PLACE2} lay quiet.',
  ]
  const cleanSlots = {
    S: SUBJ,
    S_POSS: ['her', 'his'],
    N1: NAMES,
    ITEM: [
      'the lantern',
      'the spare jacket',
      'the toolbox',
      'the thermos',
      'the notebook',
      'the umbrella',
      'the folded map',
      'the grocery list',
      'the brass keys',
      'the ceramic bowl',
    ],
    PLACE: [
      'the porch',
      'the hallway bench',
      'the workshop',
      'the pantry shelf',
      'the greenhouse',
      'the back shed',
      'the kitchen island',
      'the mudroom',
    ],
    PLACE2: [
      'the east bridge',
      'the river road',
      'the cedar ridge',
      'the orchard lane',
      'the harbor pier',
      'the canyon trail',
    ],
    FOOD: ['roast chicken', 'lentil soup', 'sourdough toast', 'baked pears', 'garlic noodles'],
    FOOD2: ['fried rice', 'tomato pasta', 'grilled trout', 'vegetable stew'],
    TIME: ['six o’clock', 'noon', 'sunset', 'half past seven', 'nine'],
    DAY: ['Tuesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
    WEATHER: ['thin fog', 'light drizzle', 'pale sunlight', 'dry autumn leaves', 'cool wind'],
  }

  const numExpanded = expandTemplates(
    cleanNumbers,
    {
      N: ['two', 'three', 'four', 'five', 'six', 'seven', 'eight'],
      HR: ['6', '7', '8', '9', '10', '11'],
      AGE: ['nineteen', 'twenty-six', 'thirty-four', 'forty-two', 'fifty-one'],
      PRICE: ['fourteen', 'twenty-three', 'thirty-eight', 'nineteen'],
      ROOM: ['204', '312', '108', '415'],
      MIN: ['fifteen', 'twenty', 'thirty', 'forty-five'],
    },
    180,
    rand,
  )
  const actExpanded = expandTemplates(cleanActions, { S: SUBJ, S_POSS: ['her', 'his'] }, 320, rand)
  const trapExpanded = expandTemplates(hardLexicalTraps, { N1: NAMES }, 120, rand)
  const genDial = expandTemplates(cleanDialogueTemplates, cleanSlots, 240, rand)
  const genNarr = expandTemplates(cleanNarrationTemplates, cleanSlots, 220, rand)

  const allClean = [
    ...everydayDialogue,
    ...cleanBoundaries,
    ...cleanNarration,
    ...genDial,
    ...genNarr,
    ...numExpanded,
    ...actExpanded,
    ...trapExpanded,
  ]
  return allClean.map((text) => ({ text, labels: {} }))
}

/**
 * Append labeled rows from existing list case files.
 * @param {Array<{ text: string, labels: Record<string, number> }>} raw
 */
function appendListCases(raw) {
  /** @type {readonly [string, Record<string, number>][]} */
  const caseSources = [
    ['legal.txt', { lawyermaxxing: 1 }],
    ['clerical.txt', { counting_bookkeeping: 1 }],
    ['counting.txt', { counting_bookkeeping: 1 }],
    ['melodrama.txt', { meta_commentary: 1 }],
    ['body.txt', { body_tic: 1 }],
  ]
  for (const [file, labels] of caseSources) {
    for (const text of loadCasePositives(file)) {
      const isQuoted = text.includes('"') || text.includes('“')
      raw.push({
        text: text.replace(OUTER_QUOTES, ''),
        labels: isQuoted ? { ...labels, spoken_slop: 1 } : { ...labels },
      })
    }
  }
}

/**
 * Assemble the complete deduplicated, holdout-filtered training dataset.
 */
function buildTrainingDataset() {
  const rand = makePrng(20261216)
  const holdout = loadHoldoutKeys()
  /** @type {Array<{ text: string, labels: Record<string, number> }>} */
  const raw = [
    ...buildLawyermaxxing(rand),
    ...buildCountingBookkeeping(rand),
    ...buildMetaCommentary(rand),
    ...buildBodyTics(rand),
    ...buildCleanNegatives(rand),
  ]
  appendListCases(raw)

  /** @type {Map<string, { text: string, y: number[] }>} */
  const dedup = new Map()
  let leakedFiltered = 0
  for (const row of raw) {
    const key = normalizeKey(row.text)
    if (!key || key.length < 4) continue
    if (holdout.has(key)) {
      leakedFiltered++
      continue
    }
    const existing = dedup.get(key)
    const y = LABELS.map((label) => (row.labels[label] ? 1 : 0))
    if (existing) {
      for (let i = 0; i < LABELS.length; i++) existing.y[i] = Math.max(existing.y[i], y[i])
    } else {
      dedup.set(key, { text: row.text, y })
    }
  }
  return { rows: [...dedup.values()], leakedFiltered }
}

/**
 * Curated canonical prototype bank (strictly disjoint from holdout benchmark).
 */
function buildPrototypeSpecs() {
  const holdout = loadHoldoutKeys()
  /** @type {Array<{ id: string, pack: string, text: string }>} */
  const positiveRaw = [
    // Legal / lawyermaxxing
    ...[
      'That is a new household statute, drafted on the spot and legally binding.',
      'My ruling stands final without any right of appeal.',
      'Objection overruled, motion denied, case dismissed.',
      'I do not write the laws around here, I merely enforce them.',
      'You are found guilty on every single count before the tribunal.',
      'Under clause four of our unspoken contract, your excuse is void.',
      'Effective immediately, that precedent becomes official policy.',
      'Who granted you jurisdiction to overturn my decree?',
      'You cannot just rewrite the bylaws mid-argument and walk away.',
      'No exceptions, no appeals, and no loopholes will be tolerated.',
      'Consider this your formal indictment for reckless stubbornness.',
      'That verdict came down harsh and unappealable before he could reply.',
      'He treated every domestic disagreement like an appellate courtroom trial.',
      'She pronounced judgment with the stern finality of a magistrate.',
      'Nobody gets to storm in here and unilaterally void the protocol.',
      'You cannot simply decide what counts as admissible evidence here.',
      'That is strictly prohibited under house canon and completely unlawful.',
      'You walked into my study at midnight without a single warning.',
      'You stood outside my kitchen window at three in the morning.',
      'Case closed, gavel down, the prosecution rests.',
    ].map((text, idx) => ({ id: `legal-${idx + 1}`, pack: 'legal', text })),

    // Clerical / bookkeeping
    ...[
      'She filed that tiny slip straight into her mental ledger for later.',
      'Noted, logged, and archived in triplicate for future leverage.',
      'For the record, I opposed this reckless scheme from the very beginning.',
      'Let the official transcript reflect that I warned you twice.',
      'It was cold, brutal arithmetic, stripped of every polite illusion.',
      'He entered the debt into a private column in the back of his mind.',
      'Every hesitation was itemized, dated, and cross-referenced in her dossier.',
      'Duly recorded in the permanent registry with zero margin for error.',
      'Put that remark straight into the ledger under catastrophic ideas.',
      'The emotional bookkeeping between them remained hopelessly out of balance.',
      'She ran the grim calculus twice and arrived at the same deficit.',
      'Logged without comment and tucked away into the vault.',
      'Consider that officially notarized and appended to the permanent file.',
      'It is basic math, not an emotional overreaction.',
      'He audited every apology she had ever offered and found them wanting.',
      'A neat footnote added to the margins of their ongoing dossier.',
    ].map((text, idx) => ({ id: `clerical-${idx + 1}`, pack: 'clerical', text })),

    // Counting / tallies
    ...[
      'That is four times now. FOUR. I counted every single one.',
      'Make that six deflections in less than ten minutes.',
      'She was not keeping score, except the tally already sat at seven.',
      'Strike three, and do not pretend you somehow lost track.',
      'He brought the evening count up to five unanswered warnings.',
      'Count them: eight separate concessions since Tuesday morning.',
      'I am not tallying mistakes, except you are already down by four.',
      'That pushed the running score to nine infractions in one night.',
      'Five times she dodged the question, and he marked every single one.',
      'Another notch carved onto an already crowded mental scoreboard.',
      'Seven strikes and still counting, with no end in sight.',
      'Three retreats, two half-truths, and a tally that refused to shrink.',
      'He recounted the ledger entries and came up with six clear faults.',
      'Make that five promises broken before the week even ended.',
    ].map((text, idx) => ({ id: `counting-${idx + 1}`, pack: 'counting', text })),

    // Melodrama / meta-commentary
    ...[
      'Not triumph. Not grief. Something colder and sharper waiting underneath.',
      'Not anger, merely a quiet exhaustion that cut far deeper.',
      'He moved with the practiced ease of someone who had survived far worse.',
      'And the worst part was how effortless it felt to lie about it.',
      'Which was somehow far more terrifying than shouting would have been.',
      'The silence settled between them like a living thing biding its time.',
      'She stared at him like a debt she was finally ready to collect.',
      'Not a threat, merely a calm promise wrapped in polite words.',
      'It was an unspoken truth neither of them dared to voice aloud.',
      'Never pity, only cold disappointment, and he hated how much it stung.',
      'Something heavy and irreversible shifted in the quiet air between them.',
      'The hardest part was pretending none of it had ever mattered.',
      'She spoke with the quiet precision of someone who had rehearsed goodbye.',
      'Which is honestly absurd coming from someone who never stays.',
      'Not forgiveness, just a fragile truce built over old fractures.',
      'And she hated how deeply that quiet admission unsettled her.',
    ].map((text, idx) => ({ id: `melodrama-${idx + 1}`, pack: 'melodrama', text })),

    // Body tics
    ...[
      'Her mouth opened, closed, and opened again without making a sound.',
      'His lips parted, shut tight, and parted once more in disbelief.',
      'Her knuckles turned bone-white where she gripped the kitchen counter.',
      'His fingers went chalky and bloodless around the steering wheel.',
      'Her breath hitched sharply in the tight column of her throat.',
      'His jaw clenched so hard a muscle ticked visibly along his cheek.',
      'Her throat bobbed on a dry, unsteady swallow.',
      'His pulse hammered frantically against the base of his neck.',
      'Her thumb traced slow, absent circles across the back of his hand.',
      'His stomach plummeted straight through the wooden floorboards.',
      'Her shoulders locked rigid, every tendon pulled taut as wire.',
      'His hands blanched pale as he crushed the paper cup.',
      'A tight knot coiled in her chest while her breath stuttered.',
      'Her jaw snapped shut with an audible click of teeth.',
    ].map((text, idx) => ({ id: `body-${idx + 1}`, pack: 'body', text })),
  ]

  const negativeRaw = [
    'Did you pick up fresh cilantro when you stopped by the market?',
    'Let us leave early so we beat the rush over the east bridge.',
    'I already walked the dog, so she just wants extra treats.',
    'Pass me the wooden spoon before the sauce sticks to the pan.',
    'Do not touch my backpack without asking me first.',
    'I said no, and I am not going to argue about it.',
    'Please do not film me while I am getting ready.',
    'You do not have my permission to forward that email.',
    'Keep my address private, I do not want strangers showing up.',
    'Stop right there and step back from the doorway.',
    'The morning train leaves platform four at 7:20 sharp.',
    'She poured two mugs of peppermint tea and set them on coasters.',
    'He was twenty-eight when he opened the bicycle repair shop.',
    'The hardware receipt came to nineteen dollars including tax.',
    'We walked three miles along the bluffs before turning back.',
    'Wait ten minutes for the oven to finish preheating.',
    'She unlocked the back door and set the laundry basket on the bench.',
    'He opened the tall window to let the cool evening air inside.',
    'She closed the heavy curtains before switching on the desk lamp.',
    'He tossed another split oak log onto the glowing coals.',
    'She left a handwritten note beside the coffee grinder.',
    'They put a quiet jazz record on while chopping vegetables.',
    'She smoothed a jagged nail with a cardboard emery file.',
    'You can always count on Tomas to bring extra folding chairs.',
    'He wore a clean white linen shirt to the summer picnic.',
    'The server dropped the lunch bill near the salt shaker.',
    'She walked up to the counter to order two iced coffees.',
    'The sailboat glided gently out through the mouth of the cove.',
    'Rain tapped lightly against the skylights above the attic stairs.',
    'Warm sunlight pooled across the floorboards beside the sleeping cat.',
    'Not today, maybe Sunday afternoon if the weather clears up.',
    'No, I am cooking tonight since you handled dinner yesterday.',
    'Where did you set the spare batteries for the porch lantern?',
    'Sorry I was quiet earlier, I had a long day at the clinic.',
    'Grab a thick sweater before heading down to the dock.',
    'She smiled softly and handed him the extra pair of wool gloves.',
    'He tightened the loose cabinet hinge with a small screwdriver.',
    'The orchard smelled of damp earth and ripe apples after the shower.',
    'Her relief showed immediately as the headlights pulled into the drive.',
    'He checked the forecast on his phone and folded the map away.',
    'The blue canoe rested upside down on two cedar sawhorses.',
    'Please ask before borrowing my headphones next time.',
    'Nobody else gets to read my sketchbook without being invited.',
    'If I ask you to stop, you stop right away.',
    'The bakery on Fifth Street sells fresh rye bread until noon.',
    'She packed four pairs of wool socks into her hiking pack.',
    'He brushed sawdust off his jeans and hung up the handsaw.',
    'A flock of sparrows scattered from the lilac bushes by the fence.',
    'The library closes at eight on Thursdays during the winter term.',
    'I think we still have half a loaf of bread in the freezer.',
    'She tilted her head and listened to the rain outside.',
    'He lifted his chin toward the second-story window.',
    'She shrugged her shoulders and handed back the receipt.',
    'He wiped his hands on a clean dish towel beside the sink.',
    'She tucked her hair behind her ear and read the note again.',
    'He rested his chin on his palm while watching the traffic.',
    'She shook her head quietly and poured another mug of tea.',
    'He crossed his arms against the chill wind off the harbor.',
  ]

  const positive = positiveRaw.filter((item) => !holdout.has(normalizeKey(item.text)))
  const negative = negativeRaw
    .filter((text) => !holdout.has(normalizeKey(text)))
    .map((text, idx) => ({ id: `clean-${idx + 1}`, text }))
  return { positive, negative }
}

export { LABELS, buildPrototypeSpecs, buildTrainingDataset, makePrng, normalizeKey }
