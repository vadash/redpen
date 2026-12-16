import assert from 'node:assert/strict'
import { test } from 'node:test'
import { survivorReview } from '../../src/app/survivor-review.js'
import { createTicUi } from '../../src/app/tic-ui.js'
import { createVibeUi } from '../../src/app/vibe-ui.js'
import { DEFAULTS } from '../../src/cut/cut.js'
import { decodeUnitVectorInt8 } from '../../src/scorch/ud-embeddings.js'

/** @typedef {import('../../src/core/types.js').RedpenDeps} RedpenDeps */

class FakeElement {
  /** @param {string} [tagName] */
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase()
    this.children = []
    this.text = ''
    this.title = ''
    this.hidden = false
    this.disabled = false
    this.value = ''
    /** @type {Record<string, string>} */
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
    return selector === 'button' ? allButtons(this) : []
  }

  /** @returns {{ checkVisibility: () => boolean } | null} */
  closest() {
    return null
  }

  click() {
    this.listeners.get('click')?.({})
  }
}

function withFakeDocument(fn) {
  const prev = globalThis.document
  globalThis.document = /** @type {Document} */ (
    /** @type {unknown} */ ({
      createElement: (tag) => new FakeElement(tag),
      createTextNode: (text) => ({ nodeType: 3, textContent: text }),
    })
  )
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.document = prev
    })
}

function allButtons(root, out = []) {
  for (const child of root.children ?? []) {
    if (child.tagName === 'BUTTON') out.push(child)
    allButtons(child, out)
  }
  return out
}

test('createVibeUi embeds example text, stores compact int8 prototype, renders rows, removes, and triggers recut', async () => {
  await withFakeDocument(async () => {
    const countEl = new FakeElement('span')
    const rowsEl = new FakeElement('div')
    const inputEl = new FakeElement('input')
    inputEl.value = '  A quiet chill ran down her spine.  '
    let saves = 0
    let recuts = 0
    /** @type {import('../../src/core/types.js').Settings & { customPrototypes: import('../../src/core/types.js').CustomPrototype[] }} */
    const settings = { ...DEFAULTS, customPrototypes: [] }
    const unitVec = new Float32Array(256)
    unitVec[0] = 0.6
    unitVec[1] = 0.8

    const fakeScore = Object.assign(async () => [], {
      udParse: Object.assign(async () => [[]], {
        embed: async () => [unitVec],
      }),
    })

    const deps = /** @type {RedpenDeps} */ (
      /** @type {unknown} */ ({
        vibeCountEl: countEl,
        vibeRowsEl: rowsEl,
        vibeInputEl: inputEl,
        settings: () => settings,
        context: () => ({ saveSettingsDebounced: () => saves++ }),
        loadedScorer: async () => fakeScore,
        errorToast: () => undefined,
        reportError: () => undefined,
      })
    )

    const vibeUi = createVibeUi(deps, () => recuts++)
    const ok = await vibeUi.addVibeFromInput()
    assert.equal(ok, true)
    assert.equal(inputEl.value, '')
    assert.equal(saves, 1)
    assert.equal(recuts, 1)
    assert.equal(settings.customPrototypes.length, 1)
    assert.equal(settings.customPrototypes[0].text, 'A quiet chill ran down her spine.')
    const decoded = decodeUnitVectorInt8(settings.customPrototypes[0].vector)
    assert.ok(decoded)
    assert.ok(Math.abs(decoded[0] - 0.6) < 0.02)
    assert.equal(countEl.textContent, '1')
    assert.equal(rowsEl.hidden, false)
    assert.equal(rowsEl.children.length, 1)

    await vibeUi.banSimilarText('a quiet chill ran down her spine.')
    assert.equal(settings.customPrototypes.length, 1)

    const [removeBtn] = allButtons(rowsEl)
    assert.ok(removeBtn)
    removeBtn.click()
    assert.equal(settings.customPrototypes.length, 0)
    assert.equal(countEl.textContent, '0')
    assert.equal(rowsEl.hidden, true)
    assert.equal(recuts, 3)
  })
})

test('createTicUi exposes Ban similar action wired to the first context sentence', async () => {
  await withFakeDocument(async () => {
    const ticsEl = new FakeElement('div')
    ticsEl.closest = () => ({ checkVisibility: () => true })
    /** @type {string[]} */
    const banned = []
    const settings = { ...DEFAULTS, enabled: true, customWords: '' }
    const chat = [
      { mes: 'Greeting.' },
      { mes: 'Her silver compass rattled softly on the table.' },
      { mes: 'His silver compass rattled softly near the lamp.' },
      { mes: 'The silver compass rattled softly in her palm.' },
    ]
    const deps = /** @type {RedpenDeps} */ (
      /** @type {unknown} */ ({
        ticsEl,
        chatEpoch: 1,
        settings: () => settings,
        context: () => ({ chat, chatMetadata: {} }),
        reportError: () => undefined,
        trySave: async () => true,
      })
    )

    const ticUi = createTicUi(
      deps,
      () => undefined,
      (text) => {
        banned.push(text)
        return Promise.resolve(true)
      },
    )
    await ticUi.refreshTics()
    const banBtn = allButtons(ticsEl).find((btn) => btn.textContent === 'Ban similar')
    assert.ok(banBtn, 'expected Ban similar button on repeated-phrase tic row')
    banBtn.click()
    assert.equal(banned.length, 1)
    assert.ok(banned[0].includes('silver compass rattled softly'))
  })
})

test('createVibeUi disables Ban similar and drops concurrent calls while embedding', async () => {
  await withFakeDocument(async () => {
    const countEl = new FakeElement('span')
    const rowsEl = new FakeElement('div')
    const inputEl = new FakeElement('input')
    const addBtn = new FakeElement('button')
    const statusEl = new FakeElement('small')
    inputEl.value = 'A heavy silence pressed against the walls.'
    /** @type {Array<(vecs: Float32Array[]) => void>} */
    const resolvers = []
    const unitVec = new Float32Array(256)
    unitVec[0] = 1
    let embedCalls = 0
    const fakeScore = Object.assign(async () => [], {
      udParse: Object.assign(async () => [[]], {
        embed: () => {
          embedCalls++
          return new Promise((resolve) => resolvers.push(resolve))
        },
      }),
    })
    /** @type {import('../../src/core/types.js').Settings & { customPrototypes: import('../../src/core/types.js').CustomPrototype[] }} */
    const settings = { ...DEFAULTS, customPrototypes: [] }
    const deps = /** @type {RedpenDeps} */ (
      /** @type {unknown} */ ({
        vibeCountEl: countEl,
        vibeRowsEl: rowsEl,
        vibeInputEl: inputEl,
        vibeAddEl: addBtn,
        statusEl,
        setStatus: (text) => {
          statusEl.textContent = text
        },
        settings: () => settings,
        context: () => ({ saveSettingsDebounced: () => undefined }),
        loadedScorer: async () => fakeScore,
        errorToast: () => undefined,
        reportError: () => undefined,
      })
    )

    const vibeUi = createVibeUi(deps, () => undefined)
    const first = vibeUi.addVibeFromInput()
    await Promise.resolve()
    assert.equal(addBtn.disabled, true)
    assert.equal(statusEl.textContent, 'Embedding…')

    const duplicate = await vibeUi.addVibeFromInput()
    const duplicateDirect = await vibeUi.banSimilarText('Another line while busy.')
    assert.equal(duplicate, false)
    assert.equal(duplicateDirect, false)
    assert.equal(embedCalls, 1)

    resolvers[0]([unitVec])
    assert.equal(await first, true)
    assert.equal(addBtn.disabled, false)
    assert.equal(statusEl.textContent, '')
    assert.equal(settings.customPrototypes.length, 1)
  })
})

test('createTicUi disables tic buttons and ignores duplicate Ban similar clicks while pending', async () => {
  await withFakeDocument(async () => {
    const ticsEl = new FakeElement('div')
    ticsEl.closest = () => ({ checkVisibility: () => true })
    /** @type {Array<(ok: boolean) => void>} */
    const resolvers = []
    let calls = 0
    const settings = { ...DEFAULTS, enabled: true, customWords: '' }
    const chat = [
      { mes: 'Greeting.' },
      { mes: 'Her silver compass rattled softly on the table.' },
      { mes: 'His silver compass rattled softly near the lamp.' },
      { mes: 'The silver compass rattled softly in her palm.' },
    ]
    const deps = /** @type {RedpenDeps} */ (
      /** @type {unknown} */ ({
        ticsEl,
        chatEpoch: 1,
        settings: () => settings,
        context: () => ({ chat, chatMetadata: {} }),
        reportError: () => undefined,
        trySave: async () => true,
      })
    )

    const ticUi = createTicUi(
      deps,
      () => undefined,
      () => {
        calls++
        return new Promise((resolve) => resolvers.push(resolve))
      },
    )
    await ticUi.refreshTics()
    const buttons = allButtons(ticsEl)
    const banBtn = buttons.find((btn) => btn.textContent === 'Ban similar')
    assert.ok(banBtn)

    banBtn.click()
    assert.equal(calls, 1)
    assert.ok(buttons.every((btn) => btn.disabled))

    banBtn.click()
    assert.equal(calls, 1)

    resolvers[0](true)
    await Promise.resolve()
    await Promise.resolve()
    assert.ok(buttons.every((btn) => !btn.disabled))
  })
})

test('survivorReview.candidates surfaces surviving rhetoric and phrases for Ban similar', async () => {
  const review = survivorReview([])
  await review.observe('"That is a new rule. I just made it." Her brass compass clicked softly.', 1)
  await review.observe('Her brass compass clicked softly beside the kettle.', 2)
  await review.observe('Her brass compass clicked softly in the hall.', 3)
  const items = review.candidates()
  assert.ok(items.some((item) => item.kind === 'rhetoric' && item.text.includes('new rule')))
  assert.ok(items.some((item) => item.kind === 'phrase' && item.text.includes('brass compass')))
})
