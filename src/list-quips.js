// @ts-strict
// Quips pack: contrastive one-liners.
// Adjudicated 2026-12-11 (wordlist-input/adjudicated/04-quips.md):
// 48 patterns (107 tokens) + 6 phrases after the 4 existing entries
// verbatim; 2 MOVES to counting and 0 trap entries for the integrator.
/** @type {string[]} */
export const QUIPS_PATTERNS = [
  String.raw`/\byou\s+can['‘’]t\s+just\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bmost\s+(?:people|men|women|guys|girls)\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\banyone\s+else\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\byou\s+don['‘’]t\s+get\s+to\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bmost\s+(?:(?:people|men|women|guys|girls|folks)\s+(?:wouldn['‘’]t(?:\s+even)?|couldn['‘’]t|can['‘’]t|won['‘’]t|don['‘’]t|didn['‘’]t|never|just|only|aren['‘’]t|are\s+too\s+(?:\w+\s+){1,3}?to)|folks\s+would)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bfor\s+most\s+(?:people|men|women|guys|girls|folks)\s*,[^.!?\n…\u0022”»]*\b(?:is|would\s+be)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\banybody\s+else\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bany(?:one|body)\s+(?:in\s+(?:(?:his|her|their|your|my)\s+shoes|their\s+right\s+mind)\s+would|with\s+(?:\w+\s+){1,3}?(?:would|could))\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bany\s+(?:sane|normal|ordinary|decent)\s+\w+\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bany\s+other\s+\w+\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bnot\s+just\s+anyone\s+can\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:nobody|no\s+one)\s+else\s+(?:would|could|seems\s+to)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:nobody|no\s+one)\s+else\s+(?:\w+\s+){1,3}?like\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:nobody|no\s+one)\s+(?:has|had)\s+ever\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:nobody|no\s+one)\s+ever\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:(?:nobody|no\s+one)\s+in\s+their\s+right\s+mind|no\s+(?:sane|normal)\s+\w+)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bnot\s+(?:one|a\s+single)\s+\w+\b[^.!?\n…\u0022”»]*/iu`,
  // Bounded tail: stop before a `, but` / ` while` second clause (DROPS-D).
  String.raw`/\b(?:everyone|everybody)\s+else\b(?:(?!\s*,\s*but\b|\s+while\b)[^.!?\n…\u0022”»])*/iu`,
  String.raw`/\bthe\s+rest\s+of\s+(?:us|you|them|me|everyone|everybody)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:normal|ordinary|average)\s+(?:people|men|women|guys|girls|folks)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bhalf\s+the\s+\w+(?:\s+\w+)?\s+(?:here|I\s+know)\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bonly\s+(?:you|he|she|it|we|they|a\s+\w+|an\s+\w+)\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bunlike\s+(?:most\s+\w+|everyone\s+else|everybody\s+else|the\s+others|anyone\s+else|normal\s+people|ordinary\s+people|the\s+rest\s+of\s+us)\s*,[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:only\s+)?(?:a\s+|an\s+)?(?:people|men|women|guys|girls|folks|someone|somebody)\s+like\s+\w+\s+(?:don['‘’]t|never|always|shouldn['‘’]t|belong|wouldn['‘’]t)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\byou\s+don['‘’]t\s+just\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:nobody|no\s+one)\s+gets\s+to\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:you\s+(?:have\s+no\s+right\s+to|don['‘’]t\s+have\s+the\s+right\s+to)|you['‘’]ve\s+got\s+no\s+right\s+to)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:you\s+have\s+no\s+business|you['‘’]ve\s+got\s+no\s+business)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:you['‘’]re\s+in\s+no\s+position\s+to|in\s+no\s+position\s+to|not\s+in\s+any\s+position\s+to)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bwho\s+(?:the\s+hell\s+|on\s+earth\s+)?do\s+you\s+think\s+you\s+are\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bwho\s+gave\s+you\s+(?:the\s+right|permission)\s+to\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bwhat\s+gives\s+(?:you|him|her|them|us)\s+the\s+right\s+to\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bwhat\s+(?:on\s+earth\s+)?makes\s+(?:you|him|her|them)\s+think\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bsince\s+when\s+(?:do|did|does|is|are|was|were)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bhow\s+dare\s+(?:you|he|she|they|it)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:that['‘’]s\s+not\s+how|that\s+isn['‘’]t\s+how|it['‘’]s\s+not\s+how)\s+(?:\w+\s+){1,3}?works\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:\w+\s+){0,2}\w+\s+doesn['‘’]t\s+work\s+(?:like|that\s+way)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\byou\s+aren['‘’]t\s+allowed\s+to\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:it['‘’]s\s+not|that['‘’]s\s+not|that\s+isn['‘’]t)\s+(?:your|his|her|their)\s+call\b[^.!?\n…\u0022”»]*/iu`,
  // Tight-contrast token class drops the adjudicated stray `[` (invalid
  // nested class under `u`); word/apostrophe/hyphen semantics unchanged.
  String.raw`/\b(?:(?:it['‘’]s\s+)?not\s+just|(?:is|was)n['‘’]t\s+just)\s+(?:[\w'‘’-]+\s+){0,3}[\w'‘’-]+\s*[,;—-]\s*it(?:['‘’]s|\s+(?:is|was))\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:(?:is|was|are|were)n['‘’]t|that['‘’]s\s+not|that\s+isn['‘’]t)\s+(?:[\w'‘’-]+\s+){0,3}[\w'‘’-]+\s*[,;—-]\s*(?:that['‘’]s|it(?:['‘’]s|\s+(?:is|was)))\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bless\s+(?:like\s+|about\s+|of\s+a\s+)?(?:a\s+)?(?:[\w'‘’-]+\s+){0,2}[\w'‘’-]+\s*(?:,\s*|\s+and\s+)more\s+(?:like\s+|about\s+|of\s+a\s+)?(?:a\s+)?(?:[\w'‘’-]+\s+){0,2}[\w'‘’-]+\b/iu`,
  String.raw`/\bnot\s+so\s+much\s+(?:[\w'‘’-]+\s+){0,3}[\w'‘’-]+\s+as\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bnothing\s+like\s+(?:[\w'‘’-]+\s+){0,3}[\w'‘’-]+\s*,\s*everything\s+like\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bnever\s+(?:[\w'‘’-]+\s+){0,3}[\w'‘’-]+\s*,\s*always\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\byou\s+(?:have\s+no\s+say|don['‘’]t\s+get\s+(?:a\s+)?(?:say|vote))\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bwho\s+(?:put|made)\s+you\s+(?:in\s+charge|judge)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:who\s+asked\s+you|(?:nobody|no\s+one)\s+asked\s+you)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\byou\s+wouldn['‘’]t\s+dare\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:it['‘’]s\s+not\s+up\s+to\s+you|not\s+up\s+to\s+you)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bnone\s+of\s+your\s+business\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\byou\s+can['‘’]t\s+decide\s+that\b[^.!?\n…\u0022”»]*/iu`,
]

/** @type {string[]} */
export const QUIPS_PLAIN_WORDS = [
  'never in a million years',
  'contrary to popular belief',
  'contrary to what you think',
  'contrary to what everyone thinks',
  'quite the opposite',
  'the exact opposite',
]
