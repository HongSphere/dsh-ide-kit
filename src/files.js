/**
 * File access shared by the file tools: workspace containment, version-guarded
 * reads, glob matching, bounded directory walking and literal multi-edit.
 *
 * Every mutation goes through `ctx.fs` with the session's resolved sandbox
 * policy; nothing here touches `node:fs`.
 *
 * @module dsh-ide-kit/files
 */

import { IDE_CODES, ideError } from './errors.js'

/** Files at or above this size are not read or searched. */
export const MAX_FILE_BYTES = 4 * 1024 * 1024
/** Directory entries one walk may scan. */
export const MAX_SCAN_ENTRIES = 20_000
/** Deepest directory level one walk descends into. */
export const MAX_SCAN_DEPTH = 64
/** Longest line the read and search tools render in full. */
export const MAX_LINE_LENGTH = 1000

/** Heavy dependency/build/cache directories skipped during fallback walks and ignored-file listings. */
export const HEAVY_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'target',
  'build',
  'dist',
  '.gradle',
  '__pycache__',
  '.venv',
  'venv',
  '.next',
  '.nuxt',
  '.vite',
  '.turbo',
  '.svelte-kit',
  '.cache',
  '.parcel-cache',
  '.angular',
  '.pnpm-store',
  'coverage',
])

/**
 * @param {unknown} value - candidate path.
 * @param {string} [what] - parameter name for messages.
 * @returns {string} the validated path.
 * @throws {import('./errors.js').IdeError} `IDE_INVALID_ARGUMENT` for blank or NUL-bearing paths.
 */
export function assertPath(value, what = 'path') {
  if (typeof value !== 'string' || value.trim() === '') {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must be a non-empty string`)
  }
  if (value.includes('\u0000')) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${what} must not contain a NUL byte`)
  }
  return value
}

/**
 * Resolve one model-supplied path and require that it stays inside the session
 * workspace. Resolution follows symlinks, so a link pointing outside the
 * workspace is rejected here.
 *
 * @param {object} platform - the platform adapter.
 * @param {{ workspace: string, path: unknown, signal?: AbortSignal }} options - path and workspace.
 * @returns {Promise<{ root: object, target: object, path: string, displayPath: string }>} the resolved target.
 * @throws {import('./errors.js').IdeError} `IDE_PATH_OUTSIDE_WORKSPACE` when the path escapes.
 */
export async function resolveInWorkspace(platform, { workspace, path, signal }) {
  const fs = platform.fs
  const requested = assertPath(path)
  const root = await fs.resolve(workspace, { signal })
  const target = await fs.resolve(requested, { cwd: workspace, signal })
  if (!fs.contains(root, target)) {
    throw ideError(
      IDE_CODES.PATH_OUTSIDE_WORKSPACE,
      `"${requested}" resolves outside the session workspace ${workspace}`,
    )
  }
  return { root, target, path: fs.processPath(target), displayPath: target.displayPath }
}

/**
 * Translate a filesystem provider error into this plugin's vocabulary.
 *
 * @param {unknown} error - caught value.
 * @param {{ createIntent?: boolean }} [context] - whether a create-if-absent write was intended.
 * @returns {unknown} an {@link import('./errors.js').IdeError}, or the original value when it is not a filesystem error.
 */
export function mapFsError(error, context = {}) {
  if (error === null || typeof error !== 'object') return error
  const candidate = /** @type {{ code?: unknown, message?: unknown }} */ (error)
  const code = typeof candidate.code === 'string' ? candidate.code : ''
  if (!code.startsWith('FS_')) return error
  const detail = typeof candidate.message === 'string' ? candidate.message : code
  switch (code) {
    case 'FS_SANDBOX_DENIED':
      return ideError(IDE_CODES.SANDBOX_DENIED, `${detail}; this plugin never widens the session file policy`)
    case 'FS_STALE_VERSION':
      return ideError(IDE_CODES.VERSION_CONFLICT, `${detail}; read the file again and retry with the new version`)
    case 'FS_NOT_OBSERVED':
      return context.createIntent === true
        ? ideError(IDE_CODES.FILE_EXISTS, `${detail}; the file already exists, so read it and pass its version to replace it`)
        : ideError(IDE_CODES.VERSION_CONFLICT, `${detail}; read the file again and retry with the new version`)
    case 'FS_ALREADY_EXISTS':
      return ideError(IDE_CODES.FILE_EXISTS, detail)
    case 'FS_NOT_FOUND':
      return ideError(IDE_CODES.FILE_NOT_FOUND, detail)
    case 'FS_NOT_REGULAR_FILE':
      return ideError(IDE_CODES.NOT_A_FILE, detail)
    case 'FS_NOT_DIRECTORY':
      return ideError(IDE_CODES.NOT_A_DIRECTORY, detail)
    case 'FS_NOT_TEXT':
      return ideError(IDE_CODES.NOT_TEXT_FILE, detail)
    case 'FS_TOO_LARGE':
      return ideError(IDE_CODES.FILE_TOO_LARGE, detail)
    case 'FS_SAME_TARGET':
      return ideError(IDE_CODES.INVALID_ARGUMENT, detail)
    case 'FS_ABORTED':
      return error
    default:
      return ideError(IDE_CODES.IO_ERROR, detail)
  }
}

/**
 * Read one regular text file with a stable version token.
 *
 * The version is taken before and after the read; a file that changed in
 * between is read again, and a file that keeps changing is refused.
 *
 * @param {object} platform - the platform adapter.
 * @param {{ target: object, signal?: AbortSignal, maxBytes?: number }} options - target and limits.
 * @returns {Promise<{ text: string, version: string, size?: number }>} the text and the version it was read at.
 */
export async function readTextVersioned(platform, { target, signal, maxBytes = MAX_FILE_BYTES }) {
  const fs = platform.fs
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const before = await fs.stat(target, signal)
    if (before === undefined) {
      throw ideError(IDE_CODES.FILE_NOT_FOUND, `"${target.displayPath}" does not exist`)
    }
    if (before.type !== 'file') {
      throw ideError(IDE_CODES.NOT_A_FILE, `"${target.displayPath}" is not a regular file`)
    }
    if (typeof before.size === 'number' && before.size >= maxBytes) {
      throw ideError(
        IDE_CODES.FILE_TOO_LARGE,
        `"${target.displayPath}" is ${before.size} bytes; this tool reads files up to ${maxBytes} bytes`,
      )
    }
    let text
    try {
      text = await fs.readText(target, signal)
    } catch (error) {
      throw mapFsError(error)
    }
    const after = await fs.stat(target, signal)
    if (after !== undefined && after.version === before.version) {
      return { text, version: before.version, size: before.size }
    }
  }
  throw ideError(
    IDE_CODES.VERSION_CONFLICT,
    `"${target.displayPath}" kept changing while it was read; read it again`,
  )
}

/**
 * Translate one glob into an anchored regular expression.
 *
 * `*` and `?` stay inside one path segment, `**` crosses segments, `**\/`
 * matches zero or more directories, and `[abc]` / `[!abc]` match one
 * character. Everything else is literal.
 *
 * @param {string} pattern - the glob.
 * @returns {RegExp} the anchored expression.
 * @throws {import('./errors.js').IdeError} `IDE_INVALID_ARGUMENT` for an unusable pattern.
 */
export function globToRegExp(pattern) {
  if (typeof pattern !== 'string' || pattern === '') {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, 'pattern must be a non-empty string')
  }
  if (pattern.includes('\u0000')) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, 'pattern must not contain a NUL byte')
  }
  let source = '^'
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index]
    if (character === '*') {
      if (pattern[index + 1] === '*') {
        index += 1
        if (pattern[index + 1] === '/') {
          index += 1
          source += '(?:[^/]+/)*'
        } else {
          source += '.*'
        }
      } else {
        source += '[^/]*'
      }
      continue
    }
    if (character === '?') {
      source += '[^/]'
      continue
    }
    if (character === '[') {
      const close = pattern.indexOf(']', index + 1)
      if (close === -1) {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'pattern has an unclosed "["')
      }
      const body = pattern.slice(index + 1, close)
      if (body === '' || body.includes('/')) {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'pattern has an unusable character class')
      }
      source += body.startsWith('!') ? `[^${body.slice(1)}]` : `[${body}]`
      index = close
      continue
    }
    source += character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`${source}$`)
}

/**
 * Walk a directory tree, skipping `.git`, with hard caps on entries and depth.
 *
 * @param {object} platform - the platform adapter.
 * @param {{ root: object, signal?: AbortSignal, maxEntries?: number }} options - where to walk.
 * @returns {Promise<{ files: Array<{ rel: string, target: object, size?: number }>, scanned: number, truncated: boolean }>} the files found.
 */
export async function walkFiles(platform, { root, signal, maxEntries = MAX_SCAN_ENTRIES }) {
  const fs = platform.fs
  /** @type {Array<{ rel: string, target: object, size?: number }>} */
  const files = []
  let scanned = 0
  let truncated = false
  const stack = [{ target: root, rel: '', depth: 0 }]
  while (stack.length > 0) {
    const current = stack.pop()
    if (current === undefined) break
    if (current.depth > MAX_SCAN_DEPTH) {
      truncated = true
      continue
    }
    let entries
    try {
      entries = await fs.listDir(current.target, signal)
    } catch {
      continue
    }
    for (const entry of entries) {
      // A symlinked directory is reported by its resolved target; never leave
      // the workspace through it.
      if (!fs.contains(root, entry.target)) continue
      scanned += 1
      if (scanned > maxEntries) return { files, scanned, truncated: true }
      const rel = current.rel === '' ? entry.name : `${current.rel}/${entry.name}`
      if (entry.type === 'directory') {
        if (HEAVY_SKIP_DIRS.has(entry.name)) continue
        stack.push({ target: entry.target, rel, depth: current.depth + 1 })
      } else if (entry.type === 'file') {
        files.push({ rel, target: entry.target, size: entry.size })
      }
    }
  }
  return { files, scanned, truncated }
}
