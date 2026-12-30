/**
 * Fakes shared by the unit tests: a filesystem provider, a git runner and a
 * tool execution context.
 */

import { gitFailure } from '../src/errors.js'

/**
 * @param {string} stdout - process stdout.
 * @param {{ code?: number, stderr?: string, truncated?: boolean }} [extra] - overrides.
 * @returns {{ code: number, signal: null, stdout: string, stderr: string, truncated: boolean }} a settled git result.
 */
export function gitResult(stdout, extra = {}) {
  return {
    code: extra.code ?? 0,
    signal: null,
    stdout,
    stderr: extra.stderr ?? '',
    truncated: extra.truncated ?? false,
  }
}

/**
 * A runner whose answers come from a handler that inspects the argv.
 *
 * @param {(args: string[], options: object) => object} handler - returns one git result.
 * @returns {{ calls: Array<{ args: string[], options: object }>, run: Function, runOk: Function }} the fake runner.
 */
export function fakeRunner(handler) {
  /** @type {Array<{ args: string[], options: object }>} */
  const calls = []
  const run = async (args, options = {}) => {
    calls.push({ args, options })
    return handler(args, options)
  }
  const runOk = async (label, args, options = {}) => {
    const result = await run(args, options)
    if (result.code !== 0) throw gitFailure(label, result)
    return result
  }
  return { calls, run, runOk }
}

/**
 * A filesystem provider with a fixed set of existing paths.
 *
 * @param {readonly string[]} [existing] - absolute paths that exist.
 * @returns {object} the fake `ctx.fs`.
 */
export function fakeFs(existing = []) {
  const present = new Set(existing)
  return {
    async resolve(path) {
      return { targetKey: path, displayPath: path }
    },
    async stat(target) {
      return present.has(target.targetKey) ? { version: 'v1', type: 'file', size: 0 } : undefined
    },
    contains(parent, child) {
      return child.targetKey === parent.targetKey || child.targetKey.startsWith(`${parent.targetKey}/`)
    },
  }
}

/**
 * A platform adapter for a workspace at `/repo`.
 *
 * @param {{ workspace?: string, existing?: readonly string[] }} [options] - workspace path and existing files.
 * @returns {object} the fake platform.
 */
export function fakePlatform(options = {}) {
  const workspace = options.workspace ?? '/repo'
  return {
    workingDirectory: { get: () => workspace },
    fs: fakeFs(options.existing ?? []),
  }
}

/**
 * @param {{ workspace?: string }} [options] - unused; kept for symmetry.
 * @returns {{ agent: { session: { id: string } }, signal: undefined }} a tool execution context.
 */
export function fakeExec() {
  return { agent: { session: { id: 'session-1' } }, signal: undefined }
}

/**
 * A runner that answers repository discovery and delegates everything else.
 *
 * @param {{ root?: string, gitDir?: string, inside?: string, other?: (args: string[], options: object) => object }} [options] - discovery answers.
 * @returns {{ calls: Array<{ args: string[], options: object }>, run: Function, runOk: Function }} the fake runner.
 */
export function repoRunner(options = {}) {
  const root = options.root ?? '/repo'
  const gitDir = options.gitDir ?? `${root}/.git`
  return fakeRunner((args, callOptions) => {
    if (args.includes('--show-toplevel')) return gitResult(`${root}\n`)
    if (args.includes('--is-inside-work-tree')) return gitResult(`${options.inside ?? 'true'}\n`)
    if (args.includes('--absolute-git-dir')) return gitResult(`${gitDir}\n`)
    return options.other === undefined ? gitResult('') : options.other(args, callOptions)
  })
}

/**
 * @param {string} input - an absolute or relative path.
 * @returns {string} the normalized absolute path.
 */
export function normalizePath(input) {
  /** @type {string[]} */
  const parts = []
  for (const segment of String(input).split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      parts.pop()
      continue
    }
    parts.push(segment)
  }
  return `/${parts.join('/')}`
}

/**
 * @param {string} code - an `FS_*` code.
 * @param {string} message - the message.
 * @returns {Error} a value shaped like a filesystem provider error.
 */
function fsError(code, message) {
  return Object.assign(new Error(message), { name: 'FsError', code })
}

/**
 * An in-memory filesystem provider with the parts of the `ctx.fs` contract
 * the file tools use: canonical targets, versions, guarded mutations.
 *
 * @param {Record<string, string>} [files] - initial absolute path → text.
 * @param {{ links?: Record<string, string>, binary?: readonly string[], denyWrites?: boolean, failSourceRemoval?: boolean }} [options] - behaviour switches.
 * @returns {object} the fake provider; `calls` records every mutation.
 */
export function memoryFs(files = {}, options = {}) {
  const links = options.links ?? {}
  const binary = new Set(options.binary ?? [])
  /** @type {Map<string, { text: string, version: string }>} */
  const entries = new Map()
  /** @type {Array<Record<string, unknown>>} */
  const calls = []
  let counter = 0
  const nextVersion = () => `v${(counter += 1)}`
  for (const [path, text] of Object.entries(files)) {
    entries.set(normalizePath(path), { text, version: nextVersion() })
  }

  /**
   * @returns {Set<string>} every directory implied by the files, plus the root.
   */
  function directories() {
    const dirs = new Set(['/'])
    for (const path of entries.keys()) {
      const parts = path.split('/').filter(Boolean)
      for (let index = 1; index < parts.length; index += 1) {
        dirs.add(`/${parts.slice(0, index).join('/')}`)
      }
    }
    return dirs
  }

  return {
    calls,
    sandboxMode: 'workspace-write',
    /**
     * @param {string} path - absolute path.
     * @returns {{ text: string, version: string } | undefined} the current entry.
     */
    entry(path) {
      return entries.get(normalizePath(path))
    },
    async resolve(path, resolveOptions = {}) {
      const base = resolveOptions.cwd === undefined ? '/' : normalizePath(resolveOptions.cwd)
      const raw = String(path).startsWith('/') ? String(path) : `${base}/${path}`
      let resolved = normalizePath(raw)
      // Follow a link on any prefix of the path, like a real filesystem does.
      const prefixes = Object.keys(links)
        .map(link => normalizePath(link))
        .sort((left, right) => right.length - left.length)
      for (const prefix of prefixes) {
        if (resolved === prefix || resolved.startsWith(`${prefix}/`)) {
          resolved = normalizePath(`${links[prefix]}${resolved.slice(prefix.length)}`)
          break
        }
      }
      return { targetKey: resolved, displayPath: resolved }
    },
    processPath(target) {
      return target.targetKey
    },
    contains(parent, child) {
      return parent.targetKey === '/'
        || child.targetKey === parent.targetKey
        || child.targetKey.startsWith(`${parent.targetKey}/`)
    },
    async stat(target) {
      const entry = entries.get(target.targetKey)
      if (entry !== undefined) return { version: entry.version, type: 'file', size: entry.text.length }
      if (directories().has(target.targetKey)) return { version: 'dir', type: 'directory' }
      return undefined
    },
    async listDir(target) {
      const dir = target.targetKey
      if (!directories().has(dir)) throw fsError('FS_NOT_DIRECTORY', `${dir} is not a directory`)
      const prefix = dir === '/' ? '/' : `${dir}/`
      /** @type {Map<string, object>} */
      const children = new Map()
      for (const [path, entry] of entries) {
        if (!path.startsWith(prefix)) continue
        const rest = path.slice(prefix.length)
        const [name, ...more] = rest.split('/')
        if (more.length === 0) {
          children.set(name, {
            name,
            type: 'file',
            target: { targetKey: path, displayPath: path },
            version: entry.version,
            size: entry.text.length,
          })
        } else if (!children.has(name)) {
          const childPath = `${prefix}${name}`
          children.set(name, { name, type: 'directory', target: { targetKey: childPath, displayPath: childPath } })
        }
      }
      return [...children.values()].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    },
    async readText(target) {
      const entry = entries.get(target.targetKey)
      if (entry === undefined) throw fsError('FS_NOT_FOUND', `${target.targetKey} not found`)
      if (binary.has(target.targetKey)) throw fsError('FS_NOT_TEXT', `${target.targetKey} is not text`)
      return entry.text
    },
    async writeText(target, content, expected, _signal, policy) {
      calls.push({ op: 'writeText', path: target.targetKey, content, expected, policy })
      if (options.denyWrites === true) {
        throw fsError('FS_SANDBOX_DENIED', `cannot write "${target.targetKey}": file access denied under workspace-write mode`)
      }
      const existing = entries.get(target.targetKey)
      if (expected?.kind === 'createIfAbsent' && existing !== undefined) {
        throw fsError('FS_NOT_OBSERVED', `${target.targetKey} already exists`)
      }
      if (expected?.kind === 'replaceIfVersion' && (existing === undefined || existing.version !== expected.version)) {
        throw fsError('FS_STALE_VERSION', `${target.targetKey} is stale`)
      }
      const version = nextVersion()
      entries.set(target.targetKey, { text: content, version })
      return { operation: existing === undefined ? 'create' : 'update', version, before: existing?.text ?? null, after: content }
    },
    async deleteFile(target, expected, _signal, policy) {
      calls.push({ op: 'deleteFile', path: target.targetKey, expected, policy })
      const existing = entries.get(target.targetKey)
      if (existing === undefined || (expected !== undefined && existing.version !== expected.version)) {
        throw fsError('FS_STALE_VERSION', `${target.targetKey} is stale`)
      }
      entries.delete(target.targetKey)
      return { before: existing.text }
    },
    async moveFile(source, destination, moveOptions, _signal, policy) {
      calls.push({ op: 'moveFile', from: source.targetKey, to: destination.targetKey, options: moveOptions, policy })
      if (source.targetKey === destination.targetKey) {
        throw fsError('FS_SAME_TARGET', 'source and destination are the same file')
      }
      const existing = entries.get(source.targetKey)
      const guard = moveOptions?.expectedSource
      if (existing === undefined || (guard !== undefined && existing.version !== guard.version)) {
        throw fsError('FS_STALE_VERSION', `${source.targetKey} is stale`)
      }
      if (entries.has(destination.targetKey)) {
        throw fsError('FS_NOT_OBSERVED', `${destination.targetKey} already exists`)
      }
      const version = nextVersion()
      entries.set(destination.targetKey, { text: existing.text, version })
      const destinationOutcome = { operation: 'create', version, before: null, after: existing.text }
      if (options.failSourceRemoval === true) {
        return {
          sourceBefore: existing.text,
          destination: destinationOutcome,
          sourceDeleted: false,
          sourceFailure: { code: 'FS_PERMISSION_DENIED', message: 'source is locked' },
        }
      }
      entries.delete(source.targetKey)
      return { sourceBefore: existing.text, destination: destinationOutcome, sourceDeleted: true }
    },
  }
}

/**
 * A platform adapter around a filesystem fake, recording emitted events.
 *
 * @param {object} fs - the filesystem fake.
 * @param {{ workspace?: string, approval?: object, sandboxPolicy?: object }} [options] - overrides.
 * @returns {object} the fake platform; `events` records every emitted event.
 */
export function filePlatform(fs, options = {}) {
  const workspace = options.workspace ?? '/repo'
  /** @type {Array<{ event: string, args: unknown[] }>} */
  const events = []
  return {
    events,
    workingDirectory: { get: () => workspace },
    fs,
    sandboxPolicy: options.sandboxPolicy ?? {
      resolve: () => ({ mode: 'workspace-write', workspaceRoot: workspace }),
    },
    approval: options.approval,
    emit(event, ...args) {
      events.push({ event, args })
    },
  }
}

/**
 * @param {string | ((request: object) => string)} outcome - the answer, or a function of the request.
 * @returns {object} a fake approval service that records its requests.
 */
export function fakeApproval(outcome = 'allowed-once') {
  /** @type {object[]} */
  const requests = []
  return {
    requests,
    async request(request) {
      requests.push(request)
      return typeof outcome === 'function' ? outcome(request) : outcome
    },
  }
}
