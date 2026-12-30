import assert from 'node:assert/strict'
import { test } from 'node:test'

import { IDE_CODES } from '../src/errors.js'
import { classifyRepo, discoverRepo, readRepoState } from '../src/repo.js'
import { fakePlatform, fakeRunner, gitResult, repoRunner } from './helpers.js'

test('discoverRepo returns the work-tree root and the git directory', async () => {
  const runner = repoRunner({ root: '/repo', gitDir: '/repo/.git' })
  assert.deepEqual(await discoverRepo(runner, { cwd: '/repo' }), { root: '/repo', gitDir: '/repo/.git' })
  assert.equal(runner.calls.length, 3)
  for (const call of runner.calls) assert.ok(call.args.includes('--no-optional-locks'))
})

test('discoverRepo reports a missing repository', async () => {
  const runner = fakeRunner(() => gitResult('', {
    code: 128,
    stderr: 'fatal: not a git repository (or any of the parent directories): .git',
  }))
  await assert.rejects(
    () => discoverRepo(runner, { cwd: '/tmp' }),
    error => error.code === IDE_CODES.NOT_A_REPOSITORY,
  )
})

test('discoverRepo refuses a bare repository', async () => {
  const runner = repoRunner({ inside: 'false' })
  await assert.rejects(
    () => discoverRepo(runner, { cwd: '/repo' }),
    error => error.code === IDE_CODES.NOT_A_REPOSITORY && error.message.includes('bare'),
  )
})

test('discoverRepo surfaces an unexpected git failure', async () => {
  const runner = fakeRunner(() => gitResult('', { code: 128, stderr: 'fatal: detected dubious ownership' }))
  await assert.rejects(
    () => discoverRepo(runner, { cwd: '/repo' }),
    error => error.code === IDE_CODES.GIT_FAILED,
  )
})

test('classifyRepo compares canonical targets', async () => {
  const platform = fakePlatform({ workspace: '/repo' })
  assert.deepEqual(
    await classifyRepo(platform, { repoRoot: '/repo', workspace: '/repo' }),
    { same: true, rootContainsWorkspace: true },
  )
  assert.deepEqual(
    await classifyRepo(platform, { repoRoot: '/repo', workspace: '/repo/packages/x' }),
    { same: false, rootContainsWorkspace: true },
  )
  assert.deepEqual(
    await classifyRepo(platform, { repoRoot: '/other', workspace: '/repo' }),
    { same: false, rootContainsWorkspace: false },
  )
})

test('readRepoState reports an interrupted operation', async () => {
  const merging = fakePlatform({ existing: ['/repo/.git/MERGE_HEAD'] })
  assert.deepEqual(
    await readRepoState(merging, { gitDir: '/repo/.git' }),
    { merging: true, rebasing: false, cherryPicking: false, reverting: false },
  )

  const rebasing = fakePlatform({ existing: ['/repo/.git/rebase-merge'] })
  assert.equal((await readRepoState(rebasing, { gitDir: '/repo/.git' })).rebasing, true)

  const clean = fakePlatform()
  assert.deepEqual(
    await readRepoState(clean, { gitDir: '/repo/.git' }),
    { merging: false, rebasing: false, cherryPicking: false, reverting: false },
  )
})
