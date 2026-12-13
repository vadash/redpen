import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTicUi } from '../../src/app/tic-ui.js'
import { DEFAULTS } from '../../src/cut/cut.js'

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

class TicElement {
  constructor() {
    this.hidden = true
    this.textContent = ''
    this.children = []
    this.listeners = new Map()
  }

  append(...children) {
    this.children.push(...children)
  }

  addEventListener(type, handler) {
    this.listeners.set(type, handler)
  }

  setAttribute(name, value) {
    this[name] = value
  }

  closest() {
    return { checkVisibility: () => false }
  }
}

test('hidden Scorch panels skip chat access, then show current tics when opened', async () => {
  const savedDocument = globalThis.document
  globalThis.document = /** @type {Document} */ (
    /** @type {unknown} */ ({ createElement: () => new TicElement() })
  )
  const tics = new TicElement()
  let visible = false
  tics.closest = () => ({ checkVisibility: () => visible })
  const errors = []
  const chat = [
    { mes: 'Greeting.' },
    { mes: 'Her knuckles turned white today.' },
    { mes: 'His knuckles turn white.' },
    { mes: 'Her knuckles turning white.' },
  ]
  let ignoredKeys = []
  const deps = {
    chatEpoch: 1,
    ticsEl: tics,
    ignoreInputEl: { value: '' },
    ignoreRowsEl: new TicElement(),
    ignoreCountEl: new TicElement(),
    settings: () => ({ ...DEFAULTS, enabled: true, useDefaultWords: false, ignoredKeys }),
    context: () => {
      assert.equal(visible, true, 'hidden panel must not analyze the chat')
      return { chat, chatMetadata: {} }
    },
    reportError: (...args) => errors.push(args),
  }
  try {
    const typed = /** @type {import('../../src/core/types.js').RedpenDeps} */ (
      /** @type {unknown} */ (deps)
    )
    const ticUi = createTicUi(typed, (key, gone) => {
      ignoredKeys = gone ? ignoredKeys.filter((entry) => entry !== key) : [...ignoredKeys, key]
    })
    await ticUi.refreshTics()
    assert.equal(tics.hidden, true)
    visible = true
    await ticUi.refreshTics()
    assert.equal(tics.hidden, false)
    assert.equal(tics.children[1]?.children[0]?.textContent, 'knuckles turning white (×3 replies)')
    deps.ignoreInputEl.value = 'knuckles'
    ticUi.addIgnoreFromInput()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(tics.hidden, true, 'adding an ignore hides its tic without a recut')
    deps.ignoreRowsEl.children.at(-1).children[1].listeners.get('click')()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(tics.hidden, false, 'removing an ignore restores its tic without a recut')
    assert.equal(
      tics.children.at(-1)?.children[0]?.textContent,
      'knuckles turning white (×3 replies)',
    )
    assert.deepEqual(errors, [])
  } finally {
    globalThis.document = savedDocument
  }
})
