// @ts-strict
// Body pack: breath, jaw and knuckle tics. First-hit exceptions carry an
// optional comma/possessive lead, so a comma clause trims cleanly without
// stranding its possessive. Pinch-bridge and swallow-lump first entries
// narrow their repeat-gated patterns to slop forms only. One beat reads as
// real, so other tells stay repeat-gated. Include I/my and you/your forms,
// and make lead subjects optional.

import { inFamily } from './repeat-families.js'
import { END, START } from './list-sequence.js'

const SUBJ = '(?:he|she|they|i|you)'
const POSS = '(?:his|her|their|my|your)'
const FACE = `${POSS} (?:(?:whole|entire) )?(?:face|expression)`
const VAGUE_GESTURE = `(?:${FACE}|${POSS} (?:whole|entire) body) (?:does|did|doing) (?:something (?:complicated|complex|indescribable)|several things at once)`
const REACTION =
  '(?:body (?:stiffens?|stiffened|tenses?|tensed|shudders?|shuddered|trembles?|trembled|shakes?|shook|jerks?|jerked|freezes?|froze|goes? (?:still|rigid|limp)|went (?:still|rigid|limp))|face (?:sours?|soured|falls?|fell|crumples?|crumpled|softens?|softened|lights? up|lit up|scrunches up|scrunched up))'
const VOICE =
  '(?:squeal|squeak|cackle|sound|noise|moan|scream|laugh|giggle|snort|groan|whimper|shriek|gasp|chuckle|sob)'
const PERSON = '(?:her|him|them|me|you)'
const FRAME = `(?:that (?:comes? out of|came out of|escapes?|escaped) ${PERSON}|(?:that )?${SUBJ} (?:makes?|made|lets? out))`
const HYPERBOLE = `(?:(?:could|can) (?:strip (?:the )?wallpaper|wake the dead|shatter glass|peel paint)|(?:is|was) (?:somewhere )?between (?:a )?${VOICE} and (?:a )?${VOICE})`

const BODY_TRIMS = {
  chest: `/, chest heaving${END}/iu`,
  intensity: String.raw`/(?<=\b${POSS} )(?:whole|entire)(?= ${REACTION}${END})/iu`,
  cadence: String.raw`/(?<=\b(?:blinks?|blinked|nods?|nodded|swallows?|swallowed|gulps?|gulped|flinches|flinched|stammers?|stammered)),? once, twice${END}/iu`,
  voice: String.raw`/(?<=\b(?:the|a) ${VOICE} )${FRAME}(?= ${HYPERBOLE}${END})/iu`,
}
/** @type {string[]} */
export const BODY_PATTERNS = [
  BODY_TRIMS.intensity,
  BODY_TRIMS.cadence,
  inFamily('breath-disruption', String.raw`/\bhitched breath\b/iu`),
  inFamily(
    'breath-disruption',
    String.raw`/\b${POSS} breath\s+(?:catch|catches|caught|catching|stutter|stutters|stuttered|stuttering|falter|falters|faltered|stall|stalls|stalled|snag|snags|snagged|stop|stops|stopped|freeze|freezes|froze|die|dies|died)\b/iu`,
  ),
  inFamily(
    'breath-disruption',
    String.raw`/\b(?:(?:${SUBJ} )?(?:catch|catches|caught|catching) ${POSS} breath|(?:breaths?) (?:caught|catches|catching))\b/iu`,
  ),
  inFamily(
    'breath-disruption',
    String.raw`/\b${POSS} breathing (?:stutters?|stuttered|hitches|hitched|falters?|faltered|stalls?|stalled|catches|caught|snags?|snagged|stops?|stopped)\b/iu`,
  ),
  inFamily(
    'breath-disruption',
    String.raw`/\b(?:(?:a|the) )?(?:sharp |shaky |ragged )?(?:inhale|inhalation) (?:caught|catches|snags?|snagged) in ${POSS} throat\b/iu`,
  ),
  inFamily(
    'breath-disruption',
    String.raw`/\b(?:${SUBJ} )?(?:forget|forgets|forgot) (?:how )?to breathe\b/iu`,
  ),
  inFamily(
    'jaw-tension',
    String.raw`/\b(?:${SUBJ} )?(?:grit|grits|gritted|gritting|grind|grinds|ground|grinding|gnash|gnashes|gnashed)\s+${POSS}\s+(?:teeth|molars)\b/iu`,
  ),
  inFamily(
    'jaw-tension',
    String.raw`/\b${POSS} (?:teeth|molars) (?:grind|ground|clench|clenched)(?: together)?\b/iu`,
  ),
  inFamily(
    'jaw-tension',
    String.raw`/\b(?:${SUBJ} )?(?:clench|clenches|clenched|set|sets|tighten|tightens|tightened) ${POSS} jaw\b/iu`,
  ),
  inFamily('jaw-tension', String.raw`/\b(?:${POSS} )?jaw (?:tight|taut|rigid)\b/iu`),
  inFamily(
    'eye-contact',
    String.raw`/\b${POSS} (?:eyes|gaze)\s+(?:dart|darts|darted|darting|flick|flicks|flicked|flicking|snap|snaps|snapped|fly|flies|flew|shoot|shoots|shot|whip|whips|whipped|cut|cuts)\s+(?:(?:up|down|back)\s+)?(?:to|toward|across|between|over|away)\b/iu`,
  ),
  inFamily(
    'eye-contact',
    String.raw`/\b${POSS} (?:eyes|gaze) (?:flick|flicks|flicked|dart|darts|darted|snap|snaps|snapped) (?:up|down|back)\b(?!\s+(?:to|toward|across|between|over|away)\b)/iu`,
  ),
  inFamily(
    'eye-contact',
    String.raw`/\b(?:${SUBJ} )?(?:avert|averts|averted|averting|drop|drops|dropped|dropping|cast|casts|lower|lowers|lowered|lowering|tear|tears|tore|tearing)\s+${POSS}\s+(?:gaze|eyes)\b/iu`,
  ),
  inFamily(
    'eye-contact',
    String.raw`/\b(?:${SUBJ} )?(?:lock|locks|locked|locking|hold|holds|held|catch|catches|caught|meet|meets|met)\s+${POSS}\s+(?:eyes|gaze)\b/iu`,
  ),
  inFamily('eye-contact', String.raw`/\b(?:${SUBJ} )?(?:lock|locks|locked|locking) eyes\b/iu`),
  inFamily('hand-tension', String.raw`/\b(?:crescents|half-moons) into ${POSS} palms\b/iu`),
  inFamily(
    'hand-tension',
    String.raw`/\b${POSS} grip (?:tightens?|tightened|tightening|clamps?|clamped)\b/iu`,
  ),
  inFamily(
    'hand-tension',
    String.raw`/\b${POSS} fingers (?:curl|curled|flex|flexed|clench|clenched|tighten|tightened)\b(?=\s*(?:[,;.!?…]|$|["”»]))/iu`,
  ),
  inFamily('voice-tremor', String.raw`/\b(?:${POSS}\s+)?(?:voice|tone) cracking\b/iu`),
  String.raw`/\bghost of a\s+(?:smile|smirk)\b/iu`,
]
/** @type {string[]} */
export const BODY_PLAIN_WORDS = ['nail-biting']

/** @type {string[]} */
export const BODY_FIRST_PATTERNS = [
  `/${START}${FACE} (?:changes?|changed|rearranges?|rearranged|(?:goes|went) through (?:three|several|a dozen) (?:different )?emotions)${END}/iu`,
  String.raw`/\b${VAGUE_GESTURE}(?:,[^.!?\n]*?,\s*(?:and|but)\s+)?/iu`,
  `/${START}(?:something complicated (?:crosses|crossed) ${FACE}|several things (?:happen|happened) (?:across|on) ${FACE} at once)${END}/iu`,
  String.raw`/${START}a beat(?=\.(?!\.))/iu`,
  BODY_TRIMS.chest,
  BODY_TRIMS.voice,
  inFamily(
    'breath-disruption',
    String.raw`/(?:,\s*(?:and\s+)?(?:${POSS}\s+)?|\b(?:(?:and\s+)?${POSS}\s+|and\s+)?)(?:breath|breaths) (?:hitches|hitched|hitching)\b/iu`,
  ),
  inFamily(
    'jaw-tension',
    String.raw`/(?:,\s*(?:and\s+)?(?:${POSS}\s+)?|\b(?:(?:and\s+)?${POSS}\s+|and\s+)?)(?:(?:muscle|nerve|vein|tic)(?: (?:in|along) ${POSS} jaw)?|jaw) (?:feathers|feathered|feathering|jumps|jumped|ticks|ticked|ticking|twitches|twitched|clenches|clenched|tightens|tightened|sets|set|setting|locks|locked|worked|works|working|flex|flexes|flexed|pulse|pulses|pulsed|slacken|slackens|slackened|drop|drops|dropped|dropping|sag|sags|sagged)(?:\s+(?:once|twice))?\b/iu`,
  ),
  String.raw`/(?:,\s*(?:and\s+)?(?:${POSS}\s+)?|\b(?:(?:and\s+)?${POSS}\s+|and\s+)?)Adam['‘’]s apple (?:bobs|bobbed|bobbing|jump|jumps|jumped|slide|slides|slid|jerk|jerks|jerked|work|works|worked)\b/iu`,
  String.raw`/\b(?:let(?:s|ting)?) out a breath ${SUBJ} didn['‘’]t know ${SUBJ} (?:was|were) holding\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/(?:,\s*(?:and\s+)?(?:${POSS}\s+)?|\b(?:(?:and\s+)?${POSS}\s+|and\s+)?)pupils (?:blown|blew|blow) wide\b/iu`,
  inFamily(
    'jaw-tension',
    String.raw`/(?:,\s*(?:and\s+)?(?:${POSS}\s+)?|\b(?:(?:and\s+)?${POSS}\s+|and\s+)?)clenched jaw\b/iu`,
  ),
  inFamily('hand-tension', String.raw`/\bwhite-knuckled\b/iu`),
  inFamily(
    'hand-tension',
    String.raw`/(?:,\s*(?:and\s+)?(?:${POSS}\s+)?|\b(?:(?:and\s+)?${POSS}\s+|and\s+)?)knuckles\s+(?:whiten|whitens|whitened|whitening)\b/iu`,
  ),
  String.raw`/(?:,\s*(?:and\s+)?(?:${POSS}\s+)?|\b(?:(?:and\s+)?${POSS}\s+|and\s+)?)throat (?:bobs|bobbed|bobbing|worked|works|working)(?:\s+(?:once|twice))?\b/iu`,
  String.raw`/(?:,\s*(?:and\s+)?|\b(?:and\s+)?)(?:(?:the|his|her|their|my|your)\s+)?(?:corner|corners) of ${POSS} (?:mouth|lips)\s+(?:twitch|twitches|twitched|twitching|quirk|quirks|quirked|curl|curls|curled|tilt|tilts|tilted|turn|turns|turned|dip|dips|dipped)\b/iu`,
  inFamily(
    'hand-tension',
    String.raw`/(?:,\s*(?:and\s+)?(?:${POSS}\s+)?|\b(?:(?:and\s+)?${POSS}\s+|and\s+)?)white knuckles\b/iu`,
  ),
  String.raw`/(?:,\s*(?:and\s+)?|\b(?:and\s+)?)(?:${SUBJ} )?(?:bite|bites|bit|bitten|biting|chew|chews|chewed|chewing|worry|worries|worried|worrying|gnaw|gnaws|gnawed|gnawing|nip|nips|nipped|nipping)\s+(?:down\s+)?(?:(?:at|on)\s+)?${POSS}\s+(?:own\s+)?(?:bottom\s+|lower\s+|upper\s+)?(?:lip|lips)\b/iu`,
  String.raw`/(?:,\s*(?:and\s+)?|\b(?:and\s+)?)(?:${SUBJ} )?(?:pinch|pinches|pinched|pinching)\s+the bridge of ${POSS} nose\b/iu`,
  String.raw`/(?:,\s*(?:and\s+)?|\b(?:and\s+)?)(?:${SUBJ} )?(?:swallow|swallows|swallowed|swallowing|gulp|gulps|gulped|gulping)\s+past the lump in ${POSS} throat\b/iu`,
]
/** @type {string[]} */
export const BODY_FIRST_PLAIN_WORDS = []

export { BODY_TRIMS }
