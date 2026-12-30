import assert from 'node:assert/strict'
import { test } from 'node:test'

import { IDE_CODES, gitFailure } from '../src/errors.js'
import { createGitWriteTools } from '../src/tools/git-write.js'
import { schemaViolations } from '../src/validate.js'
import { fakeApproval, gitResult, memoryFs } from './helpers.js'

const NUL = '\u0000'
const TAB = '\t'

const statusText = parts => parts.map(part => `${part}${NUL}`).join('')

/**
 * @param {{ head?: string, status?: string, branches?: string, commands?: Record<string, object | Function> }} [responses] - canned answers.
 * @returns {{ calls: Array<{ args: string[], options: object }>, run: Function, runOk: Function }} a runner that answers discovery itself.
 */
function runnerFor(responses = {}) {
  /** @type {Array<{ args: string[], options: object }>} */
  const calls = []
  const run = async (args, options = {}) => {
    calls.push({ args, options })
    if (args.includes('--show-toplevel')) return gitResult('/repo\n')
    if (args.includes('--is-inside-work-tree')) return gitResult('true\n')
    if (args.includes('--absolute-git-dir')) return gitResult('/repo/.git\n')
    if (args.includes('--short')) return gitResult(responses.head ?? 'abc1234\n')
    if (args.includes('status')) return gitResult(responses.status ?? statusText(['# branch.oid abcdef', '# branch.head main']))
    if (args.includes('for-each-ref')) return gitResult(responses.branches ?? '')
    const command = args.find(arg => ['add', 'restore', 'commit', 'branch', 'switch', 'merge'].includes(arg))
    const answer = command === undefined ? undefined : responses.commands?.[command]
    if (answer === undefined) return gitResult('')
    return typeof answer === 'function' ? answer(args, options) : answer
  }
  const runOk = async (label, args, options = {}) => {
    const result = await run(args, options)
    if (result.code !== 0) throw gitFailure(label, result, { mutating: options.readOnly === false })
    return result
  }
  return { calls, run, runOk }
}

/**
 * @param {{ files?: Record<string, string>, workspace?: string, approval?: object, responses?: object }} [options] - fixture.
 * @returns {{ tools: object[], runner: object, platform: object }} the tools under test.
 */
function setup(options = {}) {
  const fs = memoryFs(options.files ?? {})
  const platform = {
    workingDirectory: { get: () => options.workspace ?? '/repo' },
    fs,
    approval: options.approval,
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: '/repo' }) },
  }
  const runner = runnerFor(options.responses)
  return { tools: createGitWriteTools({ platform, runner }), runner, platform }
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

/** @returns {{ agent: { session: { id: string } }, callId: string, signal: undefined }} an execution context. */
function exec() {
  return { agent: { session: { id: 'session-1' } }, callId: 'call-1', signal: undefined }
}

const lastCall = runner => runner.calls.at(-1)
const mutatingCalls = runner => runner.calls.filter(call => call.options.readOnly === false)

test('stage adds explicit literal paths under the mutating globals', async () => {
  const { tools, runner } = setup()
  const result = await toolNamed(tools, 'dsh_ide_git_stage').execute({
    action: 'stage',
    paths: ['src/a.js', 'docs/b*.md'],
  }, exec())

  const call = lastCall(runner)
  assert.ok(call.args.includes('add'))
  assert.deepEqual(call.args.slice(-3), ['--', ':(top,literal)src/a.js', ':(top,literal)docs/b*.md'])
  assert.equal(call.options.readOnly, false)
  assert.ok(call.args.includes('core.fsmonitor=false'))
  assert.ok(!call.args.includes('--no-optional-locks'))
  assert.match(result.summary, /staged 2 path\(s\)/)
  assert.deepEqual(schemaViolations(toolNamed(tools, 'dsh_ide_git_stage').output.schema, result), [])
})

test('unstage keeps content and refuses unusable paths', async () => {
  const { tools, runner } = setup()
  const stage = toolNamed(tools, 'dsh_ide_git_stage')

  await stage.execute({ action: 'unstage', paths: ['a.js'] }, exec())
  const call = lastCall(runner)
  assert.ok(call.args.includes('restore'))
  assert.ok(call.args.includes('--staged'))
  const mutatingBefore = mutatingCalls(runner).length

  for (const args of [
    { action: 'stage', paths: [] },
    { action: 'stage', paths: ['../x'] },
    { action: 'stage', paths: ['-rf'] },
    { action: 'everything', paths: ['a.js'] },
  ]) {
    await assert.rejects(
      () => stage.execute(args, exec()),
      error => error.code === IDE_CODES.INVALID_ARGUMENT,
      `expected rejection for ${JSON.stringify(args)}`,
    )
  }
  assert.equal(mutatingCalls(runner).length, mutatingBefore, 'a rejected call must not run a mutating git command')
})

test('commit records only what is staged and reports the new head', async () => {
  const { tools, runner } = setup({ responses: { head: 'beef123\n' } })
  const result = await toolNamed(tools, 'dsh_ide_git_commit').execute({ message: 'Add the thing\n\nBody' }, exec())

  const commit = runner.calls.find(call => call.args.includes('commit'))
  assert.deepEqual(commit.args.slice(-3), ['commit', '-m', 'Add the thing\n\nBody'])
  assert.ok(!commit.args.includes('--amend'))
  assert.ok(!commit.args.includes('--allow-empty'))
  assert.equal(commit.options.readOnly, false)
  assert.match(result.summary, /committed beef123 Add the thing/)
  assert.equal(result.data.head, 'beef123')
})

test('commit classifies an empty commit, a blank message and an operation in progress', async () => {
  const empty = setup({
    responses: { commands: { commit: gitResult('', { code: 1, stderr: 'nothing to commit, working tree clean' }) } },
  })
  await assert.rejects(
    () => toolNamed(empty.tools, 'dsh_ide_git_commit').execute({ message: 'x' }, exec()),
    error => error.code === IDE_CODES.GIT_NOTHING_TO_COMMIT,
  )

  const { tools, runner } = setup()
  const commit = toolNamed(tools, 'dsh_ide_git_commit')
  await assert.rejects(
    () => commit.execute({ message: '   ' }, exec()),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
  assert.equal(mutatingCalls(runner).length, 0)

  const merging = setup({ files: { '/repo/.git/MERGE_HEAD': '' } })
  await assert.rejects(
    () => toolNamed(merging.tools, 'dsh_ide_git_commit').execute({ message: 'x' }, exec()),
    error => error.code === IDE_CODES.GIT_OPERATION_IN_PROGRESS,
  )
})

test('amending needs confirm and does not call agent approval', async () => {
  const throwingApproval = {
    async request() {
      throw new Error('approval.request() outside an open turn')
    },
  }
  const { tools, runner } = setup({ approval: throwingApproval })
  const commit = toolNamed(tools, 'dsh_ide_git_commit')

  await assert.rejects(
    () => commit.execute({ message: 'x', amend: true }, exec()),
    error => error.code === IDE_CODES.CONFIRMATION_REQUIRED,
  )
  assert.equal(mutatingCalls(runner).length, 0)

  await commit.execute({ message: 'x', amend: true, confirm: true }, exec())
  const call = runner.calls.find(entry => entry.args.includes('commit'))
  assert.ok(call.args.includes('--amend'))
})

test('branch lists, creates, switches and deletes with the right guards', async () => {
  const branches = `main${TAB}abc1234${TAB}origin/main${TAB}*\nside${TAB}def5678${TAB}${TAB} \n`
  const { tools, runner } = setup({ responses: { branches } })
  const branch = toolNamed(tools, 'dsh_ide_git_branch')

  const listed = await branch.execute({ action: 'list' }, exec())
  assert.deepEqual(listed.data.branches, [
    { name: 'main', head: 'abc1234', upstream: 'origin/main', current: true },
    { name: 'side', head: 'def5678', upstream: null, current: false },
  ])
  assert.match(listed.summary, /\* main abc1234 \(upstream origin\/main\)/)
  assert.equal(lastCall(runner).options.readOnly, undefined)

  await branch.execute({ action: 'create', name: 'feature/x', from: 'main' }, exec())
  let call = lastCall(runner)
  assert.deepEqual(call.args.slice(-3), ['branch', 'feature/x', 'main'])
  assert.equal(call.options.readOnly, false)

  await branch.execute({ action: 'switch', name: 'side' }, exec())
  call = lastCall(runner)
  assert.deepEqual(call.args.slice(-3), ['switch', '--no-guess', 'side'])

  for (const args of [
    { action: 'create', name: '--force' },
    { action: 'create', name: 'HEAD' },
    { action: 'create', name: 'a..b' },
    { action: 'switch' },
    { action: 'delete', name: 'side' },
  ]) {
    await assert.rejects(
      () => branch.execute(args, exec()),
      error => error.code === IDE_CODES.INVALID_ARGUMENT || error.code === IDE_CODES.CONFIRMATION_REQUIRED,
      `expected rejection for ${JSON.stringify(args)}`,
    )
  }
})

test('branch deletion needs confirm and is never forced', async () => {
  const { tools, runner } = setup()
  const branch = toolNamed(tools, 'dsh_ide_git_branch')

  await assert.rejects(
    () => branch.execute({ action: 'delete', name: 'side' }, exec()),
    error => error.code === IDE_CODES.CONFIRMATION_REQUIRED,
  )

  await branch.execute({ action: 'delete', name: 'side', confirm: true }, exec())
  const call = lastCall(runner)
  assert.deepEqual(call.args.slice(-3), ['branch', '-d', 'side'])
  assert.ok(!call.args.includes('-D'))
})

test('merge start reports merged, up-to-date and conflicted outcomes', async () => {
  const merged = setup({ responses: { commands: { merge: gitResult('Merge made by the ort strategy.\n') } } })
  const mergedResult = await toolNamed(merged.tools, 'dsh_ide_git_merge').execute({ action: 'start', branch: 'side' }, exec())
  assert.equal(mergedResult.data.state, 'merged')
  assert.match(mergedResult.summary, /merged side; HEAD is now abc1234/)
  const mergeCall = merged.runner.calls.find(call => call.args.includes('merge'))
  assert.ok(mergeCall.args.includes('--no-edit'))
  assert.equal(mergeCall.options.readOnly, false)

  const upToDate = setup({ responses: { commands: { merge: gitResult('Already up to date.\n') } } })
  const upToDateResult = await toolNamed(upToDate.tools, 'dsh_ide_git_merge').execute({ action: 'start', branch: 'side' }, exec())
  assert.equal(upToDateResult.data.state, 'up-to-date')

  const conflicted = setup({
    responses: {
      commands: { merge: gitResult('', { code: 1, stderr: 'CONFLICT (content): Merge conflict in a.js' }) },
      status: statusText([
        '# branch.oid abcdef',
        '# branch.head main',
        'u UU N... 100644 100644 100644 100644 aaa bbb ccc a.js',
      ]),
    },
  })
  const conflictResult = await toolNamed(conflicted.tools, 'dsh_ide_git_merge').execute({ action: 'start', branch: 'side' }, exec())
  assert.equal(conflictResult.ok, true, 'a conflict is a reported state, not a tool failure')
  assert.equal(conflictResult.data.state, 'conflicted')
  assert.deepEqual(conflictResult.data.conflicts, ['a.js'])
  assert.match(conflictResult.summary, /stopped with conflicts in 1 file\(s\)/)

  const failed = setup({
    responses: { commands: { merge: gitResult('', { code: 1, stderr: 'fatal: Your local changes would be overwritten' }) } },
  })
  await assert.rejects(
    () => toolNamed(failed.tools, 'dsh_ide_git_merge').execute({ action: 'start', branch: 'side' }, exec()),
    error => error.code === IDE_CODES.GIT_FAILED,
  )
})

test('merge continue requires a merge in progress and no unresolved conflict', async () => {
  const idle = setup()
  await assert.rejects(
    () => toolNamed(idle.tools, 'dsh_ide_git_merge').execute({ action: 'continue' }, exec()),
    error => error.code === IDE_CODES.GIT_NO_MERGE_IN_PROGRESS,
  )

  const unresolved = setup({
    files: { '/repo/.git/MERGE_HEAD': '' },
    responses: {
      status: statusText([
        '# branch.oid abcdef',
        '# branch.head main',
        'u UU N... 100644 100644 100644 100644 aaa bbb ccc a.js',
      ]),
    },
  })
  await assert.rejects(
    () => toolNamed(unresolved.tools, 'dsh_ide_git_merge').execute({ action: 'continue' }, exec()),
    error => error.code === IDE_CODES.GIT_CONFLICT,
  )
  assert.equal(mutatingCalls(unresolved.runner).length, 0, 'continue must not commit over a conflict')

  const resolved = setup({ files: { '/repo/.git/MERGE_HEAD': '' } })
  const result = await toolNamed(resolved.tools, 'dsh_ide_git_merge').execute({ action: 'continue' }, exec())
  assert.equal(result.data.state, 'merged')
  const commitCall = resolved.runner.calls.find(call => call.args.includes('commit'))
  assert.ok(commitCall.args.includes('--no-edit'))
  assert.equal(commitCall.options.readOnly, false)
})

test('merge abort needs a merge in progress and confirm, and works outside an agent turn', async () => {
  const throwingApproval = {
    async request() {
      throw new Error('approval.request() outside an open turn')
    },
  }
  const idle = setup({ approval: throwingApproval })
  await assert.rejects(
    () => toolNamed(idle.tools, 'dsh_ide_git_merge').execute({ action: 'abort', confirm: true }, exec()),
    error => error.code === IDE_CODES.GIT_NO_MERGE_IN_PROGRESS,
  )

  const { tools, runner } = setup({ files: { '/repo/.git/MERGE_HEAD': '' }, approval: throwingApproval })
  const merge = toolNamed(tools, 'dsh_ide_git_merge')

  await assert.rejects(
    () => merge.execute({ action: 'abort' }, exec()),
    error => error.code === IDE_CODES.CONFIRMATION_REQUIRED,
  )

  const result = await merge.execute({ action: 'abort', confirm: true }, exec())
  assert.equal(result.data.state, 'aborted')
  const call = mutatingCalls(runner).at(-1)
  assert.deepEqual(call.args.slice(-2), ['merge', '--abort'])
})

test('git write tools refuse a repository whose root is not the session workspace', async () => {
  const { tools, runner } = setup({ workspace: '/repo/packages/x' })
  const before = runner.calls.length

  await assert.rejects(
    () => toolNamed(tools, 'dsh_ide_git_stage').execute({ action: 'stage', paths: ['a.js'] }, exec()),
    error => error.code === IDE_CODES.REPO_ROOT_OUTSIDE_WORKSPACE,
  )
  await assert.rejects(
    () => toolNamed(tools, 'dsh_ide_git_commit').execute({ message: 'x' }, exec()),
    error => error.code === IDE_CODES.REPO_ROOT_OUTSIDE_WORKSPACE,
  )
  await assert.rejects(
    () => toolNamed(tools, 'dsh_ide_git_branch').execute({ action: 'create', name: 'x' }, exec()),
    error => error.code === IDE_CODES.REPO_ROOT_OUTSIDE_WORKSPACE,
  )
  await assert.rejects(
    () => toolNamed(tools, 'dsh_ide_git_merge').execute({ action: 'start', branch: 'side' }, exec()),
    error => error.code === IDE_CODES.REPO_ROOT_OUTSIDE_WORKSPACE,
  )
  assert.equal(runner.calls.length, before + 12, 'only repository discovery may run')
  assert.equal(mutatingCalls(runner).length, 0)

  const listed = await toolNamed(tools, 'dsh_ide_git_branch').execute({ action: 'list' }, exec())
  assert.equal(listed.ok, true, 'listing branches stays available from a subdirectory')
})

test('every git write tool declares a lossless schema and is not marked concurrency safe', () => {
  const { tools } = setup()
  assert.deepEqual(tools.map(tool => tool.name), [
    'dsh_ide_git_stage',
    'dsh_ide_git_commit',
    'dsh_ide_git_branch',
    'dsh_ide_git_merge',
  ])

  for (const tool of tools) {
    assert.ok(tool.description.length > 40)
    assert.equal(tool.parameters.type, 'object')
    assert.deepEqual(JSON.parse(JSON.stringify(tool.parameters)), tool.parameters)
    assert.equal(tool.output.schema.type, 'object')
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(tool.isConcurrencySafe, undefined)
    assert.ok(tool.timeoutMs > 0)
  }
})
