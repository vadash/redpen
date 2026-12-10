// @ts-strict

const FLAG_CHAR = /[a-z]/iu
/** @type {string} */
const PLAIN_WORDS =
  'law|legal|legally|ruling|rule|rules|tax|taxed|taxes|invoice|invoices|receipt|receipts|bill|bills|billing|billed|bank|banked|banking|deposit|deposits|account|accounts|accounting|audit|audits|ledger|ledgers|filing|filed|contract|contracts|binding|clause|clauses|statute|statutes|court|judge|judges|lawyer|lawyers|attorney|precedent|appeal|appeals|policy|jurisdiction|constitutional|license|lease|economy|economic|currency|financing|finance|financial|transaction|transactions|fee|fees|fined|penalty|permit|protocol|protocols|procedure|procedures|regulation|regulations|compliance|evidence|proof|witness|testimony|verdict|verdicts|claim|claims|dispute|debt|debts|owed|owes|payment|payments|balance|budget|retail|subscription|professional|unprofessional|misconduct|malpractice|reportable|forensic|inspection|inspector|appraisal|assessment|evaluation|quarterly|fiscal|revenue|asset|liability|equity|collateral|escrow|notarized|terms|conditions|arbitration|indemnity|waiver|disclaimer|statutory|municipal|federal|felony|misdemeanor|prosecution|defendant|plaintiff|tribunal|hearing|docket|subpoena|bail|parole|probation|for the record|logged|noted|noted down|the ledger|the math|three times|new rule|new ruling|infraction|violation|objection|sustained|overruled|motion denied|case closed|rest my case|verbatim|tally|keeping score|on the books|off the books|fine print|stipulation|bylaw|paper trail|audit trail|for the minutes|on the record|off the record|itemized'

/** @type {string[]} */
const WORD_PATTERNS = [
  String.raw`/\byou\s+did\b(?!\s+(?:well|right|great|good|fine|best)\b)[^.!?\n…\u0022”»]{1,40},\s+in\b(?!\s+(?:fact|truth|reality|short|silence|surprise|relief|pain|vain)\b)[^.!?\n…\u0022”»]{1,40},\s+at\b(?!\s+(?:least|once|all|first|the|this|that|him|her|them)\b)[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bthat['‘’]s\s+(?:one|two|three|four|five|\d+)\s+times?\s+now\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bstrike\s+(?:one|two|three)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bpoint\s+(?:one|two|three)\s*[:.—-]/iu`,
  String.raw`/\b[Ee]xhibit\s+[A-Z]\b(?![a-z])[^.!?\n…\u0022”»]*/u`,
  String.raw`/\bcount:\s*(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\byou\s+can['‘’]t\s+just\s+say\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bthere\s+are\s+(?:rules|laws)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bthat['‘’]s\s+the\s+law\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bthat\s+goes\s+in\s+my\s+ledger\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bit['‘’]s\s+arithmetic\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bthat['‘’]s\s+illegal\b[^.!?\n…\u0022”»]*/iu`,
  // `i counted` bundles the subject with its verb, so a plain entry would
  // delete the verb and strand the subject (`every penny ...` left behind).
  // Consuming the rest of the clause forces the whole-sentence decision.
  String.raw`/\bi\s+counted\b[^.!?\n…\u0022”»]*/iu`,
]

/** @type {string[]} */
const DEFAULT_PLAIN_WORDS = PLAIN_WORDS.split('|')

/** @type {string[]} */
const DEFAULT_PATTERNS = WORD_PATTERNS

/**
 * End (exclusive) of the `/.../flags` entry starting at `at`: scan to the
 * closing `/` outside a character class, then past flag letters.
 * @param {string} text
 * @param {number} at
 * @returns {number}
 */
function regexEntryEnd(text, at) {
  let end = at + 1
  let inClass = false
  while (end < text.length) {
    const inner = text[end]
    if (inner === '\n' || inner === '\r') return end
    if (inner === '\\') end++
    else if (inner === '[') inClass = true
    else if (inner === ']') inClass = false
    else if (inner === '/' && !inClass) break
    end++
  }
  let flagsEnd = Math.min(end + 1, text.length)
  while (flagsEnd < text.length && FLAG_CHAR.test(text[flagsEnd])) flagsEnd++
  return flagsEnd
}

/** @type {string} */
export const DEFAULT_WORDS = `${PLAIN_WORDS}\n${WORD_PATTERNS.join('\n')}`

/** @type {string} */
export const DEFAULT_OPAQUE =
  'style|script|svg|details|summary|div|section|article|header|footer|nav|aside|main|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|dl|dt|dd|form|input|select|option|textarea|button|label|scene_header|sola_hud|sola_board|sola_easel|sola_text|chatterbox|bond|fengine|thought_engine|heart|char_matrix|monitor'

/**
 * Splits on newlines and `|`, except inside a `/.../flags` entry: regex
 * bodies may contain both. A `/` opens a regex only at the start of an
 * entry, so plain entries such as `and/or` stay intact.
 * @param {string | string[] | null | undefined} value
 * @returns {string[]}
 */
export function splitList(value) {
  if (value === undefined || value === null) return []
  /** @type {Set<string>} */
  const seen = new Set()
  /** @type {string[]} */
  const found = []
  /** @param {string} entry */
  const push = (entry) => {
    if (!entry || seen.has(entry)) return
    seen.add(entry)
    found.push(entry)
  }
  if (Array.isArray(value)) {
    for (const item of value) push(String(item).trim())
    return found
  }
  const text = String(value)
  let buffer = ''
  /** @param {string} [entry] */
  const flush = (entry) => {
    push((entry ?? buffer).trim())
    buffer = ''
  }
  for (let at = 0; at < text.length; ) {
    const char = text[at]
    if (char === '\n' || char === '|') {
      flush()
      at++
    } else if (char === '/' && !buffer.trim()) {
      const flagsEnd = regexEntryEnd(text, at)
      flush(text.slice(at, flagsEnd))
      at = flagsEnd
    } else {
      buffer += char
      at++
    }
  }
  flush()
  return found
}

export { DEFAULT_PLAIN_WORDS, DEFAULT_PATTERNS }
