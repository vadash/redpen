import assert from 'node:assert/strict'
import { test } from 'node:test'
import { modelCached } from '../src/model.js'

const env = {
  useBrowserCache: true,
  cacheKey: 'transformers-cache',
  remoteHost: 'https://huggingface.co/',
  remotePathTemplate: '{model}/resolve/{revision}/',
}
// Observed library cache key for the fp32 model file (buildResourcePaths remoteURL).
const MODEL_URL = 'https://huggingface.co/dempfi/redpen-slop-11m/resolve/main/onnx/model.onnx'

/**
 * @param {Set<string>} entries cached URLs
 * @param {{ name?: string, url?: string }} seen recorded open/match arguments
 */
function cachesWith(entries, seen) {
  return /** @type {Pick<CacheStorage, 'open'>} */ ({
    open: (name) => {
      seen.name = name
      return Promise.resolve(
        /** @type {Cache} */ ({
          match: (url) => {
            seen.url = String(url)
            return Promise.resolve(entries.has(String(url)) ? new Response('x') : undefined)
          },
        }),
      )
    },
  })
}

test('modelCached is true when the model file is in the browser cache', async () => {
  const seen = {}
  assert.equal(await modelCached(env, cachesWith(new Set([MODEL_URL]), seen)), true)
  assert.equal(seen.name, 'transformers-cache')
  assert.equal(seen.url, MODEL_URL)
})

test('modelCached is false when the model file is not in the browser cache', async () => {
  const seen = {}
  assert.equal(await modelCached(env, cachesWith(new Set(), seen)), false)
  assert.equal(seen.url, MODEL_URL)
})

test('modelCached is false when browser caching is unavailable', async () => {
  assert.equal(await modelCached(env, undefined), false)
  assert.equal(await modelCached({ ...env, useBrowserCache: false }, undefined), false)
})
