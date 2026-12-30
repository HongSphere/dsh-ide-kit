import assert from 'node:assert/strict'
import { test } from 'node:test'

import { IDE_CODES, ideError } from '../src/errors.js'
import { createFileReadTools } from '../src/tools/file-read.js'
import { schemaViolations } from '../src/validate.js'
import { fakeExec, fakeRunner, filePlatform, gitResult, memoryFs } from './helpers.js'

const NUL = '\u0000'

/**
 * @param {readonly string[]} paths - paths git should report.
 * @returns {string} NUL-separated `ls-files` output.
 */
const lsFiles = paths => paths.map(path => `${path}${NUL}`).join('')

/**
 * A runner whose `ls-files` answer is `paths`, and whose `ls-files --deleted` answer is `deleted`.
 *
 * @param {readonly string[]} paths - candidate paths.
 * @param {readonly string[]} [deleted] - index entries deleted from the worktree.
 * @returns {object} the fake runner.
 */
const gitRunner = (paths, deleted = []) => fakeRunner(args => args.includes('--deleted')
  ? gitResult(lsFiles(deleted))
  : gitResult(lsFiles(paths)))


/**
 * @param {{ files?: Record<string, string>, binary?: readonly string[], runner: object, workspace?: string }} options - fixture.
 * @returns {{ fs: object, platform: object, tools: object[], runner: object }} the tools under test.
 */
function setup({ files = {}, binary, runner, workspace = '/repo' }) {
  const fs = memoryFs(files, { binary })
  const platform = filePlatform(fs, { workspace })
  return { fs, platform, tools: createFileReadTools({ platform, runner }), runner }
}

/**
 * @param {object[]} tools - tool definitions.
 * @param {string} name - tool name.
 * @returns {object} the tool.
 */
function toolNamed(tools, name) {
  const found = tools.find(tool => tool.name === name)
  assert.ok(found !== undefined, `missing tool ${name}`)
  return found
}

test('find lists git candidates and matches a file name pattern at any depth', async () => {
  const runner = gitRunner(['src/a.ts', 'src/b.js', 'README.md', 'docs/guide.md'])
  const { tools } = setup({ runner })
  const find = toolNamed(tools, 'dsh_ide_file_find')

  const result = await find.execute({ pattern: '*.ts' }, fakeExec())
  assert.equal(result.data.source, 'git')
  assert.deepEqual(result.data.files, ['src/a.ts'])
  assert.match(result.summary, /1 file\(s\) matching "\*\.ts" \(source: git\)/)

  const args = runner.calls[0].args
  assert.ok(args.includes('ls-files'))
  assert.ok(args.includes('--cached'))
  assert.ok(args.includes('--others'))
  assert.ok(args.includes('--exclude-standard'))
  assert.ok(args.includes('--no-optional-locks'))
})

test('find matches a path pattern and caps its result', async () => {
  const runner = gitRunner(['src/a.js', 'src/b.js', 'lib/c.js', 'src/d.ts'])
  const { tools } = setup({ runner })
  const find = toolNamed(tools, 'dsh_ide_file_find')

  const scoped = await find.execute({ pattern: 'src/*.js' }, fakeExec())
  assert.deepEqual(scoped.data.files, ['src/a.js', 'src/b.js'])

  const capped = await find.execute({ pattern: '**/*.js', limit: 2 }, fakeExec())
  assert.equal(capped.data.files.length, 2)
  assert.equal(capped.data.total, 3)
  assert.equal(capped.truncated, true)
  assert.match(capped.summary, /… and 1 more/)
})

test('find drops ignore filtering on request and reports an empty result', async () => {
  const runner = gitRunner([])
  const { tools } = setup({ runner })
  const find = toolNamed(tools, 'dsh_ide_file_find')

  const empty = await find.execute({ pattern: '*' }, fakeExec())
  assert.match(empty.summary, /no matching file/)
  assert.deepEqual(empty.data.files, [])

  await find.execute({ pattern: '*', include_ignored: true }, fakeExec())
  const ignoredArgs = runner.calls.findLast(call => call.args.includes('--others')).args
  assert.ok(!ignoredArgs.includes('--exclude-standard'))
  assert.ok(ignoredArgs.includes('--exclude=node_modules/'))
  assert.ok(ignoredArgs.includes('--exclude=target/'))
})

test('find falls back to a bounded walk outside a repository', async () => {
  const runner = fakeRunner(() => gitResult('', { code: 128, stderr: 'fatal: not a git repository' }))
  const { tools } = setup({
    runner,
    files: { '/repo/a.js': '', '/repo/src/b.js': '', '/repo/.git/config': '' },
  })
  const result = await toolNamed(tools, 'dsh_ide_file_find').execute({ pattern: '**/*.js' }, fakeExec())
  assert.equal(result.data.source, 'walk')
  assert.deepEqual(result.data.files, ['a.js', 'src/b.js'])
})

test('find scopes to a directory, accepts a single file and refuses an absolute path', async () => {
  const runner = gitRunner(['a.js', 'src/b.js'])
  const { tools } = setup({ runner, files: { '/repo/a.js': '', '/repo/src/b.js': '' } })
  const find = toolNamed(tools, 'dsh_ide_file_find')

  const scoped = await find.execute({ pattern: '*.js', path: 'src' }, fakeExec())
  assert.deepEqual(scoped.data.files, ['src/b.js'])
  assert.equal(scoped.data.path, 'src')

  const single = await find.execute({ pattern: '*.js', path: 'a.js' }, fakeExec())
  assert.deepEqual(single.data.files, ['a.js'])
  assert.equal(single.data.source, 'path')

  await assert.rejects(
    () => find.execute({ pattern: '*', path: '/etc' }, fakeExec()),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
})

test('search renders exactly one marked line per reported match', async () => {
  const { tools } = setup({
    runner: gitRunner(['a.txt', 'b.txt']),
    files: { '/repo/a.txt': `needle\n${'x\n'.repeat(5)}needle\n`, '/repo/b.txt': 'z\nneedle\n' },
  })
  const result = await toolNamed(tools, 'dsh_ide_file_search').execute({ pattern: 'needle' }, fakeExec())
  assert.equal(result.data.matches.length, 3)
  const marked = result.summary.split('\n').filter(line => line.startsWith('> '))
  assert.equal(marked.length, 3, 'every reported match must be rendered exactly once')
  assert.match(result.summary, /…/, 'a gap marker separates non-adjacent matches in one file')
  assert.match(result.summary, /\(source: git\)/)
})

test('search normalizes CRLF so no carriage return leaks into a match', async () => {
  const { tools } = setup({
    runner: gitRunner(['win.txt']),
    files: { '/repo/win.txt': 'alpha\r\nbeta\r\n' },
  })
  const result = await toolNamed(tools, 'dsh_ide_file_search').execute({ pattern: 'beta' }, fakeExec())
  assert.deepEqual(result.data.matches, [{ path: 'win.txt', line: 2, text: 'beta' }])
  assert.ok(!result.summary.includes('\r'), 'the rendered match must not carry a carriage return')
})

test('search accepts a single file as its path', async () => {
  const { tools } = setup({
    runner: gitRunner(['a.js', 'b.js']),
    files: { '/repo/a.js': 'one\nneedle here\n', '/repo/b.js': 'needle\n' },
  })
  const result = await toolNamed(tools, 'dsh_ide_file_search').execute({ pattern: 'needle', path: 'a.js' }, fakeExec())
  assert.equal(result.data.source, 'path')
  assert.deepEqual(result.data.matches, [{ path: 'a.js', line: 2, text: 'needle here' }])
  assert.equal(result.data.files_scanned, 1)
})

test('find and search fall back to a bounded walk when git is unavailable', async () => {
  const missingGit = fakeRunner(() => {
    throw ideError(IDE_CODES.GIT_NOT_FOUND, 'git is not installed')
  })
  const { tools } = setup({
    runner: missingGit,
    files: { '/repo/a.txt': 'alpha\nbeta\n', '/repo/b.js': 'beta\n' },
  })

  const found = await toolNamed(tools, 'dsh_ide_file_find').execute({ pattern: '*.txt' }, fakeExec())
  assert.equal(found.data.source, 'walk')
  assert.deepEqual(found.data.files, ['a.txt'])

  const searched = await toolNamed(tools, 'dsh_ide_file_search').execute({ pattern: 'beta' }, fakeExec())
  assert.equal(searched.data.source, 'walk')
  assert.deepEqual(searched.data.matches.map(match => match.path), ['a.txt', 'b.js'])

  const broken = fakeRunner(() => {
    throw ideError(IDE_CODES.GIT_FAILED, 'unexpected failure')
  })
  const { tools: brokenTools } = setup({ runner: broken })
  await assert.rejects(
    () => toolNamed(brokenTools, 'dsh_ide_file_find').execute({ pattern: '*' }, fakeExec()),
    error => error.code === IDE_CODES.GIT_FAILED,
  )
})

test('search returns matches with line numbers and context', async () => {
  const runner = gitRunner(['a.js', 'b.js'])
  const { tools } = setup({
    runner,
    files: { '/repo/a.js': 'one\nneedle here\nthree\n', '/repo/b.js': 'nothing\n' },
  })
  const search = toolNamed(tools, 'dsh_ide_file_search')

  const result = await search.execute({ pattern: 'needle', context: 1 }, fakeExec())
  assert.deepEqual(result.data.matches, [{ path: 'a.js', line: 2, text: 'needle here' }])
  assert.match(result.summary, /1 match\(es\) for \/needle\/ in 2 file\(s\)/)
  assert.match(result.summary, /a\.js\n {2}1: one\n> 2: needle here\n {2}3: three/)
  assert.deepEqual(schemaViolations(search.output.schema, result), [])
})

test('search honours include, case-insensitivity, limit and binary files', async () => {
  const runner = gitRunner(['a.txt', 'b.bin', 'c.txt'])
  const { tools } = setup({
    runner,
    files: { '/repo/a.txt': 'x\ny\n', '/repo/b.bin': 'needle\n', '/repo/c.txt': 'NEEDLE\nneedle\n' },
    binary: ['/repo/b.bin'],
  })
  const search = toolNamed(tools, 'dsh_ide_file_search')

  const insensitive = await search.execute({ pattern: 'needle', case_insensitive: true, include: '*.txt' }, fakeExec())
  assert.deepEqual(insensitive.data.matches.map(match => match.path), ['c.txt', 'c.txt'])
  assert.deepEqual(insensitive.data.matches.map(match => match.line), [1, 2])
  assert.equal(insensitive.data.skipped.binary, 0)

  const all = await search.execute({ pattern: 'needle' }, fakeExec())
  assert.deepEqual(all.data.matches.map(match => match.path), ['c.txt'])
  assert.equal(all.data.skipped.binary, 1)
  assert.match(all.summary, /skipped 1 binary file\(s\)/)

  const exact = await search.execute({ pattern: 'needle', limit: 1 }, fakeExec())
  assert.equal(exact.data.matches.length, 1)
  assert.equal(exact.truncated, false, 'nothing was omitted, so no truncation may be reported')

  const many = setup({
    runner: gitRunner(['a.txt', 'b.txt']),
    files: { '/repo/a.txt': 'needle\n', '/repo/b.txt': 'needle\n' },
  })
  const capped = await toolNamed(many.tools, 'dsh_ide_file_search').execute({ pattern: 'needle', limit: 1 }, fakeExec())
  assert.equal(capped.data.matches.length, 1)
  assert.equal(capped.truncated, true)
  assert.match(capped.summary, /output truncated/)
})

test('search rejects an invalid regular expression and an unusable include glob', async () => {
  const runner = gitRunner([])
  const { tools } = setup({ runner })
  const search = toolNamed(tools, 'dsh_ide_file_search')
  await assert.rejects(
    () => search.execute({ pattern: '(' }, fakeExec()),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
  await assert.rejects(
    () => search.execute({ pattern: 'x', include: 'a[bc' }, fakeExec()),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
})

test('search refuses a pattern that can take exponential time', async () => {
  const { tools } = setup({ runner: fakeRunner(() => gitResult('')) })
  const search = toolNamed(tools, 'dsh_ide_file_search')
  for (const pattern of ['(a+)+', '(a|aa)+', '(.*)*']) {
    await assert.rejects(
      () => search.execute({ pattern }, fakeExec()),
      error => error.code === IDE_CODES.INVALID_ARGUMENT && error.message.includes('exponential'),
      `expected rejection for ${pattern}`,
    )
  }
})

test('search skips over-long lines and reports how many', async () => {
  const long = `${'x'.repeat(9000)}\nneedle\n`
  const { tools } = setup({
    runner: gitRunner(['a.txt']),
    files: { '/repo/a.txt': long },
  })
  const result = await toolNamed(tools, 'dsh_ide_file_search').execute({ pattern: 'needle' }, fakeExec())
  assert.deepEqual(result.data.matches.map(match => match.line), [2])
  assert.equal(result.data.skipped.long_lines, 1)
  assert.match(result.summary, /skipped 1 line\(s\) longer than 8192 characters/)
})

test('find drops index entries whose file was deleted from the worktree', async () => {
  const runner = fakeRunner(args => args.includes('--deleted')
    ? gitResult(lsFiles(['gone.txt']))
    : gitResult(lsFiles(['keep.txt', 'gone.txt'])))
  const { tools } = setup({ runner })
  const result = await toolNamed(tools, 'dsh_ide_file_find').execute({ pattern: '*.txt' }, fakeExec())
  assert.deepEqual(result.data.files, ['keep.txt'])
})

test('search is not marked truncated when the limit is met and no further match exists', async () => {
  const { tools } = setup({
    runner: gitRunner(['a.txt', 'b.txt', 'c.txt']),
    files: { '/repo/a.txt': 'needle\n', '/repo/b.txt': 'nothing\n', '/repo/c.txt': 'nothing here\n' },
  })
  const result = await toolNamed(tools, 'dsh_ide_file_search').execute({ pattern: 'needle', limit: 1 }, fakeExec())
  assert.equal(result.data.matches.length, 1)
  assert.equal(result.truncated, false)
  assert.doesNotMatch(result.summary, /output truncated/)
})

test('every file read tool declares a lossless schema, an output contract and a timeout', () => {
  const { tools } = setup({ runner: fakeRunner(() => gitResult('')) })
  assert.deepEqual(tools.map(tool => tool.name), ['dsh_ide_file_find', 'dsh_ide_file_search'])

  for (const tool of tools) {
    assert.ok(tool.description.length > 40)
    assert.equal(tool.parameters.type, 'object')
    assert.deepEqual(JSON.parse(JSON.stringify(tool.parameters)), tool.parameters)
    assert.equal(tool.output.schema.type, 'object')
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(tool.isConcurrencySafe(), true)
    assert.ok(tool.timeoutMs > 0)
  }
})
