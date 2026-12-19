// @ts-strict
// Quips pack: contrastive one-liners. First-hit exceptions cut on first sight.
// Remaining quips stay repeat-gated because one use is a usable dialogue
// formula; repeats across replies show the habit. Tight-contrast token
// classes hold word characters, apostrophes and hyphens only; a nested
// class fails under the `u` flag.
import { END, NEXT, START } from './list-sequence.js'

const EMOTION =
  '(?:fear|terror|panic|awe|reverence|wonder|anger|rage|fury|grief|sadness|joy|relief|surprise|shock|disbelief|horror|disgust|amusement|affection|fondness|tenderness|desire|hunger|need|love|lust|hate|jealousy|shame|guilt|pride|defiance|desperation|resignation|acceptance|recognition|understanding|respect|admiration|curiosity|concern|confusion|conviction|certainty|pain|pleasure|adoration|devotion)'
const DECLARATION =
  'a (?:threat|warning|promise|question|statement|declaration|command|request|demand|plea|challenge|fact|verdict|confession)'
const DRAMA =
  'a (?:rescue|kidnapping|betrayal|sacrifice|surrender|victory|defeat|punishment|reward|miracle|disaster|tragedy)'
const REFRAME = String.raw`[ \t]*[,;—-][ \t]*(?:that['‘’]s|it(?:['‘’]s| is| was)) `

/** @param {string} separator */
const parallel = (separator) =>
  `(?:${EMOTION}${separator}${EMOTION}|${DECLARATION}${separator}${DECLARATION}|${DRAMA}${separator}${DRAMA})`

const CANON_MODIFIER = '(?!(?:not|never|no|barely|hardly|my|your|his|her|their|our|its) )[a-z]+ '
const CANON_END = String.raw`(?=,(?!\s*i (?:just )?made it up\b)|\.(?!\d)|[!?…\r\n"”»]|$)`
const CANON_TERMINAL = String.raw`(?=\.(?!\d)|[!?…\r\n"”»]|$)`
export const CANON = `/(?:${START}|[,;—–] ?)(?:(?:that|it)['‘’]s (?:just )?(?:${CANON_MODIFIER})?canon|[\\w'’ -]{1,48}? (?:is|was) (?:literally |just |simply )?(?:${CANON_MODIFIER})?canon|new canon)(?: (?:forever )?now)?(?:(?:, i (?:just )?made it up(?: just now)?)${CANON_TERMINAL}|${CANON_END})/iu`

/** @type {string[]} */
export const QUIPS_PATTERNS = [
  String.raw`/\bmost\s+(?:(?:people|men|women|guys|girls|folks)\s+(?:wouldn['‘’]t(?:\s+even)?|couldn['‘’]t|can['‘’]t|won['‘’]t|don['‘’]t|didn['‘’]t|never|just|only|aren['‘’]t|are\s+too\s+(?:\w+\s+){1,3}?to)|folks\s+would)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bfor\s+most\s+(?:people|men|women|guys|girls|folks)\s*,[^.!?\n…\u0022”»]*\b(?:is|would\s+be)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bany(?:one|body)\s+(?:in\s+(?:(?:his|her|their|your|my)\s+shoes|their\s+right\s+mind)\s+would|with\s+(?:\w+\s+){1,3}?(?:would|could))\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bany\s+(?:sane|normal|ordinary|decent)\s+\w+\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bany\s+other\s+\w+\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bnot\s+just\s+anyone\s+can\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:nobody|no\s+one)\s+else\s+(?:would|could|seems\s+to)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:nobody|no\s+one)\s+else\s+(?:\w+\s+){1,3}?like\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:(?:nobody|no\s+one)\s+in\s+their\s+right\s+mind|no\s+(?:sane|normal)\s+\w+)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:normal|ordinary|average)\s+(?:people|men|women|guys|girls|folks)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bhalf\s+the\s+\w+(?:\s+\w+)?\s+(?:here|I\s+know)\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bonly\s+(?:you|he|she|it|we|they|a\s+\w+|an\s+\w+)\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bunlike\s+(?:most\s+\w+|everyone\s+else|everybody\s+else|the\s+others|anyone\s+else|normal\s+people|ordinary\s+people|the\s+rest\s+of\s+us)\s*,[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:only\s+)?(?:a\s+|an\s+)?(?:people|men|women|guys|girls|folks|someone|somebody)\s+like\s+\w+\s+(?:don['‘’]t|never|always|shouldn['‘’]t|belong|wouldn['‘’]t)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:you\s+(?:have\s+no\s+right\s+to|don['‘’]t\s+have\s+the\s+right\s+to)|you['‘’]ve\s+got\s+no\s+right\s+to)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:you\s+have\s+no\s+business|you['‘’]ve\s+got\s+no\s+business)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:you['‘’]re\s+in\s+no\s+position\s+to|in\s+no\s+position\s+to|not\s+in\s+any\s+position\s+to)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bwho\s+(?:the\s+hell\s+|on\s+earth\s+)?do\s+you\s+think\s+you\s+are\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bwho\s+gave\s+you\s+(?:the\s+right|permission)\s+to\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bwhat\s+gives\s+(?:you|him|her|them|us)\s+the\s+right\s+to\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bwhat\s+(?:on\s+earth\s+)?makes\s+(?:you|him|her|them)\s+think\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bsince\s+when\s+(?:do|did|does|is|are|was|were)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bhow\s+dare\s+(?:you|he|she|they|it)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\byou\s+aren['‘’]t\s+allowed\s+to\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:it['‘’]s\s+not|that['‘’]s\s+not|that\s+isn['‘’]t)\s+(?:your|his|her|their)\s+call\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\byou\s+(?:have\s+no\s+say|don['‘’]t\s+get\s+(?:a\s+)?(?:say|vote))\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bwho\s+(?:put|made)\s+you\s+(?:in\s+charge|judge)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:who\s+asked\s+you|(?:nobody|no\s+one)\s+asked\s+you)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\byou\s+wouldn['‘’]t\s+dare\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:it['‘’]s\s+not\s+up\s+to\s+you|not\s+up\s+to\s+you)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\byou\s+can['‘’]t\s+decide\s+that\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bbeyond\s+a\s+shadow\s+of\s+a\s+doubt\s+that\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bequal\s+parts\s+[\w'-]+(?:\s+[\w'-]+){0,2}\s+and\s+[\w'-]+\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bhalf\s+[\w'-]+(?:\s+[\w'-]+){0,2}\s*,\s*half\s+[\w'-]+\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bpart\s+[\w'-]+(?:\s+[\w'-]+){0,2}\s*,\s*part\s+[\w'-]+\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:battle|war|tug-of-war)\s+between\s+[\w'-]+(?:\s+[\w'-]+){0,2}\s+and\s+[\w'-]+\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:fine|thin)\s+line\s+between\s+[\w'-]+(?:\s+[\w'-]+){0,2}\s+and\s+[\w'-]+\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\byou\s+don['‘’]t\s+get\s+to\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bhere['‘’]s\s+(?:what(?:['‘’]s\s+going\s+to\s+happen|\s+we['‘’]re\s+going\s+to\s+do)|how\s+this\s+works)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\s*[,—-]\s*and you know it\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bdon['‘’]t think i (?:didn['‘’]t|haven['‘’]t) notice\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:fair warning|full disclosure)\s*,[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:no one|nobody)(?:['‘’]s)?\s+(?:has\s+)?ever\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:that|it)['‘’]s\s+not nothing\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bdo you know what you (?:just\s+)?did\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:that|it)(?:['‘’]s|\s+(?:is|was))\s+(?:just|pure|simple|basic)\s+science\b/iu`,
  String.raw`/\blike\s+a\s+textbook\b/iu`,
  String.raw`/\bdeclar(?:e|es|ed|ing)\s+war(?:\s+on\s+[^.!?\n…\u0022”»]+)?/iu`,
  String.raw`/\bat\s+war\s+with\s+(?:himself|herself|themselves|myself|yourself|ourselves|(?:his|her|their|my|your)\s+own\s+[\w'-]+)\b[^.!?\n…\u0022”»]*/iu`,
]

/** @type {string[]} */
export const QUIPS_PLAIN_WORDS = [
  'never in a million years',
  'contrary to popular belief',
  'contrary to what you think',
  'contrary to what everyone thinks',
  'beyond a shadow of a doubt',
  'by the book',
  'guilty conscience',
  'lay down the law',
  'slap on the wrist',
  'smoking gun',
  'witch hunt',
  'once is an accident',
  'twice is a coincidence',
  'three times is a pattern',
  'three times is enemy action',
  "first time's a mistake",
  "second time's a choice",
  "third time's a habit",
  "third time's the charm",
  'cat and mouse',
  'fire and ice',
  'oil and water',
  'night and day',
  'heaven and hell',
  'torn between two worlds',
  'caught between a rock and a hard place',
  'head versus heart',
  'heart and mind at war',
  'whole career',
  'not rocket science',
  'exact science',
  'war of attrition',
  'war zone',
]

/** @type {string[]} */
export const QUIPS_FIRST_PATTERNS = [
  CANON,
  `/${START}not ${parallel(NEXT)}${END}/iu`,
  `/${START}it['‘’]s not ${parallel(REFRAME)}${END}/iu`,
  String.raw`/\bmost\s+(?:people|men|women|guys|girls)\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\banyone\s+else\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\banybody\s+else\s+would\b[^.!?\n…\u0022”»]*/iu`,
  `/${START}(?:(?:it['‘’]s )?not|(?:it|that|this) (?:is|was)n['‘’]t) just ${parallel(REFRAME)}${END}/iu`,
  `/${START}(?:(?:it|that|this) (?:is|was)n['‘’]t|that['‘’]s not) ${parallel(REFRAME)}${END}/iu`,
  `/${START}(?:that['‘’]s|it['‘’]s|that is|it is) not ${DECLARATION}${REFRAME}[\\w'’ -]{1,36}?${END}/iu`,
  String.raw`/\bless\s+(?:like\s+|about\s+|of\s+a\s+)?(?:a\s+)?(?:[\w'‘’-]+\s+){0,2}[\w'‘’-]+\s*(?:,\s*|\s+and\s+)more\s+(?:like\s+|about\s+|of\s+a\s+)?(?:a\s+)?(?:[\w'‘’-]+\s+){0,2}[\w'‘’-]+\b/iu`,
  String.raw`/\bnot\s+so\s+much\s+(?:[\w'‘’-]+\s+){0,3}[\w'‘’-]+\s+as\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bnothing\s+like\s+(?:[\w'‘’-]+\s+){0,3}[\w'‘’-]+\s*,\s*everything\s+like\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bnever\s+(?:[\w'‘’-]+\s+){0,3}[\w'‘’-]+\s*,\s*always\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bhere['‘’]s\s+the\s+thing\b/iu`,
  String.raw`/\bi\s+haven['‘’]t\s+decided\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\byou\s+(?:can['‘’]t|cannot|can\s+not|couldn['‘’]t|could\s+not)\s+(?:just|simply)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:mak(?:e|es|ing)|made|buil(?:d|ds|ding|t))\s+a\s+whole\s+career\s+(?:out\s+of|on)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:textbook\s+(?:case|example|definition|move|play|deflection|avoidance|denial|manipulation|tactic|response|reaction|behavior|behaviour)|straight\s+out\s+of\s+a\s+textbook)\b/iu`,
  `/${START}(?:i['‘’]m keeping it|that['‘’]s the whole job)${END}/iu`,
]
/** @type {string[]} */
export const QUIPS_FIRST_PLAIN_WORDS = ["chef's kiss", 'down to a science']
