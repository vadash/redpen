// Positive AI roleplay slop generators for lawyermaxxing, prohibitions, indictments,
// counting, tallying, clerical bookkeeping, and corpo-speak (past & present tense).

import { tropeGroup } from './dataset-groups.mjs'

const CHARACTERS = [
  { name: 'She', subj: 'she', obj: 'her', poss: 'her', possCap: 'Her' },
  { name: 'He', subj: 'he', obj: 'him', poss: 'his', possCap: 'His' },
  { name: 'Kira', subj: 'she', obj: 'her', poss: 'her', possCap: "Kira's" },
  { name: 'Tomas', subj: 'he', obj: 'him', poss: 'his', possCap: "Tomas's" },
  { name: 'Nadia', subj: 'she', obj: 'her', poss: 'her', possCap: "Nadia's" },
  { name: 'Gavin', subj: 'he', obj: 'him', poss: 'his', possCap: "Gavin's" },
  { name: 'Rina', subj: 'she', obj: 'her', poss: 'her', possCap: "Rina's" },
  { name: 'Owen', subj: 'he', obj: 'him', poss: 'his', possCap: "Owen's" },
  { name: 'Bram', subj: 'he', obj: 'him', poss: 'his', possCap: "Bram's" },
  { name: 'Sora', subj: 'she', obj: 'her', poss: 'her', possCap: "Sora's" },
  { name: 'Iris', subj: 'she', obj: 'her', poss: 'her', possCap: "Iris's" },
  { name: 'Colt', subj: 'he', obj: 'him', poss: 'his', possCap: "Colt's" },
]
const CHARACTER_SLOT = /\{(?:S|S_MID|S_LOW|S_OBJ|S_POSS|P|P_LOW)\}/u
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
  'fourteen',
  'seventeen',
  'twenty-three',
]

/**
 * Expand template strings with deterministic slot combinations, preserving template group IDs
 * so grouped validation holds out whole unseen patterns instead of name-swapped copies.
 * @param {readonly string[]} templates
 * @param {Record<string, readonly string[]>} slots
 * @param {number} perTemplate
 * @param {string} groupPrefix
 * @param {Record<string, number>} labels
 * @param {() => number} rand
 * @returns {Array<{ text: string, labels: Record<string, number>, group: string }>}
 */
function expandGrouped(templates, slots, perTemplate, groupPrefix, labels, rand) {
  /** @type {Array<{ text: string, labels: Record<string, number>, group: string }>} */
  const out = []
  const keys = Object.keys(slots)
  templates.forEach((tpl, idx) => {
    const group =
      Object.keys(labels).length > 0
        ? tropeGroup(tpl, `${groupPrefix}-${idx}`)
        : `${groupPrefix}-${idx}`
    const repeats = tpl.includes('{') ? perTemplate : 1
    for (let k = 0; k < repeats; k++) {
      let text = tpl
      if (CHARACTER_SLOT.test(tpl)) {
        const actor = CHARACTERS[Math.floor(rand() * CHARACTERS.length)]
        text = text
          .replaceAll('{S}', actor.name)
          .replaceAll('{S_MID}', actor.subj)
          .replaceAll('{S_LOW}', actor.subj)
          .replaceAll('{S_OBJ}', actor.obj)
          .replaceAll('{S_POSS}', actor.poss)
          .replaceAll('{P}', actor.possCap)
          .replaceAll('{P_LOW}', actor.poss)
      }
      for (const key of keys) {
        const vals = slots[key]
        const pick = vals[Math.floor(rand() * vals.length)]
        text = text.replaceAll(`{${key}}`, pick)
        if (key === 'N') text = text.replaceAll('{N_UP}', pick.toUpperCase())
      }
      out.push({ text, labels, group })
    }
  })
  return out
}

/**
 * Wrap hand-authored single-instance sentences with unique group IDs.
 * @param {readonly string[]} lines
 * @param {string} groupPrefix
 * @param {Record<string, number>} labels
 * @returns {Array<{ text: string, labels: Record<string, number>, group: string }>}
 */
function wrapSingles(lines, groupPrefix, labels) {
  return lines.map((text, idx) => ({
    text,
    labels,
    group:
      Object.keys(labels).length > 0
        ? tropeGroup(text, `${groupPrefix}-${idx}`)
        : `${groupPrefix}-${idx}`,
  }))
}

/**
 * Build diverse lawyermaxxing, rule-making, prohibition, and indictment clauses
 * across past and present tense, narration and dialogue, pronouns and proper names.
 * @param {() => number} rand
 */
function buildLawyermaxxing(rand) {
  const narrTemplates = [
    '{S} treated the apology as a subpoena served {PLACE}.',
    '{S} found every excuse inadmissible under {S_POSS} private {RULE}.',
    '{S} claimed jurisdiction over every conversation held {PLACE}.',
    '{S} demanded restitution for the silence left behind {WHEN}.',
    '{S} delivered an indictment instead of an answer {PLACE}.',
    '{S} regarded the missing letter as a smoking gun under {S_POSS} house {RULE}.',
    '{S} treated the embrace as a binding stipulation under {S_POSS} newest {RULE}.',
    '{S} declared the fragile truce null and void {WHEN}.',
    '{S} declared a new {RULE} on the spot, {BINDING}.',
    '{S} declares a new {RULE} on the spot, {BINDING}.',
    'The {VERDICT} came back {OUTCOME} before anyone could speak.',
    'The {VERDICT} comes back {OUTCOME} before anyone can speak.',
    '{S} treated the kitchen argument like a {COURT} {HEARING}.',
    '{S} treats the argument like a formal {COURT} {HEARING}.',
    'There was no appeal left once {S_MID} issued that {RULE}.',
    'There is no appeal left once {S_MID} issues that {RULE}.',
    'By {S_POSS} own {RULE}, the matter was settled and closed.',
    'That {RULE} stood {BINDING}, with zero room for negotiation.',
    'That {RULE} stands {BINDING}, leaving zero room for appeal.',
    '{S} did not write the {RULE}s; {S_LOW} only enforced every clause.',
    '{S} does not invent the {RULE}s; {S_LOW} merely enforces them.',
    'Every objection was overruled before {S_MID} finished the sentence.',
    'It was an enforceable {RULE}, drafted mid-argument and immediately active.',
    'The unspoken contract between them had just been amended without consent {CONTEXT}.',
    '{S} pronounced the {VERDICT} with the finality of a magistrate.',
    'Under clause four of {S_POSS} private {RULE}, excuses were inadmissible.',
    'No loophole existed in the {RULE} {S_MID} had just fabricated.',
    'The case against him was closed on all counts before dinner {CONTEXT}.',
    '{S} handed down the {VERDICT} as though banging an invisible gavel.',
    '{S} cited section three of an entirely invented {RULE} to end the debate.',
    'That was a brand new {RULE}, and {S_MID} had just {MADE} it.',
    '{S} could not just decide the {RULE} applied to everyone else.',
    'Nobody could just rewrite the {RULE} mid-sentence and leave.',
  ]
  const dialTemplates = [
    'Your apology is inadmissible under the {RULE} I just drafted.',
    'I am subpoenaing every excuse you made {WHEN}.',
    'The verdict on what happened {PLACE} is guilty on all counts.',
    'You have no jurisdiction over the promises I made {WHEN}.',
    'This is a load-bearing beam {PLACE}, and I still want it removed.',
    'For the record, your latest {RULE} has no legal standing here.',
    'Your silence constitutes a breach of our {RULE}, effective immediately.',
    'I hereby indict you for every excuse you offered {WHEN}.',
    'That is a brand new {RULE}, and I just {MADE} it.',
    'That was a brand new {RULE}, and I just {MADE} it.',
    'My {VERDICT} stands without appeal, so drop it.',
    'My {VERDICT} stood without appeal, case closed.',
    'You cannot just rewrite the {RULE} whenever it suits you.',
    'You could not just rewrite the {RULE} whenever it suited you.',
    'Objection denied, motion dismissed, we are moving on {CONTEXT}.',
    'Who gave you jurisdiction to decide how this household runs?',
    'That is completely {ILLEGAL} under house {RULE}, and you know it.',
    'That was strictly {ILLEGAL} under our {RULE}, no exceptions.',
    'Nobody gets to walk in here and unilaterally overturn my {RULE}.',
    'I do not {MAKE} the {RULE}s, I merely uphold them.',
    'I did not {MAKE} the {RULE}s, I only enforce them.',
    'You are guilty on all counts and the sentence is final {CONTEXT}.',
    'Effective immediately, that {RULE} is {BINDING}.',
    'You cannot just say something like that and expect no penalty {CONTEXT}.',
    'You could not simply stand there and declare the debate over {CONTEXT}.',
    'You cannot just waltz in here and void our agreement {CONTEXT}.',
    'That precedent is now official {RULE}, no exceptions granted.',
    'Consider this your formal notice under section two {CONTEXT}.',
    'I am overruling that excuse right now, case dismissed {CONTEXT}.',
    'You {ACT_PAST} {PLACE}, {WHEN}, without a single word of warning.',
    'You {ACT_PAST} {PLACE}, {WHEN}, and now you expect an acquittal?',
    'Exhibit A: you {ACT_PAST} {PLACE}, {WHEN}.',
    'You {ACT_PAST} {PLACE} {WHEN} and pretended nothing happened.',
    'You cannot just say something like that and walk away {CONTEXT}.',
    'You do not just get to decide the {RULE} on a whim.',
    'You cannot just show up {PLACE} {WHEN} and expect silence.',
    'Nobody just gets to announce a new {RULE} and end the argument.',
    'You could not simply say that and expect everyone to nod {CONTEXT}.',
    'Who put you in charge of enforcing this {RULE} anyway?',
  ]
  const slots = {
    CONTEXT: [
      'after the siege',
      'when you came back',
      'before the last ferry left',
      'after our argument',
    ],
    RULE: [
      'rule',
      'law',
      'policy',
      'statute',
      'protocol',
      'canon',
      'decree',
      'ordinance',
      'bylaw',
      'mandate',
      'edict',
      'regulation',
    ],
    MADE: ['ratified', 'decreed', 'enacted', 'fabricated', 'drafted', 'invented'],
    MAKE: ['invent', 'draft', 'write', 'fabricate', 'author'],
    ILLEGAL: ['unlawful', 'illegal', 'forbidden', 'prohibited', 'banned', 'inadmissible'],
    BINDING: [
      'legally binding',
      'effective immediately',
      'without appeal',
      'locked in permanently',
      'strictly enforceable',
    ],
    VERDICT: ['verdict', 'ruling', 'judgment', 'decision', 'sentence', 'decree'],
    OUTCOME: [
      'guilty on all counts',
      'final and unappealable',
      'settled beyond dispute',
      'binding without appeal',
    ],
    COURT: ['courtroom', 'tribunal', 'appellate', 'magistrate', 'supreme'],
    HEARING: ['hearing', 'indictment', 'cross-examination', 'prosecution', 'arraignment'],
    ACT_PAST: [
      'walked',
      'stood',
      'sat',
      'slipped',
      'stormed',
      'broke in',
      'showed up',
      'hid the letter',
      'lied to my face',
    ],
    PLACE: [
      'in a dark room',
      'in the kitchen',
      'on the back stairs',
      'outside the office',
      'in the hallway',
      'across the courtyard',
      'behind the counter',
    ],
    WHEN: [
      'at midnight',
      'at two in the morning',
      'yesterday afternoon',
      'before sunrise',
      'on a Tuesday night',
      'before anyone woke up',
    ],
  }
  const singleNarr = [
    'That quiet pause was doing heavy load-bearing work between them.',
    'That polite smile was doing heavy load-bearing work over old resentment.',
    'That single glance carried the weight of a formal subpoena.',
    'She treated his hesitant apology like a hostile witness on the stand.',
    'He delivers the boundary like a courtroom clerk reading charges aloud.',
    'The silent truce was now officially voided for breach of contract.',
    'Her silence functions as judge, jury, and final magistrate.',
    'He cross-examined every flimsy excuse until the alibi collapsed.',
    'The terms of engagement had been redrafted without a single signature.',
    'She stamped the whole argument inadmissible and refused further testimony.',
    'It was settled law between them before the coffee even cooled.',
    'He invoked an ancient house bylaw neither of them had ever agreed to.',
    'Her gaze weighed the alibi and found it wholly circumstantial.',
    'He argues his defense like a barrister pleading before a hanging judge.',
    'The unspoken treaty had an escape clause she had never noticed.',
    'She overruled his protest with a crisp flick of her wrist.',
    'That admission served as the smoking gun he had waited all week to find.',
    'He ran the domestic dispute strictly by the book, citing every past offense.',
    'By house canon, the person who broke the mug lost voting rights.',
    'She frames the morning argument as an open-and-shut indictment.',
    'She left the evidence on the counter before dawn without a single explanation.',
    'The household edict took effect immediately across every room in the flat.',
    'Effective immediately, with zero right of appeal.',
    'Objection overruled before he could finish breathing.',
    'She invoked an unwritten protocol as though citing federal precedent.',
    'He delivered the reprimand with the clipped authority of a senior prosecutor.',
    'The informal agreement had been unilaterally amended without a quorum.',
    'Every word out of her mouth sounded like a deposition exhibit.',
    'He treated her hesitation as a binding stipulation of guilt.',
    'That single silence carried the finality of a supreme court ruling.',
    'She drew up new terms of engagement before he could open his mouth.',
    'He laid out the indictment item by item as though addressing a jury.',
  ]
  const singleDial = [
    'That silence is carrying load-bearing guilt and we both know it.',
    'That silence is doing a whole lot of load-bearing work right now.',
    'And for the record, nobody asked for your ruling on my life.',
    'For the record, I objected to this arrangement from day one.',
    'Let the record show I warned you before we left.',
    'For the record, I never signed off on this.',
    'Let the transcript reflect that I tried to warn you twice already.',
    'And for the record, your numbers do not even add up.',
    'You cannot just drop a bomb like that and expect me to shrug.',
    'You cannot just decide the argument is finished because you are tired.',
    'You could not just say that and walk out of the room.',
    'You cannot simply change the statutes in the middle of the game.',
    'Who do you think you are, acting as judge and jury over one mistake?',
    'Since when do you get unilateral veto power over our household policy?',
    'I am not on trial here, so stop building a case against me.',
    'Strike that remark from the record before I lose my patience.',
    'That excuse is circumstantial at best and wholly inadmissible.',
    'Under what statute is it illegal to sit quietly on my own couch?',
    'Signed, sealed, and notarized: you owe me an honest answer.',
    'Here is how this works from tonight forward, no exceptions.',
    'Fair warning: pull that stunt again and the contract is void.',
    'Full disclosure, I am overruling that terrible idea right now.',
    'Case closed, gavel down, we are not revisiting this verdict.',
    'You lied to my face, in my own kitchen, before breakfast.',
    'You stood outside my window, in the rain, at three in the morning.',
    'You hid the envelope, in a dark closet, before sunrise, without telling anyone.',
    'You threw my coat into the hall, in front of the neighbors, at noon.',
    'You are doing the thing again, acting like your word is federal law.',
    'Rules are rules, and I just wrote clause seven on the napkin.',
    'Presumed innocent does not apply when you are holding the empty jar.',
    'Motion denied; you are not wriggling out of this on a technicality.',
    'That is a direct breach of every ordinance we ever shook hands on.',
    'Consider yourself formally indicted for reckless stubbornness.',
    'My counsel advises me not to answer any further questions tonight.',
    'It is against the law in this apartment to skip breakfast, effective now.',
    'That policy is locked in across all fifty states, no appeals.',
    'And I just invented that rule.',
    'Which is strictly illegal under house canon.',
    'And the verdict is final.',
    'No loopholes, no appeals.',
    'You do not just get to rewrite the terms after the ink is already dry.',
    'Who appointed you magistrate over what happens in this kitchen?',
    'You cannot just unilaterally declare this conversation adjourned.',
    'You walked out of my apartment, in the middle of the night, without a single note.',
    'You showed up at my workshop, in the rain, before dawn, expecting amnesty.',
    'You hid the ledger, behind the floorboards, on a Friday night, without telling me.',
    'That flimsy story would get thrown out of any courtroom in ten seconds.',
    'Save the cross-examination for somebody who actually owes you testimony.',
    'You do not get to act as prosecutor and judge over one honest slip.',
    'Stop citing house regulations you invented five minutes ago.',
    'Under whose authority did that become an official decree?',
    'I am striking that excuse from the transcript right now.',
    'Motion denied, appeal rejected, end of discussion.',
    'You cannot just drop an ultimatum like that and call it settled law.',
    'Consider this your formal summons to explain yourself properly.',
  ]
  return [
    ...expandGrouped(narrTemplates, slots, 8, 'law-narr', { lawyermaxxing: 1 }, rand),
    ...expandGrouped(
      dialTemplates,
      slots,
      8,
      'law-dial',
      { lawyermaxxing: 1, spoken_slop: 1 },
      rand,
    ),
    ...wrapSingles(singleNarr, 'law-sn', { lawyermaxxing: 1 }),
    ...wrapSingles(singleDial, 'law-sd', { lawyermaxxing: 1, spoken_slop: 1 }),
  ]
}

/**
 * Build diverse counting, tallying, clerical bookkeeping, and corpo-speak clauses
 * across past and present tense, narration and dialogue, pronouns and proper names.
 * @param {() => number} rand
 */
function buildCountingBookkeeping(rand) {
  const narrTemplates = [
    '{S} maintained an audit trail of every {UNITS} since the winter siege.',
    '{S} kept emotional receipts for the {N} favors nobody remembered.',
    '{S} balanced the books on their friendship and found {N} unpaid promises.',
    '{S} added the apology to {S_POSS} private {LEDGER} without forgiving anything.',
    '{S} reduced the farewell to another {METRIC} in the permanent {LEDGER}.',
    '{S} treated the broken promise as a cold error in the {MATH} of trust.',
    '{S} charged compounding interest on the {N} favors still owed.',
    '{S} indexed the hesitation as a {METRIC} for future leverage.',
    '{S} {LOG_PAST} the moment away in a mental {LEDGER}.',
    '{S} {LOG_PRES} the moment away in a mental {LEDGER}.',
    'It was pure {MATH}, cold and impossible to argue with.',
    'It is pure {MATH}, cold and impossible to argue with.',
    '{S} was not keeping score, except the {TALLY} already stood at {N}.',
    '{S} is not keeping score, except the {TALLY} already sits at {N}.',
    'That brought the running {TALLY} to {N} {UNITS} in one evening.',
    'That brings the running {TALLY} to {N} {UNITS} before dinner.',
    '{S} silently added another mark to the {LEDGER} column.',
    '{S} quietly adds another entry to {S_POSS} mental {LEDGER}.',
    'The {MATH} of the room was brutal and exact.',
    '{S} mentally {LOG_PAST} the slip under future leverage.',
    '{S} {COUNT_PAST} {N} {UNITS}. {N_UP}. Every single one cataloged.',
    '{S} {COUNT_PRES} {N} {UNITS}. {N_UP}. Not one missed.',
    'Duly {LOG_PAST} and archived in the back of {S_POSS} mind.',
    'Another entry went straight into {S_POSS} internal {LEDGER}.',
    '{S} ran the {MATH} twice and got the exact same deficit.',
    'The emotional {LEDGER} between them remained stubbornly unbalanced.',
    'Every deflection was itemized, dated, and {LOG_PAST} in triplicate.',
    'That was {N} {UNITS} now, and {S_MID} had not missed a single one.',
    '{S} treated the slip as one more {METRIC} in a growing {LEDGER}.',
    '{S} ticked off {N} separate {UNITS} on {S_POSS} fingers without blinking.',
    'Not a single hesitation escaped {S_POSS} private {TALLY}.',
  ]
  const dialTemplates = [
    'I have an audit trail for all {N} of your evasions.',
    'Your apology goes under outstanding liabilities in my {LEDGER}.',
    'I am saving the emotional receipts for those {N} broken promises.',
    'The balance sheet says you owe me {N} honest answers.',
    'That hesitation is another {METRIC} in my private {LEDGER}.',
    'I counted {N} lies. {N_UP}. Do not try to erase them.',
    'Your kindness is a transaction, and I have {N} receipts.',
    'Our friendship is a failing equation, and the {MATH} does not lie.',
    'Make that {N} {UNITS} you have dodged a direct answer.',
    'That made {N} {UNITS} before you even sat down.',
    'Noted and {LOG_PAST} in triplicate.',
    'That is {N} {UNITS} now. {N_UP}. I {COUNT_PAST} every one.',
    'That was {N} {UNITS}. {N_UP}. I {COUNT_PAST} every single one.',
    'Put that straight in the {LEDGER} under bad ideas.',
    'It is basic {MATH}, not a personal attack.',
    'It was simple {MATH}, not a grudge.',
    'Strike {N}, and do not pretend you lost count.',
    'That goes right into my permanent {LEDGER}.',
    'Logged. Archived. Moving on {CONTEXT}.',
    'I am not keeping score, except you are down by {N} {UNITS}.',
    'I was not keeping score, except the {TALLY} hit {N} {UNITS}.',
    'Count them: {N} {UNITS} since Tuesday alone.',
    'Just simple {MATH}: you owe me {N} favors now.',
    'Consider that officially {LOG_PAST} and entered into the transcript.',
    'Recorded for posterity, in case you forget tomorrow {CONTEXT}.',
    'By my {TALLY}, that makes {N} {UNITS} in under an hour.',
    'Add that as another {METRIC} to the permanent {LEDGER}.',
    'Score stands at {N} to zero, and I am still counting.',
  ]
  const slots = {
    CONTEXT: [
      'after the siege',
      'when you came back',
      'before the last ferry left',
      'after our argument',
    ],
    LOG_PAST: [
      'filed',
      'logged',
      'noted',
      'recorded',
      'archived',
      'cataloged',
      'indexed',
      'entered',
      'tabulated',
    ],
    LOG_PRES: ['files', 'logs', 'notes', 'records', 'archives', 'catalogs', 'indexes', 'enters'],
    COUNT_PAST: ['counted', 'tallied', 'tabulated', 'reckoned'],
    COUNT_PRES: ['counts', 'tallies', 'tabulates'],
    LEDGER: [
      'ledger',
      'dossier',
      'archive',
      'logbook',
      'spreadsheet',
      'registry',
      'vault',
      'file',
      'balance sheet',
    ],
    MATH: ['arithmetic', 'math', 'calculus', 'accounting', 'bookkeeping', 'tabulation', 'equation'],
    TALLY: ['tally', 'count', 'score', 'total', 'scorecard'],
    METRIC: ['data point', 'variable', 'line item', 'footnote', 'receipt', 'entry'],
    N: SMALL_NUMS,
    UNITS: [
      'times',
      'strikes',
      'infractions',
      'deflections',
      'concessions',
      'warnings',
      'demerits',
      'evasions',
      'half-truths',
    ],
  }
  const singleNarr = [
    'Once. Twice. Three times he avoided her eyes before answering.',
    'Once. Twice. Three times she dodges the question.',
    'She files the tiny flinch away under useful data points.',
    'The structural integrity of his calm facade was already compromised.',
    'He kept a running tab on every concession she had ever made.',
    'Nothing could balance the books between them after what happened in June.',
    'She checked another worry off her crowded mental checklist.',
    'Their best memories lived scribbled in the margins of an uneasy truce.',
    'He takes a brisk mental inventory of every promise left unpaid.',
    'Emotionally, he was still deep in the red after the autumn argument.',
    'She mentally puts the sharp jab straight onto his running tab.',
    'He kept emotional receipts for every favor he had ever extended.',
    'The whole conversation felt like a neat footnote to an older debt.',
    'Resentment collects compounding interest in the silence between them.',
    'She had closed the books on that particular hope years ago.',
    'Her mind stamped the apology overdue and tucked it into cold storage.',
    'The cold geometry of their distance could be measured to the millimeter.',
    'He treated grief like an accounting error that refused to reconcile.',
    'First: the hesitation. Second: the polite smile. Third: the retreat.',
    'Another notch carved quietly onto an invisible mental scoreboard.',
    'She lost count at six evasions and stopped pretending to listen.',
    'The sum total of their truce boiled down to a single cold debit.',
    'He audited her tone with clinical precision, logging every variable.',
    'Filed away in the quiet archive of things neither of them mentioned.',
    'Kira tallied nineteen interruptions before the teapot even whistled.',
    'Tomas marks down a fourth infraction in the quiet column behind his eyes.',
    'Logged and archived without comment.',
    'He kept a ledger in his head because writing it down felt like a confession.',
    'She kept a private ledger in her head for every slight she never forgave.',
    'But the arithmetic was always going to come back to haunt them.',
    'Nothing he did was going to alter the cold arithmetic of their arrangement.',
    'To him, she was just another data point in a very large, failing equation.',
    'Every flinch was logged as one more data point in her running assessment.',
    'The quiet geometry of their truce refused to balance no matter how he counted.',
    'She filed the tiny crack in his voice straight into permanent storage.',
    'His mind ran a swift internal audit of every promise broken since winter.',
    'The structural integrity of his composure lasted exactly three seconds.',
    'Count them: four evasions before the kettle even came to a boil.',
  ]
  const singleDial = [
    'Logged.',
    'Filed.',
    'Noted down.',
    'Duly archived.',
    'Duly noted and filed away.',
    'Recorded.',
    'Cataloged.',
    'Entered into the official record.',
    'Another data point for the file.',
    'You cannot just write five years of loyalty off the books.',
    'That is a luxury neither of us can afford right now.',
    'It costs you nothing to give me one straight answer.',
    'Someone always pays the cost when you dodge the math.',
    'One: you lied. Two: you hid it. Three: you smirked.',
    'Oh for four, pal, and the night is not even over.',
    'Me: three. You: zero. Check the scoreboard.',
    'Two excuses down, five more lined up behind them.',
    'Mark one down for the cynic in the corner.',
    'Do the math on why nobody trusts a word you say anymore.',
    'Four deflections in ten minutes, and yes, I am tallying them.',
    'I counted to ten under my breath before answering you.',
    'Item one: the missing keys. Item two: your terrible poker face.',
    'Log that away for the next time you claim you never stall.',
    'The arithmetic here is brutally simple, so stop arguing with it.',
    'Noted, cross-referenced, and stored permanently in the vault.',
    'Three times now. THREE. And I tallied every single one.',
    'And I counted every single one.',
    'Which makes four strikes tonight.',
    'Logged straight into the ledger.',
    'But the arithmetic was always going to catch up with you eventually.',
    'Good morning is just another data point to you, is it not?',
    'I am not keeping score, yet somehow you are still down by three.',
    'Consider this strike four, and my patience is officially overdrawn.',
    'You are treating our entire history like a line item on a balance sheet.',
    'File that away under things you are going to regret saying tomorrow.',
    'That makes five dodged questions in under ten minutes, and yes I counted.',
    'Stop auditing every word I say like you are balancing a ledger.',
    'Add that little slip to your mental dossier while you are at it.',
    'The math is painfully simple: three strikes and the deal is void.',
    'That is not nothing, no matter how hard you try to write it off.',
  ]
  return [
    ...expandGrouped(narrTemplates, slots, 8, 'cnt-narr', { counting_bookkeeping: 1 }, rand),
    ...expandGrouped(
      dialTemplates,
      slots,
      8,
      'cnt-dial',
      { counting_bookkeeping: 1, spoken_slop: 1 },
      rand,
    ),
    ...wrapSingles(singleNarr, 'cnt-sn', { counting_bookkeeping: 1 }),
    ...wrapSingles(singleDial, 'cnt-sd', { counting_bookkeeping: 1, spoken_slop: 1 }),
  ]
}

export { buildCountingBookkeeping, buildLawyermaxxing, expandGrouped, wrapSingles }
