/**
 * Pure git argv construction and input validation.
 *
 * Every git invocation in this plugin is a fixed argv array: no shell, no
 * interpolation. Model-supplied refs and paths are validated here so an
 * argument can never be read as an option.
 *
 * @module dsh-ide-kit/git-args
 */

import { isAbsolute } from 'node:path'

import { IDE_CODES, ideError } from './errors.js'

/**
 * Global options for read-only invocations.
 *
 * `--no-optional-locks` keeps status/diff/log from refreshing the index, and
 * `core.fsmonitor` is disabled so a read never starts a repository helper
 * process.
 */
export const READ_ONLY_GLOBAL = Object.freeze([
  '--no-pager',
  '-c', 'color.ui=false',
  '-c', 'core.fsmonitor=false',
  '--no-optional-locks',
])

/** Global options for mutating invocations: no pager, no fsmonitor helper. */
export const MUTATING_GLOBAL = Object.freeze([
  '--no-pager',
  '-c', 'color.ui=false',
  '-c', 'core.fsmonitor=false',
])

/** Options that keep `diff`, `log -p` and `show` from running external helpers. */
export const NO_EXTERNAL_DIFF = Object.freeze(['--no-ext-diff', '--no-textconv'])

/** Ref shape: a conservative name, optionally followed by `~N` / `^N` walks. */
const REF_BASE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/
const REF_SUFFIX = /^(?:[~^]\d*)+$/

/**
 * Validate a model-supplied ref (branch, tag, SHA, `HEAD~2`, ...).
 *
 * @param {unknown} value - candidate ref.
 * @param {string} [what] - parameter name for messages.
 * @returns {string} the validated ref.
 * @throws {IdeError} `IDE_INVALID_ARGUMENT` for anything that is not a plain ref.
 */
export function assertRef(value, what = 'ref') {
  if (typeof value !== 'string' || value.length === 0) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must be a non-empty string`)
  }
  if (value.length > 200) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must be at most 200 characters`)
  }
  if (value.startsWith('-')) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must not start with "-" (it would be read as an option)`)
  }
  const suffixAt = value.search(/[~^]/)
  const base = suffixAt === -1 ? value : value.slice(0, suffixAt)
  const suffix = suffixAt === -1 ? '' : value.slice(suffixAt)
  const baseOk = REF_BASE.test(base)
    && !base.includes('..')
    && !base.includes('//')
    && !base.endsWith('/')
    && !base.endsWith('.lock')
  if (!baseOk || (suffix !== '' && !REF_SUFFIX.test(suffix))) {
    throw ideError(
      IDE_CODES.INVALID_ARGUMENT,
      `${what} must be a branch, tag, commit id or HEAD, optionally with ~N / ^N; got "${value}"`,
    )
  }
  return value
}

/**
 * Validate a model-supplied repository-relative path.
 *
 * @param {unknown} value - candidate path.
 * @param {string} [what] - parameter name for messages.
 * @returns {string} the validated path.
 * @throws {IdeError} `IDE_INVALID_ARGUMENT` for absolute paths, escapes and option-like values.
 */
export function assertRepoPath(value, what = 'path') {
  if (typeof value !== 'string' || value.trim() === '') {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must be a non-empty string`)
  }
  if (value.includes('\u0000')) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must not contain a NUL byte`)
  }
  if (value.startsWith('-')) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must not start with "-" (it would be read as an option)`)
  }
  if (isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value)) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must be relative to the repository root`)
  }
  if (value.split(/[\\/]/).some(segment => segment === '..')) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must not contain a ".." segment`)
  }
  return value
}

/**
 * Validate a list of repository-relative paths.
 *
 * @param {unknown} values - candidate paths.
 * @param {string} [what] - parameter name for messages.
 * @returns {string[]} the validated paths.
 */
export function assertRepoPaths(values, what = 'paths') {
  if (values === undefined) return []
  if (!Array.isArray(values)) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must be an array of paths`)
  }
  return values.map(value => assertRepoPath(value, `${what} entry`))
}

/**
 * Validate a branch name for creation, switching or deletion.
 *
 * @param {unknown} value - candidate branch name.
 * @param {string} [what] - parameter name for messages.
 * @returns {string} the validated name.
 * @throws {IdeError} `IDE_INVALID_ARGUMENT` for anything git would not accept as a plain branch name.
 */
export function assertBranchName(value, what = 'name') {
  if (typeof value !== 'string' || value.length === 0) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must be a non-empty string`)
  }
  if (value.length > 200) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must be at most 200 characters`)
  }
  if (value.startsWith('-')) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must not start with "-" (it would be read as an option)`)
  }
  const plain = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value)
    && !value.includes('..')
    && !value.includes('//')
    && !value.endsWith('/')
    && !value.endsWith('.lock')
    && !value.includes('@{')
  if (!plain || value === 'HEAD') {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must be a plain branch name; got "${value}"`)
  }
  return value
}

/**
 * Build the trailing pathspec arguments for validated paths.
 *
 * The `top` magic makes every path repository-root relative even when the
 * command runs in a session workspace that is a subdirectory of the
 * repository; `literal` keeps git from interpreting `*`, `?` or `:` in a path,
 * and `--` keeps every path out of the option namespace.
 *
 * @param {readonly string[]} paths - validated repository-relative paths.
 * @returns {string[]} argv fragment, empty when no path was given.
 */
export function pathspecArgs(paths) {
  return paths.length === 0 ? [] : ['--', ...paths.map(path => `:(top,literal)${path}`)]
}

/**
 * Prefix subcommand arguments with the global options for the invocation kind.
 *
 * @param {readonly string[]} args - subcommand and its arguments.
 * @param {{ readOnly?: boolean }} [options] - whether the invocation only reads.
 * @returns {string[]} the full argv passed to git.
 */
export function gitArgv(args, options = {}) {
  const globals = options.readOnly === false ? MUTATING_GLOBAL : READ_ONLY_GLOBAL
  return [...globals, ...args]
}
