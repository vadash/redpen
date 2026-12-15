// @ts-strict

import { patternKey } from '../core/ignore-store.js'
import { BODY_TRIMS } from '../lists/list-body.js'
import { CANON } from '../lists/list-quips.js'

const canon = patternKey(CANON)
const ATTACHED = /[,;—–]/u
const bodyTrims = new Set(Object.values(BODY_TRIMS).map(patternKey))

/**
 * Formula matches have already passed pack, ignore and repeat gates. Exact
 * modifier cuts must not promote a short surviving action to a whole cut.
 * @param {import('../core/types.js').Match[]} kept
 * @param {import('../core/types.js').Lane} lane
 */
export function addFormulas(kept, lane) {
  for (const match of kept) {
    if (!match.entry || match.tier === 'custom') continue
    if (
      bodyTrims.has(match.entry) ||
      (match.entry === canon && ATTACHED.test(lane.masked[match.start]))
    )
      match.safeTrim = true
  }
}
