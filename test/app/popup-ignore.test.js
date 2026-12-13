import assert from 'node:assert/strict'
import { test } from 'node:test'
import { refreshCutsPopup } from '../../src/app/message-pipeline.js'

class PopupElement {
  constructor() {
    this.dataset = { redpenCutsPopup: '1' }
    this.innerHTML = ''
    this.textContent = ''
    this.hidden = true
    /** @type {PopupElement | undefined} */
    this.status = undefined
  }

  querySelector() {
    return this.status
  }
}

test('an immediate ignore refresh disables pattern and trope buttons on the ignored surface', () => {
  const savedDocument = globalThis.document
  const savedElement = globalThis.HTMLElement
  const root = new PopupElement()
  const status = new PopupElement()
  root.status = status
  globalThis.HTMLElement = /** @type {typeof HTMLElement} */ (/** @type {unknown} */ (PopupElement))
  globalThis.document = /** @type {Document} */ (
    /** @type {unknown} */ ({ querySelector: () => root })
  )
  const record = {
    original: 'His knuckles turned white today.',
    result: 'Today.',
    spans: [[0, 25]],
    cuts: [
      {
        kind: 'scorch',
        removed: 'His knuckles turned white',
        span: [0, 25],
        why: {
          verdict: 'partial',
          guards: [],
          hits: [
            { text: 'knuckles', source: 'word', entry: 'word:knuckles' },
            { text: 'His knuckles turned white', source: 'regex', entry: 'pattern:/knuckles/' },
            { text: 'His knuckles turned white', source: 'structural', entry: 'trope:knuckles' },
          ],
        },
      },
    ],
  }
  const context = {
    chat: [{ mes: 'Greeting.' }, { mes: record.result, extra: { redpen: record } }],
  }
  try {
    for (const updating of [true, false]) {
      status.hidden = true
      refreshCutsPopup(
        /** @type {Parameters<typeof refreshCutsPopup>[0]} */ (/** @type {unknown} */ (context)),
        ['word:knuckles'],
        updating,
      )
      assert.equal(root.innerHTML.match(/disabled>Ignored/gu)?.length, 3)
      assert.equal(status.hidden, !updating)
    }
  } finally {
    globalThis.document = savedDocument
    globalThis.HTMLElement = savedElement
  }
})
