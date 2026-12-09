// @ts-strict

const LIST_SPLIT = /[\n|]/u

/** @type {string} */
export const DEFAULT_WORDS =
  "law|legal|legally|ruling|rule|rules|tax|taxed|taxes|invoice|invoices|receipt|receipts|bill|bills|billing|billed|bank|banked|banking|deposit|deposits|account|accounts|accounting|audit|audits|ledger|ledgers|filing|filed|contract|contracts|binding|clause|clauses|statute|statutes|court|judge|judges|lawyer|lawyers|attorney|precedent|appeal|appeals|policy|jurisdiction|constitutional|license|lease|economy|economic|currency|financing|finance|financial|transaction|transactions|fee|fees|fined|penalty|permit|protocol|protocols|procedure|procedures|regulation|regulations|compliance|evidence|proof|witness|testimony|verdict|verdicts|claim|claims|dispute|debt|debts|owed|owes|payment|payments|balance|budget|retail|subscription|professional|unprofessional|misconduct|malpractice|reportable|forensic|inspection|inspector|appraisal|assessment|evaluation|quarterly|fiscal|revenue|asset|liability|equity|collateral|escrow|notarized|terms|conditions|arbitration|indemnity|waiver|disclaimer|statutory|municipal|federal|felony|misdemeanor|prosecution|defendant|plaintiff|tribunal|hearing|docket|subpoena|bail|parole|probation|for the record|logged|noted|noted down|that goes in my ledger|the ledger|that's the law|there are rules|there are laws|it's arithmetic|the math|i counted|three times|that's illegal|you can't just say|new rule|new ruling"

/** @type {string} */
export const DEFAULT_OPAQUE =
  'style|script|svg|details|summary|div|section|article|header|footer|nav|aside|main|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|dl|dt|dd|form|input|select|option|textarea|button|label|scene_header|sola_hud|sola_board|sola_easel|sola_text|chatterbox|bond|fengine|thought_engine|heart|char_matrix|monitor'

/**
 * @param {string | string[] | null | undefined} value
 * @returns {string[]}
 */
export function splitList(value) {
  if (value === undefined || value === null) return []
  const items = Array.isArray(value) ? value : String(value).split(LIST_SPLIT)
  /** @type {Set<string>} */
  const seen = new Set()
  /** @type {string[]} */
  const found = []
  for (const item of items) {
    const text = String(item).trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    found.push(text)
  }
  return found
}
