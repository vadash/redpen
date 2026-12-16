// Positive AI roleplay slop generators for lawyermaxxing, prohibitions, indictments,
// counting, tallying, clerical bookkeeping, and corpo-speak (past & present tense).

const SUBJ = [
  'She',
  'He',
  'Kira',
  'Tomas',
  'Nadia',
  'Gavin',
  'Rina',
  'Owen',
  'Bram',
  'Sora',
  'Iris',
  'Colt',
]
const SUBJ_MID = ['she', 'he', 'Kira', 'Tomas', 'Nadia', 'Gavin', 'Rina', 'Owen', 'Bram', 'Sora']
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
    const group = `${groupPrefix}-${idx}`
    for (let k = 0; k < perTemplate; k++) {
      let text = tpl
      for (const key of keys) {
        const vals = slots[key]
        const pick = vals[Math.floor(rand() * vals.length)]
        text = text.replaceAll(`{${key}}`, pick)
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
  return lines.map((text, idx) => ({ text, labels, group: `${groupPrefix}-${idx}` }))
}

/**
 * Build diverse lawyermaxxing, rule-making, prohibition, and indictment clauses
 * across past and present tense, narration and dialogue, pronouns and proper names.
 * @param {() => number} rand
 */
function buildLawyermaxxing(rand) {
  const narrTemplates = [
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
    'The unspoken contract between them had just been amended without consent.',
    '{S} pronounced the {VERDICT} with the finality of a magistrate.',
    'Under clause four of {S_POSS} private {RULE}, excuses were inadmissible.',
    'No loophole existed in the {RULE} {S_MID} had just fabricated.',
    'The case against him was closed on all counts before dinner.',
    '{S} handed down the {VERDICT} as though banging an invisible gavel.',
    '{S} cited section three of an entirely invented {RULE} to end the debate.',
    '{S} {ACT_PAST} {PLACE}, {WHEN}, in front of half the house.',
    '{S} {ACT_PRES} {PLACE}, {WHEN}, without a word of explanation.',
    'That was a brand new {RULE}, and {S_MID} had just {MADE} it.',
    '{S} {ACT_PAST} {PLACE}, {WHEN}, right in front of witnesses.',
  ]
  const dialTemplates = [
    'That is a brand new {RULE}, and I just {MADE} it.',
    'That was a brand new {RULE}, and I just {MADE} it.',
    'My {VERDICT} stands without appeal, so drop it.',
    'My {VERDICT} stood without appeal, case closed.',
    'You cannot just rewrite the {RULE} whenever it suits you.',
    'You could not just rewrite the {RULE} whenever it suited you.',
    'Objection denied, motion dismissed, we are moving on.',
    'Who gave you jurisdiction to decide how this household runs?',
    'That is completely {ILLEGAL} under house {RULE}, and you know it.',
    'That was strictly {ILLEGAL} under our {RULE}, no exceptions.',
    'Nobody gets to walk in here and unilaterally overturn my {RULE}.',
    'I do not {MAKE} the {RULE}s, I merely uphold them.',
    'I did not {MAKE} the {RULE}s, I only enforce them.',
    'You are guilty on all counts and the sentence is final.',
    'Effective immediately, that {RULE} is {BINDING}.',
    'You cannot just say something like that and expect no penalty.',
    'You could not simply stand there and declare the debate over.',
    'You cannot just waltz in here and void our agreement.',
    'That precedent is now official {RULE}, no exceptions granted.',
    'Consider this your formal notice under section two.',
    'I am overruling that excuse right now, case dismissed.',
    'You {ACT_PAST} {PLACE}, {WHEN}, without a single word of warning.',
    'You {ACT_PAST} {PLACE}, {WHEN}, and now you expect an acquittal?',
    'Exhibit A: you {ACT_PAST} {PLACE}, {WHEN}.',
    'Who put you in charge of enforcing this {RULE} anyway?',
  ]
  const slots = {
    S: SUBJ,
    S_MID: SUBJ_MID,
    S_LOW: ['she', 'he'],
    S_POSS: ['her', 'his', "Kira's", "Tomas's", "Nadia's", "Gavin's"],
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
      'walked into the study',
      'stood on the porch',
      'sat in the office',
      'slipped into the hallway',
      'stormed into the kitchen',
      'broke into the workshop',
      'showed up at the door',
      'hid the letter in a dark room',
      'lied to my face in the kitchen',
    ],
    ACT_PRES: [
      'walks into the study',
      'stands on the porch',
      'slips into the hallway',
      'storms into the kitchen',
      'shows up at the door',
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
    'He kissed her in the hallway at midnight in front of the open doorway.',
    'She left the evidence on the counter before dawn without a single explanation.',
    'He stood in her doorway, at three in the morning, demanding an answer.',
    'The household edict took effect immediately across every room in the flat.',
    'Effective immediately, with zero right of appeal.',
    'Objection overruled before he could finish breathing.',
  ]
  const singleDial = [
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
    'Make that {N} {UNITS} you have dodged a direct answer.',
    'That made {N} {UNITS} before you even sat down.',
    'For the record, I objected to this arrangement from day one.',
    'Noted and {LOG_PAST} in triplicate.',
    'That is {N} {UNITS} now. {N_UP}. I {COUNT_PAST} every one.',
    'That was {N} {UNITS}. {N_UP}. I {COUNT_PAST} every single one.',
    'Put that straight in the {LEDGER} under bad ideas.',
    'It is basic {MATH}, not a personal attack.',
    'It was simple {MATH}, not a grudge.',
    'Strike {N}, and do not pretend you lost count.',
    'Let the record show I warned you before we left.',
    'That goes right into my permanent {LEDGER}.',
    'Logged. Archived. Moving on.',
    'I am not keeping score, except you are down by {N} {UNITS}.',
    'I was not keeping score, except the {TALLY} hit {N} {UNITS}.',
    'Count them: {N} {UNITS} since Tuesday alone.',
    'Just simple {MATH}: you owe me {N} favors now.',
    'Consider that officially {LOG_PAST} and entered into the transcript.',
    'Recorded for posterity, in case you forget tomorrow.',
    'By my {TALLY}, that makes {N} {UNITS} in under an hour.',
    'Add that as another {METRIC} to the permanent {LEDGER}.',
    'Score stands at {N} to zero, and I am still counting.',
  ]
  const slots = {
    S: SUBJ,
    S_MID: SUBJ_MID,
    S_POSS: ['her', 'his', "Kira's", "Tomas's", "Nadia's", "Owen's"],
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
    N_UP: SMALL_NUMS.map((n) => n.toUpperCase()),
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
    'That quiet pause was doing heavy load-bearing work between them.',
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
    'For the record, I never signed off on this.',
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
    'That silence is carrying load-bearing guilt and we both know it.',
    'Noted, cross-referenced, and stored permanently in the vault.',
    'Three times now. THREE. And I tallied every single one.',
    'And I counted every single one.',
    'Which makes four strikes tonight.',
    'Logged straight into the ledger.',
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

export { SUBJ, SUBJ_MID, buildCountingBookkeeping, buildLawyermaxxing, expandGrouped, wrapSingles }
