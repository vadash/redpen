// Curated built-in prototype bank (all 6 semantic packs) and broad clean RP negative anchors.
// Strictly filtered against the holdout paraphrase benchmark before embedding.

import { loadEpubRows } from './dataset-corpora.mjs'

/**
 * Positive canonical prototypes across legal, clerical, counting, quips, melodrama, and body packs.
 * @returns {Array<{ id: string, pack: string, text: string }>}
 */
function buildPositivePrototypes() {
  const legal = [
    'That polite silence was doing heavy load-bearing work between them.',
    'For the record, I opposed this reckless scheme from the very beginning.',
    'That is a new household statute, drafted on the spot and legally binding.',
    'My ruling stands final without any right of appeal.',
    'Objection overruled, motion denied, case dismissed.',
    'I do not write the laws around here, I merely enforce them.',
    'You are found guilty on every single count before the tribunal.',
    'Under clause four of our unspoken contract, your excuse is void.',
    'Effective immediately, that precedent becomes official policy.',
    'Who granted you jurisdiction to overturn my decree?',
    'You cannot just rewrite the bylaws mid-argument and walk away.',
    'No exceptions, no appeals, and no loopholes will be tolerated.',
    'Consider this your formal indictment for reckless stubbornness.',
    'That verdict came down harsh and unappealable before he could reply.',
    'He treated every domestic disagreement like an appellate courtroom trial.',
    'She pronounced judgment with the stern finality of a magistrate.',
    'Nobody gets to storm in here and unilaterally void the protocol.',
    'You cannot simply decide what counts as admissible evidence here.',
    'That is strictly prohibited under house canon and completely unlawful.',
    'You walked into my study, in the dark, at midnight, without knocking.',
    'You stood outside my kitchen window, in the rain, at three in the morning.',
    'Case closed, gavel down, the prosecution rests.',
    'Stop acting as judge and jury over one honest mistake.',
    'That flimsy excuse is circumstantial at best and wholly inadmissible.',
  ]
  const clerical = [
    'She filed that tiny slip straight into her mental ledger for later.',
    'She files that tiny slip away into her mental ledger for leverage.',
    'Noted, logged, and archived in triplicate for future leverage.',
    'Let the official transcript reflect that I warned you twice.',
    'It was cold, brutal arithmetic, stripped of every polite illusion.',
    'He entered the debt into a private column in the back of his mind.',
    'Every hesitation was itemized, dated, and cross-referenced in her dossier.',
    'Duly recorded in the permanent registry with zero margin for error.',
    'Put that remark straight into the ledger under catastrophic ideas.',
    'The emotional bookkeeping between them remained hopelessly out of balance.',
    'She ran the grim calculus twice and arrived at the same deficit.',
    'Logged without comment and tucked away into the vault.',
    'Consider that officially notarized and appended to the permanent file.',
    'It is basic math, not an emotional overreaction.',
    'He audited every apology she had ever offered and found them wanting.',
    'A neat footnote added to the margins of their ongoing dossier.',
    'She filed the small flinch away as another useful data point.',
    'Resentment gathered compounding interest on their mental balance sheet.',
    'He kept a ledger in his head because writing it down felt like a confession.',
    'To him, she was just another data point in a very large, failing equation.',
    'But the arithmetic was always going to come back to haunt them.',
  ]
  const counting = [
    'That is four times now. FOUR. I counted every single one.',
    'That was four times. FOUR. She tallied every single one.',
    'Make that six deflections in less than ten minutes.',
    'She was not keeping score, except the tally already sat at seven.',
    'Strike three, and do not pretend you somehow lost track.',
    'He brought the evening count up to five unanswered warnings.',
    'Count them: eight separate concessions since Tuesday morning.',
    'I am not tallying mistakes, except you are already down by four.',
    'That pushed the running score to nine infractions in one night.',
    'Five times she dodged the question, and he marked every single one.',
    'Another notch carved onto an already crowded mental scoreboard.',
    'Seven strikes and still counting, with no end in sight.',
    'Three retreats, two half-truths, and a tally that refused to shrink.',
    'He recounted the ledger entries and came up with six clear faults.',
    'Make that five promises broken before the week even ended.',
    'Once. Twice. Three times he dodged the question before answering.',
    'Score stands at three to zero, and not a single flinch escaped his count.',
  ]
  const quips = [
    'You cannot just say something like that and walk out of the room.',
    'You could not just drop a bomb like that and expect me to shrug.',
    'That is not nothing, even if you insist on pretending otherwise.',
    'Here is how this works from tonight forward, no exceptions.',
    'Fair warning: pull that stunt once more and the deal is off.',
    'Full disclosure, I never planned on letting that slide.',
    'You are doing the thing again, acting like you hold all the cards.',
    'Because apparently pretending everything is fine is a thing we do now.',
    'You do not just get to walk in here and decide how this works.',
    'Nobody just gets to announce a new policy and walk out.',
  ]
  const melodrama = [
    'Not triumph. Not grief. Something colder and sharper waiting underneath.',
    'Not anger, merely a quiet exhaustion that cut far deeper.',
    'It is not malice, merely a clinical exhaustion that cuts deeper.',
    'He moved with the practiced ease of someone who had survived far worse.',
    'She moves with the practiced ease of someone who has survived far worse.',
    'He set the kettle down with the practiced ease of someone who had done this a thousand times.',
    'And the worst part was how effortless it felt to lie about it.',
    'Which was somehow far more terrifying than shouting would have been.',
    'The silence settled between them like a living thing biding its time.',
    'She stared at him like a debt she was finally ready to collect.',
    'Not a threat, merely a calm promise wrapped in polite words.',
    'It was an unspoken truth neither of them dared to voice aloud.',
    'Never pity, only cold disappointment, and he hated how much it stung.',
    'Something heavy and irreversible shifted in the quiet air between them.',
    'She spoke with the quiet precision of someone who had rehearsed goodbye.',
    'Not forgiveness, just a fragile truce built over old fractures.',
    'The air between them crackled with unspoken tension thick enough to cut.',
    'A sudden wave of cold dread and bitter relief washed over her.',
    'She looked at him—really looked at him—for the very first time.',
    'His smile did not quite reach his eyes, cold and calculating.',
    'She purred with a predatory smirk, eyes sparkling with dark mischief.',
    'The choice is yours, and the ball is squarely in your court now.',
    'And the worst part was not the silence—it was how familiar it felt.',
    'An uncomfortable silence stretched between us, heavy and suffocating.',
    'Easier than the truth, which would have shattered the careful architecture of her life.',
    'The air between us was thick, charged with the static of old memories.',
    'The question landed between them like a physical blow.',
  ]
  const body = [
    'Her mouth opened, closed, and opened again without making a sound.',
    'His mouth opens, closes, and opens again without making a sound.',
    'His lips parted, shut tight, and parted once more in disbelief.',
    'Her knuckles turned bone-white where she gripped the kitchen counter.',
    'His fingers go chalky and bloodless around the steering wheel.',
    'Her breath hitched sharply in the tight column of her throat.',
    'His jaw clenched so hard a muscle ticked visibly along his cheek.',
    'Her throat bobbed on a dry, unsteady swallow.',
    'His pulse hammered frantically against the base of his neck.',
    'Her thumb traced slow, absent circles across the back of his hand.',
    'His stomach plummeted straight through the wooden floorboards.',
    'Her shoulders locked rigid, every tendon pulled taut as wire.',
    'His hands blanched pale as he crushed the paper cup.',
    'A tight knot coiled in her chest while her breath stuttered.',
    'Her jaw snapped shut with an audible click of teeth.',
    'His heart hammered violently against his ribs as shivers ran down his spine.',
    'She let out a shaky breath she had not realized she was holding.',
    'Her nails dug tiny crescent moons into her palms until her blood ran cold.',
    'His Adam’s apple bobbed twice while his pupils blew wide in the dim light.',
    'My heart hammered violently against my ribs, frantic and loud.',
    'My breath hitched sharply in my throat as a cold shiver raced down my spine.',
    'My knuckles turned white where I gripped the edge of the desk.',
    'She stared at me, face pale under the lamp, her knuckles white on the pen.',
    'He stood frozen by the doorway, a muscle ticking visibly along his jaw.',
    'I let out a shaky breath I had not realized I was holding.',
    'My stomach dropped straight through the floor and my blood ran cold.',
  ]
  return [
    ...legal.map((text, idx) => ({ id: `legal-${idx + 1}`, pack: 'legal', text })),
    ...clerical.map((text, idx) => ({ id: `clerical-${idx + 1}`, pack: 'clerical', text })),
    ...counting.map((text, idx) => ({ id: `counting-${idx + 1}`, pack: 'counting', text })),
    ...quips.map((text, idx) => ({ id: `quips-${idx + 1}`, pack: 'quips', text })),
    ...melodrama.map((text, idx) => ({ id: `melodrama-${idx + 1}`, pack: 'melodrama', text })),
    ...body.map((text, idx) => ({ id: `body-${idx + 1}`, pack: 'body', text })),
  ]
}

/**
 * Clean anchors retain the EPUB selection rather than inventing a second negative corpus.
 * @returns {string[]}
 */
function buildNegativeAnchors() {
  return loadEpubRows()
    .filter((row) => row.anchor)
    .map((row) => row.text)
}

export { buildNegativeAnchors, buildPositivePrototypes }
