import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createIgnoreLifecycle } from '../../src/app/ignore-lifecycle.js'
import { createTicUi } from '../../src/app/tic-ui.js'
import { DEFAULTS } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'

/** @typedef {import('../../src/core/types.js').RedpenDeps} RedpenDeps */

class FakeEl {
  /** @param {string} [value] */
  constructor(value = '') {
    this.value = value
    this.textContent = ''
    this.hidden = false
  }
}

/**
 * @param {() => boolean} check
 * @returns {Promise<boolean>}
 */
async function until(check) {
  for (let at = 0; at < 300; at++) {
    if (check()) return true
    await new Promise((wake) => setTimeout(wake, 10))
  }
  return false
}

test('tic UI sends typed ignores to its injected edit action', () => {
  /** @type {{ key: string, gone: boolean, messageIndex: number | undefined }[]} */
  const calls = []
  const input = new FakeEl('white  knuckles')
  const deps = /** @type {RedpenDeps} */ (
    /** @type {unknown} */ ({
      context: () => ({ chatMetadata: {} }),
      settings: () => ({ ignoredKeys: [] }),
      ignoreInputEl: input,
      ignoreRowsEl: new FakeEl(),
      ignoreCountEl: new FakeEl(),
      errorToast: () => undefined,
    })
  )
  const ticUi = createTicUi(deps, (key, gone, messageIndex) =>
    calls.push({ key, gone, messageIndex }),
  )
  ticUi.addIgnoreFromInput()
  assert.deepEqual(calls, [{ key: 'word:white knuckles', gone: false, messageIndex: undefined }])
  assert.equal(input.value, '')
})

test('a lifecycle recut routes through its own pipeline callbacks', async () => {
  const original = 'She crosses the room. Her breath hitches. He sets the cup down, jaw tight.'
  const result = 'She crosses the room. Her breath hitches. He sets the cup down.'
  const record = {
    original,
    result,
    spans: [[49, 59]],
    cuts: [
      {
        kind: 'scorch',
        removed: 'jaw tight',
        span: [49, 59],
        why: {
          verdict: 'partial',
          guards: [],
          hits: [{ text: 'jaw tight', source: 'word', entry: 'word:jaw tight' }],
        },
      },
    ],
  }
  const chat = [{ mes: 'Greeting.' }, { mes: result, extra: { redpen: record } }]
  const settings = {
    ...DEFAULTS,
    enabled: true,
    useDefaultWords: false,
    customWords: '',
    ignoredKeys: [],
  }
  /** @type {unknown[][]} */
  const errors = []
  const deps = () =>
    /** @type {RedpenDeps} */ (
      /** @type {unknown} */ ({
        context: () => ({
          chat,
          chatMetadata: { redpen: { ignore: {} } },
          saveSettingsDebounced: () => undefined,
        }),
        settings: () => settings,
        trySave: async () => true,
        reportError: (/** @type {...unknown[]} */ ...args) => errors.push(args),
        loadedScorer: async () => scorer(['Her breath hitches', 'jaw tight']),
        renderMessage: () => undefined,
      })
    )
  const first = { finalized: 0, refreshed: 0 }
  const second = { finalized: 0, refreshed: 0 }
  const lifecycle = createIgnoreLifecycle(deps(), {
    finalize: () => {
      first.finalized++
      return Promise.resolve()
    },
    refreshCutsPopup: () => {
      first.refreshed++
    },
  })
  const other = createIgnoreLifecycle(deps(), {
    finalize: () => {
      second.finalized++
      return Promise.resolve()
    },
    refreshCutsPopup: () => {
      second.refreshed++
    },
  })

  lifecycle.editIgnore('word:jaw tight', true)
  other.clearRecutQueue()

  assert.ok(await until(() => first.finalized > 0), 'timed out waiting for the queued recut')
  assert.equal(first.finalized, 1)
  assert.equal(first.refreshed, 1)
  assert.equal(second.finalized, 0)
  assert.equal(second.refreshed, 0)
  assert.equal(chat[1].mes, 'She crosses the room. He sets the cup down.')
  assert.deepEqual(errors, [])
})
