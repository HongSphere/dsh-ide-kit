import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  LOG_FORMAT,
  parseLogRecords,
  parseStatusV2,
  summarizeStatus,
} from '../src/git-parse.js'

const NUL = '\u0000'
const RS = '\u001e'
const US = '\u001f'

const statusText = parts => parts.map(part => `${part}${NUL}`).join('')
const logRecord = fields => `${RS}${fields.join(US)}\n`

test('parseStatusV2 reads branch headers and every entry kind', () => {
  const parsed = parseStatusV2(statusText([
    '# branch.oid 1234567890abcdef',
    '# branch.head main',
    '# branch.upstream origin/main',
    '# branch.ab +2 -1',
    '1 M. N... 100644 100644 100644 aaa bbb src/a.js',
    '2 R. N... 100644 100644 100644 aaa bbb R100 new name.js',
    'old name.js',
    'u UU N... 100644 100644 100644 100644 aaa bbb ccc src/conflict.js',
    '? untracked.txt',
    '! ignored.log',
  ]))

  assert.equal(parsed.truncated, false)
  assert.deepEqual(parsed.branch, {
    oid: '1234567890abcdef',
    head: 'main',
    detached: false,
    upstream: 'origin/main',
    ahead: 2,
    behind: 1,
  })
  assert.deepEqual(
    parsed.entries.map(entry => [entry.kind, entry.xy, entry.path, entry.origPath]),
    [
      ['ordinary', 'M.', 'src/a.js', undefined],
      ['rename', 'R.', 'new name.js', 'old name.js'],
      ['unmerged', 'UU', 'src/conflict.js', undefined],
      ['untracked', '??', 'untracked.txt', undefined],
      ['ignored', '!!', 'ignored.log', undefined],
    ],
  )
})

test('parseStatusV2 reads a detached head and an unborn branch', () => {
  const detached = parseStatusV2(statusText(['# branch.oid abc', '# branch.head (detached)']))
  assert.equal(detached.branch.detached, true)
  assert.equal(detached.branch.head, null)

  const unborn = parseStatusV2(statusText(['# branch.oid (initial)', '# branch.head main']))
  assert.equal(unborn.branch.oid, null)
  assert.equal(unborn.branch.head, 'main')
})

test('parseStatusV2 drops a partial tail and marks truncation', () => {
  const complete = statusText(['# branch.head main', '1 M. N... 100644 100644 100644 aaa bbb src/a.js'])
  const parsed = parseStatusV2(`${complete}1 M. N... 100644 1006`)
  assert.equal(parsed.truncated, true)
  assert.equal(parsed.entries.length, 1)
})

test('parseStatusV2 accepts newline-separated headers', () => {
  const text = `# branch.oid abc\n# branch.head main\n# branch.ab +1 -0${NUL}? x.txt${NUL}`
  const parsed = parseStatusV2(text)
  assert.equal(parsed.branch.head, 'main')
  assert.equal(parsed.branch.ahead, 1)
  assert.deepEqual(parsed.entries.map(entry => entry.path), ['x.txt'])
})

test('summarizeStatus groups paths', () => {
  const parsed = parseStatusV2(statusText([
    '1 M. N... 100644 100644 100644 aaa bbb staged.js',
    '1 .M N... 100644 100644 100644 aaa bbb unstaged.js',
    '1 MM N... 100644 100644 100644 aaa bbb both.js',
    'u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.js',
    '? new.txt',
    '! skip.log',
  ]))
  assert.deepEqual(summarizeStatus(parsed), {
    staged: ['staged.js', 'both.js'],
    unstaged: ['unstaged.js', 'both.js'],
    untracked: ['new.txt'],
    ignored: ['skip.log'],
    conflicts: ['conflict.js'],
  })
})

test('parseLogRecords reads every field', () => {
  const sha = 'a'.repeat(40)
  const parents = `${'b'.repeat(40)} ${'c'.repeat(40)}`
  const [record] = parseLogRecords(logRecord([
    sha, 'aaaaaaa', 'Alice', 'alice@example.com', '2026-01-01T10:00:00+08:00',
    'Alice', 'alice@example.com', '2026-01-01T10:05:00+08:00', parents,
    'Fix the thing', 'Body line 1\nBody line 2',
  ]))

  assert.deepEqual(record, {
    sha,
    shortSha: 'aaaaaaa',
    authorName: 'Alice',
    authorEmail: 'alice@example.com',
    authorDate: '2026-01-01T10:00:00+08:00',
    committerName: 'Alice',
    committerEmail: 'alice@example.com',
    committerDate: '2026-01-01T10:05:00+08:00',
    parents: ['b'.repeat(40), 'c'.repeat(40)],
    subject: 'Fix the thing',
    body: 'Body line 1\nBody line 2',
  })
})

test('parseLogRecords handles a root commit and skips a truncated tail', () => {
  const root = logRecord([
    'a'.repeat(40), 'aaaaaaa', 'A', 'a@x', 'd1', 'A', 'a@x', 'd1', '', 'Root', '',
  ])
  const partial = `${RS}${'b'.repeat(40)}${US}bbbbbbb`
  const records = parseLogRecords(root + partial, { truncated: true })

  assert.equal(records.length, 1)
  assert.deepEqual(records[0].parents, [])
  assert.equal(records[0].body, '')
})

test('LOG_FORMAT declares eleven fields per record', () => {
  const fields = LOG_FORMAT.split('%x1f')
  assert.equal(fields.length, 11)
  assert.ok(fields[0].startsWith('%x1e'))
})
