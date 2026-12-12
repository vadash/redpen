import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bindSettingsTabs, thresholdHint } from '../../src/app/settings-ui.js'

const BELOW_FLOOR = /Below 0\.92/u
const DEFAULT_HINT = /Default 0\.95/u

// Minimal fake elements covering only what bindSettingsTabs touches:
// classList.toggle, dataset, attributes, captured listeners, focus.
class FakeEl {
  constructor() {
    this.dataset = {}
    this.attributes = new Map()
    this.classes = new Set()
    this.listeners = new Map()
    this.focused = false
    this.classList = {
      toggle: (name, force) => {
        if (force) this.classes.add(name)
        else this.classes.delete(name)
      },
      contains: (name) => this.classes.has(name),
    }
  }

  setAttribute(name, value) {
    this.attributes.set(name, value)
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null
  }

  addEventListener(type, handler) {
    this.listeners.set(type, handler)
  }

  focus() {
    this.focused = true
  }

  emit(type, event) {
    this.listeners.get(type)?.(event)
  }
}

function makeTabs() {
  const panels = {
    'rp-panel-model': new FakeEl(),
    'rp-panel-scorch': new FakeEl(),
    'rp-panel-advanced': new FakeEl(),
  }
  panels['rp-panel-model'].classes.add('active')
  const tabButtons = Object.keys(panels).map((panelId, at) => {
    const button = new FakeEl()
    button.dataset.rpTab = panelId
    button.setAttribute('aria-selected', String(at === 0))
    if (at === 0) button.classes.add('active')
    return button
  })
  const panel = {
    querySelectorAll: (selector) => (selector === '[data-rp-tab]' ? tabButtons : []),
    querySelector: (selector) =>
      selector.startsWith('#') ? (panels[selector.slice(1)] ?? null) : null,
  }
  bindSettingsTabs(
    /** @type {HTMLElement} */ (/** @type {unknown} */ (panel)),
    /** @type {Parameters<typeof bindSettingsTabs>[1]} */ (/** @type {unknown} */ ({})),
  )
  return { panels, tabButtons }
}

/** @param {string} key */
function keydown(key) {
  return {
    key,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true
    },
  }
}

test('threshold hint warns below the documented 0.92 floor', () => {
  assert.match(thresholdHint(0.91), BELOW_FLOOR)
  assert.match(thresholdHint(0), BELOW_FLOOR)
  assert.match(thresholdHint(0.92), DEFAULT_HINT)
  assert.match(thresholdHint(0.95), DEFAULT_HINT)
})

test('bindSettingsTabs seeds roving tabindex from the selected tab', () => {
  const { tabButtons } = makeTabs()
  assert.deepEqual(
    tabButtons.map((button) => button.getAttribute('tabindex')),
    ['0', '-1', '-1'],
  )
})

test('bindSettingsTabs moves activation and focus with arrow keys, wrapping at the ends', () => {
  const { panels, tabButtons } = makeTabs()
  const [first, second, third] = tabButtons

  const right = keydown('ArrowRight')
  first?.emit('keydown', right)
  assert.equal(right.defaultPrevented, true)
  assert.equal(second?.getAttribute('aria-selected'), 'true')
  assert.equal(second?.getAttribute('tabindex'), '0')
  assert.equal(first?.getAttribute('tabindex'), '-1')
  assert.equal(second?.focused, true)
  assert.equal(panels['rp-panel-scorch'].classList.contains('active'), true)
  assert.equal(panels['rp-panel-model'].classList.contains('active'), false)

  const wrapRight = keydown('ArrowRight')
  third?.emit('keydown', wrapRight)
  assert.equal(first?.getAttribute('aria-selected'), 'true')
  assert.equal(first?.focused, true)

  const wrapLeft = keydown('ArrowLeft')
  first?.emit('keydown', wrapLeft)
  assert.equal(third?.getAttribute('aria-selected'), 'true')
  assert.equal(third?.getAttribute('tabindex'), '0')
})

test('bindSettingsTabs jumps with Home/End and ignores other keys', () => {
  const { tabButtons } = makeTabs()
  const [first, , third] = tabButtons

  const end = keydown('End')
  first?.emit('keydown', end)
  assert.equal(third?.getAttribute('aria-selected'), 'true')
  assert.equal(third?.focused, true)

  const home = keydown('Home')
  third?.emit('keydown', home)
  assert.equal(first?.getAttribute('aria-selected'), 'true')

  const other = keydown('a')
  first?.emit('keydown', other)
  assert.equal(other.defaultPrevented, false)
  assert.equal(first?.getAttribute('aria-selected'), 'true')
})

test('bindSettingsTabs still activates on click and syncs roving tabindex', () => {
  const { panels, tabButtons } = makeTabs()
  const [first, , third] = tabButtons
  third?.emit('click', {})
  assert.equal(third?.getAttribute('aria-selected'), 'true')
  assert.equal(third?.getAttribute('tabindex'), '0')
  assert.equal(first?.getAttribute('tabindex'), '-1')
  assert.equal(panels['rp-panel-advanced'].classList.contains('active'), true)
})
