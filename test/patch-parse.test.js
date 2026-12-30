import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

test('unified patch parsing preserves hunks and file headers for the host diff renderer', () => {
  // Load the client in a VM and expose parseUnifiedPatch through the factory's
  // exported helpers (the panel itself keeps them private). This test evaluates
  // the parser in isolation so diff display regressions cannot hide.
  const marker = 'function parseUnifiedPatch(patch) {'
  const start = source.indexOf(marker)
  assert.ok(start >= 0)
  const end = source.indexOf('    // ── diff', start)
  assert.ok(end > start)
  const fnSource = source.slice(start, end)
  const sandbox = {}
  vm.runInNewContext(fnSource + '\nthis.parseUnifiedPatch = parseUnifiedPatch;', sandbox)
  const parse = sandbox.parseUnifiedPatch

  const patch = [
    'diff --git a/README.md b/README.md',
    'index abc..def 100644',
    '--- a/README.md',
    '+++ b/README.md',
    '@@ -1,3 +1,3 @@',
    ' one',
    '-two',
    '+TWO',
    ' three',
    '',
  ].join('\n')
  const diffs = parse(patch)
  assert.equal(diffs.length, 1)
  assert.equal(diffs[0].path, 'README.md')
  assert.equal(diffs[0].oldText, 'one\ntwo\nthree')
  assert.equal(diffs[0].newText, 'one\nTWO\nthree')

  const newFile = [
    'diff --git a/new.txt b/new.txt',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/new.txt',
    '@@ -0,0 +1,2 @@',
    '+alpha',
    '+beta',
    '',
  ].join('\n')
  const created = parse(newFile)
  assert.equal(created.length, 1)
  assert.equal(created[0].oldText, '')
  assert.equal(created[0].newText, 'alpha\nbeta')

  const multi = [
    'diff --git a/a.txt b/a.txt',
    '--- a/a.txt',
    '+++ b/a.txt',
    '@@ -1 +1 @@',
    '-x',
    '+X',
    '@@ -10 +10 @@',
    '-y',
    '+Y',
  ].join('\n')
  const hunks = parse(multi)
  assert.equal(hunks.length, 2)
  assert.equal(hunks[0].path, 'a.txt')
  assert.equal(hunks[1].path, 'a.txt')

  const deleted = [
    'diff --git a/gone.txt b/gone.txt',
    'deleted file mode 100644',
    '--- a/gone.txt',
    '+++ /dev/null',
    '@@ -1,2 +0,0 @@',
    '-old1',
    '-old2',
    '',
  ].join('\n')
  const removed = parse(deleted)
  assert.equal(removed.length, 1)
  assert.equal(removed[0].path, 'gone.txt')
  assert.equal(removed[0].oldText, 'old1\nold2')
  assert.equal(removed[0].newText, '')

  const mixed = [
    'diff --git a/keep.txt b/keep.txt',
    '--- a/keep.txt',
    '+++ b/keep.txt',
    '@@ -1 +1 @@',
    '-a',
    '+b',
    'diff --git a/drop.txt b/drop.txt',
    'deleted file mode 100644',
    '--- a/drop.txt',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-bye',
  ].join('\n')
  const both = parse(mixed)
  assert.equal(both.length, 2)
  assert.equal(both[0].path, 'keep.txt')
  assert.equal(both[1].path, 'drop.txt')
  assert.equal(both[1].oldText, 'bye')
  assert.equal(both[1].newText, '')

  // Windows CRLF patch headers and lines must not leave trailing carriage returns.
  const crlfDeleted = [
    'diff --git a/win.txt b/win.txt',
    'deleted file mode 100644',
    '--- a/win.txt',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-hello',
    '',
  ].join('\r\n')
  const winParsed = parse(crlfDeleted)
  assert.equal(winParsed.length, 1)
  assert.equal(winParsed[0].path, 'win.txt')
  assert.equal(winParsed[0].oldText, 'hello')
})
