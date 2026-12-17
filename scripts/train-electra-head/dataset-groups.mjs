// Trope families share a validation fold across tense, names, templates, and source documents.

const FAMILIES = [
  { name: 'law-load-bearing', pattern: /load[ -]bearing/iu },
  { name: 'law-accusation', pattern: /\{ACT_|^You (?:lied|stood|hid|threw|walked|showed up)/iu },
  {
    name: 'law-record',
    pattern: /for the record|let (?:the|the official) record|transcript reflect/iu,
  },
  {
    name: 'law-rules',
    pattern: /\{RULE\}|\b(?:rules?|laws?|statutes?|bylaws?|canon|ordinance|regulation|edict)\b/iu,
  },
  {
    name: 'law-verdict',
    pattern: /\{VERDICT\}|verdict|ruling|judgment|magistrate|gavel|case (?:closed|dismissed)/iu,
  },
  { name: 'law-objection', pattern: /objection|overruled|motion denied|appeal rejected/iu },
  { name: 'law-contract', pattern: /contract|treaty|terms of engagement|stipulation|clause/iu },
  {
    name: 'law-prosecution',
    pattern:
      /\{COURT\}|\{HEARING\}|subpoena|indict|prosecut|cross.exam|testimony|tribunal|courtroom|judge|jury|alibi|inadmissible/iu,
  },
  {
    name: 'law-cant-just',
    pattern:
      /(?:cannot|can't|could not|couldn't|nobody) (?:simply |just )|do not (?:just )?get to|don't get to/iu,
  },
  {
    name: 'count-ledger',
    pattern:
      /\{LEDGER\}|ledger|dossier|spreadsheet|balance sheet|logbook|books|emotional receipts/iu,
  },
  {
    name: 'count-math',
    pattern: /\{MATH\}|arithmetic|calculus|bookkeeping|accounting|\bmath\b|equation/iu,
  },
  {
    name: 'count-tally',
    pattern:
      /\{TALLY\}|\{COUNT_|\{N\}|\b(?:counted|tallied|tally|scoreboard|scorecard|strikes?|deflections?|infractions?)\b|once[.,] twice/iu,
  },
  {
    name: 'count-data',
    pattern: /\{METRIC\}|data point|line item|mental inventory|checklist|footnote/iu,
  },
  {
    name: 'count-log',
    pattern:
      /\{LOG_|\b(?:logged|filed|noted|archived|cataloged|recorded|indexed|tabulated|entered)\b/iu,
  },
  {
    name: 'count-debt',
    pattern: /compounding interest|running tab|overdue|overdrawn|deficit|cold debit/iu,
  },
  {
    name: 'body-heart',
    pattern:
      /heart (?:\w+ )?(?:hammer|rac|pound|thud|stutter|skip|slam)|heart is (?:hammer|pound)/iu,
  },
  { name: 'body-breath', pattern: /breath|breathe|inhale|chest heaving/iu },
  {
    name: 'body-white-knuckles',
    pattern:
      /\{HAND\}|knuckles|bloodless|white.knuckl|fingers (?:went|go|drained)|hands blanched/iu,
  },
  { name: 'body-jaw', pattern: /jaw|molars|teeth|muscle (?:tick|jump|feather)/iu },
  {
    name: 'body-mouth',
    pattern: /\{MOUTH\}|mouth (?:open|part|snap)|lips (?:open|part)|mouth opening/iu,
  },
  { name: 'body-throat', pattern: /throat|Adam.s apple|swallow/iu },
  { name: 'body-pulse', pattern: /pulse/iu },
  { name: 'body-stomach', pattern: /stomach|gut|knot coiled/iu },
  {
    name: 'body-shiver',
    pattern: /shiver|chill|blood (?:ran|went|turned|literally turned) (?:cold|to ice)/iu,
  },
  { name: 'body-palms', pattern: /crescent moons|nails dug|nails bit|thumb trac/iu },
  { name: 'body-eyes', pattern: /pupils|eyes narrowed|eyes just widened/iu },
  {
    name: 'body-face',
    pattern: /face (?:does|is doing)|emotions flicker|cheeks (?:flamed|turned)/iu,
  },
  {
    name: 'body-tension',
    pattern: /shoulders (?:locked|have been)|body stiffen|wire.tight|coiled taut/iu,
  },
  { name: 'meta-worst-part', pattern: /worst part/iu },
  { name: 'meta-testament', pattern: /testament to/iu },
  { name: 'meta-practiced', pattern: /practiced|quiet precision of someone|economical grace/iu },
  { name: 'meta-silence', pattern: /silence|stillness|\ba beat\b/iu },
  {
    name: 'meta-contrast',
    pattern:
      /^(?:not |never |it (?:was|is|wasn't) not|it wasn't)|not \{EMO|less (?:about|of)|more (?:statement|a slow)|it was less/iu,
  },
  { name: 'meta-blow', pattern: /physical blow/iu },
  { name: 'meta-smile-eyes', pattern: /smile.*(?:reach|near).*eyes/iu },
  { name: 'meta-mischief', pattern: /mischief|eyes (?:sparkled|gleaming)|predatory smirk/iu },
  { name: 'meta-air', pattern: /air between|atmosphere was charged|crackled with static/iu },
  { name: 'meta-architecture', pattern: /architecture|tapestry|house of cards/iu },
  {
    name: 'meta-liquid-emotion',
    pattern: /\{LIQUID\}|\{MIX\}|washed over|wave of .*dread|surged through|coursed through/iu,
  },
  {
    name: 'meta-simile',
    pattern: /like a moth|like a ghost|like a predator|like a living thing|cold marble/iu,
  },
  {
    name: 'meta-feeling',
    pattern: /could not shake|couldn't shake|for what felt like|felt like an eternity/iu,
  },
  {
    name: 'meta-narrator',
    pattern:
      /little did|unbeknownst|spoiler alert|because of course|and .*hat(?:ed|es)|which (?:was|is) somehow/iu,
  },
]

function tropeGroup(text, fallback) {
  for (const { name, pattern } of FAMILIES) {
    if (pattern.test(text)) return `trope-${name}`
  }
  return fallback
}

export { tropeGroup }
