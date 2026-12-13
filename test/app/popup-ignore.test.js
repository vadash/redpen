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
    original: 'Her mouth opens, closes, opens again today.',
    result: 'Today.',
    spans: [[0, 35]],
    cuts: [
      {
        kind: 'scorch',
        removed: 'Her mouth opens, closes, opens again',
        span: [0, 35],
        why: {
          verdict: 'partial',
          guards: [],
          hits: [
            { text: 'mouth', source: 'word', entry: 'word:mouth' },
            {
              text: 'Her mouth opens, closes, opens again',
              source: 'regex',
              entry: 'pattern:/mouth/',
            },
            {
              text: 'Her mouth opens, closes, opens again',
              source: 'structural',
              entry: 'trope:goldfish',
            },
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
        ['word:mouth'],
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
