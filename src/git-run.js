/**
 * The one place that starts a git process.
 *
 * Read-only invocations run unconfined (the session policy lets reads through)
 * with optional locks, fsmonitor, external diff and textconv disabled.
 * Mutating invocations go through the process sandbox and refuse to run when it
 * is missing or the session policy is read-only — this plugin never falls back
 * to an unconfined write.
 *
 * @module dsh-ide-kit/git-run
 */

import { IDE_CODES, gitFailure, ideError } from './errors.js'

/** stderr cap for one invocation. */
const STDERR_MAX_BYTES = 256 * 1024

/** Largest timer delay Node accepts. */
const MAX_TIMER_DELAY_MS = 2_147_483_647

/** Environment every git child starts from; nothing here overrides `GIT_CONFIG_*`. */
const GIT_ENV = Object.freeze({
  GIT_TERMINAL_PROMPT: '0',
  GIT_PAGER: 'cat',
  LC_ALL: 'C',
})

/**
 * @typedef {object} GitResult
 * @property {number | null} code - exit code, null when a signal ended the process.
 * @property {string | null} signal - terminating signal.
 * @property {string} stdout
 * @property {string} stderr
 * @property {boolean} truncated - whether stdout hit the byte cap.
 */

/**
 * Combine a caller deadline with the tool call's cancellation.
 *
 * @param {number} timeoutMs - positive deadline in milliseconds.
 * @param {AbortSignal | undefined} outerSignal - the tool call's signal.
 * @returns {{ signal: AbortSignal, timedOut: () => boolean, dispose: () => void }} the deadline.
 */
export function createDeadline(timeoutMs, outerSignal) {
  const controller = new AbortController()
  let timedOut = false
  const onOuterAbort = () => {
    controller.abort(outerSignal?.reason)
  }
  if (outerSignal !== undefined) {
    if (outerSignal.aborted) controller.abort(outerSignal.reason)
    else outerSignal.addEventListener('abort', onOuterAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error('git deadline exceeded'))
  }, Math.min(timeoutMs, MAX_TIMER_DELAY_MS))
  if (typeof timer.unref === 'function') timer.unref()
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose() {
      clearTimeout(timer)
      if (outerSignal !== undefined) outerSignal.removeEventListener('abort', onOuterAbort)
    },
  }
}

/**
 * @param {boolean} readOnly - whether the invocation only reads.
 * @returns {import('./errors.js').IdeError} the timeout error.
 */
function timeoutError(readOnly) {
  return ideError(
    IDE_CODES.GIT_TIMEOUT,
    readOnly
      ? 'git did not finish in time; narrow the request (paths, limit) and try again'
      : 'git did not finish in time and the repository may be in an intermediate state; '
        + 'check git status before retrying',
  )
}

/**
 * @param {unknown} error - caught value.
 * @returns {string} a short message.
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Build the git runner for one plugin instance.
 *
 * @param {object} platform - the platform adapter (see `platform.js`).
 * @param {{ maxOutputBytes: number, gitTimeoutMs: number, gitMutatingTimeoutMs: number }} config - resolved config.
 * @returns {{ run: (args: readonly string[], options?: object) => Promise<GitResult>, runOk: (label: string, args: readonly string[], options?: object) => Promise<GitResult> }} the runner.
 */
export function createGitRunner(platform, config) {
  /** Serializes mutating runs per directory so two of them never overlap. */
  const chains = new Map()

  /**
   * @param {string} key - the directory whose mutations are serialized.
   * @param {() => Promise<GitResult>} operation - the mutating run.
   * @returns {Promise<GitResult>} the operation's result.
   */
  function serialize(key, operation) {
    const previous = chains.get(key) ?? Promise.resolve()
    const run = previous.then(() => operation())
    const tail = run.then(() => undefined, () => undefined)
    chains.set(key, tail)
    tail.then(() => {
      if (chains.get(key) === tail) chains.delete(key)
    })
    return run
  }

  /**
   * @param {readonly string[]} args - full argv after the executable.
   * @param {{ cwd?: string, signal?: AbortSignal, readOnly?: boolean, session?: object, maxBytes?: number, timeoutMs?: number }} [options] - invocation options.
   * @returns {Promise<GitResult>} the settled invocation; a non-zero exit is returned, not thrown.
   */
  async function run(args, options = {}) {
    const { cwd, signal, readOnly = true, session } = options
    if (typeof cwd !== 'string' || cwd === '') {
      throw ideError(IDE_CODES.CONTEXT_UNAVAILABLE, 'no working directory to run git in')
    }
    const subprocess = platform.subprocess
    if (subprocess === undefined) {
      throw ideError(IDE_CODES.CAPABILITY_UNAVAILABLE, 'the subprocess service is unavailable; git cannot run')
    }
    if (signal?.aborted === true) throw signal.reason ?? new Error('aborted')

    if (!readOnly) return serialize(cwd, () => runOnce(args, options))
    return runOnce(args, options)
  }

  /**
   * @param {readonly string[]} args - full argv after the executable.
   * @param {object} options - invocation options.
   * @returns {Promise<GitResult>} the settled invocation.
   */
  async function runOnce(args, options) {
    const { cwd, signal, readOnly = true, session } = options
    const subprocess = platform.subprocess
    if (subprocess === undefined) {
      throw ideError(IDE_CODES.CAPABILITY_UNAVAILABLE, 'the subprocess service is unavailable; git cannot run')
    }
    if (signal?.aborted === true) throw signal.reason ?? new Error('aborted')
    const timeoutMs = options.timeoutMs ?? (readOnly ? config.gitTimeoutMs : config.gitMutatingTimeoutMs)
    const maxBytes = options.maxBytes ?? config.maxOutputBytes

    let executable
    try {
      executable = await subprocess.resolveExecutable('git', undefined, signal)
    } catch (error) {
      throw ideError(
        IDE_CODES.GIT_NOT_FOUND,
        'the git executable was not found on this machine; install git to use the git tools',
        { cause: error },
      )
    }

    let argv = [executable, ...args]
    if (!readOnly) {
      const { sandbox, sandboxPolicy } = platform
      if (sandboxPolicy === undefined) {
        throw ideError(
          IDE_CODES.CAPABILITY_UNAVAILABLE,
          'the sandbox policy service is unavailable; refusing to run a mutating git command',
        )
      }
      const policy = sandboxPolicy.resolve(session === undefined ? {} : { session })
      if (policy.mode === 'read-only') {
        throw ideError(
          IDE_CODES.SANDBOX_DENIED,
          'the session file policy is read-only; refusing to run a mutating git command',
        )
      }
      // In danger-full-access sessions, match Harness's own shell tool and skip
      // process confinement; workspace-write and other confined modes must pass
      // through the process sandbox.
      if (policy.mode !== 'danger-full-access') {
        if (sandbox === undefined) {
          throw ideError(
            IDE_CODES.CAPABILITY_UNAVAILABLE,
            'the process sandbox is unavailable; refusing to run a mutating git command',
          )
        }
        const confined = await sandbox.confine(argv, policy, signal)
        argv = confined.argv
      }
    }

    // The call may have been cancelled while the executable was resolved or the
    // argv was confined; never start a process for an abandoned call.
    if (signal?.aborted === true) throw signal.reason ?? new Error('aborted')

    const deadline = createDeadline(timeoutMs, signal)
    let handle
    try {
      handle = subprocess.spawn({
        argv,
        cwd,
        env: { ...GIT_ENV },
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes },
          stderr: { maxBytes: STDERR_MAX_BYTES },
        },
        graceMs: Math.min(timeoutMs, MAX_TIMER_DELAY_MS),
        signal: deadline.signal,
      })
    } catch (error) {
      deadline.dispose()
      throw ideError(IDE_CODES.GIT_FAILED, `git could not be started: ${messageOf(error)}`, { cause: error })
    }

    let outcome
    try {
      outcome = await handle.done
    } catch (error) {
      deadline.dispose()
      if (deadline.timedOut()) throw timeoutError(readOnly)
      if (signal?.aborted === true) throw signal.reason ?? error
      throw ideError(IDE_CODES.GIT_FAILED, `git failed to run: ${messageOf(error)}`, { cause: error })
    }
    deadline.dispose()
    if (signal?.aborted === true) throw signal.reason ?? new Error('aborted')
    if (deadline.timedOut()) throw timeoutError(readOnly)

    const stdout = handle.collected?.stdout?.readFrom(0)
    const stderr = handle.collected?.stderr?.readFrom(0)
    return {
      code: outcome.exitCode,
      signal: outcome.signal,
      stdout: stdout?.text ?? '',
      stderr: (stderr?.text ?? '').trim(),
      truncated: stdout?.lossy === true,
    }
  }

  /**
   * @param {string} label - subcommand label used in failure messages.
   * @param {readonly string[]} args - full argv after the executable.
   * @param {object} [options] - see {@link run}.
   * @returns {Promise<GitResult>} the settled invocation.
   * @throws {import('./errors.js').IdeError} when git exited non-zero.
   */
  async function runOk(label, args, options = {}) {
    const result = await run(args, options)
    if (result.code !== 0) throw gitFailure(label, result, { mutating: options.readOnly === false })
    return result
  }

  return { run, runOk }
}
