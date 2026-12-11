// @ts-strict
// Body pack: breath, jaw and knuckle tics
/** @type {string[]} */
export const BODY_PATTERNS = [
  // Person variants (Slice 2 widening): patterns carrying both a subject and
  // a possessive now also admit the coherent I/my and you/your pairs in the
  // same alternations. Possessive-only patterns stay as authored.
  // Optional-subject widening: leading pronoun subjects in verb-initial
  // patterns are now optional, so proper-name subjects (Elena bit her lip)
  // and subjectless participle clauses (Running a hand down his face, ...)
  // also match. Mid-pattern pronouns stay unchanged.
  String.raw`/\bhitched breath\b/iu`,
  String.raw`/\b(?:crescents|half-moons) into (?:his|her|their|my|your) palms\b/iu`,
  String.raw`/\bspine (?:straightens|straightened|stiffens|stiffened)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) (?:mouth|lips) (?:press|presses|pressed|pressing|pull|pulls|pulled|pucker|puckers|puckered|purse|purses|pursed|pursing|thin|thins|thinned|tighten|tightens|tightened) into a (?:thin|tight|hard|flat|grim) line\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:bite|bites|bit|chew|chews|chewed|chewing|gnaw|gnaws|gnawed|gnawing)\s+(?:on\s+)?the inside of (?:his|her|their|my|your) cheek\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:lick|licks|licked|licking|wet|wets|wetted|wetting|moisten|moistens|moistened)\s+(?:his|her|their|my|your)\s+(?:dry\s+|cracked\s+|chapped\s+)?(?:lips|mouth)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) tongue (?:dart|darts|darted|darting|flick|flicks|flicked|flicking|sweep|sweeps|swept|trace|traces|traced|run|runs|ran|running)\s+(?:out\s+)?(?:across|over|against|along|to\s+(?:wet|lick|moisten))\s+(?:his|her|their|my|your)\s+(?:lips|teeth|cheek)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:click|clicks|clicked|clicking|cluck|clucks|clucked|tsk|tsks|tsked)\s+(?:his|her|their|my|your) tongue\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:suck|sucks|sucked|sucking)\s+(?:his|her|their|my|your) teeth\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:grit|grits|gritted|gritting|grind|grinds|ground|grinding|gnash|gnashes|gnashed)\s+(?:his|her|their|my|your)\s+(?:teeth|molars)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) (?:mouth|throat)\s+(?:go|goes|went|run|runs|ran|turn|turns|turned|feel|feels|felt) dry\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:force|forces|forced|forcing|paste|pastes|pasted|plaster|plasters|plastered|stretch|stretches|stretched)\s+a\s+(?:tight|thin|weak|brittle|hollow|fake|practiced)\s+smile\s+(?:onto|across)\s+(?:his|her|their|my|your)\s+(?:lips|face)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) (?:eyes|gaze)\s+(?:widen|widens|widened|widening|go|goes|went|grow|grows|grew|snap|snaps|snapped|flare|flares|flared)\s+(?:wide|round|big)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) eyes\s+(?:narrow|narrows|narrowed|narrowing|slit|slits|slitted|squint|squints|squinted|hood|hoods|hooded)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:squeeze|squeezes|squeezed|squeezing|screw|screws|screwed|clamp|clamps|clamped)\s+(?:his|her|their|my|your) eyes\s+(?:shut|tight|closed)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) (?:eyes|lids|eyelids)\s+(?:flutter|flutters|fluttered|fluttering|flicker|flickers|flickered|droop|droops|drooped|fall|falls|fell)\s+(?:shut|closed|open)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) (?:eyes|gaze)\s+(?:dart|darts|darted|darting|flick|flicks|flicked|flicking|snap|snaps|snapped|fly|flies|flew|shoot|shoots|shot|whip|whips|whipped|cut|cuts|drop|drops|dropped|dropping|fall|falls|fell|falling|wander|wanders|wandered|wandering|linger|lingers|lingered|lingering)\s+(?:(?:up|down|back)\s+)?(?:to|toward|across|between|over|away)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:blink|blinks|blinked|blinking)\s+(?:rapidly|hard|once|twice|slowly|away|back)\b(?:\s+(?:the\s+)?(?:tears|sting|moisture|surprise|shock))?\b/iu`,
  String.raw`/\b(?:tears|moisture|heat)\s+(?:prick|pricks|pricked|pricking|sting|stings|stung|well|wells|welled|pool|pools|pooled|threaten|threatens|threatened|brim|brims|brimmed|brimming)\s+(?:in|at|behind)\s+(?:the corners of\s+)?(?:his|her|their|my|your) eyes\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) eyes\s+(?:darken|darkens|darkened|flash|flashes|flashed|glint|glints|glinted|gleam|gleams|gleamed|soften|softens|softened|harden|hardens|hardened|burn|burns|burned)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:roll|rolls|rolled|rolling)\s+(?:his|her|their|my|your) eyes(?:\s+(?:heavenward|skyward|upward))?\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:rub|rubs|rubbed|rubbing|pinch|pinches|pinched|press|presses|pressed)\s+(?:his|her|their|my|your)\s+(?:eyes|temples|eyelids)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:furrow|furrows|furrowed|furrowing|knit|knits|knitted|knitting|crease|creases|creased|scrunch|scrunches|scrunched|pinch|pinches|pinched)\s+(?:his|her|their|my|your)\s+(?:brow|brows|forehead|eyebrows)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:arch|arches|arched|arching|raise|raises|raised|raising|quirk|quirks|quirked|quirking|lift|lifts|lifted|cock|cocks|cocked|hike|hikes|hiked)\s+(?:a|an|one)\s+(?:brow|eyebrow)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:avert|averts|averted|averting|drop|drops|dropped|dropping|cast|casts|lower|lowers|lowered|lowering|tear|tears|tore|tearing)\s+(?:his|her|their|my|your)\s+(?:gaze|eyes)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:lock|locks|locked|locking|hold|holds|held|catch|catches|caught|meet|meets|met)\s+(?:his|her|their|my|your)\s+(?:eyes|gaze)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) nostrils\s+(?:flare|flares|flared|flaring|pinch|pinches|pinched|twitch|twitches|twitched)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:pinch|pinches|pinched|pinching|rub|rubs|rubbed|squeeze|squeezes|squeezed|massage|massages|massaged)\s+the bridge of (?:his|her|their|my|your) nose\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:scrunch|scrunches|scrunched|scrunching|wrinkle|wrinkles|wrinkled|wrinkling|crinkle|crinkles|crinkled)\s+(?:his|her|their|my|your) nose\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:swallow|swallows|swallowed|swallowing|gulp|gulps|gulped|gulping)\s+(?:hard|dryly|thickly|convulsively|audibly|past the lump in (?:his|her|their|my|your) throat)\b/iu`,
  String.raw`/\b(?:a|the)?\s*(?:lump|knot|tightness)\s+(?:form|forms|formed|forming|lodge|lodges|lodged|swell|swells|swelled|burn|burns|burned|sit|sits|sat|catch|catches|caught)\s+in\s+(?:his|her|their|my|your) throat\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) throat\s+(?:tighten|tightens|tightened|tightening|constrict|constricts|constricted|close|closes|closed|closing|dry|dries|dried|ache|aches|ached|click|clicks|clicked|work|works|worked)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:clear|clears|cleared|clearing)\s+(?:his|her|their|my|your) throat(?:\s+(?:awkwardly|nervously|loudly|quietly|softly))?\b/iu`,
  String.raw`/\b(?:(?:his|her|their|my|your)|a|the) pulse\s+(?:flutter|flutters|fluttered|fluttering|throb|throbs|throbbed|hammer|hammers|hammered|jump|jumps|jumped|race|races|raced|tick|ticks|ticked)\s+(?:\w+ly\s+)?(?:in|at|against)\s+(?:his|her|their|my|your)\s+(?:throat|neck|jaw|temples|wrist)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:rub|rubs|rubbed|rubbing|scratch|scratches|scratched|massage|massages|massaged|grip|grips|gripped|cup|cups|cupped)\s+the back of (?:his|her|their|my|your)\s+(?:neck|head)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:tilt|tilts|tilted|tilting|cock|cocks|cocked|cocking|angle|angles|angled|tip|tips|tipped|cant|cants|canted)\s+(?:his|her|their|my|your) head(?:\s+(?:to the side|slightly|back))?\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) head\s+(?:snap|snaps|snapped|whip|whips|whipped|jerk|jerks|jerked|shoot|shoots|shot|spin|spins|spun|drop|drops|dropped|hang|hangs|hung|sag|sags|sagged|fall|falls|fell)\s+(?:up|around|back|down|forward)\b/iu`,
  String.raw`/\b(?:the\s+)?(?:hairs|hair) on the back of (?:his|her|their|my|your) neck\s+(?:stand|stands|stood|rise|rises|rose|prickle|prickles|prickled|tingle|tingles|tingled)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) breath\s+(?:catch|catches|caught|catching|stutter|stutters|stuttered|stuttering|falter|falters|faltered|stall|stalls|stalled|snag|snags|snagged|stop|stops|stopped|freeze|freezes|froze|die|dies|died)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:suck|sucks|sucked|sucking|draw|draws|drew|drawing|pull|pulls|pulled|drag|drags|dragged|inhale|inhales|inhaled|gasp|gasps|gasped)\s+(?:in\s+)?a\s+(?:(?:sharp|ragged|shaky|deep|sudden|quiet|trembling|steeling|long|slow|heavy|tired|uneven)\s*,?\s*){0,2}breath\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:let|lets|letting|blow|blows|blew|blowing|exhale|exhales|exhaled|release|releases|released|push|pushes|pushed|huff|huffs|huffed|breathe|breathes|breathed)\s+(?:out\s+)?a\s+(?:(?:long|slow|shaky|ragged|heavy|sharp|quiet|pent-up|trembling|deep|sudden|tired|uneven)\s*,?\s*){0,2}(?:breath|sigh|exhale)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:hold|holds|held|holding)\s+(?:his|her|their|my|your) breath\b/iu`,
  String.raw`/\b(?:the\s+)?(?:breath|air)\s+(?:rush|rushes|rushed|whoosh|whooshes|whooshed|leave|leaves|left|knock|knocks|knocked|punch|punches|punched)\s+(?:out of|from)\s+(?:his|her|their|my|your) lungs\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) lungs\s+(?:burn|burns|burned|ache|aches|ached|tighten|tightens|tightened|constrict|constricts|constricted|refuse|refuses|refused|forget|forgets|forgot)(?:\s+to\s+(?:work|expand|breathe))?\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) chest\s+(?:tighten|tightens|tightened|tightening|constrict|constricts|constricted|heave|heaves|heaved|heaving|rise|rises|rose|fall|falls|fell|swell|swells|swelled|ache|aches|ached|hollow|hollows|hollowed)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) heart\s+(?:hammer|hammers|hammered|hammering|pound|pounds|pounded|pounding|slam|slams|slammed|slamming|bang|bangs|banged|drum|drums|drummed|beat|beats|thud|thuds|thudded|race|races|raced|kick|kicks|kicked)\s+(?:against\s+(?:his|her|their|my|your)\s+(?:ribs|ribcage|chest)|in\s+(?:his|her|their|my|your)\s+ears)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) heart\s+(?:skip|skips|skipped|skipping|miss|misses|missed|stutter|stutters|stuttered|lurch|lurches|lurched|drop|drops|dropped|sink|sinks|sank|plunge|plunges|plunged|plummet|plummets|plummeted|squeeze|squeezes|squeezed|clench|clenches|clenched|twist|twists|twisted|stop|stops|stopped|flip|flips|flipped|splinter|splinters|splintered|crack|cracks|cracked|fracture|fractures|fractured|broke|break|breaks|shatter|shatters|shattered)(?:\s+(?:a beat|in (?:his|her|their|my|your) chest|into (?:his|her|their|my|your) stomach))?\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:press|presses|pressed|pressing|flatten|flattens|flattened|clutch|clutches|clutched|hold|holds|held)\s+a hand\s+(?:over|to|against)\s+(?:his|her|their|my|your)\s+(?:chest|heart|ribs)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) (?:stomach|gut|belly)\s+(?:flip|flips|flipped|flipping|drop|drops|dropped|dropping|sink|sinks|sank|churn|churns|churned|churning|turn|turns|turned|twist|twists|twisted|twisting|knot|knots|knotted|clench|clenches|clenched|tighten|tightens|tightened|lurch|lurches|lurched|plummet|plummets|plummeted|bottom|bottoms|bottomed)(?:\s+(?:out|in knots))?\b/iu`,
  String.raw`/\b(?:butterflies|a knot|a pit|lead|ice|acid|bile)\s+(?:flutter|flutters|fluttered|form|forms|formed|churn|churns|churned|rise|rises|rose|sit|sits|sat|pool|pools|pooled)\s+(?:in|at the bottom of)\s+(?:his|her|their|my|your)\s+(?:stomach|gut|belly|throat)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) shoulders\s+(?:tense|tenses|tensed|tensing|stiffen|stiffens|stiffened|hunch|hunches|hunched|draw|draws|drew|curl|curls|curled|hike|hikes|hiked|drop|drops|dropped|sag|sags|sagged|slump|slumps|slumped|relax|relaxes|relaxed|fall|falls|fell|square|squares|squared|roll|rolls|rolled)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:square|squares|squared|squaring|hunch|hunches|hunched|drop|drops|dropped|shrug|shrugs|shrugged|roll|rolls|rolled)\s+(?:his|her|their|my|your) shoulders\b/iu`,
  String.raw`/\b(?:(?:(?:a|an)\s+(?:(?:cold|warm|sharp|sudden|electric|violent|faint|involuntary)\s+)?)?(?:shiver|chill|tingle|jolt|spark|wave|tremor|shudder)\s+(?:run|runs|ran|shoot|shoots|shot|race|races|raced|crawl|crawls|crawled|creep|creeps|crept|travel|travels|traveled|ripple|ripples|rippled|skitter|skitters|skittered|cascade|cascades|cascaded)\s+(?:down|up)|(?:shivers|chills|tingles|jolts|sparks|waves|tremors|shudders)\s+(?:down|up))\s+(?:his|her|their|my|your) spine\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) (?:spine|back|posture)\s+(?:go|goes|went|snap|snaps|snapped|pull|pulls|pulled|lock|locks|locked|turn|turns|turned|brace|braces|braced|arch|arches|arched)\s+(?:ramrod\s+)?(?:straight|rigid|stiff|taut)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) (?:hands|fingers|fists)\s+(?:ball|balls|balled|balling|curl|curls|curled|curling|clench|clenches|clenched|clenching|tighten|tightens|tightened|flex|flexes|flexed|twitch|twitches|twitched|tremble|trembles|trembled|shake|shakes|shook|hover|hovers|hovered)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:ball|balls|balled|balling|curl|curls|curled|clench|clenches|clenched)\s+(?:his|her|their|my|your) hands into\s+(?:tight\s+)?fists\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:dig|digs|dug|digging|press|presses|pressed|bury|buries|buried|sink|sinks|sank)\s+(?:his|her|their|my|your)\s+(?:nails|fingernails) into (?:his|her|their|my|your)\s+(?:palms|skin|flesh|arm)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) knuckles\s+(?:creak|creaks|creaked|pop|pops|popped|crack|cracks|cracked|ache|aches|ached|strain|strains|strained|pale|pales|paled|blanch|blanches|blanched|burn|burns|burned)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:drum|drums|drummed|drumming|tap|taps|tapped|tapping|twitch|twitches|twitched|fidget|fidgets|fidgeted|flex|flexes|flexed|steeple|steeples|steepled|lace|laces|laced|interlace|interlaces|interlaced)\s+(?:his|her|their|my|your) fingers\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:wring|wrings|wrung|wringing|rub|rubs|rubbed|wipe|wipes|wiped|smooth|smooths|smoothed)\s+(?:his|her|their|my|your)\s+(?:(?:sweaty|damp|clammy|wet)\s+)?(?:hands|palms)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:drag|drags|dragged|dragging|run|runs|ran|running|pull|pulls|pulled|rake|rakes|raked|wash|washes|washed)\s+a hand\s+(?:down|over|across)\s+(?:his|her|their|my|your) face\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:run|runs|ran|running|rake|rakes|raked|raking|thread|threads|threaded|push|pushes|pushed|tangle|tangles|tangled|tug|tugs|tugged)\s+(?:his|her|their|my|your)\s+(?:hand|hands|fingers) through (?:his|her|their|my|your) hair\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:cross|crosses|crossed|crossing|fold|folds|folded|folding|uncross|uncrosses|uncrossed)\s+(?:his|her|their|my|your) arms\s+(?:over|across)\s+(?:his|her|their|my|your)\s+(?:chest|middle|stomach|torso)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:wrap|wraps|wrapped|curl|curls|curled|hug|hugs|hugged)\s+(?:his|her|their|my|your) arms around (?:himself|herself|themself|themselves|myself|yourself)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:(?:grip|grips|gripped|clutch|clutches|clutched)\s+(?:his|her|their|my|your)\s+own\s+(?:elbow|arm|wrist|sleeve|hem)|(?:worry|worries|worried)\s+(?:his|her|their|my|your)\s+(?:own\s+)?(?:sleeve|hem))\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) knees\s+(?:go|goes|went|turn|turns|turned|feel|feels|felt|buckle|buckles|buckled|give|gives|gave|threaten|threatens|threatened|lock|locks|locked|wobble|wobbles|wobbled|tremble|trembles|trembled|shake|shakes|shook)(?:\s+(?:weak|out|to jelly|like water))?\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:shift|shifts|shifted|shifting|transfer|transfers|transferred|rock|rocks|rocked)\s+(?:his|her|their|my|your) weight\s+(?:from foot to foot|onto (?:his|her|their|my|your) other foot|uncomfortably|awkwardly)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:bounce|bounces|bounced|bouncing|tap|taps|tapped|jiggle|jiggles|jiggled)\s+(?:his|her|their|my|your)\s+(?:knee|leg|foot|heel)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:curl|curls|curled|curling|scrunch|scrunches|scrunched|grip|grips|gripped)\s+(?:his|her|their|my|your) toes\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:plant|plants|planted|dig|digs|dug|anchor|anchors|anchored|root|roots|rooted)\s+(?:his|her|their|my|your)\s+(?:feet|heels)(?:\s+(?:firmly|into the floor|to the spot))?\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:take|takes|took|taking|stumble|stumbles|stumbled|step|steps|stepped)\s+(?:an involuntary\s+|a half\s+|a\s+)?step\s+(?:back|backward)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) legs\s+(?:feel|feels|felt|turn|turns|turned|go|goes|went)\s+(?:like|to)\s+(?:lead|jelly|water|stone)\b/iu`,
  String.raw`/\b(?:the\s+)?(?:blood|color|warmth)\s+(?:drain|drains|drained|draining|bleed|bleeds|bled|rush|rushes|rushed|vanish|vanishes|vanished|leech|leeches|leeched)\s+(?:from|out of)\s+(?:his|her|their|my|your) face\b/iu`,
  String.raw`/\b(?:heat|color|flush|blush|warmth|redness|crimson|scarlet)\s+(?:creep|creeps|crept|flood|floods|flooded|rush|rushes|rushed|bloom|blooms|bloomed|spread|spreads|rise|rises|rose|burn|burns|burned|climb|climbs|climbed)\s+(?:up|into|across|over)\s+(?:the\s+(?:back|nape|sides?)\s+of\s+)?(?:his|her|their|my|your)\s+(?:neck|cheeks|ears|face)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) blood\s+(?:run|runs|ran|turn|turns|turned|go|goes|went|freeze|freezes|froze)\s+(?:cold|ice|icy)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) (?:skin|flesh)\s+(?:crawl|crawls|crawled|prickle|prickles|prickled|tingle|tingles|tingled|burn|burns|burned|flush|flushes|flushed|pebble|pebbles|pebbled)\b/iu`,
  String.raw`/\b(?:goosebumps|gooseflesh|chillbumps)\s+(?:break|breaks|broke|erupt|erupts|erupted|ripple|ripples|rippled|rise|rises|rose|prickle|prickles|prickled)\s+(?:out\s+)?(?:across|over|along)\s+(?:his|her|their|my|your)\s+(?:arms|skin|neck|back)\b/iu`,
  String.raw`/\b(?:sweat|perspiration)\s+(?:bead|beads|beaded|prick|pricks|pricked|break|breaks|broke|pool|pools|pooled|glisten|glistens|glistened)\s+(?:on|across|along)\s+(?:his|her|their|my|your)\s+(?:brow|forehead|temples|neck|palms)\b/iu`,
  String.raw`/\b(?:a|the)?\s*(?:vein|nerve|muscle)\s+(?:throb|throbs|throbbed|pulse|pulses|pulsed|twitch|twitches|twitched|jump|jumps|jumped)\s+(?:in|at|along)\s+(?:his|her|their|my|your)\s+(?:temple|forehead|neck|jaw|cheek)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) face\s+(?:fall|falls|fell|pale|pales|paled|drain|drains|drained|harden|hardens|hardened|crumple|crumples|crumpled|slacken|slackens|slackened|freeze|freezes|froze|twitch|twitches|twitched)\b/iu`,
  String.raw`/\b(?:every muscle|all the muscles)\s+in\s+(?:his|her|their|my|your)\s+(?:body|back|shoulders|jaw|face)\s+(?:tense|tenses|tensed|lock|locks|locked|stiffen|stiffens|stiffened|coil|coils|coiled|unwind|unwinds|unwound|relax|relaxes|relaxed)\b/iu`,
  // KEEP-PHRASES folded in as person/subject variants (adjudicated preferred
  // fold; not also listed as plain phrases below).
  String.raw`/\b(?:(?:(?:he|she|they|i|you) )?(?:catch|catches|caught|catching) (?:his|her|their|my|your) breath|(?:breaths?) (?:caught|catches|catching))\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:crack|cracks|cracked|cracking|pop|pops|popped|popping) (?:his|her|their|my|your) knuckles\b/iu`,
  String.raw`/\b(?:his|her|their|my|your) (?:cheeks|ears) (?:flush|flushes|flushed|flushing|burn|burns|burned|burning) (?:pink|red)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you) )?(?:crick|cricks|cricked|cricking) (?:his|her|their|my|your) neck\b/iu`,
  String.raw`/\bpupils\s+(?:dilate|dilated|dilating|dilates)\b/iu`,
  String.raw`/\b(?:glassy|glazed|half-lidded|heavy-lidded|hooded)\s+eyes\b/iu`,
  String.raw`/\b(?:his|her|their|my|your)\s+(?:eyes|gaze)\s+(?:were|was|looked|grew|went)\s+(?:glassy|glazed|half-lidded|heavy-lidded|hooded)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your)\s+(?:body|hands|legs|arms|muscles|shoulders)\s+(?:quiver|quivered|shudder|shuddered|convulse|convulsed|convulsing|spasm|spasmed|spasming|twitch|twitched|tremble|trembled)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your)\s+(?:skin|palms|brow|forehead|shirt)\s+(?:was|were|grew|went|felt)\s+sweaty\b/iu`,
  String.raw`/\b(?:his|her|their|my|your)\s+(?:heart|pulse|stomach)\s+(?:flutter|fluttered|fluttering|flutters|throb|throbbed|throbbing|throbs|pulsed|pulsing|pulses)\b/iu`,
  String.raw`/\b(?:(?:he|she|they|i|you)\s+(?:went|goes|was|were|felt|lay|stood)|(?:his|her|their|my|your)\s+(?:body|limbs|arms|legs|hands)\s+(?:went|goes|was|were|felt))\s+limp\b/iu`,
  String.raw`/\b(?:jolt|jolted|jolting)\s+through\s+(?:him|her|them|his|her|their)\s+(?:body|spine|chest|veins|nerves)\b/iu`,
  String.raw`/\b(?:his|her|their|my|your)\s+(?:muscles|shoulders|body|skin|jaw)\s+(?:went|was|were|felt|grew|seemed)\s+taut\b/iu`,
  String.raw`/\bsculpted\s+(?:body|abs|arms|arm|chest|back|physique|frame|shoulders)\b/iu`,
  String.raw`/\bsomething\s+(?:(?:warm|cold|heavy|sharp|quiet|nameless|tight|hot|soft)\s+)?(?:settled|settles|settling|twisted|twists|twisting|loosened|loosens|shifted|shifts|tightened|tightens|unfurled|unfurls|unfurling|snapped|cracked|dropped|bloomed|warmed)\s+(?:deep\s+)?in\s+(?:(?:his|her|their|my|your)\s+)?(?:ribs|chest|sternum|gut|belly|stomach|throat)\b/iu`,
  String.raw`/\b(?:removed|removing|pulled|pulling|pried|prying|took|taking)\s+(?:his|her|their|my|your)\s+fingers(?:\s+off)?\s+one by one\b/iu`,
  String.raw`/\b(?:his|her|their|my|your)\s+thumb\s+(?:brush|brushes|brushed|brushing|trace|traces|traced|tracing|drag|drags|dragged)\s+(?:across|over|along)\s+(?:his|her|their|my|your)\s+(?:cheekbone|cheek|jaw|lower\s+lip|lips|mouth)\b/iu`,
  String.raw`/\bghost of a\s+(?:smile|smirk)\b/iu`,
]
/** @type {string[]} */
export const BODY_PLAIN_WORDS = ['nail-biting', 'sternum']

// First-hit exceptions: unambiguous AI tics cut on first sight, with an
// optional comma/possessive lead so a comma clause trims cleanly
// instead of stranding its possessive. Every other body tell reads as a
// real physical beat once, so it stays repeat-gated. The pinch-bridge
// and swallow-lump first entries narrow their repeat-gated patterns to
// the slop forms only; the ordinary rub/swallow forms stay gated.
/** @type {string[]} */
export const BODY_FIRST_PATTERNS = [
  String.raw`/\b(?:(?:,\s*(?:and\s+)?|and\s+)?(?:his|her|their|my|your)\s+|,\s*(?:and\s+)?)?(?:breath|breaths) (?:hitches|hitched|hitching)\b/iu`,
  String.raw`/\b(?:(?:,\s*(?:and\s+)?|and\s+)?(?:his|her|their|my|your)\s+|,\s*(?:and\s+)?)?(?:(?:muscle|nerve|vein|tic)(?: (?:in|along) (?:his|her|their|my|your) jaw)?|jaw) (?:feathers|feathered|feathering|jumps|jumped|ticks|ticked|ticking|twitches|twitched|clenches|clenched|tightens|tightened|sets|set|setting|locks|locked|worked|works|working|flex|flexes|flexed|pulse|pulses|pulsed|slacken|slackens|slackened|drop|drops|dropped|dropping|sag|sags|sagged)(?:\s+(?:once|twice))?\b/iu`,
  String.raw`/\b(?:(?:,\s*(?:and\s+)?|and\s+)?(?:his|her|their|my|your)\s+|,\s*(?:and\s+)?)?Adam['‘’]s apple (?:bobs|bobbed|bobbing|jump|jumps|jumped|slide|slides|slid|jerk|jerks|jerked|work|works|worked)\b/iu`,
  String.raw`/\b(?:let(?:s|ting)?) out a breath (?:he|she|they|i|you) didn['‘’]t know (?:he|she|they|i|you) (?:was|were) holding\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:(?:,\s*(?:and\s+)?|and\s+)?(?:his|her|their|my|your)\s+|,\s*(?:and\s+)?)?pupils (?:blown|blew|blow) wide\b/iu`,
  String.raw`/\b(?:(?:,\s*(?:and\s+)?|and\s+)?(?:his|her|their|my|your)\s+|,\s*(?:and\s+)?)?clenched jaw\b/iu`,
  String.raw`/\bwhite-knuckled\b/iu`,
  String.raw`/\b(?:(?:,\s*(?:and\s+)?|and\s+)?(?:his|her|their|my|your)\s+|,\s*(?:and\s+)?)?knuckles\s+(?:whiten|whitens|whitened|whitening)\b/iu`,
  String.raw`/\b(?:(?:,\s*(?:and\s+)?|and\s+)?(?:his|her|their|my|your)\s+|,\s*(?:and\s+)?)?throat (?:bobs|bobbed|bobbing|worked|works|working)(?:\s+(?:once|twice))?\b/iu`,
  String.raw`/\b(?:,\s*(?:and\s+)?)?(?:(?:the|his|her|their|my|your)\s+)?(?:corner|corners) of (?:his|her|their|my|your) (?:mouth|lips)\s+(?:twitch|twitches|twitched|twitching|quirk|quirks|quirked|curl|curls|curled|tilt|tilts|tilted|turn|turns|turned|dip|dips|dipped)\b/iu`,
  String.raw`/\b(?:(?:,\s*(?:and\s+)?|and\s+)?(?:his|her|their|my|your)\s+|,\s*(?:and\s+)?)?white knuckles\b/iu`,
  String.raw`/\b(?:,\s*(?:and\s+)?)?(?:(?:he|she|they|i|you) )?(?:bite|bites|bit|bitten|biting|chew|chews|chewed|chewing|worry|worries|worried|worrying|gnaw|gnaws|gnawed|gnawing|nip|nips|nipped|nipping)\s+(?:(?:at|on)\s+)?(?:his|her|their|my|your)\s+(?:bottom\s+|lower\s+|upper\s+)?(?:lip|lips)\b/iu`,
  String.raw`/\b(?:,\s*(?:and\s+)?)?(?:(?:he|she|they|i|you) )?(?:pinch|pinches|pinched|pinching)\s+the bridge of (?:his|her|their|my|your) nose\b/iu`,
  String.raw`/\b(?:,\s*(?:and\s+)?)?(?:(?:he|she|they|i|you) )?(?:swallow|swallows|swallowed|swallowing|gulp|gulps|gulped|gulping)\s+past the lump in (?:his|her|their|my|your) throat\b/iu`,
]
/** @type {string[]} */
export const BODY_FIRST_PLAIN_WORDS = []
