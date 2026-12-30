import assert from 'node:assert/strict'
import { test } from 'node:test'

import { IDE_CODES } from '../src/errors.js'
import {
  MAX_FILE_BYTES,
  globToRegExp,
  mapFsError,
  readTextVersioned,
  resolveInWorkspace,
  walkFiles,
} from '../src/files.js'
import { filePlatform, memoryFs } from './helpers.js'

test('globToRegExp keeps * and ? inside one segment and lets ** cross segments', () => {
  assert.ok(globToRegExp('*.ts').test('a.ts'))
  assert.ok(!globToRegExp('*.ts').test('x/a.ts'))
  assert.ok(globToRegExp('src/**/*.js').test('src/a.js'))
  assert.ok(globToRegExp('src/**/*.js').test('src/x/y.js'))
  assert.ok(!globToRegExp('src/**/*.js').test('src/a.ts'))
  assert.ok(globToRegExp('**/*.md').test('a.md'))
  assert.ok(globToRegExp('**/*.md').test('x/y.md'))
  assert.ok(globToRegExp('src/**').test('src/x/y'))
  assert.ok(globToRegExp('a?c').test('abc'))
  assert.ok(!globToRegExp('a?c').test('ac'))
  assert.ok(!globToRegExp('a?c').test('a/c'))
})

test('globToRegExp supports character classes and treats everything else literally', () => {
  assert.ok(globToRegExp('[ab]c').test('ac'))
  assert.ok(!globToRegExp('[ab]c').test('cc'))
  assert.ok(globToRegExp('[!a]b').test('cb'))
  assert.ok(!globToRegExp('[!a]b').test('ab'))
  assert.ok(globToRegExp('a.b').test('a.b'))
  assert.ok(!globToRegExp('a.b').test('axb'))
  assert.ok(globToRegExp('a+b(c)').test('a+b(c)'))
  assert.throws(() => globToRegExp('a[bc'), error => error.code === IDE_CODES.INVALID_ARGUMENT)
  assert.throws(() => globToRegExp(''), error => error.code === IDE_CODES.INVALID_ARGUMENT)
})

test('mapFsError translates provider codes and passes anything else through', () => {
  const cases = [
    ['FS_SANDBOX_DENIED', IDE_CODES.SANDBOX_DENIED],
    ['FS_STALE_VERSION', IDE_CODES.VERSION_CONFLICT],
    ['FS_NOT_FOUND', IDE_CODES.FILE_NOT_FOUND],
    ['FS_NOT_REGULAR_FILE', IDE_CODES.NOT_A_FILE],
    ['FS_NOT_DIRECTORY', IDE_CODES.NOT_A_DIRECTORY],
    ['FS_NOT_TEXT', IDE_CODES.NOT_TEXT_FILE],
    ['FS_TOO_LARGE', IDE_CODES.FILE_TOO_LARGE],
    ['FS_SAME_TARGET', IDE_CODES.INVALID_ARGUMENT],
    ['FS_ALREADY_EXISTS', IDE_CODES.FILE_EXISTS],
    ['FS_IO_ERROR', IDE_CODES.IO_ERROR],
  ]
  for (const [providerCode, expected] of cases) {
    const mapped = mapFsError(Object.assign(new Error('boom'), { name: 'FsError', code: providerCode }))
    assert.equal(mapped.code, expected, providerCode)
  }
  assert.equal(mapFsError(Object.assign(new Error('x'), { code: 'FS_NOT_OBSERVED' }), { createIntent: true }).code, IDE_CODES.FILE_EXISTS)
  assert.equal(mapFsError(Object.assign(new Error('x'), { code: 'FS_NOT_OBSERVED' })).code, IDE_CODES.VERSION_CONFLICT)

  const aborted = Object.assign(new Error('x'), { code: 'FS_ABORTED' })
  assert.equal(mapFsError(aborted), aborted)
  const foreign = new Error('plain')
  assert.equal(mapFsError(foreign), foreign)
  assert.equal(mapFsError('text'), 'text')
})

test('resolveInWorkspace accepts workspace paths and rejects escapes', async () => {
  const platform = filePlatform(memoryFs({ '/repo/src/a.js': 'x' }, { links: { '/repo/link': '/etc' } }))
  const inside = await resolveInWorkspace(platform, { workspace: '/repo', path: 'src/a.js' })
  assert.equal(inside.path, '/repo/src/a.js')

  const isOutside = error => error.code === IDE_CODES.PATH_OUTSIDE_WORKSPACE
  await assert.rejects(() => resolveInWorkspace(platform, { workspace: '/repo', path: '../etc/passwd' }), isOutside)
  await assert.rejects(() => resolveInWorkspace(platform, { workspace: '/repo', path: '/etc/passwd' }), isOutside)
  await assert.rejects(() => resolveInWorkspace(platform, { workspace: '/repo', path: 'link/passwd' }), isOutside)
  await assert.rejects(
    () => resolveInWorkspace(platform, { workspace: '/repo', path: '  ' }),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
})

test('readTextVersioned returns text with the version it was read at', async () => {
  const fs = memoryFs({ '/repo/a.js': 'one\ntwo\n' })
  const platform = filePlatform(fs)
  const { target } = await resolveInWorkspace(platform, { workspace: '/repo', path: 'a.js' })
  const read = await readTextVersioned(platform, { target })
  assert.equal(read.text, 'one\ntwo\n')
  assert.equal(read.version, fs.entry('/repo/a.js').version)
})

test('readTextVersioned refuses absent, non-regular and oversized targets', async () => {
  const fs = memoryFs({ '/repo/big.txt': 'x'.repeat(64), '/repo/dir/keep.txt': 'k' })
  const platform = filePlatform(fs)
  const resolve = path => resolveInWorkspace(platform, { workspace: '/repo', path })

  const absent = await resolve('missing.txt')
  await assert.rejects(
    () => readTextVersioned(platform, { target: absent.target }),
    error => error.code === IDE_CODES.FILE_NOT_FOUND,
  )

  const directory = await resolve('dir')
  await assert.rejects(
    () => readTextVersioned(platform, { target: directory.target }),
    error => error.code === IDE_CODES.NOT_A_FILE,
  )

  const big = await resolve('big.txt')
  await assert.rejects(
    () => readTextVersioned(platform, { target: big.target, maxBytes: 32 }),
    error => error.code === IDE_CODES.FILE_TOO_LARGE,
  )

  const exactFs = memoryFs({ '/repo/exact.txt': 'x'.repeat(32) })
  const exactPlatform = filePlatform(exactFs)
  const exact = await resolveInWorkspace(exactPlatform, { workspace: '/repo', path: 'exact.txt' })
  await assert.rejects(
    () => readTextVersioned(exactPlatform, { target: exact.target, maxBytes: 32 }),
    error => error.code === IDE_CODES.FILE_TOO_LARGE,
  )
  assert.ok(MAX_FILE_BYTES > 0)
})

test('readTextVersioned refuses a file that keeps changing', async () => {
  const fs = memoryFs({ '/repo/a.js': 'one\n' })
  const platform = filePlatform(fs)
  const { target } = await resolveInWorkspace(platform, { workspace: '/repo', path: 'a.js' })
  const originalStat = fs.stat
  let calls = 0
  fs.stat = async target2 => {
    calls += 1
    const info = await originalStat(target2)
    return info === undefined ? undefined : { ...info, version: `v${calls}` }
  }
  await assert.rejects(
    () => readTextVersioned(platform, { target }),
    error => error.code === IDE_CODES.VERSION_CONFLICT,
  )
})

test('walkFiles lists files, skips .git and reports its caps', async () => {
  const fs = memoryFs({
    '/repo/a.js': 'a',
    '/repo/src/b.js': 'b',
    '/repo/src/deep/c.js': 'c',
    '/repo/.git/config': 'x',
  })
  const platform = filePlatform(fs)
  const root = await fs.resolve('/repo')
  const walked = await walkFiles(platform, { root })
  assert.deepEqual(walked.files.map(file => file.rel).sort(), ['a.js', 'src/b.js', 'src/deep/c.js'])
  assert.equal(walked.truncated, false)

  const capped = await walkFiles(platform, { root, maxEntries: 2 })
  assert.equal(capped.truncated, true)
  assert.ok(capped.files.length <= 2)
})

test('walkFiles skips heavy build/dependency directories', async () => {
  const fs = memoryFs({
    '/repo/src/Main.java': 'class Main {}',
    '/repo/.env': 'PORT=8080',
    '/repo/node_modules/pkg/index.js': 'module.exports = 1',
    '/repo/service/target/classes/Main.class': 'bin',
    '/repo/.venv/lib/site.py': 'x = 1',
  })
  const platform = filePlatform(fs)
  const root = await fs.resolve('/repo')
  const walked = await walkFiles(platform, { root })
  assert.deepEqual(walked.files.map(file => file.rel).sort(), ['.env', 'src/Main.java'])
})

test('walkFiles never leaves the workspace through a symlinked directory', async () => {
  const fs = memoryFs({ '/repo/a.txt': 'a', '/outside/secret.txt': 's' })
  const fallback = fs.listDir
  let listedOutside = false
  fs.listDir = async target => {
    if (target.targetKey === '/repo') {
      return [
        { name: 'a.txt', type: 'file', target: { targetKey: '/repo/a.txt', displayPath: '/repo/a.txt' }, size: 1 },
        { name: 'link', type: 'directory', target: { targetKey: '/outside', displayPath: '/repo/link' } },
      ]
    }
    if (target.targetKey === '/outside') {
      listedOutside = true
      return [
        { name: 'secret.txt', type: 'file', target: { targetKey: '/outside/secret.txt', displayPath: '/repo/link/secret.txt' }, size: 1 },
      ]
    }
    return fallback(target)
  }
  const platform = filePlatform(fs)
  const root = await fs.resolve('/repo')
  const walked = await walkFiles(platform, { root })
  assert.deepEqual(walked.files.map(file => file.rel), ['a.txt'])
  assert.equal(listedOutside, false)
})
