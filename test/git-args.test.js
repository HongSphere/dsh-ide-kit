import assert from 'node:assert/strict'
import { test } from 'node:test'

import { IDE_CODES } from '../src/errors.js'
import {
  MUTATING_GLOBAL,
  READ_ONLY_GLOBAL,
  assertBranchName,
  assertRef,
  assertRepoPath,
  assertRepoPaths,
  gitArgv,
  pathspecArgs,
} from '../src/git-args.js'

const isInvalid = error => error.code === IDE_CODES.INVALID_ARGUMENT

test('assertRef accepts plain refs and revision walks', () => {
  for (const ref of ['HEAD', 'main', 'feature/x', 'v1.2.3', 'abc1234', 'HEAD~2', 'main^', 'release/2026.01']) {
    assert.equal(assertRef(ref), ref)
  }
})

test('assertRef rejects option injection and malformed refs', () => {
  for (const ref of ['--upload-pack=touch', '-x', 'a..b', 'a//b', 'a/', 'a.lock', 'a b', 'a~x', 'a@{1}', '', 42, null]) {
    assert.throws(() => assertRef(ref), isInvalid, `expected rejection for ${String(ref)}`)
  }
})

test('assertRepoPath keeps relative paths and rejects escapes', () => {
  assert.equal(assertRepoPath('src/a.js'), 'src/a.js')
  assert.equal(assertRepoPath('a b/c.txt'), 'a b/c.txt')
  for (const value of ['/etc/passwd', '../x', 'a/../../b', '-rf', '--flag', '', '  ', 'C:\\x', 'a\u0000b']) {
    assert.throws(() => assertRepoPath(value), isInvalid, `expected rejection for ${JSON.stringify(value)}`)
  }
})

test('assertRepoPaths defaults to an empty list', () => {
  assert.deepEqual(assertRepoPaths(undefined), [])
  assert.deepEqual(assertRepoPaths(['a', 'b']), ['a', 'b'])
  assert.throws(() => assertRepoPaths('a'), isInvalid)
})

test('assertBranchName accepts plain branch names and rejects the rest', () => {
  for (const name of ['main', 'feature/x', 'release-2026.01', 'a_b']) {
    assert.equal(assertBranchName(name), name)
  }
  for (const name of ['--force', '-d', 'HEAD', 'a..b', 'a//b', 'a/', 'a.lock', 'a b', 'a@{1}', 'a~1', '', 42]) {
    assert.throws(() => assertBranchName(name), isInvalid, `expected rejection for ${String(name)}`)
  }
})

test('pathspecArgs marks paths literal and separates them from options', () => {
  assert.deepEqual(pathspecArgs([]), [])
  assert.deepEqual(pathspecArgs(['src/a.js', 'b*.txt']), ['--', ':(top,literal)src/a.js', ':(top,literal)b*.txt'])
})

test('gitArgv prefixes read-only and mutating globals', () => {
  const read = gitArgv(['status'])
  assert.deepEqual(read, [...READ_ONLY_GLOBAL, 'status'])
  assert.ok(read.includes('--no-optional-locks'))
  assert.ok(read.includes('core.fsmonitor=false'))

  const write = gitArgv(['commit'], { readOnly: false })
  assert.deepEqual(write, [...MUTATING_GLOBAL, 'commit'])
  assert.ok(!write.includes('--no-optional-locks'))
  assert.ok(write.includes('core.fsmonitor=false'))
})
