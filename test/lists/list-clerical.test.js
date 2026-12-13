import { packCases, readCaseRows } from './harness.js'

const rows = readCaseRows('clerical', { patterns: 3, 'trap-exact': 2, extra: 3 })

packCases('clerical', rows)
