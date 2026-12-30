import assert from 'node:assert/strict'
import { test } from 'node:test'

import { IDE_CODES, gitFailure } from '../src/errors.js'
import { READ_ONLY_GLOBAL } from '../src/git-args.js'
import { createDeadline, createGitRunner } from '../src/git-run.js'

const config = { maxOutputBytes: 1024, gitTimeoutMs: 1000, gitMutatingTimeoutMs: 2000 }

/**
 * @param {{ resolveExecutable?: Function, handle?: (spec: object) => object }} [options] - overrides.
 * @returns {object} a fake subprocess service that records its spawn specs.
 */
function fakeSubprocess(options = {}) {
  const spawns = []
  return {
    spawns,
    resolveExecutable: options.resolveExecutable ?? (async () => '/usr/bin/git'),
    spawn(spec) {
      spawns.push(spec)
      if (options.handle !== undefined) return options.handle(spec)
      return {
        done: Promise.resolve({ exitCode: 0, signal: null }),
        collected: {
          stdout: { readFrom: () => ({ text: 'out', nextOffset: 3, lossy: false }) },
          stderr: { readFrom: () => ({ text: 'warning\n', nextOffset: 8, lossy: false }) },
        },
      }
    },
  }
}

/**
 * @param {{ mode?: string }} [options] - sandbox mode.
 * @returns {object} a fake sandbox pair that records confine calls.
 */
function fakeSandbox(options = {}) {
  const calls = []
  return {
    calls,
    sandbox: {
      async confine(argv, policy) {
        calls.push({ argv, policy })
        return { argv: ['runner', '--', ...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] }
      },
    },
    sandboxPolicy: {
      resolve: () => ({ mode: options.mode ?? 'workspace-write', workspaceRoot: '/repo' }),
    },
  }
}

test('a read-only run is unconfined, bounded and prompt-free', async () => {
  const subprocess = fakeSubprocess()
  const runner = createGitRunner({ subprocess }, config)
  const result = await runner.runOk('status', [...READ_ONLY_GLOBAL, 'status'], { cwd: '/repo' })

  assert.deepEqual(result, { code: 0, signal: null, stdout: 'out', stderr: 'warning', truncated: false })
  const [spec] = subprocess.spawns
  assert.deepEqual(spec.argv, ['/usr/bin/git', ...READ_ONLY_GLOBAL, 'status'])
  assert.equal(spec.cwd, '/repo')
  assert.equal(spec.env.GIT_TERMINAL_PROMPT, '0')
  assert.equal(spec.env.GIT_PAGER, 'cat')
  assert.equal(spec.env.GIT_CONFIG_GLOBAL, undefined)
  assert.deepEqual(spec.stdio, { stdin: 'ignore', stdout: { maxBytes: 1024 }, stderr: { maxBytes: 262144 } })
  assert.equal(spec.graceMs, 1000)
})

test('a truncated stdout is reported', async () => {
  const subprocess = fakeSubprocess({
    handle: () => ({
      done: Promise.resolve({ exitCode: 0, signal: null }),
      collected: {
        stdout: { readFrom: () => ({ text: 'tail', nextOffset: 99, lossy: true }) },
        stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      },
    }),
  })
  const runner = createGitRunner({ subprocess }, config)
  const result = await runner.run(['status'], { cwd: '/repo' })
  assert.equal(result.truncated, true)
  assert.equal(result.stdout, 'tail')
})

test('a mutating run refuses to start without a sandbox', async () => {
  const subprocess = fakeSubprocess()
  const runner = createGitRunner({ subprocess }, config)
  await assert.rejects(
    () => runner.run(['commit'], { cwd: '/repo', readOnly: false }),
    error => error.code === IDE_CODES.CAPABILITY_UNAVAILABLE,
  )
  assert.equal(subprocess.spawns.length, 0)
})

test('a mutating run refuses a read-only session policy', async () => {
  const subprocess = fakeSubprocess()
  const { sandbox, sandboxPolicy } = fakeSandbox({ mode: 'read-only' })
  const runner = createGitRunner({ subprocess, sandbox, sandboxPolicy }, config)
  await assert.rejects(
    () => runner.run(['commit'], { cwd: '/repo', readOnly: false }),
    error => error.code === IDE_CODES.SANDBOX_DENIED,
  )
  assert.equal(subprocess.spawns.length, 0)
})

test('a mutating run skips sandbox.confine in danger-full-access mode', async () => {
  const subprocess = fakeSubprocess()
  const { sandbox, sandboxPolicy, calls } = fakeSandbox({ mode: 'danger-full-access' })
  const runner = createGitRunner({ subprocess, sandbox, sandboxPolicy }, config)
  await runner.run(['commit', '-m', 'x'], { cwd: '/repo', readOnly: false, session: { id: 's1' } })

  assert.equal(calls.length, 0, 'danger-full-access must not call sandbox.confine')
  assert.equal(subprocess.spawns.length, 1)
  assert.deepEqual(subprocess.spawns[0].argv, ['/usr/bin/git', 'commit', '-m', 'x'])

  // Also works when sandbox service is absent under danger-full-access.
  const unconfined = createGitRunner({ subprocess: fakeSubprocess(), sandboxPolicy }, config)
  const result = await unconfined.run(['add', 'a.js'], { cwd: '/repo', readOnly: false })
  assert.equal(result.code, 0)
})

test('a mutating run is confined and uses the mutating deadline', async () => {
  const subprocess = fakeSubprocess()
  const { sandbox, sandboxPolicy, calls } = fakeSandbox()
  const runner = createGitRunner({ subprocess, sandbox, sandboxPolicy }, config)
  const session = { id: 's1' }
  await runner.run(['commit', '-m', 'x'], { cwd: '/repo', readOnly: false, session })

  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].argv, ['/usr/bin/git', 'commit', '-m', 'x'])
  assert.deepEqual(calls[0].policy, { mode: 'workspace-write', workspaceRoot: '/repo' })
  const [spec] = subprocess.spawns
  assert.deepEqual(spec.argv, ['runner', '--', '/usr/bin/git', 'commit', '-m', 'x'])
  assert.equal(spec.graceMs, 2000)
})

test('a missing git executable is reported as IDE_GIT_NOT_FOUND', async () => {
  const subprocess = fakeSubprocess({
    resolveExecutable: async () => {
      throw new Error('not found')
    },
  })
  const runner = createGitRunner({ subprocess }, config)
  await assert.rejects(
    () => runner.run(['status'], { cwd: '/repo' }),
    error => error.code === IDE_CODES.GIT_NOT_FOUND,
  )
})

test('run returns a non-zero exit and runOk classifies it', async () => {
  const subprocess = fakeSubprocess({
    handle: () => ({
      done: Promise.resolve({ exitCode: 1, signal: null }),
      collected: {
        stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
        stderr: { readFrom: () => ({ text: "fatal: Unable to create '/repo/.git/index.lock': File exists.\n", nextOffset: 0, lossy: false }) },
      },
    }),
  })
  const runner = createGitRunner({ subprocess }, config)
  const result = await runner.run(['status'], { cwd: '/repo' })
  assert.equal(result.code, 1)
  await assert.rejects(
    () => runner.runOk('status', ['status'], { cwd: '/repo' }),
    error => error.code === IDE_CODES.GIT_BUSY && error.message.includes('[ide: IDE_GIT_BUSY]'),
  )
})

test('a deadline classifies a mutating timeout as state unknown', async () => {
  const subprocess = fakeSubprocess({
    handle: spec => ({
      done: new Promise((_resolve, reject) => {
        // Keep the event loop alive like a real child process until the deadline aborts it.
        const keepAlive = setTimeout(() => {}, 1000)
        spec.signal.addEventListener('abort', () => {
          clearTimeout(keepAlive)
          reject(new Error('terminated'))
        }, { once: true })
      }),
      collected: {},
    }),
  })
  const { sandbox, sandboxPolicy } = fakeSandbox()
  const runner = createGitRunner({ subprocess, sandbox, sandboxPolicy }, config)
  await assert.rejects(
    () => runner.run(['commit'], { cwd: '/repo', readOnly: false, timeoutMs: 5 }),
    error => error.code === IDE_CODES.GIT_TIMEOUT && error.message.includes('git status'),
  )
})

test('a read-only timeout suggests narrowing the request', async () => {
  const subprocess = fakeSubprocess({
    handle: spec => ({
      done: new Promise((_resolve, reject) => {
        const keepAlive = setTimeout(() => {}, 1000)
        spec.signal.addEventListener('abort', () => {
          clearTimeout(keepAlive)
          reject(new Error('terminated'))
        }, { once: true })
      }),
      collected: {},
    }),
  })
  const runner = createGitRunner({ subprocess }, config)
  await assert.rejects(
    () => runner.run(['log'], { cwd: '/repo', timeoutMs: 5 }),
    error => error.code === IDE_CODES.GIT_TIMEOUT && error.message.includes('narrow the request'),
  )
})

test('an already cancelled call is not started', async () => {
  const subprocess = fakeSubprocess()
  const runner = createGitRunner({ subprocess }, config)
  const controller = new AbortController()
  controller.abort(new Error('cancelled'))
  await assert.rejects(
    () => runner.run(['status'], { cwd: '/repo', signal: controller.signal }),
    error => error.message === 'cancelled',
  )
  assert.equal(subprocess.spawns.length, 0)
})

test('a run without a working directory is refused', async () => {
  const runner = createGitRunner({ subprocess: fakeSubprocess() }, config)
  await assert.rejects(
    () => runner.run(['status'], {}),
    error => error.code === IDE_CODES.CONTEXT_UNAVAILABLE,
  )
})

test('a call cancelled while git runs is reported as cancelled, not as a result', async () => {
  const subprocess = fakeSubprocess({
    handle: spec => ({
      done: new Promise(resolve => {
        const settle = () => resolve({ exitCode: null, signal: 'SIGTERM' })
        if (spec.signal.aborted) {
          settle()
          return
        }
        spec.signal.addEventListener('abort', settle, { once: true })
      }),
      collected: {},
    }),
  })
  const runner = createGitRunner({ subprocess }, config)
  const controller = new AbortController()
  const pending = runner.run(['status'], { cwd: '/repo', signal: controller.signal })
  setTimeout(() => controller.abort(new Error('cancelled mid-run')), 5)
  await assert.rejects(() => pending, error => error.message === 'cancelled mid-run')
})

test('a call cancelled before the process starts never spawns', async () => {
  const subprocess = fakeSubprocess({
    resolveExecutable: async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
      return '/usr/bin/git'
    },
  })
  const runner = createGitRunner({ subprocess }, config)
  const controller = new AbortController()
  const pending = runner.run(['status'], { cwd: '/repo', signal: controller.signal })
  controller.abort(new Error('cancelled while resolving'))
  await assert.rejects(() => pending, error => error.message === 'cancelled while resolving')
  assert.equal(subprocess.spawns.length, 0)
})

test('createDeadline reports its own timeout and follows the caller signal', async () => {
  const deadline = createDeadline(5, undefined)
  assert.equal(deadline.timedOut(), false)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(deadline.timedOut(), true)
  assert.equal(deadline.signal.aborted, true)
  deadline.dispose()

  const controller = new AbortController()
  const inherited = createDeadline(1000, controller.signal)
  controller.abort(new Error('outer'))
  assert.equal(inherited.signal.aborted, true)
  assert.equal(inherited.timedOut(), false)
  inherited.dispose()
})

test('mutating runs in one directory never overlap', async () => {
  let active = 0
  let maxActive = 0
  const subprocess = {
    async resolveExecutable() {
      return '/usr/bin/git'
    },
    spawn() {
      active += 1
      maxActive = Math.max(maxActive, active)
      return {
        done: new Promise(resolve => {
          setTimeout(() => {
            active -= 1
            resolve({ exitCode: 0, signal: null })
          }, 10)
        }),
        collected: {
          stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
          stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
        },
      }
    },
  }
  const { sandbox, sandboxPolicy } = fakeSandbox()
  const runner = createGitRunner({ subprocess, sandbox, sandboxPolicy }, config)
  await Promise.all([
    runner.run(['commit'], { cwd: '/repo', readOnly: false }),
    runner.run(['commit'], { cwd: '/repo', readOnly: false }),
    runner.run(['commit'], { cwd: '/repo', readOnly: false }),
  ])
  assert.equal(maxActive, 1)
})

test('git failures are classified by their message', async () => {
  /**
   * @param {string} stderr - git's stderr.
   * @returns {object} a subprocess whose run fails with that stderr.
   */
  function failing(stderr) {
    return fakeSubprocess({
      handle: () => ({
        done: Promise.resolve({ exitCode: 1, signal: null }),
        collected: {
          stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
          stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
        },
      }),
    })
  }

  const readOnly = [
    ['Please tell me who you are.', IDE_CODES.GIT_IDENTITY_MISSING],
    ['nothing to commit, working tree clean', IDE_CODES.GIT_NOTHING_TO_COMMIT],
    ['error: Committing is not possible because you have unmerged files.', IDE_CODES.GIT_CONFLICT],
    ["fatal: ambiguous argument 'nope': unknown revision or path not in the working tree.", IDE_CODES.GIT_UNKNOWN_REF],
    ['fatal: could not read Username', IDE_CODES.GIT_FAILED],
  ]
  for (const [stderr, expected] of readOnly) {
    const runner = createGitRunner({ subprocess: failing(stderr) }, config)
    await assert.rejects(
      () => runner.runOk('status', ['status'], { cwd: '/repo' }),
      error => error.code === expected,
      `expected ${expected} for ${stderr}`,
    )
  }

  // `git commit` reports "nothing to commit" on stdout, not stderr.
  const stdoutOnly = fakeSubprocess({
    handle: () => ({
      done: Promise.resolve({ exitCode: 1, signal: null }),
      collected: {
        stdout: { readFrom: () => ({ text: 'On branch main\nnothing to commit, working tree clean\n', nextOffset: 0, lossy: false }) },
        stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
      },
    }),
  })
  const reporting = createGitRunner({ subprocess: stdoutOnly }, config)
  await assert.rejects(
    () => reporting.runOk('commit', ['commit'], { cwd: '/repo' }),
    error => error.code === IDE_CODES.GIT_NOTHING_TO_COMMIT,
  )

  // The classified message quotes the line that explains it and never ends in a bare colon.
  const nothing = gitFailure('commit', {
    code: 1,
    signal: null,
    stdout: 'On branch main\nnothing to commit, working tree clean\n',
    stderr: '',
  })
  assert.equal(nothing.code, IDE_CODES.GIT_NOTHING_TO_COMMIT)
  assert.match(nothing.message, /found nothing staged: nothing to commit, working tree clean\./)
  assert.ok(!nothing.message.includes(': .'))

  const silent = gitFailure('branch', { code: 1, signal: null, stdout: '', stderr: '' })
  assert.equal(silent.code, IDE_CODES.GIT_FAILED)
  assert.match(silent.message, /git branch failed: git exited with code 1/)

  const { sandbox, sandboxPolicy } = fakeSandbox()
  const mutating = createGitRunner(
    { subprocess: failing("fatal: cannot write '/repo/.git/index': Permission denied"), sandbox, sandboxPolicy },
    config,
  )
  await assert.rejects(
    () => mutating.runOk('add', ['add'], { cwd: '/repo', readOnly: false }),
    error => error.code === IDE_CODES.GIT_METADATA_DENIED,
  )

  const denied = createGitRunner(
    { subprocess: failing('fatal: cannot write file: Operation not permitted'), sandbox, sandboxPolicy },
    config,
  )
  await assert.rejects(
    () => denied.runOk('add', ['add'], { cwd: '/repo', readOnly: false }),
    error => error.code === IDE_CODES.SANDBOX_DENIED,
  )
})
