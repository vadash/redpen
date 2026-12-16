// @ts-strict
// Counting pack: idiomatic scorekeeping phrases and punctuation-structured patterns.
// General numeral + scorekeeping/tallying/verdict/echo frames live in the UD counting frames.

const REST = String.raw`[^.!?\n…\u0022”»]*`
const SUBJ = '(?:she|he|they|we|i|you)'
const NUM = String.raw`(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)`
const COUNT_NUM = String.raw`(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|dozen|\d+)`
const SCORE_NUM = String.raw`(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|\d+)`

/** @type {string[]} */
export const COUNTING_PLAIN_WORDS = [
  'keeping score',
  'keeping count',
  'kept count',
  'kept score',
  'keeping tally',
  'kept tally',
  'lost count',
  'losing count',
  'stopped counting',
  'quit counting',
  'gave up counting',
  'according to my count',
  'at last count',
  'counting on my fingers',
  'counting on his fingers',
  'counting on her fingers',
  'counting under my breath',
  'counting under his breath',
  'counting under her breath',
  'counting out loud',
  'counting aloud',
  'counting silently',
  'ticking them off',
  'mental tally',
  'running count',
  'mental count',
  'silent tally',
  'internal tally',
  'silent count',
  'internal count',
  'mental scorecard',
  'running score',
  'and counting',
  'and still counting',
  'still counting',
  'more times than I can count',
  'more times than I care to count',
  "more times than I'd like to count",
  "three strikes and you're out",
  'two strikes already',
]

export { COUNT_NUM }

/** @type {string[]} */
export const COUNTING_PATTERNS = [
  String.raw`/\b(?<![,;]\s)(?<![,;]\s\s)(?<![,;])i\s+counted\b(?:\s*(?:—|:|,)?\s*${COUNT_NUM}\b|\s+(?:every|all|them|down)\b|\s+the\s+(?:seconds|pennies|steps|beats|lies|breaths|glances|heartbeats)\b|\s*[,—:]|\s*(?=[.!?]))/iu`,
  String.raw`/\b${SUBJ}\s+(?:was|were)\s+up\s+to\s+${COUNT_NUM}\b${REST}/iu`,
  String.raw`/\b${SUBJ}\s+counted\s+off\s+${NUM}(?:\s+[\w'-]+)?\s+seconds\b${REST}/iu`,
  String.raw`/\b${SUBJ}\s+counted\s+to\s+${COUNT_NUM}\s+under\s+(?:his|her|their|my|your)\s+breath\b${REST}/iu`,
  String.raw`/\b${SUBJ}\s+counted\s+every\b${REST}/iu`,
  String.raw`/\b${SUBJ}\s+(?:was|were)\s+keeping\s+(?:count|tally)\s+of\b${REST}/iu`,
  String.raw`/\b${SUBJ}\s+kept\s+(?:a\s+(?:running\s+|mental\s+|silent\s+)?)?(?:count|tally|score)\s+of\b${REST}/iu`,
  String.raw`/\b${SUBJ}\s+(?:silently\s+|mentally\s+)?added\s+(?:another\s+[\w'-]+(?:\s+[\w'-]+){0,2}|it|the\s+[\w'-]+(?:\s+[\w'-]+){0,2}|${NUM}\s+more)\s+to\s+(?:the|his|her|their|my|your)\s+(?:(?:mental|running|silent)\s+)?(?:tally|count)\b${REST}/iu`,
  String.raw`/\b${SUBJ}\s+(?:mentally\s+)?ticked\s+(?:off|them\s+off\s+on\s+(?:her|his|their|my|your)\s+fingers)\b${REST}/iu`,
  String.raw`/\b${SUBJ}\s+(?:raised|uncurled)\s+a\s+(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+finger\b${REST}/iu`,
  String.raw`/\b(?:at|by)\s+(?:her|his|their|my|your)\s+(?:last\s+)?(?:count|tally)\b${REST}/iu`,
  String.raw`/\b${SUBJ}\s+(?:(?:had\s+)?lost\s+count\s+(?:at|after|of)|stopped\s+counting\s+after|gave\s+up\s+counting\s+at|couldn['‘’]t\s+even\s+count\s+how\s+many)\b${REST}/iu`,
  String.raw`/\b(?:another\s+(?:notch|mark)\s+(?:on|in)|one\s+more\s+for)\s+the\s+(?:[\w'-]+\s+){0,2}?(?:tally|score\w*|ledger|count)\b${REST}/iu`,
  String.raw`/\bevery\s+[\w'-]+(?:\s+[\w'-]+){0,2}\s+ticked\s+by\b${REST}\bcount\w*\b${REST}/iu`,
  String.raw`/\bon\s+the\s+count\s+of\s+${NUM}\b${REST}/iu`,
  String.raw`/\bone\s*(?:\.\.\.|…|—)\s*two\s*(?:\.\.\.|…|—)\s*${NUM}\b${REST}/iu`,
  String.raw`/\bfirst\s*:${REST}[.;]\s*second\s*:${REST}/iu`,
  String.raw`/\bone\s*:${REST}\.\s*two\s*:${REST}/iu`,
  String.raw`/\boh\s+for\s+${NUM}\b${REST}/iu`,
  String.raw`/\b(?:me|you|she|he|they|we)\s*:\s*${NUM}\s*\.\s*(?:me|you|she|he|they|we)\s*:\s*${SCORE_NUM}\b${REST}/iu`,
  String.raw`/\bscore\s*:\s*${SCORE_NUM}\s+to\s+${SCORE_NUM}\b${REST}/iu`,
  String.raw`/\bmark\s+one\s+down\s+for\b${REST}/iu`,
  String.raw`/\b(?:more\b${REST}\bthan\b${REST}\b(?:could\s+count|cared?\s+to\s+count)|too\s+many\b${REST}\bto\s+count)\b${REST}/iu`,
  String.raw`/\b(?:${NUM}\s+(?:[\w'-]+(?:\s+[\w'-]+){0,2}\s+)?down\s*,\s*${NUM}\s+to\s+go|one\s+down\s*,\s*${NUM}\s+more)\b${REST}/iu`,
  String.raw`/\b${SUBJ}\s+(?:began\s+to\s+count|counted\s+aloud|didn['‘’]t\s+bother\s+counting|kept\s+a\s+mental\s+tick\s+for\s+every|(?:wasn['‘’]t|weren['‘’]t)\s+counting\s*,\s*except)\b${REST}/iu`,
  String.raw`/\b(?:escaped\s+(?:her|his|their|my|your)\s+count|another\s+[\w'-]+(?:\s+[\w'-]+){0,2}\s+to\s+add\s+to\s+the\s+(?:count|tally))\b${REST}/iu`,
]
