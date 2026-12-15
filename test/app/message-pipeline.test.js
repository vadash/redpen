// finalize/sweep look up message blocks in the chat DOM; an empty document keeps them inert.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMessagePipeline } from '../../src/app/message-pipeline.js'
import { recordOf } from '../../src/app/history.js'
import { DEFAULTS } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'
/** @typedef {import('../../src/core/types.js').RedpenDeps} RedpenDeps */

globalThis.document = /** @type {Document} */ (
  /** @type {unknown} */ ({ querySelectorAll: () => [], querySelector: () => null })
)

const settings = { ...DEFAULTS, useDefaultWords: false, customWords: 'ledger', maxCutFraction: 1 }
const worked = 'She crosses the room. Her breath hitches. He sets the cup down, jaw tight.'
const workedResult = 'She crosses the room. He sets the cup down.'
const DEBUG_NAME = /^redpen-debug-.*\.md$/u
const EXCLUDED_CONTENT = /Greeting|User secret|System secret/u

/** @param {string} text */
const msg = (text) => ({
  mes: text,
  swipes: [text],
  swipe_id: 0,
  extra: {},
  swipe_info: [{ extra: {} }],
})

/** Scorer whose UD parse fails asset-coded on slices containing `marker`. @param {string} marker */
function assetScorer(marker) {
  const score = scorer(['Her breath hitches', 'jaw tight'])
  const real = score.udParse
  score.udParse = (/** @type {string[]} */ texts) => {
    if (texts.some((text) => text.includes(marker))) {
      const error = /** @type {Error & { code?: string }} */ (new Error('model asset missing'))
      error.code = 'REDPEN_ASSET'
      throw error
    }
    return real(texts)
  }
  return score
}

/** @param {Array<ReturnType<typeof msg>>} chat */
function onMessageDeps(chat) {
  /** @type {number[]} */
  const rendered = []
  let saveCount = 0
  /** @type {RedpenDeps} */
  const deps = {
    processButton: null,
    restoreButton: null,
    exportButton: null,
    exportRunning: false,
    statusEl: null,
    ticsEl: null,
    ignoreCountEl: null,
    ignoreRowsEl: null,
    ignoreInputEl: null,
    wordsEl: null,
    batchRunning: false,
    batchCancelled: false,
    revertRunning: false,
    chatChanged: false,
    chatEpoch: 1,
    context: () =>
      /** @type {ReturnType<RedpenDeps['context']>} */ (/** @type {unknown} */ ({ chat })),
    settings: () => ({ ...settings, enabled: true }),
    loadedScorer: async () => scorer(['Her breath hitches', 'jaw tight'], 0.999),
    setStatus: () => undefined,
    reportError: () => undefined,
    errorToast: () => undefined,
    trySave: () => {
      saveCount++
      return Promise.resolve(true)
    },
    renderMessage: (/** @type {number} */ index) => rendered.push(index),
    refreshCounts: () => undefined,
  }
  const pipeline = createMessagePipeline(deps, async () => undefined)
  return { pipeline, deps, rendered, saves: () => saveCount }
}

/** @param {ReturnType<typeof createMessagePipeline>} pipeline */
async function downloadDebug(pipeline) {
  const previous = globalThis.document
  let downloads = 0
  const link = {
    href: '',
    download: '',
    click: () => {
      downloads++
    },
  }
  globalThis.document = /** @type {Document} */ (
    /** @type {unknown} */ ({ createElement: () => link })
  )
  try {
    await pipeline.exportDebug()
    return { downloads, name: link.download, report: await (await fetch(link.href)).text() }
  } finally {
    globalThis.document = previous
  }
}

test('Export debug includes cuts and displayed replies without touching chat or history', async () => {
  const chat = [msg('Greeting.'), msg(worked)]
  const { pipeline, saves, rendered } = onMessageDeps(chat)
  await pipeline.onMessage(1, 'normal')
  chat.push(
    Object.assign(msg('User secret.'), { is_user: true }),
    Object.assign(msg('System secret.'), { is_system: true }),
    msg('Unprocessed. Her breath hitches. He waits.'),
  )
  const before = structuredClone(chat)
  const { downloads, name, report } = await downloadDebug(pipeline)
  assert.equal(downloads, 1)
  assert.match(name, DEBUG_NAME)
  assert.ok(report.includes(workedResult), report)
  assert.ok(report.includes('jaw tight'), report)
  assert.ok(report.includes(chat[4].mes), report)
  assert.doesNotMatch(report, EXCLUDED_CONTENT)
  assert.deepEqual(chat, before)
  assert.deepEqual(rendered, [1])
  assert.equal(saves(), 1)
})

test('Export debug downloads replies even without saved cuts', async () => {
  const { pipeline } = onMessageDeps([msg('Greeting.'), msg(worked)])
  const { report } = await downloadDebug(pipeline)
  assert.ok(report.includes(worked), report)
})

test('Export debug cancels when the chat changes while loading the model', async () => {
  const { pipeline, deps } = onMessageDeps([msg('Greeting.'), msg(worked)])
  let status = ''
  deps.setStatus = (text) => {
    status = text
  }
  const pending = pipeline.exportDebug()
  deps.chatEpoch++
  await pending
  assert.equal(status, 'Nothing exported (chat changed).')
})

test('onMessage saves a clean record without re-rendering the unchanged block', async () => {
  const clean = 'She crosses the room and sets the cup down.'
  const chat = [msg('A greeting.'), msg(clean)]
  const { pipeline, rendered, saves } = onMessageDeps(chat)
  await pipeline.onMessage(1, 'normal')
  assert.equal(chat[1].mes, clean)
  assert.deepEqual(rendered, [])
  assert.equal(saves(), 1)
  assert.deepEqual(recordOf(chat[1])?.cuts, [])
})

test('onMessage re-renders and saves when a cut changes the text', async () => {
  const chat = [msg('A greeting.'), msg(worked)]
  const { pipeline, rendered, saves } = onMessageDeps(chat)
  await pipeline.onMessage(1, 'normal')
  assert.equal(chat[1].mes, workedResult)
  assert.deepEqual(rendered, [1])
  assert.equal(saves(), 1)
})

test('runBatch saves earlier cuts and reports the stop when a later message hits an asset error', async () => {
  const boom = 'Boom she puts the ledger down today now.'
  const chat = [msg('A greeting.'), msg(worked), msg(boom), msg(worked)]
  /** @type {string[]} */
  const statuses = []
  /** @type {unknown[][]} */
  const errors = []
  /** @type {number[]} */
  const rendered = []
  let saves = 0
  const deps = {
    batchRunning: false,
    batchCancelled: false,
    revertRunning: false,
    chatChanged: false,
    chatEpoch: 1,
    processButton: null,
    exportButton: null,
    restoreButton: null,
    ticsEl: null,
    context: () =>
      /** @type {ReturnType<RedpenDeps['context']>} */ (/** @type {unknown} */ ({ chat })),
    settings: () => settings,
    loadedScorer: async () => assetScorer('Boom'),
    setStatus: (/** @type {string} */ text) => statuses.push(text),
    reportError: (/** @type {...unknown[]} */ ...args) => errors.push(args),
    errorToast: () => undefined,
    trySave: () => {
      saves++
      return Promise.resolve()
    },
    renderMessage: (/** @type {number} */ index) => rendered.push(index),
    refreshCounts: () => undefined,
  }
  await createMessagePipeline(
    /** @type {RedpenDeps} */ (/** @type {unknown} */ (deps)),
    async () => undefined,
  ).runBatch()
  assert.equal(chat[1].mes, workedResult)
  assert.equal(chat[2].mes, boom)
  assert.equal(chat[3].mes, worked)
  assert.deepEqual(rendered, [1])
  assert.equal(saves, 1)
  assert.equal(
    statuses.at(-1),
    'Cut 1 · Clean 0 · Failed 0 · Already processed 0 · Stopped at 1 of 3',
  )
  assert.equal(errors.length, 1)
  assert.equal(/** @type {{ code?: string }} */ (errors[0][0]).code, 'REDPEN_ASSET')
  assert.equal(errors[0][1], 'Redpen stopped the batch:')
  assert.equal(
    errors[0][2],
    'Redpen stopped. Cuts made so far were saved; remaining replies were left unchanged.',
  )
})

test('runBatch stopped toast says nothing was saved when the chat changed during the failing message', async () => {
  const boom = 'Boom she puts the ledger down today now.'
  const chat = [msg('A greeting.'), msg(worked), msg(boom), msg(worked)]
  /** @type {string[]} */
  const statuses = []
  /** @type {unknown[][]} */
  const errors = []
  /** @type {number[]} */
  const rendered = []
  let saves = 0
  /** @type {{ chatChanged: boolean } | undefined} */
  let liveDeps
  const score = scorer(['Her breath hitches', 'jaw tight'])
  const real = score.udParse
  score.udParse = (/** @type {string[]} */ texts) => {
    if (texts.some((text) => text.includes('Boom'))) {
      if (liveDeps) liveDeps.chatChanged = true
      const error = /** @type {Error & { code?: string }} */ (new Error('model asset missing'))
      error.code = 'REDPEN_ASSET'
      throw error
    }
    return real(texts)
  }
  const deps = {
    batchRunning: false,
    batchCancelled: false,
    revertRunning: false,
    chatChanged: false,
    chatEpoch: 1,
    processButton: null,
    exportButton: null,
    restoreButton: null,
    ticsEl: null,
    context: () =>
      /** @type {ReturnType<RedpenDeps['context']>} */ (/** @type {unknown} */ ({ chat })),
    settings: () => settings,
    loadedScorer: async () => score,
    setStatus: (/** @type {string} */ text) => statuses.push(text),
    reportError: (/** @type {...unknown[]} */ ...args) => errors.push(args),
    errorToast: () => undefined,
    trySave: () => {
      saves++
      return Promise.resolve()
    },
    renderMessage: (/** @type {number} */ index) => rendered.push(index),
    refreshCounts: () => undefined,
  }
  liveDeps = deps
  await createMessagePipeline(
    /** @type {RedpenDeps} */ (/** @type {unknown} */ (deps)),
    async () => undefined,
  ).runBatch()
  assert.equal(chat[2].mes, boom)
  assert.equal(chat[3].mes, worked)
  assert.deepEqual(rendered, [])
  assert.equal(saves, 0)
  assert.equal(
    statuses.at(-1),
    'Cut 1 · Clean 0 · Failed 0 · Already processed 0 · Stopped at 1 of 3 · Nothing saved (chat changed)',
  )
  assert.equal(errors.length, 1)
  assert.equal(/** @type {{ code?: string }} */ (errors[0][0]).code, 'REDPEN_ASSET')
  assert.equal(errors[0][1], 'Redpen stopped the batch:')
  assert.equal(
    errors[0][2],
    'Redpen stopped. Nothing was saved (chat changed); remaining replies were left unchanged.',
  )
})

test('sweep creates the cuts control as a native button', () => {
  const inert = globalThis.document
  class FakeEl {
    /** @param {string} [tag] */
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase()
      /** @type {Record<string, string>} */
      this.attributes = {}
      this.className = ''
      this.title = ''
      this.type = ''
      /** @type {(selector: string) => FakeEl | null} */
      this.querySelector = () => null
      /** @type {(el: FakeEl) => void} */
      this.append = () => undefined
    }

    /**
     * @param {string} name
     * @param {string} value
     */
    setAttribute(name, value) {
      this.attributes[name] = value
    }
  }
  /** @type {FakeEl[]} */
  const appended = []
  const hostEl = new FakeEl()
  hostEl.querySelector = () => null
  hostEl.append = (el) => appended.push(el)
  const block = new FakeEl()
  block.querySelector = (selector) => (selector === '.extraMesButtons' ? hostEl : null)
  globalThis.document = /** @type {Document} */ (
    /** @type {unknown} */ ({
      querySelector: (/** @type {string} */ selector) =>
        selector.includes('mesid="0"') ? block : null,
      querySelectorAll: () => [],
      createElement: (/** @type {string} */ tag) => new FakeEl(tag),
    })
  )
  try {
    const message = {
      mes: 'x',
      swipes: ['x'],
      swipe_id: 0,
      extra: { redpen: { original: 'y', result: 'x', cuts: [{}] } },
      swipe_info: [{ extra: {} }],
    }
    createMessagePipeline(
      /** @type {RedpenDeps} */ (/** @type {unknown} */ ({ context: () => ({ chat: [message] }) })),
      async () => undefined,
    ).sweep(0)
    assert.equal(appended.length, 1)
    const [item] = appended
    assert.equal(item?.tagName, 'BUTTON')
    assert.equal(item?.type, 'button')
    assert.equal(item?.title, 'Redpen cuts (1)')
    assert.equal(item?.attributes['aria-label'], 'Redpen cuts (1)')
    assert.ok(item?.className.includes('redpen_cuts'))
  } finally {
    globalThis.document = inert
  }
})

test('openBuiltinList renders one headed section per pack', async () => {
  /** @type {string} */
  let html = ''
  const deps = /** @type {RedpenDeps} */ (
    /** @type {unknown} */ ({
      context: () => ({
        POPUP_TYPE: { TEXT: 'text' },
        callGenericPopup: (/** @type {string} */ markup) => {
          html = markup
          return Promise.resolve('closed')
        },
      }),
    })
  )
  await createMessagePipeline(deps, async () => undefined).openBuiltinList()
  assert.equal(html.split('<section').length - 1, 8)
  assert.ok(html.includes('<h4 class="redpen-cuts-heading">Clerical pack</h4>'))
  assert.ok(html.includes('<h4 class="redpen-cuts-heading">Structural tropes</h4>'))
  assert.ok(html.includes('ledger'))
  assert.equal(html.includes('=== Clerical pack ==='), false)
})
