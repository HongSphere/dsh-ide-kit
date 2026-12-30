/**
 * Stable, model-visible error codes for dsh-ide-kit.
 *
 * The code is part of the thrown message (`[ide: CODE] ...`) because a plain
 * `Error` does not populate the executor's structured `result.error`; the model
 * must still be able to read the code.
 *
 * @module dsh-ide-kit/errors
 */

/** Every code this plugin can raise. */
export const IDE_CODES = Object.freeze({
  INVALID_ARGUMENT: 'IDE_INVALID_ARGUMENT',
  CONTEXT_UNAVAILABLE: 'IDE_CONTEXT_UNAVAILABLE',
  CAPABILITY_UNAVAILABLE: 'IDE_CAPABILITY_UNAVAILABLE',
  SANDBOX_DENIED: 'IDE_SANDBOX_DENIED',
  CONFIRMATION_REQUIRED: 'IDE_CONFIRMATION_REQUIRED',
  PATH_OUTSIDE_WORKSPACE: 'IDE_PATH_OUTSIDE_WORKSPACE',
  FILE_NOT_FOUND: 'IDE_FILE_NOT_FOUND',
  FILE_EXISTS: 'IDE_FILE_EXISTS',
  FILE_TOO_LARGE: 'IDE_FILE_TOO_LARGE',
  NOT_A_FILE: 'IDE_NOT_A_FILE',
  NOT_A_DIRECTORY: 'IDE_NOT_A_DIRECTORY',
  NOT_TEXT_FILE: 'IDE_NOT_TEXT_FILE',
  EDIT_NOT_FOUND: 'IDE_EDIT_NOT_FOUND',
  EDIT_AMBIGUOUS: 'IDE_EDIT_AMBIGUOUS',
  VERSION_CONFLICT: 'IDE_VERSION_CONFLICT',
  IO_ERROR: 'IDE_IO_ERROR',
  NOT_A_REPOSITORY: 'IDE_NOT_A_REPOSITORY',
  REPO_ROOT_OUTSIDE_WORKSPACE: 'IDE_REPO_ROOT_OUTSIDE_WORKSPACE',
  GIT_NOT_FOUND: 'IDE_GIT_NOT_FOUND',
  GIT_FAILED: 'IDE_GIT_FAILED',
  GIT_TIMEOUT: 'IDE_GIT_TIMEOUT',
  GIT_BUSY: 'IDE_GIT_BUSY',
  GIT_METADATA_DENIED: 'IDE_GIT_METADATA_DENIED',
  GIT_NOTHING_TO_COMMIT: 'IDE_GIT_NOTHING_TO_COMMIT',
  GIT_CONFLICT: 'IDE_GIT_CONFLICT',
  GIT_OPERATION_IN_PROGRESS: 'IDE_GIT_OPERATION_IN_PROGRESS',
  GIT_NO_MERGE_IN_PROGRESS: 'IDE_GIT_NO_MERGE_IN_PROGRESS',
  GIT_IDENTITY_MISSING: 'IDE_GIT_IDENTITY_MISSING',
  GIT_UNKNOWN_REF: 'IDE_GIT_UNKNOWN_REF',
})

/** An error whose message carries a stable `IDE_*` code. */
export class IdeError extends Error {
  /**
   * @param {string} code - one of {@link IDE_CODES}.
   * @param {string} message - human-readable explanation without the code prefix.
   * @param {ErrorOptions} [options] - standard `cause` chaining.
   */
  constructor(code, message, options) {
    super(`[ide: ${code}] ${message}`, options)
    this.name = 'IdeError'
    this.code = code
  }
}

/**
 * @param {string} code - one of {@link IDE_CODES}.
 * @param {string} message - human-readable explanation.
 * @param {ErrorOptions} [options] - standard `cause` chaining.
 * @returns {IdeError} the error to throw.
 */
export function ideError(code, message, options) {
  return new IdeError(code, message, options)
}

/**
 * Turn one finished git invocation into a stable error.
 *
 * @param {string} label - the subcommand label used in the message.
 * @param {{ code: number | null, signal: string | null, stdout: string, stderr: string }} result - settled run.
 * @param {{ mutating?: boolean }} [options] - whether the invocation could write the repository.
 * @returns {IdeError} the classified failure.
 */
export function gitFailure(label, result, options = {}) {
  // Some git commands report the reason on stdout (for example `git commit` with nothing staged).
  const reported = `${(result.stderr ?? '').trim()}\n${(result.stdout ?? '').trim()}`.trim()

  /**
   * @param {RegExp} pattern - the pattern that classified this failure.
   * @returns {string} `": <line>"` for the line that explains it, or `""` when git said nothing.
   */
  const because = pattern => {
    const lines = reported.split('\n')
    const chosen = lines.find(line => line.trim() !== '' && pattern.test(line))
      ?? lines.find(line => line.trim() !== '')
    return chosen === undefined ? '' : `: ${chosen.trim().slice(0, 200)}`
  }

  const LOCK = /\.lock['"]? (?:exists|File exists)|Unable to create .*\.lock|index\.lock/i
  const IDENTITY = /Please tell me who you are|unable to auto-detect email address/i
  const NOTHING_STAGED = /nothing to commit|no changes added to commit/i
  const UNMERGED = /unmerged files|fix conflicts and then commit|Resolve all conflicts/i
  const DENIED = /Permission denied|Operation not permitted|EACCES|EPERM|Read-only file system|sandbox/i
  const UNKNOWN_REF = /unknown revision or path not in the working tree|bad revision/i

  if (LOCK.test(reported)) {
    return ideError(
      IDE_CODES.GIT_BUSY,
      `git ${label} could not take its lock${because(LOCK) || ': another git process is running'}. `
      + 'Wait for it to finish; this plugin never removes a lock file.',
    )
  }
  if (IDENTITY.test(reported)) {
    return ideError(
      IDE_CODES.GIT_IDENTITY_MISSING,
      `git ${label} needs an author identity${because(IDENTITY)}. `
      + 'Set user.name and user.email in your git configuration; this plugin never writes git config.',
    )
  }
  if (NOTHING_STAGED.test(reported)) {
    return ideError(
      IDE_CODES.GIT_NOTHING_TO_COMMIT,
      `git ${label} found nothing staged${because(NOTHING_STAGED)}. Stage the paths you want first.`,
    )
  }
  if (UNMERGED.test(reported)) {
    return ideError(IDE_CODES.GIT_CONFLICT, `git ${label} stopped on unresolved conflicts${because(UNMERGED)}`)
  }
  if (DENIED.test(reported)) {
    if (options.mutating === true && /\.git\b/.test(reported)) {
      return ideError(
        IDE_CODES.GIT_METADATA_DENIED,
        `the session file policy does not allow writing this repository's Git directory${because(DENIED)}. `
        + 'A linked worktree keeps its Git directory outside the workspace; ask the deployment to grant it, '
        + 'or work in a session whose workspace is the repository root.',
      )
    }
    return ideError(IDE_CODES.SANDBOX_DENIED, `the sandbox denied git ${label}${because(DENIED)}`)
  }
  if (UNKNOWN_REF.test(reported)) {
    return ideError(IDE_CODES.GIT_UNKNOWN_REF, `git ${label} does not know that ref${because(UNKNOWN_REF)}`)
  }
  const detail = because(/.*/)
  return ideError(
    IDE_CODES.GIT_FAILED,
    `git ${label} failed${detail === '' ? `: git exited with code ${String(result.code)}` : detail}`,
  )
}
