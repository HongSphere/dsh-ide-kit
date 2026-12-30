import assert from 'node:assert/strict'
import { test } from 'node:test'

import { IDE_CODES } from '../src/errors.js'
import { createGitReadTools } from '../src/tools/git-read.js'
import { schemaViolations } from '../src/validate.js'
import { fakeExec, fakePlatform, gitResult, repoRunner } from './helpers.js'

const NUL = '\u0000'
const RS = '\u001e'
const US = '\u001f'

const statusText = parts => parts.map(part => `${part}${NUL}`).join('')
const logRecord = fields => `${RS}${fields.join(US)}\n`
const isInvalid = error => error.code === IDE_CODES.INVALID_ARGUMENT

/**
 * @param {(args: string[], options: object) => object} other - answer for non-discovery commands.
 * @param {{ workspace?: string, existing?: readonly string[] }} [platformOptions] - platform overrides.
 * @returns {{ tools: object[], runner: object, platform: object }} the tools under test.
 */
function setup(other, platformOptions = {}) {
  const runner = repoRunner({ other })
  const platform = fakePlatform(platformOptions)
  return { tools: createGitReadTools({ platform, runner }), runner, platform }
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

test('status summarizes branch, groups, operation and write access', async () => {
  const { tools } = setup(() => gitResult(statusText([
    '# branch.oid 1234567890abcdef',
    '# branch.head main',
    '# branch.upstream origin/main',
    '# branch.ab +2 -1',
    '1 M. N... 100644 100644 100644 aaa bbb src/a.js',
    '1 .M N... 100644 100644 100644 aaa bbb src/b.js',
    '? new.txt',
    'u UU N... 100644 100644 100644 100644 aaa bbb ccc src/conflict.js',
  ])), { existing: ['/repo/.git/MERGE_HEAD'] })

  const result = await toolNamed(tools, 'dsh_ide_git_status').execute({}, fakeExec())

  assert.equal(result.ok, true)
  assert.match(result.summary, /repository: \/repo/)
  assert.match(result.summary, /branch: main \(upstream origin\/main, ahead 2, behind 1\)/)
  assert.match(result.summary, /operation: merge in progress/)
  assert.match(result.summary, /staged \(1\):\n {2}src\/a\.js/)
  assert.match(result.summary, /unstaged \(1\):\n {2}src\/b\.js/)
  assert.match(result.summary, /untracked \(1\):\n {2}new\.txt/)
  assert.match(result.summary, /conflicts \(1\):\n {2}src\/conflict\.js/)
  assert.match(result.summary, /write scope: the repository root is the session workspace \(git write tools would apply here\)/)
  assert.equal(result.data.writeAllowed, true)
  assert.deepEqual(result.data.conflicts, ['src/conflict.js'])
  assert.deepEqual(result.data.operation, { merging: true, rebasing: false, cherryPicking: false, reverting: false })
  assert.deepEqual(schemaViolations(toolNamed(tools, 'dsh_ide_git_status').output.schema, result), [])
})

test('status asks git for porcelain v2 and lists ignored files only on request', async () => {
  const { tools, runner } = setup(() => gitResult(''))
  const status = toolNamed(tools, 'dsh_ide_git_status')

  await status.execute({}, fakeExec())
  let args = runner.calls.at(-1).args
  assert.ok(args.includes('--porcelain=v2'))
  assert.ok(args.includes('-z'))
  assert.ok(args.includes('--branch'))
  assert.ok(args.includes('--no-optional-locks'))
  assert.ok(!args.includes('--ignored'))

  await status.execute({ include_ignored: true }, fakeExec())
  args = runner.calls.at(-1).args
  assert.ok(args.includes('--ignored'))
})

test('status refuses write access when the repository root is above the workspace', async () => {
  const { tools } = setup(() => gitResult(''), { workspace: '/repo/packages/x' })
  const result = await toolNamed(tools, 'dsh_ide_git_status').execute({}, fakeExec())
  assert.match(result.summary, /write scope: the repository root is above the session workspace \(git write tools would be refused here\)/)
  assert.equal(result.data.writeAllowed, false)
})

test('status caps a long list and reports truncation', async () => {
  const entries = Array.from({ length: 150 }, (_unused, index) => `? file-${index}.txt`)
  const { tools } = setup(() => gitResult(statusText(entries)))
  const result = await toolNamed(tools, 'dsh_ide_git_status').execute({}, fakeExec())
  assert.match(result.summary, /untracked \(150\)/)
  assert.match(result.summary, /… and 50 more/)
  assert.equal(result.truncated, true)
  assert.equal(result.data.untracked.length, 150)
})

test('log lists commits and pages with skip', async () => {
  const text = logRecord([
    'a'.repeat(40), 'aaaaaaa', 'Alice', 'alice@example.com', '2026-01-02T00:00:00+08:00',
    'Alice', 'alice@example.com', '2026-01-02T00:00:00+08:00', '', 'Second', '',
  ]) + logRecord([
    'b'.repeat(40), 'bbbbbbb', 'Bob', 'bob@example.com', '2026-01-01T00:00:00+08:00',
    'Bob', 'bob@example.com', '2026-01-01T00:00:00+08:00', '', 'First', '',
  ])
  const { tools, runner } = setup(() => gitResult(text))
  const result = await toolNamed(tools, 'dsh_ide_git_log').execute({ limit: 2, skip: 4, paths: ['src/a.js'] }, fakeExec())

  const args = runner.calls.at(-1).args
  assert.ok(args.includes('--max-count=2'))
  assert.ok(args.includes('--skip=4'))
  assert.ok(args.includes('--no-ext-diff'))
  assert.deepEqual(args.slice(-2), ['--', ':(top,literal)src/a.js'])

  assert.equal(result.data.commits.length, 2)
  assert.match(result.summary, /log HEAD — 2 commit\(s\), skip 4/)
  assert.match(result.summary, /aaaaaaa 2026-01-02T00:00:00\+08:00 Alice {2}Second/)
  assert.deepEqual(schemaViolations(toolNamed(tools, 'dsh_ide_git_log').output.schema, result), [])
})

test('log names the parents of a merge commit only', async () => {
  const merge = logRecord([
    'c'.repeat(40), 'ccccccc', 'Carol', 'carol@example.com', '2026-01-03T00:00:00+08:00',
    'Carol', 'carol@example.com', '2026-01-03T00:00:00+08:00', `${'a'.repeat(40)} ${'b'.repeat(40)}`,
    'Merge branch side', '',
  ])
  const plain = logRecord([
    'a'.repeat(40), 'aaaaaaa', 'Alice', 'alice@example.com', '2026-01-02T00:00:00+08:00',
    'Alice', 'alice@example.com', '2026-01-02T00:00:00+08:00', 'b'.repeat(40), 'Plain', '',
  ])
  const { tools } = setup(() => gitResult(merge + plain))
  const result = await toolNamed(tools, 'dsh_ide_git_log').execute({}, fakeExec())

  assert.match(result.summary, /ccccccc 2026-01-03T00:00:00\+08:00 Carol {2}Merge branch side {2}\[merge: aaaaaaa bbbbbbb\]/)
  assert.match(result.summary, /aaaaaaa 2026-01-02T00:00:00\+08:00 Alice {2}Plain$/)
  const plainLine = result.summary.split('\n').find(line => line.includes('Plain'))
  assert.ok(plainLine !== undefined && !plainLine.includes('[merge:'), 'a single-parent commit must not be marked as a merge')
  assert.equal(result.data.commits[0].parents.length, 2)
})

test('log reports an empty repository instead of failing', async () => {
  const { tools } = setup(() => gitResult('', {
    code: 128,
    stderr: "fatal: your current branch 'main' does not have any commits yet",
  }))
  const result = await toolNamed(tools, 'dsh_ide_git_log').execute({}, fakeExec())
  assert.match(result.summary, /no commits yet/)
  assert.deepEqual(result.data.commits, [])
})

test('log surfaces an unexpected git failure', async () => {
  const { tools } = setup(() => gitResult('', { code: 128, stderr: 'fatal: bad object deadbeef' }))
  await assert.rejects(
    () => toolNamed(tools, 'dsh_ide_git_log').execute({}, fakeExec()),
    error => error.code === IDE_CODES.GIT_FAILED,
  )
})

test('log tells an unknown ref apart from a repository with no commits', async () => {
  const { tools } = setup(args => {
    if (args.includes('--verify')) return gitResult('abc1234\n')
    if (args.includes('log')) {
      return gitResult('', {
        code: 128,
        stderr: "fatal: ambiguous argument 'nope': unknown revision or path not in the working tree.",
      })
    }
    return gitResult('')
  })
  await assert.rejects(
    () => toolNamed(tools, 'dsh_ide_git_log').execute({ ref: 'nope' }, fakeExec()),
    error => error.code === IDE_CODES.GIT_UNKNOWN_REF,
  )
})

test('tools need an agent session and the working-directory service', async () => {
  const { tools } = setup(() => gitResult(''))
  await assert.rejects(
    () => toolNamed(tools, 'dsh_ide_git_status').execute({}, { signal: undefined }),
    error => error.code === IDE_CODES.CONTEXT_UNAVAILABLE,
  )

  const withoutDirectory = createGitReadTools({ platform: { fs: fakePlatform().fs }, runner: repoRunner() })
  await assert.rejects(
    () => toolNamed(withoutDirectory, 'dsh_ide_git_status').execute({}, fakeExec()),
    error => error.code === IDE_CODES.CAPABILITY_UNAVAILABLE,
  )
})

test('a missing repository is reported as IDE_NOT_A_REPOSITORY', async () => {
  const { tools } = setup(() => gitResult(''))
  const runner = repoRunner()
  runner.run = async () => gitResult('', { code: 128, stderr: 'fatal: not a git repository' })
  const isolated = createGitReadTools({ platform: fakePlatform(), runner })
  await assert.rejects(
    () => toolNamed(isolated, 'dsh_ide_git_status').execute({}, fakeExec()),
    error => error.code === IDE_CODES.NOT_A_REPOSITORY,
  )
  assert.equal(tools.length, 2)
})

test('every tool declares a lossless schema, an output contract and a timeout', () => {
  const { tools } = setup(() => gitResult(''))
  assert.deepEqual(tools.map(tool => tool.name), ['dsh_ide_git_status', 'dsh_ide_git_log'])

  for (const tool of tools) {
    assert.ok(tool.description.length > 40)
    assert.equal(tool.parameters.type, 'object')
    assert.deepEqual(JSON.parse(JSON.stringify(tool.parameters)), tool.parameters)
    assert.equal(tool.output.schema.type, 'object')
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(tool.isConcurrencySafe(), true)
    assert.ok(tool.timeoutMs > 0)

    const rendered = tool.output.render({}, { ok: true, summary: 'x', truncated: true, data: {} })
    assert.equal(rendered.length, 1)
    assert.equal(rendered[0].type, 'text')
    assert.match(rendered[0].text, /truncated/)
  }
})
