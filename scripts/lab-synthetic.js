// Synthetic scenes. The first message is the greeting. Repeat labels mark unwanted recurrences only.

/** @type {Record<string, import('./lab-survival.js').Reply[]>} */
const syntheticChats = {
  desk: [
    { mes: 'The shop opens at eight.' },
    { is_user: true, mes: 'I put the ledger on the counter.' },
    {
      mes: 'He opens the ledger and checks the last entry. "We close at six."',
      action: ['He opens the ledger and checks the last entry.'],
      dialogue: ['"We close at six."'],
    },
    { is_user: true, mes: 'I ask about my debt.' },
    {
      mes: 'He laughs. Actually laughs. He returns the receipt.',
      slop: ['Actually laughs.'],
      action: ['He laughs.', 'He returns the receipt.'],
      broken: ['He laughs. Actually.'],
    },
    {
      mes: 'She met his eyes. She wrapped the parcel.',
      swipes: [
        'She met his eyes. She wrapped the parcel.',
        'She held his gaze. He nodded.',
        'She locked his eyes. He waited.',
      ],
      swipe_id: 0,
      repeat: ['She met his eyes.'],
      action: ['She wrapped the parcel.'],
    },
  ],
  cafe: [
    { mes: 'The sign says OPEN.' },
    {
      mes: 'viewer_1: Her breath hitches.\nviewer_2: Keep the lamp.\nviewer_1: All good.\n\nHe turns the sign around.',
      dialogue: [
        'viewer_1: Her breath hitches.',
        'viewer_2: Keep the lamp.',
        'viewer_1: All good.',
      ],
      action: ['He turns the sign around.'],
    },
    { is_user: true, mes: 'I ask them to wait for me.' },
    {
      mes: 'The doorbell sticks halfway and clunks instead of chiming. She waves from the booth.',
      action: [
        'The doorbell sticks halfway and clunks instead of chiming.',
        'She waves from the booth.',
      ],
    },
    {
      mes: 'He sets the menus down and waits with the patience of a man who has seen every excuse. He collects the menus and calls to the kitchen.',
      action: ['He sets the menus down', 'He collects the menus and calls to the kitchen.'],
      slop: ['with the patience of a man who has seen every excuse'],
    },
    {
      mes: 'Her phone buzzes. She picks it up with two fingers like evidence. She reads it.',
      action: ['Her phone buzzes.', 'She picks it up with two fingers', 'She reads it.'],
      slop: ['like evidence'],
      broken: ['fingers like.', 'buzzes. She reads it.'],
    },
    {
      mes: '"No no no, wait for me!" She runs to the door.',
      dialogue: ['"No', ', wait for me!"'],
      slop: ['no no,'],
      action: ['She runs to the door.'],
    },
    {
      mes: '"Tips don’t count, that’s a rule I just invented, it’s binding." The cashier hands back the change.',
      dialogue: ['Tips don’t count'],
      slop: ['that’s a rule I just invented, it’s binding'],
      action: ['The cashier hands back the change.'],
    },
    {
      mes: '"Rules recap. Nobody else ever sees the recording." She switches off the camera.',
      dialogue: ['"Rules recap. Nobody else ever sees the recording."'],
      action: ['She switches off the camera.'],
    },
    {
      mes: 'The word starts with a P. It gets halfway out before the phone rings.',
      action: ['The word starts with a P.', 'It gets halfway out before the phone rings.'],
    },
    {
      mes: 'She slides the tray forward in tiny pushes, not daring to proceed without his word, the glasses rattling.',
      action: ['not daring to proceed without his word'],
      broken: ['pushes the glasses'],
    },
    {
      mes: 'The lock clicks. Her whole face does something complicated. A beat. She tries the handle.',
      slop: ['Her whole face does something complicated.', 'A beat.'],
      action: ['The lock clicks.', 'She tries the handle.'],
    },
  ],
  station: [
    { mes: 'The station clock strikes six.' },
    { is_user: true, mes: 'I look for the conductor.' },
    {
      mes: 'Mira spotted him behind the ticket counter. Her breath caught. "Dad?"',
      action: ['Mira spotted him behind the ticket counter.'],
      dialogue: ['"Dad?"'],
    },
    { is_user: true, mes: 'I pass her our tickets.' },
    {
      mes: 'Her breath hitched. Mira slid both tickets under the glass. "Two for Dover."',
      repeat: ['Her breath hitched.'],
      action: ['Mira slid both tickets under the glass.'],
      dialogue: ['"Two for Dover."'],
    },
    { is_user: true, mes: 'I ask whether he recognizes her.' },
    {
      mes: 'He shook his head. Her breath caught in her throat. She collected the change.',
      repeat: ['Her breath caught in her throat.'],
      action: ['He shook his head.', 'She collected the change.'],
      broken: ['In her throat.', 'head. in her throat.'],
    },
    { is_user: true, mes: 'I run for the train.' },
    {
      mes: 'Mira hauled the suitcase up the steps, her breath hitching. "Mind the gap!"',
      repeat: ['her breath hitching'],
      action: ['Mira hauled the suitcase up the steps'],
      dialogue: ['"Mind the gap!"'],
      broken: ['steps,.', 'steps, .', 'steps, her.'],
    },
  ],
  ferry: [
    { mes: 'The ferry waits at the pier.' },
    { is_user: true, mes: 'I hand the clerk a coin.' },
    {
      mes: '<section class="pier">The clerk punched my ticket. The silence stretched between us like a living thing.</section> “Next!”',
      action: ['The clerk punched my ticket.'],
      slop: ['The silence stretched between us like a living thing.'],
      dialogue: ['“Next!”'],
      broken: ['Like a living thing.</section>', 'ticket. The silence.</section>'],
    },
    { is_user: true, mes: 'I board the ferry.' },
    {
      mes: '<div data-id="7">Deck: B</div>\n"Take the red stairs." She lifted the chain and waved us through.',
      dialogue: ['"Take the red stairs."'],
      action: ['She lifted the chain and waved us through.'],
    },
    { is_user: true, mes: 'I ask about the delay.' },
    {
      mes: '“The tide turned at four,” she said. “We leave at five.” A tug eased away from the quay.',
      dialogue: ['“The tide turned at four,”', '“We leave at five.”'],
      action: ['A tug eased away from the quay.'],
    },
  ],
  archive: [
    { mes: 'A bell rings at the library desk.' },
    { is_user: true, mes: 'I set down a box of letters.' },
    {
      mes: 'His thumb traced idle circles. He pulled the lid off the box.',
      action: ['He pulled the lid off the box.'],
    },
    { is_user: true, mes: 'I ask which one he wants.' },
    {
      mes: 'He pointed to a blue envelope. His thumb traces slow circles.',
      action: ['He pointed to a blue envelope.'],
      repeat: ['His thumb traces slow circles.'],
    },
    { is_user: true, mes: 'I read the return address.' },
    {
      mes: 'His thumb traced small circles. “That was our old house.”',
      repeat: ['His thumb traced small circles.'],
      dialogue: ['“That was our old house.”'],
    },
    { is_user: true, mes: 'I give him the letter.' },
    {
      mes: 'He unfolded the letter. His thumb traced absent circles. He turned the page.',
      repeat: ['His thumb traced absent circles.'],
      action: ['He unfolded the letter.', 'He turned the page.'],
    },
  ],
  kitchen: [
    { mes: 'Snow taps against the kitchen window.' },
    { is_user: true, mes: 'I open the oven.' },
    {
      mes: 'He set the pan on the stove with the practiced ease of someone who had done this a thousand times. "Hot!"',
      slop: ['with the practiced ease of someone who had done this a thousand times'],
      action: ['He set the pan on the stove'],
      dialogue: ['"Hot!"'],
      broken: ['stove with.', 'stove with the.', 'stove of someone'],
    },
    { is_user: true, mes: 'I show him the burnt crust.' },
    {
      mes: 'He opened his mouth. Closed it. Opened it again. He scraped the crust into the bin.',
      slop: ['He opened his mouth. Closed it. Opened it again.'],
      action: ['He scraped the crust into the bin.'],
      broken: ['Closed it. He scraped', 'mouth. Opened it again.'],
    },
    { is_user: true, mes: 'I cut the pie.' },
    {
      mes: 'He counted the slices and put two on each plate. "One for you and one for me."',
      action: ['He counted the slices and put two on each plate.'],
      dialogue: ['"One for you and one for me."'],
    },
    { is_user: true, mes: 'I tell him it tastes fine.' },
    {
      mes: 'Not relief. Not joy. Something in between.',
      slop: ['Not relief. Not joy. Something in between.'],
      broken: ['Not relief. Something in between.'],
    },
  ],
}

export { syntheticChats }
