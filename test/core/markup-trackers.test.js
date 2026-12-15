import assert from 'node:assert/strict'
import { test } from 'node:test'
import { trackerFields, trackerRanges, trackerSuffix } from '../../src/core/markup-trackers.js'

function section(title, rows) {
  return `<details><summary>${title}</summary>${rows}</details>`
}

function snapshot(rows) {
  return `<internal_states>${section('INTERNAL STATES (Turn: 9)', rows)}</internal_states>`
}

function values(text) {
  return trackerFields(text).map(({ section: title, speaker, kind, start, end }) => [
    title,
    speaker,
    kind,
    text.slice(start, end),
  ])
}

test('only the latest snapshot supplies thought values and normalized speakers', () => {
  const early = snapshot(section('INTERNAL THOUGHTS', '- Sam | Leave.'))
  const rows =
    '<br>- <b title="one > two">Lee</b> | <b>Internal Thoughts:</b> I will stay. <br/>• Jo | Hurry!'
  assert.deepEqual(values(early + snapshot(section('🧠 Internal Thoughts', rows))), [
    ['INTERNAL THOUGHTS', 'lee', 'thought', 'I will stay.'],
    ['INTERNAL THOUGHTS', 'jo', 'thought', 'Hurry!'],
  ])
})

test('the editable value stops before state fields and leaves numeric and unknown data protected', () => {
  const rows = [
    section(
      "GM'S NOTEBOOK",
      '- [T] Find the door.\r\n- [R] Door sealed\n- [D] Next week\n- [T] 3/5',
    ),
    section('QUESTS', '- <b>Side:</b> Active — Record the tape | <b>Progress:</b> 2/3'),
    section('NPC AGENDAS', '- <b>Lee</b> | Agenda: Search town | Status: waiting'),
    section('OTHER', '- Owner: dockmaster'),
  ]
  assert.deepEqual(values(snapshot(rows.join(''))), [
    ["GM'S NOTEBOOK", '', 'note', 'Find the door.'],
    ["GM'S NOTEBOOK", '', 'protected', 'Door sealed'],
    ["GM'S NOTEBOOK", '', 'protected', 'Next week'],
    ["GM'S NOTEBOOK", '', 'protected', '3/5'],
    ['QUESTS', '', 'quest', 'Record the tape'],
    ['QUESTS', '', 'protected', '2/3'],
    ['NPC AGENDAS', 'lee', 'agenda', 'Search town'],
    ['NPC AGENDAS', 'lee', 'protected', 'waiting'],
    ['OTHER', '', 'protected', 'dockmaster'],
  ])
})

test('invalid hierarchies and technical content never supply editable values', () => {
  const thoughts = section('INTERNAL THOUGHTS', '- Lee | Read it.')
  for (const text of [
    thoughts,
    '<internal_states>plain text</internal_states>',
    `<internal_states>${thoughts}</internal_states>`,
    `<textarea>${snapshot(thoughts)}</textarea>`,
    snapshot(thoughts).replace('</internal_states>', ''),
    snapshot(section('OTHER', thoughts)),
    snapshot(section('INTERNAL THOUGHTS', '- Lee | Read <code>it</code>.')),
    snapshot(section('INTERNAL THOUGHTS', '- Lee | Read `it`.')),
    snapshot(section('INTERNAL THOUGHTS', '- Lee | <textarea>Read it.</textarea>')),
    snapshot(section('INTERNAL THOUGHTS', '- Lee | Mood: read it.')),
  ]) {
    assert.deepEqual(
      trackerFields(text).filter((field) => field.kind !== 'protected'),
      [],
    )
  }
})

test('technical rows do not hide safe neighboring rows or expose nested bullets', () => {
  const rows = '- Lee | Stay.<br><code>\n- Sam | Go.\n</code><br>- Jo | Wait.'
  assert.deepEqual(values(snapshot(section('INTERNAL THOUGHTS', rows))), [
    ['INTERNAL THOUGHTS', 'lee', 'thought', 'Stay.'],
    ['INTERNAL THOUGHTS', 'jo', 'thought', 'Wait.'],
  ])
})

test('cleanup can guard earlier and unclosed snapshots without trusting code samples', () => {
  const block = '<internal_states>one</internal_states>'
  const tail = '<internal_states>\ntwo'
  const text = `\`${block}\` ${block} ${tail}`
  assert.deepEqual(
    trackerRanges(text).map(([start, end]) => text.slice(start, end)),
    [block, tail],
  )
})

test('inline formatting tags outside values and prose numbers leave rows editable', () => {
  const rows = [
    section(
      'INTERNAL THOUGHTS',
      '- <i>Lee</i> | <em>Internal Thoughts:</em> Stay.\n- <u>Jo</u> | Internal Thoughts: I left at 3.',
    ),
    section("GM'S NOTEBOOK", '- [T] Find 3 clues before dawn.'),
  ]
  assert.deepEqual(values(snapshot(rows.join(''))), [
    ['INTERNAL THOUGHTS', 'lee', 'thought', 'Stay.'],
    ['INTERNAL THOUGHTS', 'jo', 'thought', 'I left at 3.'],
    ["GM'S NOTEBOOK", '', 'note', 'Find 3 clues before dawn.'],
  ])
})

test('a filing suffix needs prior evidence that the information was recorded', () => {
  const recorded = 'Private tape growing, confessions now on file'
  assert.equal(recorded.slice(trackerSuffix(recorded)), ' now on file')
  for (const item of ['Recorded interviews', 'Tape growing, first-person confessions']) {
    const value = `${item} now on file`
    assert.equal(value.slice(0, trackerSuffix(value)), item)
  }
  const comma = 'The confession was recorded, now on file'
  assert.equal(comma.slice(trackerSuffix(comma)), ', now on file')
  for (const filed of [
    'Private tape recording, begging plus confession plus master now on file',
    'Private tape growing: rope session + sister-voice confessions + her mega-orgasm now on file',
    'Audio recorded, now logged',
    'Audio recorded, documented',
    'Audio recorded, archived',
    'Audio recorded, on record',
    'Audio recorded, duly noted',
  ])
    assert.ok(trackerSuffix(filed) >= 0, filed)
  for (const state of [
    'Permits now on file',
    'Recording device now on file',
    'Recorded now on file at city hall',
    'No tape now on file',
    'Statement recorded, permit now on file',
    'Tape growing, permit now on file',
    'No recorded interviews now on file',
  ]) {
    assert.equal(trackerSuffix(state), -1)
  }
})
