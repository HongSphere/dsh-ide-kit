/**
 * Host-side routes for the IDE panel.
 *
 * The panel is a browser client; it talks to this Host half through
 * authenticated same-origin Fetch routes. Every route works on the session
 * the panel names, so workspace containment, sandbox policy and versioning stay
 * exactly the same as for the agent tools. Mutations reuse the tool
 * implementations; no second copy of the git logic exists here.
 *
 * @module dsh-ide-kit/ui-routes
 */

import { IDE_CODES, ideError } from './errors.js'
import { NO_EXTERNAL_DIFF, assertRef, assertRepoPaths, gitArgv, pathspecArgs } from './git-args.js'
import { mapFsError, readTextVersioned, resolveInWorkspace } from './files.js'
import { openRepository } from './tools/git-read.js'

/** Prefix of every route this plugin registers. */
export const UI_ROUTE_PREFIX = '/api/dsh-ide'

/**
 * @param {unknown} body - response payload.
 * @param {number} [status] - HTTP status.
 * @returns {Response} a JSON response that the browser never caches.
 */
function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
}

/**
 * @param {unknown} error - caught value.
 * @returns {Response} the browser-readable failure shape.
 */
function fail(error) {
  const message = error instanceof Error ? error.message : String(error)
  const code = error !== null && typeof error === 'object' && typeof /** @type {any} */ (error).code === 'string'
    ? /** @type {any} */ (error).code
    : 'IDE_ERROR'
  return json({ ok: false, error: message, code })
}

/**
 * @param {string} name - query parameter name.
 * @param {URL} url - request URL.
 * @param {number} fallback - value used when the parameter is absent.
 * @param {number} min - smallest accepted value.
 * @param {number} max - largest accepted value.
 * @returns {number} a bounded integer.
 */
function intParam(name, url, fallback, min, max) {
  const raw = url.searchParams.get(name)
  if (raw === null || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${name} must be an integer between ${min} and ${max}`)
  }
  return value
}

/**
 * @param {Request} request - route request.
 * @returns {Promise<Record<string, unknown>>} the JSON object body.
 */
async function readJsonBody(request) {
  let body
  try {
    body = await request.json()
  } catch {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, 'the request body must be a JSON object')
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, 'the request body must be a JSON object')
  }
  return /** @type {Record<string, unknown>} */ (body)
}

/**
 * Build the panel's route handlers.
 *
 * @param {{ platform: object, runner: { runOk: Function }, definitions: readonly object[] }} deps - the same host objects the tools use.
 * @returns {Record<string, (request: Request) => Promise<Response>>} handlers keyed by route name.
 */
export function createUiHandlers({ platform, runner, definitions }) {
  const ctx = platform.ctx
  /** @type {Map<string, any>} */
  const byName = new Map(definitions.map(definition => [definition.name, definition]))

  /**
   * @param {string} name - tool name.
   * @returns {any} the tool definition.
   */
  function tool(name) {
    const definition = byName.get(name)
    if (definition === undefined) {
      throw ideError(
        IDE_CODES.CAPABILITY_UNAVAILABLE,
        `${name} is not available in this profile (the required workspace or sandbox capability is missing)`,
      )
    }
    return definition
  }

  /**
   * @param {unknown} sessionId - id supplied by the browser.
   * @returns {any} the live Session.
   */
  function liveSession(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      throw ideError(IDE_CODES.CONTEXT_UNAVAILABLE, 'no active session was given; open a session first')
    }
    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : ctx.sessions
    if (sessions === undefined || sessions === null || typeof sessions.get !== 'function') {
      throw ideError(IDE_CODES.CAPABILITY_UNAVAILABLE, 'the sessions service is unavailable')
    }
    const session = sessions.get(sessionId)
    if (session === undefined) {
      throw ideError(IDE_CODES.CONTEXT_UNAVAILABLE, 'that session is not active; open it and try again')
    }
    return session
  }

  /**
   * @param {any} session - live session.
   * @param {Request} request - the route request, for its abort signal.
   * @returns {object} a tool execution context.
   */
  function execFor(session, request) {
    return { agent: { session }, signal: request.signal }
  }

  /**
   * Report which write capabilities are available for this session so the panel
   * can disable unavailable controls upfront instead of failing after a click.
   *
   * @param {any} session - live session.
   * @returns {{ fileWrite: boolean, gitWrite: boolean, policyMode: string | null }} capability flags.
   */
  function capabilitiesOf(session) {
    const sandboxPolicy = platform.sandboxPolicy
    let policyMode = null
    if (sandboxPolicy !== undefined && typeof sandboxPolicy.resolve === 'function') {
      const policy = sandboxPolicy.resolve({ session })
      policyMode = typeof policy?.mode === 'string' ? policy.mode : null
    }
    const policyReadOnly = policyMode === 'read-only'
    const fileWrite = byName.has('dsh_ide_file_write') && !policyReadOnly
    const gitWrite = byName.has('dsh_ide_git_stage')
      && !policyReadOnly
      && (sandboxPolicy === undefined || policyMode === 'danger-full-access' || platform.sandbox !== undefined)
    return { fileWrite, gitWrite, policyMode }
  }

  /**
   * When the session workspace is a subdirectory of the repository root,
   * compute its normalized POSIX prefix (e.g. `"sub/"`) so status paths can be
   * scoped and translated to workspace-relative paths.
   *
   * Prefers `git rev-parse --show-prefix`, which works regardless of symlinks,
   * Windows drive-letter casing, or opaque `FsTarget.targetKey` formats.
   *
   * @param {string} repoRoot - repository root path.
   * @param {string} workspace - session workspace path.
   * @param {AbortSignal | undefined} signal - cancellation signal.
   * @returns {Promise<string | null>} trailing-slash prefix, or null if not a subdirectory.
   */
  async function workspacePrefixInRepo(repoRoot, workspace, signal) {
    if (typeof runner.run === 'function') {
      try {
        const res = await runner.run(gitArgv(['rev-parse', '--show-prefix']), { cwd: workspace, signal })
        if (res.code === 0) {
          const prefix = res.stdout.trim().replaceAll('\\', '/')
          if (prefix !== '') return prefix.endsWith('/') ? prefix : `${prefix}/`
        }
      } catch {
        // Fall through to filesystem path comparison.
      }
    }
    const fs = platform.fs
    if (fs === undefined || typeof fs.resolve !== 'function') return null
    try {
      const rootTarget = await fs.resolve(repoRoot, { signal })
      const wsTarget = await fs.resolve(workspace, { signal })
      if (rootTarget.targetKey === wsTarget.targetKey) return null
      if (typeof fs.contains === 'function' && !fs.contains(rootTarget, wsTarget)) return null
      const pathOf = target => (typeof fs.processPath === 'function'
        ? fs.processPath(target)
        : (typeof target?.displayPath === 'string' ? target.displayPath : ''))
      const normalize = value => String(value).replaceAll('\\', '/').replace(/\/+$/, '').replace(/^[A-Z]:/, m => m.toLowerCase())
      const normRoot = normalize(pathOf(rootTarget))
      const normWs = normalize(pathOf(wsTarget))
      const base = `${normRoot}/`
      if (normRoot === '' || !normWs.startsWith(base)) return null
      const rel = normWs.slice(base.length)
      return rel === '' ? null : `${rel}/`
    } catch {
      return null
    }
  }

  return {
    /**
     * GET /api/dsh-ide/status?sessionId=...
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} status data for the panel.
     */
    async status(request) {
      const url = new URL(request.url)
      const session = liveSession(url.searchParams.get('sessionId'))
      const result = await tool('dsh_ide_git_status').execute({}, execFor(session, request))
      const data = { ...result.data }
      const repoRootMatchesWorkspace = data.writeAllowed !== false
      if (!repoRootMatchesWorkspace && typeof data.repository === 'string' && typeof data.workspace === 'string') {
        const prefix = await workspacePrefixInRepo(data.repository, data.workspace, request.signal)
        if (prefix !== null) {
          const scopeList = list => (Array.isArray(list)
            ? list.filter(item => item.startsWith(prefix)).map(item => item.slice(prefix.length))
            : [])
          data.staged = scopeList(data.staged)
          data.unstaged = scopeList(data.unstaged)
          data.untracked = scopeList(data.untracked)
          data.conflicts = scopeList(data.conflicts)
          if (Array.isArray(data.ignored)) data.ignored = scopeList(data.ignored)
          data.subdirectory = prefix.slice(0, -1)
        }
      }
      const caps = capabilitiesOf(session)
      const gitWrite = caps.gitWrite && repoRootMatchesWorkspace
      data.capabilities = { fileWrite: caps.fileWrite, gitWrite, policyMode: caps.policyMode }
      data.writeAllowed = gitWrite
      return json({ ok: true, data, truncated: result.truncated })
    },

    /**
     * GET /api/dsh-ide/branches?sessionId=...
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} local branches.
     */
    async branches(request) {
      const url = new URL(request.url)
      const session = liveSession(url.searchParams.get('sessionId'))
      const result = await tool('dsh_ide_git_branch').execute({ action: 'list' }, execFor(session, request))
      return json({ ok: true, data: result.data, truncated: result.truncated })
    },

    /**
     * GET /api/dsh-ide/dir?sessionId=...&path=...
     *
     * Lazy one-level directory listing for the Explorer (VS Code style).
     * Lists direct children of the requested workspace-relative directory
     * (hiding only `.git` and symlink escapes) and marks git-ignored entries
     * via `git check-ignore` so the UI can render them dimmed.
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} direct children of the directory.
     */
    async dir(request) {
      const url = new URL(request.url)
      const session = liveSession(url.searchParams.get('sessionId'))
      const rawInput = (url.searchParams.get('path') ?? '').trim()
      if (rawInput.startsWith('/') || rawInput.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(rawInput)) {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'path must be relative to the session workspace')
      }
      const rawPath = rawInput.replace(/\/+$/, '')
      const workspace = platform.workingDirectory.get(session)
      const fs = platform.fs
      let root
      let target
      let relDir = ''
      try {
        root = await fs.resolve(workspace, { signal: request.signal })
        if (rawPath === '' || rawPath === '.') {
          target = root
        } else {
          const resolved = await resolveInWorkspace(platform, { workspace, path: rawPath, signal: request.signal })
          target = resolved.target
          relDir = rawPath.replace(/\\/g, '/').replace(/\/+$/, '')
        }
        const info = await fs.stat(target, request.signal)
        if (info === undefined) {
          throw ideError(IDE_CODES.FILE_NOT_FOUND, `"${relDir || '.'}" does not exist`)
        }
        if (info.type !== 'directory') {
          throw ideError(IDE_CODES.NOT_A_DIRECTORY, `"${relDir || '.'}" is not a directory`)
        }
      } catch (error) {
        throw mapFsError(error)
      }

      let rawEntries
      try {
        rawEntries = await fs.listDir(target, request.signal)
      } catch (error) {
        throw mapFsError(error)
      }

      const prefix = relDir === '' ? '' : `${relDir}/`
      /** @type {{ name: string, path: string, type: 'directory' | 'file', ignored: boolean }[]} */
      const entries = []
      for (const entry of rawEntries) {
        if (!entry || typeof entry.name !== 'string' || entry.name === '' || entry.name === '.git') continue
        if (entry.type !== 'directory' && entry.type !== 'file') continue
        if (entry.target && !fs.contains(root, entry.target)) continue
        entries.push({
          name: entry.name,
          path: `${prefix}${entry.name}`,
          type: entry.type,
          ignored: false,
        })
      }

      // Best-effort git ignore marking (silent fallback outside Git repos).
      if (entries.length > 0 && typeof runner?.run === 'function') {
        const ignoredSet = new Set()
        const CHUNK = 100
        for (let i = 0; i < entries.length; i += CHUNK) {
          const slice = entries.slice(i, i + CHUNK)
          const checkPaths = slice.map(item => (item.type === 'directory' ? `${item.path}/` : item.path))
          try {
            const res = await runner.run(
              gitArgv(['-c', 'core.quotePath=false', 'check-ignore', '--', ...checkPaths]),
              { cwd: workspace, signal: request.signal },
            )
            if (res.code === 0 && res.stdout) {
              for (const rawLine of res.stdout.split(/\r?\n/)) {
                if (rawLine !== '') ignoredSet.add(rawLine.replace(/\/+$/, ''))
              }
            } else if (res.code !== 1) {
              // Exit code 128 = not a git repo; stop checking further chunks.
              break
            }
          } catch {
            break
          }
        }
        if (ignoredSet.size > 0) {
          for (const item of entries) {
            if (ignoredSet.has(item.path)) item.ignored = true
          }
        }
      }

      entries.sort((a, b) => {
        if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
        return a.name.localeCompare(b.name)
      })

      const caps = capabilitiesOf(session)
      return json({
        ok: true,
        data: {
          path: relDir,
          entries,
          capabilities: { fileWrite: caps.fileWrite, gitWrite: caps.gitWrite, policyMode: caps.policyMode },
        },
      })
    },

    /**
     * GET /api/dsh-ide/files?sessionId=...
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} workspace files for path filtering and go-to-definition.
     */
    async files(request) {
      const url = new URL(request.url)
      const session = liveSession(url.searchParams.get('sessionId'))
      const result = await tool('dsh_ide_file_find').execute({ pattern: '**', limit: 20000 }, execFor(session, request))
      const caps = capabilitiesOf(session)
      return json({
        ok: true,
        data: {
          ...result.data,
          capabilities: { fileWrite: caps.fileWrite, gitWrite: caps.gitWrite, policyMode: caps.policyMode },
        },
        truncated: result.truncated,
      })
    },

    /**
     * GET /api/dsh-ide/file?sessionId=...&path=...
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} a text file and its version token.
     */
    async file(request) {
      const url = new URL(request.url)
      const session = liveSession(url.searchParams.get('sessionId'))
      const requested = url.searchParams.get('path')
      if (requested === null || requested === '') {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'path is required')
      }
      const workspace = platform.workingDirectory.get(session)
      const resolved = await resolveInWorkspace(platform, { workspace, path: requested, signal: request.signal })
      const info = await readTextVersioned(platform, { target: resolved.target, signal: request.signal })
      return json({
        ok: true,
        path: resolved.path,
        displayPath: resolved.displayPath,
        version: info.version,
        text: info.text,
      })
    },

    /**
     * POST /api/dsh-ide/file-write — body { sessionId, path, content, version? }
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} the saved file and its new version.
     */
    async fileWrite(request) {
      const body = await readJsonBody(request)
      const session = liveSession(body.sessionId)
      if (typeof body.path !== 'string' || typeof body.content !== 'string') {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'path and content must be strings')
      }
      /** @type {Record<string, unknown>} */
      const args = { path: body.path, content: body.content }
      if (typeof body.version === 'string' && body.version !== '') args.version = body.version
      const result = await tool('dsh_ide_file_write').execute(args, execFor(session, request))
      return json({ ok: true, data: result.data, summary: result.summary })
    },

    /**
     * POST /api/dsh-ide/file-move — body { sessionId, from, to, version }
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} the moved file and its new version.
     */
    async fileMove(request) {
      const body = await readJsonBody(request)
      const session = liveSession(body.sessionId)
      if (typeof body.from !== 'string' || typeof body.to !== 'string' || typeof body.version !== 'string') {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'from, to and version must be strings')
      }
      const result = await tool('dsh_ide_file_move').execute(
        { from: body.from, to: body.to, version: body.version, confirm: true },
        execFor(session, request),
      )
      return json({ ok: true, data: result.data, summary: result.summary })
    },

    /**
     * POST /api/dsh-ide/file-delete — body { sessionId, path, version }
     *
     * Carries `confirm: true` because the user confirmed the delete in the
     * panel on this authenticated owner-only route.
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} the deletion result.
     */
    async fileDelete(request) {
      const body = await readJsonBody(request)
      const session = liveSession(body.sessionId)
      if (typeof body.path !== 'string' || typeof body.version !== 'string') {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'path and version must be strings')
      }
      const result = await tool('dsh_ide_file_delete').execute(
        { path: body.path, version: body.version, confirm: true },
        execFor(session, request),
      )
      return json({ ok: true, data: result.data, summary: result.summary })
    },

    /**
     * GET /api/dsh-ide/search?sessionId=...&pattern=...&include=...&limit=...
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} content matches.
     */
    async search(request) {
      const url = new URL(request.url)
      const session = liveSession(url.searchParams.get('sessionId'))
      const pattern = url.searchParams.get('pattern')
      if (pattern === null || pattern === '') {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'pattern is required')
      }
      const limit = intParam('limit', url, 80, 1, 200)
      const caseInsensitive = url.searchParams.get('case_insensitive') === '1'
      const include = url.searchParams.get('include')
      /** @type {Record<string, unknown>} */
      const args = { pattern, limit, case_insensitive: caseInsensitive, context: 0 }
      if (include !== null && include !== '') args.include = include
      const result = await tool('dsh_ide_file_search').execute(args, execFor(session, request))
      return json({ ok: true, data: result.data, truncated: result.truncated })
    },

    /**
     * GET /api/dsh-ide/log?sessionId=...&limit=...&skip=...
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} commit history.
     */
    async log(request) {
      const url = new URL(request.url)
      const session = liveSession(url.searchParams.get('sessionId'))
      const limit = intParam('limit', url, 30, 1, 100)
      const skip = intParam('skip', url, 0, 0, 100000)
      const result = await tool('dsh_ide_git_log').execute({ limit, skip }, execFor(session, request))
      return json({ ok: true, data: result.data, truncated: result.truncated })
    },

    /**
     * GET /api/dsh-ide/diff?sessionId=...&mode=worktree|staged|commit|untracked&commit=...&path=...
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} the unified patch.
     */
    async diff(request) {
      const url = new URL(request.url)
      const session = liveSession(url.searchParams.get('sessionId'))
      const mode = url.searchParams.get('mode') ?? 'worktree'
      if (!['worktree', 'staged', 'commit', 'untracked'].includes(mode)) {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'mode must be one of worktree, staged, commit, untracked')
      }
      const rawPath = url.searchParams.get('path')
      const paths = rawPath === null || rawPath === '' ? [] : assertRepoPaths([rawPath])
      const signal = request.signal
      const workspace = platform.workingDirectory.get(session)
      if (workspace === undefined || typeof workspace !== 'string' || workspace === '') {
        throw ideError(IDE_CODES.CONTEXT_UNAVAILABLE, 'the session has no working directory')
      }

      if (mode === 'untracked') {
        if (paths.length === 0) {
          throw ideError(IDE_CODES.INVALID_ARGUMENT, 'path is required for an untracked file diff')
        }
        const resolved = await resolveInWorkspace(platform, { workspace, path: paths[0], signal })
        const { text } = await readTextVersioned(platform, { target: resolved.target, signal })
        const lines = text.replaceAll('\r\n', '\n').split('\n')
        if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
        const patch = [
          `diff --git a/${paths[0]} b/${paths[0]}`,
          'new file mode 100644',
          '--- /dev/null',
          `+++ b/${paths[0]}`,
          `@@ -0,0 +1,${lines.length} @@`,
          ...lines.map(line => `+${line}`),
          '',
        ].join('\n')
        return json({ ok: true, patch, mode, path: paths[0], commit: null, truncated: false })
      }

      // When the session workspace is a subdirectory of the repository, pass
      // `--relative` so git only emits diffs inside the workspace and uses
      // workspace-relative paths matching `/file` and `/files`.
      let isSubdirectory = false
      if (typeof runner.run === 'function') {
        try {
          const context = await openRepository(platform, runner, execFor(session, request))
          isSubdirectory = !context.relation.same
        } catch {
          isSubdirectory = false
        }
      }
      const relativeArgs = isSubdirectory ? ['--relative'] : []
      const pathArgs = isSubdirectory
        ? (paths.length === 0 ? ['--', '.'] : ['--', ...paths.map(path => `:(literal)${path}`)])
        : pathspecArgs(paths)

      /** @type {string[]} */
      let argv
      if (mode === 'worktree') {
        argv = ['diff', ...NO_EXTERNAL_DIFF, '--patch', ...relativeArgs, ...pathArgs]
      } else if (mode === 'staged') {
        argv = ['diff', '--cached', ...NO_EXTERNAL_DIFF, '--patch', ...relativeArgs, ...pathArgs]
      } else {
        const rawCommit = url.searchParams.get('commit')
        if (rawCommit === null || rawCommit === '') {
          throw ideError(IDE_CODES.INVALID_ARGUMENT, 'commit is required for a commit diff')
        }
        argv = ['show', ...NO_EXTERNAL_DIFF, '--patch', ...relativeArgs, assertRef(rawCommit, 'commit'), ...pathArgs]
      }
      const result = await runner.runOk('diff', gitArgv(argv), { cwd: workspace, signal })
      return json({
        ok: true,
        patch: result.stdout,
        mode,
        path: paths[0] ?? null,
        commit: mode === 'commit' ? url.searchParams.get('commit') : null,
        truncated: result.truncated,
      })
    },

    /**
     * POST /api/dsh-ide/stage — body { sessionId, action: 'stage'|'unstage', paths }
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} mutation result.
     */
    async stage(request) {
      const body = await readJsonBody(request)
      const session = liveSession(body.sessionId)
      if (body.action !== 'stage' && body.action !== 'unstage') {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'action must be stage or unstage')
      }
      if (!Array.isArray(body.paths)) {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'paths must be an array of paths')
      }
      const result = await tool('dsh_ide_git_stage').execute(
        { action: body.action, paths: body.paths },
        execFor(session, request),
      )
      return json({ ok: true, data: result.data, summary: result.summary })
    },

    /**
     * POST /api/dsh-ide/commit — body { sessionId, message }
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} mutation result.
     */
    async commit(request) {
      const body = await readJsonBody(request)
      const session = liveSession(body.sessionId)
      if (typeof body.message !== 'string') {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'message must be a string')
      }
      const result = await tool('dsh_ide_git_commit').execute({ message: body.message }, execFor(session, request))
      return json({ ok: true, data: result.data, summary: result.summary })
    },

    /**
     * POST /api/dsh-ide/branch — body { sessionId, action: 'create'|'switch', name, from? }
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} mutation result.
     */
    async branch(request) {
      const body = await readJsonBody(request)
      const session = liveSession(body.sessionId)
      if (body.action !== 'create' && body.action !== 'switch') {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'action must be create or switch')
      }
      if (typeof body.name !== 'string') {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'name must be a string')
      }
      /** @type {Record<string, unknown>} */
      const args = { action: body.action, name: body.name }
      if (body.action === 'create' && body.from !== undefined) {
        if (typeof body.from !== 'string') throw ideError(IDE_CODES.INVALID_ARGUMENT, 'from must be a string')
        args.from = body.from
      }
      const result = await tool('dsh_ide_git_branch').execute(args, execFor(session, request))
      return json({ ok: true, data: result.data, summary: result.summary })
    },

    /**
     * POST /api/dsh-ide/merge — body { sessionId, action: 'start'|'continue'|'abort', branch? }
     *
     * Abort carries `confirm: true` because the user confirmed the abort in the
     * panel on this authenticated owner-only route.
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} the merge outcome, including conflict state.
     */
    async merge(request) {
      const body = await readJsonBody(request)
      const session = liveSession(body.sessionId)
      if (body.action !== 'start' && body.action !== 'continue' && body.action !== 'abort') {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'action must be start, continue or abort')
      }
      /** @type {Record<string, unknown>} */
      const args = { action: body.action }
      if (body.action === 'start') {
        if (typeof body.branch !== 'string' || body.branch === '') {
          throw ideError(IDE_CODES.INVALID_ARGUMENT, 'branch is required to start a merge')
        }
        args.branch = body.branch
      }
      if (body.action === 'abort') args.confirm = true
      const result = await tool('dsh_ide_git_merge').execute(args, execFor(session, request))
      return json({ ok: true, data: result.data, summary: result.summary })
    },

    /**
     * POST /api/dsh-ide/discard — body { sessionId, path }
     *
     * UI-only single-file restore of unstaged worktree changes. Requires git
     * write capability and the session workspace to be the repository root.
     *
     * @param {Request} request - route request.
     * @returns {Promise<Response>} the restored path.
     */
    async discard(request) {
      const body = await readJsonBody(request)
      const session = liveSession(body.sessionId)
      // Require git mutation capability (sandboxed profile).
      tool('dsh_ide_git_stage')
      if (typeof body.path !== 'string' || body.path.trim() === '') {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'path must be a non-empty string')
      }
      const paths = assertRepoPaths([body.path])
      const context = await openRepository(platform, runner, execFor(session, request))
      if (!context.relation.same) {
        throw ideError(
          IDE_CODES.REPO_ROOT_OUTSIDE_WORKSPACE,
          `the repository root ${context.repo.root} is not the session workspace ${context.workspace}; `
          + 'discarding changes needs the session workspace to be the repository root',
        )
      }
      await runner.runOk(
        'restore',
        gitArgv(['restore', '--worktree', ...pathspecArgs(paths)], { readOnly: false }),
        { cwd: context.workspace, signal: request.signal, readOnly: false, session },
      )
      return json({ ok: true, data: { path: paths[0] }, summary: `discarded changes in ${paths[0]}` })
    },
  }
}

/**
 * Register the panel's routes when the portable connection registry is
 * mounted. The plugin stays usable as agent tools in profiles without it.
 *
 * @param {any} ctx - the plugin context (Cordis).
 * @param {{ platform: object, runner: { runOk: Function }, definitions: readonly object[] }} deps - host dependencies.
 * @returns {void}
 */
export function registerUiRoutes(ctx, deps) {
  if (typeof ctx?.inject !== 'function') return
  const handlers = createUiHandlers(deps)
  const routes = [
    { name: 'status', path: `${UI_ROUTE_PREFIX}/status`, methods: ['GET'] },
    { name: 'branches', path: `${UI_ROUTE_PREFIX}/branches`, methods: ['GET'] },
    { name: 'dir', path: `${UI_ROUTE_PREFIX}/dir`, methods: ['GET'] },
    { name: 'files', path: `${UI_ROUTE_PREFIX}/files`, methods: ['GET'] },
    { name: 'file', path: `${UI_ROUTE_PREFIX}/file`, methods: ['GET'] },
    { name: 'fileWrite', path: `${UI_ROUTE_PREFIX}/file-write`, methods: ['POST'] },
    { name: 'fileMove', path: `${UI_ROUTE_PREFIX}/file-move`, methods: ['POST'] },
    { name: 'fileDelete', path: `${UI_ROUTE_PREFIX}/file-delete`, methods: ['POST'] },
    { name: 'search', path: `${UI_ROUTE_PREFIX}/search`, methods: ['GET'] },
    { name: 'log', path: `${UI_ROUTE_PREFIX}/log`, methods: ['GET'] },
    { name: 'diff', path: `${UI_ROUTE_PREFIX}/diff`, methods: ['GET'] },
    { name: 'stage', path: `${UI_ROUTE_PREFIX}/stage`, methods: ['POST'] },
    { name: 'discard', path: `${UI_ROUTE_PREFIX}/discard`, methods: ['POST'] },
    { name: 'commit', path: `${UI_ROUTE_PREFIX}/commit`, methods: ['POST'] },
    { name: 'branch', path: `${UI_ROUTE_PREFIX}/branch`, methods: ['POST'] },
    { name: 'merge', path: `${UI_ROUTE_PREFIX}/merge`, methods: ['POST'] },
  ]
  ctx.inject(['connection'], connectionCtx => {
    for (const route of routes) {
      connectionCtx.effect(() => connectionCtx.connection.fetch.register({
        path: route.path,
        methods: route.methods,
        requestBody: 'buffered',
        fetch: async request => {
          try {
            return await handlers[route.name](request)
          } catch (error) {
            return fail(error)
          }
        },
      }))
    }
  })
}
