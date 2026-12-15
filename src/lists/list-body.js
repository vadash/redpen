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
const KNUCKLES_WHITE_VERB =
  '(?:turn|turns|turned|turning|go|goes|went|going|grow|grows|grew|growing|bleach|bleaches|bleached|bleaching|blanch|blanches|blanched|blanching)'

/** @type {string[]} */
export const BODY_PATTERNS = [
  BODY_TRIMS.intensity,
  BODY_TRIMS.cadence,
  inFamily('breath-disruption', String.raw`/\bhitched breath\b/iu`),
  inFamily('hand-tension', String.raw`/\b(?:crescents|half-moons) into ${POSS} palms\b/iu`),
  String.raw`/\bspine (?:straightens|straightened|stiffens|stiffened)\b/iu`,
  String.raw`/\b${POSS} (?:mouth|lips) (?:press|presses|pressed|pressing|pull|pulls|pulled|pucker|puckers|puckered|purse|purses|pursed|pursing|thin|thins|thinned|tighten|tightens|tightened) into a (?:thin|tight|hard|flat|grim) line\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:bite|bites|bit|chew|chews|chewed|chewing|gnaw|gnaws|gnawed|gnawing)\s+(?:on\s+)?the inside of ${POSS} cheek\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:lick|licks|licked|licking|wet|wets|wetted|wetting|moisten|moistens|moistened)\s+${POSS}\s+(?:dry\s+|cracked\s+|chapped\s+)?(?:lips|mouth)\b/iu`,
  String.raw`/\b${POSS} tongue (?:dart|darts|darted|darting|flick|flicks|flicked|flicking|sweep|sweeps|swept|trace|traces|traced|run|runs|ran|running)\s+(?:out\s+)?(?:across|over|against|along|to\s+(?:wet|lick|moisten))\s+${POSS}\s+(?:lips|teeth|cheek)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:click|clicks|clicked|clicking|cluck|clucks|clucked|tsk|tsks|tsked)\s+${POSS} tongue\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:suck|sucks|sucked|sucking)\s+${POSS} teeth\b/iu`,
  inFamily(
    'jaw-tension',
    String.raw`/\b(?:${SUBJ} )?(?:grit|grits|gritted|gritting|grind|grinds|ground|grinding|gnash|gnashes|gnashed)\s+${POSS}\s+(?:teeth|molars)\b/iu`,
  ),
  String.raw`/\b${POSS} (?:mouth|throat)\s+(?:go|goes|went|run|runs|ran|turn|turns|turned|feel|feels|felt) dry\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:force|forces|forced|forcing|paste|pastes|pasted|plaster|plasters|plastered|stretch|stretches|stretched)\s+a\s+(?:tight|thin|weak|brittle|hollow|fake|practiced)\s+smile\s+(?:onto|across)\s+${POSS}\s+(?:lips|face)\b/iu`,
  String.raw`/\b${POSS} (?:eyes|gaze)\s+(?:widen|widens|widened|widening|go|goes|went|grow|grows|grew|snap|snaps|snapped|flare|flares|flared)\s+(?:wide|round|big)\b/iu`,
  String.raw`/\b${POSS} eyes\s+(?:narrow|narrows|narrowed|narrowing|slit|slits|slitted|squint|squints|squinted|hood|hoods|hooded)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:squeeze|squeezes|squeezed|squeezing|screw|screws|screwed|clamp|clamps|clamped)\s+${POSS} eyes\s+(?:shut|tight|closed)\b/iu`,
  String.raw`/\b${POSS} (?:eyes|lids|eyelids)\s+(?:flutter|flutters|fluttered|fluttering|flicker|flickers|flickered|droop|droops|drooped|fall|falls|fell)\s+(?:shut|closed|open)\b/iu`,
  inFamily(
    'eye-contact',
    String.raw`/\b${POSS} (?:eyes|gaze)\s+(?:dart|darts|darted|darting|flick|flicks|flicked|flicking|snap|snaps|snapped|fly|flies|flew|shoot|shoots|shot|whip|whips|whipped|cut|cuts)\s+(?:(?:up|down|back)\s+)?(?:to|toward|across|between|over|away)\b/iu`,
  ),
  String.raw`/\b${POSS} (?:eyes|gaze)\s+(?:drop|drops|dropped|dropping|fall|falls|fell|falling|wander|wanders|wandered|wandering|linger|lingers|lingered|lingering)\s+(?:(?:up|down|back)\s+)?(?:to|toward|across|between|over|away)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:blink|blinks|blinked|blinking)\s+(?:rapidly|hard|once(?!, twice)|twice|slowly|away|back)\b(?:\s+(?:the\s+)?(?:tears|sting|moisture|surprise|shock))?\b/iu`,
  String.raw`/\b(?:tears|moisture|heat)\s+(?:prick|pricks|pricked|pricking|sting|stings|stung|well|wells|welled|pool|pools|pooled|threaten|threatens|threatened|brim|brims|brimmed|brimming)\s+(?:in|at|behind)\s+(?:the corners of\s+)?${POSS} eyes\b/iu`,
  String.raw`/\b${POSS} eyes\s+(?:darken|darkens|darkened|flash|flashes|flashed|glint|glints|glinted|gleam|gleams|gleamed|soften|softens|softened|harden|hardens|hardened|burn|burns|burned)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:roll|rolls|rolled|rolling)\s+${POSS} eyes(?:\s+(?:heavenward|skyward|upward))?\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:rub|rubs|rubbed|rubbing|pinch|pinches|pinched|press|presses|pressed)\s+${POSS}\s+(?:eyes|temples|eyelids)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:furrow|furrows|furrowed|furrowing|knit|knits|knitted|knitting|crease|creases|creased|scrunch|scrunches|scrunched|pinch|pinches|pinched)\s+${POSS}\s+(?:brow|brows|forehead|eyebrows)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:arch|arches|arched|arching|raise|raises|raised|raising|quirk|quirks|quirked|quirking|lift|lifts|lifted|cock|cocks|cocked|hike|hikes|hiked)\s+(?:a|an|one)\s+(?:brow|eyebrow)\b/iu`,
  inFamily(
    'eye-contact',
    String.raw`/\b(?:${SUBJ} )?(?:avert|averts|averted|averting|drop|drops|dropped|dropping|cast|casts|lower|lowers|lowered|lowering|tear|tears|tore|tearing)\s+${POSS}\s+(?:gaze|eyes)\b/iu`,
  ),
  inFamily(
    'eye-contact',
    String.raw`/\b(?:${SUBJ} )?(?:lock|locks|locked|locking|hold|holds|held|catch|catches|caught|meet|meets|met)\s+${POSS}\s+(?:eyes|gaze)\b/iu`,
  ),
  String.raw`/\b${POSS} nostrils\s+(?:flare|flares|flared|flaring|pinch|pinches|pinched|twitch|twitches|twitched)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:pinch|pinches|pinched|pinching|rub|rubs|rubbed|squeeze|squeezes|squeezed|massage|massages|massaged)\s+the bridge of ${POSS} nose\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:scrunch|scrunches|scrunched|scrunching|wrinkle|wrinkles|wrinkled|wrinkling|crinkle|crinkles|crinkled)\s+${POSS} nose\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:swallow|swallows|swallowed|swallowing|gulp|gulps|gulped|gulping)\s+(?:hard|dryly|thickly|convulsively|audibly|past the lump in ${POSS} throat)\b/iu`,
  String.raw`/\b(?:a|the)?\s*(?:lump|knot|tightness)\s+(?:form|forms|formed|forming|lodge|lodges|lodged|swell|swells|swelled|burn|burns|burned|sit|sits|sat|catch|catches|caught)\s+in\s+${POSS} throat\b/iu`,
  String.raw`/\b${POSS} throat\s+(?:tighten|tightens|tightened|tightening|constrict|constricts|constricted|close|closes|closed|closing|dry|dries|dried|ache|aches|ached|click|clicks|clicked|work|works|worked)\b/iu`,
  inFamily('voice-tremor', String.raw`/\b(?:${POSS}\s+)?(?:voice|tone) cracking\b/iu`),
  String.raw`/\b(?:${SUBJ} )?(?:clear|clears|cleared|clearing)\s+${POSS} throat(?:\s+(?:awkwardly|nervously|loudly|quietly|softly))?\b/iu`,
  String.raw`/\b(?:${POSS}|a|the) pulse\s+(?:flutter|flutters|fluttered|fluttering|throb|throbs|throbbed|hammer|hammers|hammered|jump|jumps|jumped|race|races|raced|tick|ticks|ticked)\s+(?:\w+ly\s+)?(?:in|at|against)\s+${POSS}\s+(?:throat|neck|jaw|temples|wrist)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:rub|rubs|rubbed|rubbing|scratch|scratches|scratched|massage|massages|massaged|grip|grips|gripped|cup|cups|cupped)\s+the back of ${POSS}\s+(?:neck|head)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:tilt|tilts|tilted|tilting|cock|cocks|cocked|cocking|angle|angles|angled|tip|tips|tipped|cant|cants|canted)\s+${POSS} head(?:\s+(?:to the side|slightly|back))?\b/iu`,
  String.raw`/\b${POSS} head\s+(?:snap|snaps|snapped|whip|whips|whipped|jerk|jerks|jerked|shoot|shoots|shot|spin|spins|spun|drop|drops|dropped|hang|hangs|hung|sag|sags|sagged|fall|falls|fell)\s+(?:up|around|back|down|forward)\b/iu`,
  String.raw`/\b(?:the\s+)?(?:hairs|hair) on the back of ${POSS} neck\s+(?:stand|stands|stood|rise|rises|rose|prickle|prickles|prickled|tingle|tingles|tingled)\b/iu`,
  inFamily(
    'breath-disruption',
    String.raw`/\b${POSS} breath\s+(?:catch|catches|caught|catching|stutter|stutters|stuttered|stuttering|falter|falters|faltered|stall|stalls|stalled|snag|snags|snagged|stop|stops|stopped|freeze|freezes|froze|die|dies|died)\b/iu`,
  ),
  String.raw`/\b(?:${SUBJ} )?(?:suck|sucks|sucked|sucking|draw|draws|drew|drawing|pull|pulls|pulled|drag|drags|dragged|inhale|inhales|inhaled|gasp|gasps|gasped)\s+(?:in\s+)?a\s+(?:(?:sharp|ragged|shaky|deep|sudden|quiet|trembling|steeling|long|slow|heavy|tired|uneven)\s*,?\s*){0,2}breath\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:let|lets|letting|blow|blows|blew|blowing|exhale|exhales|exhaled|release|releases|released|push|pushes|pushed|huff|huffs|huffed|breathe|breathes|breathed)\s+(?:out\s+)?a\s+(?:(?:long|slow|shaky|ragged|heavy|sharp|quiet|pent-up|trembling|deep|sudden|tired|uneven)\s*,?\s*){0,2}(?:breath|sigh|exhale)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:hold|holds|held|holding)\s+${POSS} breath\b/iu`,
  String.raw`/\b(?:the\s+)?(?:breath|air)\s+(?:rush|rushes|rushed|whoosh|whooshes|whooshed|leave|leaves|left|knock|knocks|knocked|punch|punches|punched)\s+(?:out of|from)\s+${POSS} lungs\b/iu`,
  String.raw`/\b${POSS} lungs\s+(?:burn|burns|burned|ache|aches|ached|tighten|tightens|tightened|constrict|constricts|constricted|refuse|refuses|refused|forget|forgets|forgot)(?:\s+to\s+(?:work|expand|breathe))?\b/iu`,
  String.raw`/\b${POSS} chest\s+(?:heave|heaves|heaved|heaving)\b/iu`,
  String.raw`/\b${POSS} chest\s+(?:tighten|tightens|tightened|tightening|constrict|constricts|constricted|rise|rises|rose|rising|fall|falls|fell|falling|swell|swells|swelled|ache|aches|ached|hollow|hollows|hollowed)(?:\s+and\s+(?:rise|rises|rose|rising|fall|falls|fell|falling))?\b/iu`,
  String.raw`/\b${POSS} heart\s+(?:hammer|hammers|hammered|hammering|pound|pounds|pounded|pounding|slam|slams|slammed|slamming|bang|bangs|banged|drum|drums|drummed|beat|beats|thud|thuds|thudded|race|races|raced|kick|kicks|kicked)\s+(?:against\s+${POSS}\s+(?:ribs|ribcage|chest)|in\s+${POSS}\s+ears)\b/iu`,
  String.raw`/\b${POSS} heart\s+(?:skip|skips|skipped|skipping|miss|misses|missed|stutter|stutters|stuttered|lurch|lurches|lurched|drop|drops|dropped|sink|sinks|sank|plunge|plunges|plunged|plummet|plummets|plummeted|squeeze|squeezes|squeezed|clench|clenches|clenched|twist|twists|twisted|stop|stops|stopped|flip|flips|flipped|splinter|splinters|splintered|crack|cracks|cracked|fracture|fractures|fractured|broke|break|breaks|shatter|shatters|shattered)(?:\s+(?:a beat|in ${POSS} chest|into ${POSS} stomach))?\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:press|presses|pressed|pressing|flatten|flattens|flattened|clutch|clutches|clutched|hold|holds|held)\s+a hand\s+(?:over|to|against)\s+${POSS}\s+(?:chest|heart|ribs)\b/iu`,
  String.raw`/\b${POSS} (?:stomach|gut|belly)\s+(?:flip|flips|flipped|flipping|drop|drops|dropped|dropping|sink|sinks|sank|churn|churns|churned|churning|turn|turns|turned|twist|twists|twisted|twisting|knot|knots|knotted|clench|clenches|clenched|tighten|tightens|tightened|lurch|lurches|lurched|plummet|plummets|plummeted|bottom|bottoms|bottomed)(?:\s+(?:out|in knots))?\b/iu`,
  String.raw`/\b(?:butterflies|a knot|a pit|lead|ice|acid|bile)\s+(?:flutter|flutters|fluttered|form|forms|formed|churn|churns|churned|rise|rises|rose|sit|sits|sat|pool|pools|pooled)\s+(?:in|at the bottom of)\s+${POSS}\s+(?:stomach|gut|belly|throat)\b/iu`,
  String.raw`/\b${POSS} shoulders\s+(?:tense|tenses|tensed|tensing|stiffen|stiffens|stiffened|hunch|hunches|hunched|draw|draws|drew|curl|curls|curled|hike|hikes|hiked|drop|drops|dropped|sag|sags|sagged|slump|slumps|slumped|relax|relaxes|relaxed|fall|falls|fell|square|squares|squared|roll|rolls|rolled)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:square|squares|squared|squaring|hunch|hunches|hunched|drop|drops|dropped|shrug|shrugs|shrugged|roll|rolls|rolled)\s+${POSS} shoulders\b/iu`,
  String.raw`/\b(?:(?:(?:a|an)\s+(?:(?:cold|warm|sharp|sudden|electric|violent|faint|involuntary)\s+)?)?(?:shiver|chill|tingle|jolt|spark|wave|tremor|shudder)\s+(?:run|runs|ran|shoot|shoots|shot|race|races|raced|crawl|crawls|crawled|creep|creeps|crept|travel|travels|traveled|ripple|ripples|rippled|skitter|skitters|skittered|cascade|cascades|cascaded)\s+(?:down|up)|(?:shivers|chills|tingles|jolts|sparks|waves|tremors|shudders)\s+(?:down|up))\s+${POSS} spine\b/iu`,
  String.raw`/\b${POSS} (?:spine|back|posture)\s+(?:go|goes|went|snap|snaps|snapped|pull|pulls|pulled|lock|locks|locked|turn|turns|turned|brace|braces|braced|arch|arches|arched)\s+(?:ramrod\s+)?(?:straight|rigid|stiff|taut)\b/iu`,
  inFamily(
    'hand-tension',
    String.raw`/\b${POSS}\s+(?:fists\s+(?:ball|balls|balled|balling|curl|curls|curled|curling|clench|clenches|clenched|clenching|tighten|tightens|tightened|flex|flexes|flexed|twitch|twitches|twitched|tremble|trembles|trembled|shake|shakes|shook|hover|hovers|hovered)|(?:hands|fingers)\s+(?:ball|balls|balled|balling|curl|curls|curled|curling|clench|clenches|clenched|clenching|tighten|tightens|tightened|flex|flexes|flexed|twitch|twitches|twitched|tremble|trembles|trembled|shake|shakes|shook|hover|hovers|hovered)\s+(?:into\s+(?:a\s+)?(?:(?:tight|loose|white)\s+)?fists?|at\s+${POSS}\s+sides|in\s+(?:the|his|her|their|my|your)\s+sheets?|tight(?=\s*(?:[,;.!?…]|$|["”»]))))\b/iu`,
  ),
  inFamily(
    'hand-tension',
    String.raw`/\b(?:${SUBJ} )?(?:ball|balls|balled|balling|curl|curls|curled|clench|clenches|clenched)\s+${POSS} hands into\s+(?:tight\s+)?fists\b/iu`,
  ),
  inFamily(
    'hand-tension',
    String.raw`/\b(?:${SUBJ} )?(?:dig|digs|dug|digging|press|presses|pressed|bury|buries|buried|sink|sinks|sank)\s+${POSS}\s+(?:nails|fingernails) into ${POSS}\s+(?:palms|skin|flesh|arm)\b/iu`,
  ),
  inFamily(
    'hand-tension',
    String.raw`/\b${POSS} knuckles\s+(?:creak|creaks|creaked|pop|pops|popped|crack|cracks|cracked|ache|aches|ached|strain|strains|strained|pale|pales|paled|blanch|blanches|blanched|burn|burns|burned)\b/iu`,
  ),
  String.raw`/\b(?:${SUBJ} )?(?:drum|drums|drummed|drumming|tap|taps|tapped|tapping|twitch|twitches|twitched|fidget|fidgets|fidgeted|flex|flexes|flexed|steeple|steeples|steepled|lace|laces|laced|interlace|interlaces|interlaced)\s+${POSS} fingers\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:wring|wrings|wrung|wringing|rub|rubs|rubbed|wipe|wipes|wiped|smooth|smooths|smoothed)\s+${POSS}\s+(?:(?:sweaty|damp|clammy|wet)\s+)?(?:hands|palms)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:drag|drags|dragged|dragging|run|runs|ran|running|pull|pulls|pulled|rake|rakes|raked|wash|washes|washed)\s+a hand\s+(?:down|over|across)\s+${POSS} face\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:run|runs|ran|running|rake|rakes|raked|raking|thread|threads|threaded|push|pushes|pushed|tangle|tangles|tangled|tug|tugs|tugged)\s+${POSS}\s+(?:hand|hands|fingers) through ${POSS} hair\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:cross|crosses|crossed|crossing|fold|folds|folded|folding|uncross|uncrosses|uncrossed)\s+${POSS} arms\s+(?:over|across)\s+${POSS}\s+(?:chest|middle|stomach|torso)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:wrap|wraps|wrapped|curl|curls|curled|hug|hugs|hugged)\s+${POSS} arms around (?:himself|herself|themself|themselves|myself|yourself)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:(?:grip|grips|gripped|clutch|clutches|clutched)\s+${POSS}\s+own\s+(?:elbow|arm|wrist|sleeve|hem)|(?:worry|worries|worried)\s+${POSS}\s+(?:own\s+)?(?:sleeve|hem))\b/iu`,
  String.raw`/\b${POSS} knees\s+(?:go|goes|went|turn|turns|turned|feel|feels|felt|buckle|buckles|buckled|give|gives|gave|threaten|threatens|threatened|lock|locks|locked|wobble|wobbles|wobbled|tremble|trembles|trembled|shake|shakes|shook)(?:\s+(?:weak|out|to jelly|like water))?\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:shift|shifts|shifted|shifting|transfer|transfers|transferred|rock|rocks|rocked)\s+${POSS} weight\s+(?:from foot to foot|onto ${POSS} other foot|uncomfortably|awkwardly)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:bounce|bounces|bounced|bouncing|tap|taps|tapped|jiggle|jiggles|jiggled)\s+${POSS}\s+(?:knee|leg|foot|heel)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:curl|curls|curled|curling|scrunch|scrunches|scrunched|grip|grips|gripped)\s+${POSS} toes\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:plant|plants|planted|dig|digs|dug|anchor|anchors|anchored|root|roots|rooted)\s+${POSS}\s+(?:feet|heels)(?:\s+(?:firmly|into the floor|to the spot))?\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:take|takes|took|taking|stumble|stumbles|stumbled|step|steps|stepped)\s+(?:an involuntary\s+|a half\s+|a\s+)?step\s+(?:back|backward)\b/iu`,
  String.raw`/\b${POSS} legs\s+(?:feel|feels|felt|turn|turns|turned|go|goes|went)\s+(?:like|to)\s+(?:lead|jelly|water|stone)\b/iu`,
  String.raw`/\b(?:the\s+)?(?:blood|color|warmth)\s+(?:drain|drains|drained|draining|bleed|bleeds|bled|rush|rushes|rushed|vanish|vanishes|vanished|leech|leeches|leeched)\s+(?:from|out of)\s+${POSS} face\b/iu`,
  String.raw`/\b(?:heat|color|flush|blush|warmth|redness|crimson|scarlet)\s+(?:creep|creeps|crept|flood|floods|flooded|rush|rushes|rushed|bloom|blooms|bloomed|spread|spreads|rise|rises|rose|burn|burns|burned|climb|climbs|climbed)\s+(?:up|into|across|over)\s+(?:the\s+(?:back|nape|sides?)\s+of\s+)?${POSS}\s+(?:neck|cheeks|ears|face)\b/iu`,
  String.raw`/\b${POSS} blood\s+(?:run|runs|ran|turn|turns|turned|go|goes|went|freeze|freezes|froze)\s+(?:cold|ice|icy)\b/iu`,
  String.raw`/\b${POSS} (?:skin|flesh)\s+(?:crawl|crawls|crawled|prickle|prickles|prickled|tingle|tingles|tingled|burn|burns|burned|flush|flushes|flushed|pebble|pebbles|pebbled)\b/iu`,
  String.raw`/\b(?:goosebumps|gooseflesh|chillbumps)\s+(?:break|breaks|broke|erupt|erupts|erupted|ripple|ripples|rippled|rise|rises|rose|prickle|prickles|prickled)\s+(?:out\s+)?(?:across|over|along)\s+${POSS}\s+(?:arms|skin|neck|back)\b/iu`,
  String.raw`/\b(?:sweat|perspiration)\s+(?:bead|beads|beaded|prick|pricks|pricked|break|breaks|broke|pool|pools|pooled|glisten|glistens|glistened)\s+(?:on|across|along)\s+${POSS}\s+(?:brow|forehead|temples|neck|palms)\b/iu`,
  String.raw`/\b(?:a|the)?\s*(?:vein|nerve|muscle)\s+(?:throb|throbs|throbbed|pulse|pulses|pulsed|twitch|twitches|twitched|jump|jumps|jumped)\s+(?:in|at|along)\s+${POSS}\s+(?:temple|forehead|neck|jaw|cheek)\b/iu`,
  String.raw`/\b${POSS} face\s+(?:fall|falls|fell|pale|pales|paled|drain|drains|drained|harden|hardens|hardened|crumple|crumples|crumpled|slacken|slackens|slackened|freeze|freezes|froze|twitch|twitches|twitched)\b/iu`,
  String.raw`/\b(?:every muscle|all the muscles)\s+in\s+${POSS}\s+(?:body|back|shoulders|jaw|face)\s+(?:tense|tenses|tensed|lock|locks|locked|stiffen|stiffens|stiffened|coil|coils|coiled|unwind|unwinds|unwound|relax|relaxes|relaxed)\b/iu`,
  inFamily(
    'breath-disruption',
    String.raw`/\b(?:(?:${SUBJ} )?(?:catch|catches|caught|catching) ${POSS} breath|(?:breaths?) (?:caught|catches|catching))\b/iu`,
  ),
  String.raw`/\b(?:${SUBJ} )?(?:crack|cracks|cracked|cracking|pop|pops|popped|popping) ${POSS} knuckles\b/iu`,
  String.raw`/\b${POSS} (?:cheeks|ears) (?:flush|flushes|flushed|flushing|burn|burns|burned|burning) (?:pink|red)\b/iu`,
  String.raw`/\b(?:${SUBJ} )?(?:crick|cricks|cricked|cricking) ${POSS} neck\b/iu`,
  String.raw`/\bpupils\s+(?:dilate|dilated|dilating|dilates)\b/iu`,
  String.raw`/\b(?:glassy|glazed|half-lidded|heavy-lidded|hooded)\s+eyes\b/iu`,
  String.raw`/\b${POSS}\s+(?:eyes|gaze)\s+(?:were|was|looked|grew|went)\s+(?:glassy|glazed|half-lidded|heavy-lidded|hooded)\b/iu`,
  String.raw`/\b${POSS}\s+(?:body|hands|legs|arms|muscles|shoulders)\s+(?:quiver|quivered|shudder|shuddered|convulse|convulsed|convulsing|spasm|spasmed|spasming|twitch|twitched|tremble|trembled)\b/iu`,
  String.raw`/\b${POSS}\s+(?:skin|palms|brow|forehead|shirt)\s+(?:was|were|grew|went|felt)\s+sweaty\b/iu`,
  String.raw`/\b${POSS}\s+(?:heart|pulse|stomach)\s+(?:flutter|fluttered|fluttering|flutters|throb|throbbed|throbbing|throbs|pulsed|pulsing|pulses)\b/iu`,
  String.raw`/\b(?:${SUBJ}\s+(?:went|goes|was|were|felt|lay|stood)|${POSS}\s+(?:body|limbs|arms|legs|hands)\s+(?:went|goes|was|were|felt))\s+limp\b/iu`,
  String.raw`/\b(?:jolt|jolted|jolting)\s+through\s+(?:him|her|them|his|her|their)\s+(?:body|spine|chest|veins|nerves)\b/iu`,
  String.raw`/\b${POSS}\s+(?:muscles|shoulders|body|skin|jaw)\s+(?:went|was|were|felt|grew|seemed)\s+taut\b/iu`,
  String.raw`/\bsculpted\s+(?:body|abs|arms|arm|chest|back|physique|frame|shoulders)\b/iu`,
  String.raw`/\bsomething\s+(?:(?:warm|cold|heavy|sharp|quiet|nameless|tight|hot|soft)\s+)?(?:settled|settles|settling|twisted|twists|twisting|loosened|loosens|shifted|shifts|tightened|tightens|unfurled|unfurls|unfurling|snapped|cracked|dropped|bloomed|warmed)\s+(?:deep\s+)?in\s+(?:${POSS}\s+)?(?:ribs|chest|sternum|gut|belly|stomach|throat)\b/iu`,
  String.raw`/\b(?:removed|removing|pulled|pulling|pried|prying|took|taking)\s+${POSS}\s+fingers(?:\s+off)?\s+one by one\b/iu`,
  String.raw`/\b${POSS}\s+thumb\s+(?:brush|brushes|brushed|brushing|trace|traces|traced|tracing|drag|drags|dragged)\s+(?:across|over|along)\s+${POSS}\s+(?:cheekbone|cheek|jaw|lower\s+lip|lips|mouth)\b/iu`,
  String.raw`/\bghost of a\s+(?:smile|smirk)\b/iu`,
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
    String.raw`/\b${POSS} (?:teeth|molars) (?:grind|ground|clench|clenched)(?: together)?\b/iu`,
  ),
  inFamily(
    'jaw-tension',
    String.raw`/\b(?:${SUBJ} )?(?:clench|clenches|clenched|set|sets|tighten|tightens|tightened) ${POSS} jaw\b/iu`,
  ),
  inFamily('jaw-tension', String.raw`/\b(?:${POSS} )?jaw (?:tight|taut|rigid)\b/iu`),
  inFamily(
    'eye-contact',
    String.raw`/\b${POSS} (?:eyes|gaze) (?:flick|flicks|flicked|dart|darts|darted|snap|snaps|snapped) (?:up|down|back)\b(?!\s+(?:to|toward|across|between|over|away)\b)/iu`,
  ),
  inFamily('eye-contact', String.raw`/\b(?:${SUBJ} )?(?:lock|locks|locked|locking) eyes\b/iu`),
  inFamily(
    'hand-tension',
    String.raw`/\b${POSS} grip (?:tightens?|tightened|tightening|clamps?|clamped)\b/iu`,
  ),
  inFamily(
    'hand-tension',
    String.raw`/\b${POSS} fingers (?:curl|curled|flex|flexed|clench|clenched|tighten|tightened)\b(?=\s*(?:[,;.!?…]|$|["”»]))/iu`,
  ),
]
/** @type {string[]} */
export const BODY_PLAIN_WORDS = ['nail-biting']

/** @type {string[]} */
export const BODY_FIRST_PATTERNS = [
  `/${START}(?:${VAGUE_GESTURE}|${FACE} (?:changes?|changed|rearranges?|rearranged|(?:goes|went) through (?:three|several|a dozen) (?:different )?emotions))${END}/iu`,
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
  String.raw`/,\s*(?:and\s+)?(?:${POSS}\s+)?knuckles\s+(?:that\s+)?(?:(?:had|has|have|is|are|was|were|be|been)\s+)?${KNUCKLES_WHITE_VERB}\s+(?:(?:dead|ghostly|chalk|stark)\s+)?(?:white|pale|bone-white|chalk-white|bone\s*-\s*(?:white|pale)|bone\s+(?:white|pale))(?:\s+(?:on|in|at|around|against|into|onto)\s+[\w'-]+(?:\s+[\w'-]+){0,2})?\b/iu`,
  String.raw`/,\s*(?:and\s+)?(?:${POSS}\s+)?knuckles\s+(?:were|was|are|is)\s+(?:white|pale)(?:\s+(?:on|in|at|around|against|into|onto)\s+[\w'-]+(?:\s+[\w'-]+){0,2})?\b/iu`,
  String.raw`/\b(?:and\s+)?(?:${POSS}\s+)?knuckles\s+(?:that\s+)?(?:(?:had|has|have|is|are|was|were|be|been)\s+)?${KNUCKLES_WHITE_VERB}\s+(?:(?:dead|ghostly|chalk|stark)\s+)?(?:white|pale|bone-white|chalk-white|bone\s*-\s*(?:white|pale)|bone\s+(?:white|pale))\b/iu`,
  String.raw`/\b(?:and\s+)?(?:${POSS}\s+)?knuckles\s+(?:were|was|are|is)\s+(?:white|pale)\b/iu`,
]
/** @type {string[]} */
export const BODY_FIRST_PLAIN_WORDS = []

export { BODY_TRIMS }
