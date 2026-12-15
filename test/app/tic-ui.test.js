import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adoptionEntry, findTics } from '../../src/app/tic.js'
import { createTicUi } from '../../src/app/tic-ui.js'
import { DEFAULTS } from '../../src/cut/cut.js'

class FakeText {
  constructor(text) {
    this.nodeType = 3
    this.textContent = text
  }
}

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase()
    this.children = []
    this.text = ''
    this.hidden = false
    this.disabled = false
    this.value = ''
    this.dataset = {}
    this.attributes = new Map()
    this.listeners = new Map()
    this.className = ''
    this.classes = new Set()
    this.classList = {
      add: (...names) => {
        for (const name of names) this.classes.add(name)
      },
      remove: (...names) => {
        for (const name of names) this.classes.delete(name)
      },
      toggle: (name, force) => {
        if (force === undefined ? !this.classes.has(name) : force) this.classes.add(name)
        else this.classes.delete(name)
      },
      contains: (name) => this.classes.has(name),
    }
  }

  get textContent() {
    return this.text
  }

  set textContent(value) {
    this.text = String(value)
    this.children = []
  }

  append(...nodes) {
    for (const node of nodes) {
      if (typeof node === 'string') this.text += node
      else this.children.push(node)
    }
  }

  addEventListener(type, handler) {
    this.listeners.set(type, handler)
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value))
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null
  }

  querySelectorAll(selector) {
    return selector === 'button' ? all(this, (node) => node.tagName === 'BUTTON') : []
  }

  /**
   * @returns {{ checkVisibility: () => boolean } | null}
   */
  closest() {
    return null
  }

  click() {
    this.listeners.get('click')?.({})
  }
}

function all(root, predicate, found = []) {
  for (const child of root.children) {
    if (child instanceof FakeText) continue
    if (predicate(child)) found.push(child)
    all(child, predicate, found)
  }
  return found
}

const SPACE_RUN = /\s+/u
const KNUCKLES = /knuckles turning white/u
const THREE_REPLIES = /3 replies/u
const SCOPE_LINE = /Add saves to every chat\. Dismiss hides only here\./u

function byClass(root, name) {
  return all(
    root,
    (node) => node.className.split(SPACE_RUN).includes(name) || node.classes.has(name),
  )
}

function byTag(root, name) {
  return all(root, (node) => node.tagName === name.toUpperCase())
}

function buttonByText(root, text) {
  return all(root, (node) => node.tagName === 'BUTTON' && node.textContent === text)[0]
}

function textOf(root) {
  if (root instanceof FakeText) return root.textContent
  let { text } = root
  for (const child of root.children) text += textOf(child)
  return text
}

function rowEls(root) {
  return byClass(root, 'rp-tic-row')
}

function phraseOf(row) {
  return byClass(row, 'rp-tic-phrase')[0]?.textContent ?? ''
}

async function withFakeDocument(run) {
  const saved = globalThis.document
  globalThis.document = /** @type {Document} */ (
    /** @type {unknown} */ ({
      createElement: (tagName) => new FakeElement(tagName),
      createTextNode: (text) => new FakeText(text),
    })
  )
  try {
    await run()
  } finally {
    globalThis.document = saved
  }
}

function makeTicDeps(chat, overrides = {}) {
  const tics = new FakeElement('div')
  const ignoreInputEl = new FakeElement('input')
  const ignoreRowsEl = new FakeElement('div')
  const ignoreCountEl = new FakeElement('span')
  const wordsEl = new FakeElement('textarea')
  tics.hidden = true
  tics.closest = () => ({ checkVisibility: () => overrides.visible?.() ?? true })
  const metadata = overrides.metadata ?? {}
  const settings = {
    ...DEFAULTS,
    enabled: true,
    useDefaultWords: false,
    ignoredKeys: [],
    customWords: '',
    ...overrides.settings,
  }
  const errors = []
  const saves = []
  const context = {
    chat,
    chatMetadata: metadata,
    saveSettingsDebounced: () => saves.push('settings'),
  }
  const deps = /** @type {import('../../src/core/types.js').RedpenDeps} */ (
    /** @type {unknown} */ ({
      chatEpoch: 1,
      ticsEl: tics,
      ignoreInputEl,
      ignoreRowsEl,
      ignoreCountEl,
      wordsEl,
      settings: () => settings,
      context: () => {
        overrides.onContext?.()
        return context
      },
      trySave: () => {
        overrides.onSave?.()
        return Promise.resolve(overrides.saveResult ?? true)
      },
      reportError: (...args) => errors.push(args),
      errorToast: (text) => errors.push([text]),
    })
  )
  return {
    deps,
    tics,
    metadata,
    settings,
    errors,
    saves,
    context,
    ignoreInputEl,
    ignoreRowsEl,
    ignoreCountEl,
    wordsEl,
  }
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve))
}

async function eventually(predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return
    await settle()
  }
  throw new Error('expected the UI update before the retry limit')
}

const PHRASES = [
  'amber telescope',
  'cobalt anchor',
  'crimson ledger',
  'indigo thimble',
  'ochre metronome',
  'silver compass',
  'violet lantern',
  'azure lattice',
  'bronze capsule',
  'copper sextant',
  'emerald spindle',
  'saffron obelisk',
]
const TAILS = ['glints quietly', 'drifts slowly', 'settles nearby', 'hovers lightly']

function capitalise(text) {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function manyPhraseChat() {
  const messages = [{ mes: 'Hello.' }]
  for (const tail of TAILS) {
    messages.push({
      mes: PHRASES.map((phrase) => `${capitalise(phrase)} ${tail}.`).join(' '),
    })
  }
  return messages
}

const WORDS = [
  'ozone',
  'basalt',
  'quartz',
  'lichen',
  'tundra',
  'zephyr',
  'cobalt',
  'gneiss',
  'marl',
  'shale',
  'flint',
  'peat',
]

function manyWordChat() {
  const messages = [{ mes: 'Hello.' }]
  for (let reply = 0; reply < 8; reply++) {
    const sentences = WORDS.map((word, at) => {
      const code = String.fromCharCode(97 + ((reply * WORDS.length + at) % 26))
      const tail = String.fromCharCode(97 + Math.floor((reply * WORDS.length + at) / 26))
      return `${capitalise(word)} q${code} r${tail}.`
    })
    messages.push({ mes: sentences.join(' ') })
  }
  return messages
}

test('ignore input rejects punctuation-only words but accepts punctuation patterns', () => {
  const input = { value: '---' }
  const edits = []
  const errors = []
  const deps = /** @type {import('../../src/core/types.js').RedpenDeps} */ (
    /** @type {unknown} */ ({
      ignoreInputEl: input,
      errorToast: (message) => errors.push(message),
    })
  )
  const ui = createTicUi(deps, (...args) => edits.push(args))
  for (const value of ['---', '…', '?!', '—']) {
    input.value = value
    ui.addIgnoreFromInput()
    assert.deepEqual(edits, [], value)
    assert.equal(input.value, value)
  }
  assert.equal(errors.length, 4)
  for (const value of ['café', 'file-d', '/---/u']) {
    input.value = value
    ui.addIgnoreFromInput()
  }
  assert.deepEqual(edits, [
    ['word:café', false],
    ['word:file-d', false],
    ['pattern:/---/u', false],
  ])
})

test('hidden Scorch panels skip chat access, then show current tics when opened', async () => {
  await withFakeDocument(async () => {
    const chat = [
      { mes: 'Greeting.' },
      { mes: 'Her knuckles turned white today.' },
      { mes: 'His knuckles turn white.' },
      { mes: 'Her knuckles turning white.' },
    ]
    let visible = false
    const env = makeTicDeps(chat, {
      visible: () => visible,
      onContext: () => assert.equal(visible, true, 'hidden panel must not analyze the chat'),
    })
    const ticUi = createTicUi(env.deps, (key, gone) => {
      env.settings.ignoredKeys = gone
        ? env.settings.ignoredKeys.filter((entry) => entry !== key)
        : [...env.settings.ignoredKeys, key]
    })
    await ticUi.refreshTics()
    assert.equal(env.tics.hidden, true)
    visible = true
    await ticUi.refreshTics()
    assert.equal(env.tics.hidden, false)
    assert.match(textOf(env.tics), KNUCKLES)
    assert.match(textOf(env.tics), THREE_REPLIES)
    env.ignoreInputEl.value = 'knuckles'
    ticUi.addIgnoreFromInput()
    await eventually(() => env.tics.hidden)
    assert.equal(env.tics.hidden, true, 'adding an ignore hides its tic without a recut')
    env.ignoreRowsEl.children.at(-1)?.children[1]?.click()
    await eventually(() => !env.tics.hidden)
    assert.equal(env.tics.hidden, false, 'removing an ignore restores its tic without a recut')
    assert.match(textOf(env.tics), KNUCKLES)
    assert.deepEqual(env.errors, [])
  })
})

test('phrase rows show five at a time and expose five more per click', async () => {
  await withFakeDocument(async () => {
    const env = makeTicDeps(manyPhraseChat())
    const ticUi = createTicUi(env.deps, () => undefined)
    await ticUi.refreshTics()
    assert.match(textOf(env.tics), SCOPE_LINE)
    assert.equal(rowEls(env.tics).length, 5, 'five phrase rows are initially visible')
    assert.equal(byTag(env.tics, 'DETAILS').length, 0, 'the words section is omitted when empty')
    buttonByText(env.tics, 'Show 5 more')?.click()
    assert.equal(rowEls(env.tics).length, 10, 'one click exposes up to ten rows')
    buttonByText(env.tics, 'Show 2 more')?.click()
    assert.equal(rowEls(env.tics).length, 12, 'the last click exposes the remainder')
    assert.equal(buttonByText(env.tics, 'Show 2 more'), undefined)
  })
})

test('each row expands its own highlighted context', async () => {
  await withFakeDocument(async () => {
    const chat = [
      { mes: 'Hello.' },
      { mes: 'Amber telescope. Silver compass.' },
      { mes: 'Amber telescope. Silver compass.' },
      { mes: 'Amber telescope. Silver compass.' },
    ]
    const env = makeTicDeps(chat)
    const ticUi = createTicUi(env.deps, () => undefined)
    await ticUi.refreshTics()
    const [first, second] = rowEls(env.tics)
    const [firstContext] = byClass(first, 'rp-tic-context')
    const [secondContext] = byClass(second, 'rp-tic-context')
    assert.equal(firstContext.hidden, true)
    assert.equal(secondContext.hidden, true)
    const toggle = buttonByText(first, 'Context')
    toggle.click()
    assert.equal(firstContext.hidden, false)
    assert.equal(toggle.getAttribute('aria-expanded'), 'true')
    assert.equal(secondContext.hidden, true, 'the other row stays collapsed')
    const marks = byTag(firstContext, 'MARK')
    assert.ok(marks.length > 0, 'the context marks the repeated phrase')
    assert.equal(textOf(marks[0]).toLowerCase(), phraseOf(first).toLowerCase())
    toggle.click()
    assert.equal(firstContext.hidden, true)
    assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  })
})

test('context groups every matching sentence by reply and marks every surface variant', async () => {
  await withFakeDocument(async () => {
    const chat = [
      { mes: 'Hello.' },
      { mes: 'Her knuckles turned white today. Rain fell. His knuckles turn white.' },
      { mes: 'Her knuckles turning white.' },
      {
        mes: 'Her knuckles turned white and his knuckles turn white. Then her knuckles turning white.',
      },
    ]
    const env = makeTicDeps(chat)
    const ticUi = createTicUi(env.deps, () => undefined)
    await ticUi.refreshTics()
    const [first] = rowEls(env.tics)
    const [context] = byClass(first, 'rp-tic-context')
    buttonByText(first, 'Context')?.click()
    assert.equal(context.hidden, false)
    const groups = byClass(context, 'rp-tic-context-reply')
    assert.equal(groups.length, 3, 'each matching reply is its own group')
    assert.deepEqual(
      groups.map((group) => byClass(group, 'rp-tic-context-label')[0]?.textContent),
      ['Message 2', 'Message 3', 'Message 4'],
    )
    const sentences = byClass(context, 'rp-tic-context-sentence')
    assert.deepEqual(
      sentences.map((sentence) => textOf(sentence)),
      [
        'Her knuckles turned white today.',
        'His knuckles turn white.',
        'Her knuckles turning white.',
        'Her knuckles turned white and his knuckles turn white.',
        'Then her knuckles turning white.',
      ],
    )
    assert.deepEqual(
      byTag(context, 'MARK').map((mark) => textOf(mark)),
      [
        'knuckles turned white',
        'knuckles turn white',
        'knuckles turning white',
        'knuckles turned white',
        'knuckles turn white',
        'knuckles turning white',
      ],
    )
  })
})

test('surviving words sit in a collapsed bottom section with the same paging', async () => {
  await withFakeDocument(async () => {
    const env = makeTicDeps(manyWordChat())
    const ticUi = createTicUi(env.deps, () => undefined)
    await ticUi.refreshTics()
    assert.equal(byClass(env.tics, 'rp-tic-group').length, 0)
    const [details] = byTag(env.tics, 'DETAILS')
    assert.ok(details, 'the words section exists')
    assert.notEqual(details.open, true, 'the words section starts collapsed')
    const [summary] = byTag(details, 'SUMMARY')
    assert.equal(summary?.textContent, 'Repeated words (12)')
    assert.equal(rowEls(details).length, 5, 'words use the same five-row page')
    details.open = true
    buttonByText(details, 'Show 5 more')?.click()
    const [expanded] = byTag(env.tics, 'DETAILS')
    assert.equal(expanded.open, true, 'Show more keeps the section open')
    assert.equal(rowEls(expanded).length, 10, 'one click exposes up to ten word rows')
    buttonByText(expanded, 'Show 2 more')?.click()
    const [complete] = byTag(env.tics, 'DETAILS')
    assert.equal(rowEls(complete).length, 12)
    complete.open = false
    await ticUi.refreshTics()
    const [closed] = byTag(env.tics, 'DETAILS')
    assert.notEqual(closed.open, true, 'a user-closed section stays closed on refresh')
  })
})

test('a word action keeps the open words section expanded', async () => {
  await withFakeDocument(async () => {
    const env = makeTicDeps(manyWordChat())
    const ticUi = createTicUi(env.deps, () => undefined)
    await ticUi.refreshTics()
    const [details] = byTag(env.tics, 'DETAILS')
    details.open = true
    const [first] = rowEls(details)
    const phrase = phraseOf(first)
    buttonByText(first, 'Add')?.click()
    await eventually(() => {
      const [current] = byTag(env.tics, 'DETAILS')
      return current?.open === true && phraseOf(rowEls(current)[0]) !== phrase
    })
    const [current] = byTag(env.tics, 'DETAILS')
    assert.equal(current.open, true)
    assert.equal(rowEls(current).length, 5)
  })
})

test('a failed word save keeps the open words section expanded', async () => {
  await withFakeDocument(async () => {
    const env = makeTicDeps(manyWordChat(), {
      saveResult: false,
      onSave: () => env.errors.push(['Redpen could not save the chat.']),
    })
    const ticUi = createTicUi(env.deps, () => undefined)
    await ticUi.refreshTics()
    const [details] = byTag(env.tics, 'DETAILS')
    details.open = true
    const [first] = rowEls(details)
    const phrase = phraseOf(first)
    buttonByText(first, 'Dismiss')?.click()
    await eventually(() => env.errors.length > 0)
    await settle()
    const [current] = byTag(env.tics, 'DETAILS')
    assert.equal(current.open, true)
    assert.equal(rowEls(current).length, 5)
    assert.equal(phraseOf(rowEls(current)[0]), phrase)
  })
})

test('a successful Add refills the visible phrase rows', async () => {
  await withFakeDocument(async () => {
    const chat = manyPhraseChat()
    const [expected] = await findTics(chat)
    assert.ok(expected)
    const env = makeTicDeps(chat)
    const ticUi = createTicUi(env.deps, () => undefined)
    await ticUi.refreshTics()
    const [first] = rowEls(env.tics)
    buttonByText(first, 'Add')?.click()
    await eventually(() => {
      const [current] = rowEls(env.tics)
      return phraseOf(current) !== expected.phrase
    })
    assert.equal(rowEls(env.tics).length, 5, 'the next phrase fills the vacated visible slot')
    assert.ok(env.settings.customWords.includes(adoptionEntry(expected.surfaceForms)))
    assert.equal(env.wordsEl.value, env.settings.customWords)
    assert.ok(env.metadata.redpen?.adopted.includes(expected.key))
    assert.ok(env.saves.length > 0)
  })
})

test('a successful Dismiss removes the row and refills the visible page', async () => {
  await withFakeDocument(async () => {
    const chat = manyPhraseChat()
    const [expected] = await findTics(chat)
    assert.ok(expected)
    const env = makeTicDeps(chat)
    const ticUi = createTicUi(env.deps, () => undefined)
    await ticUi.refreshTics()
    const [first] = rowEls(env.tics)
    buttonByText(first, 'Dismiss')?.click()
    await eventually(() => {
      const [current] = rowEls(env.tics)
      return phraseOf(current) !== expected.phrase
    })
    assert.equal(rowEls(env.tics).length, 5, 'the sixth phrase moves into the visible page')
    assert.ok(env.metadata.redpen?.dismissed.includes(expected.key))
  })
})

test('a failed save keeps the row visible with the existing error feedback', async () => {
  await withFakeDocument(async () => {
    const chat = [
      { mes: 'Hello.' },
      { mes: 'Amber telescope.' },
      { mes: 'Amber telescope.' },
      { mes: 'Amber telescope.' },
    ]
    const env = makeTicDeps(chat, {
      saveResult: false,
      onSave: () => env.errors.push(['Redpen could not save the chat.']),
    })
    const ticUi = createTicUi(env.deps, () => undefined)
    await ticUi.refreshTics()
    const [first] = rowEls(env.tics)
    const phrase = phraseOf(first)
    buttonByText(first, 'Dismiss')?.click()
    await eventually(() => env.errors.length > 0)
    await settle()
    assert.equal(rowEls(env.tics).length, 1)
    assert.equal(phraseOf(rowEls(env.tics)[0]), phrase, 'the row stays after the failed save')
    assert.equal(
      byTag(rowEls(env.tics)[0], 'BUTTON').some((button) => button.disabled),
      false,
    )
  })
})
