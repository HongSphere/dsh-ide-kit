/**
 * Read-only file tools: find, search and read.
 *
 * They never modify a file. In a Git repository the candidate file list comes
 * from `git ls-files`, so ignore rules apply; outside one it comes from a
 * bounded directory walk. Every result is capped and reports truncation.
 *
 * @module dsh-ide-kit/tools/file-read
 */

import { IDE_CODES, IdeError, ideError } from '../errors.js'
import {
  HEAVY_SKIP_DIRS,
  MAX_FILE_BYTES,
  MAX_LINE_LENGTH,
  globToRegExp,
  mapFsError,
  resolveInWorkspace,
  walkFiles,
} from '../files.js'
import { gitArgv } from '../git-args.js'
import { envelope, envelopeSchema, renderEnvelope } from '../output.js'
import { parseArgs } from '../validate.js'
import { hasNestedQuantifier } from '../regex-guard.js'

/** Maximum characters rendered in a single search result. */
const MAX_RENDER_CHARS = 200_000

/** Cooperative tool-call budget; each git run has its own shorter deadline. */
const TOOL_TIMEOUT_MS = 120_000

/** Files one search may open before it reports truncation. */
const MAX_SEARCH_FILES = 2000

/** Lines longer than this are not matched; they are counted and reported. */
const MAX_MATCH_LINE = 8192

/** Shared canonical output declaration. */
const output = { schema: envelopeSchema(), render: renderEnvelope }

const FIND_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['pattern'],
  properties: {
    pattern: {
      type: 'string',
      minLength: 1,
      maxLength: 200,
      description: 'Glob for the path or the file name: * and ? stay inside one directory, ** crosses directories, [abc] matches one character. A pattern without "/" matches the file name at any depth.',
    },
    path: {
      type: 'string',
      description: 'Directory to search in, or a single file, relative to the session workspace. Defaults to the workspace root.',
    },
    include_ignored: {
      type: 'boolean',
      default: false,
      description: 'In a Git repository, also list files that ignore rules exclude (still skipping heavy dependency/build directories such as node_modules and target).',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 20000,
      default: 200,
      description: 'Maximum number of paths to return.',
    },
  },
}

const SEARCH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['pattern'],
  properties: {
    pattern: {
      type: 'string',
      minLength: 1,
      maxLength: 500,
      description: 'Regular expression (JavaScript syntax) tested against each line.',
    },
    path: {
      type: 'string',
      description: 'Directory to search in, or a single file, relative to the session workspace. Defaults to the workspace root.',
    },
    include: {
      type: 'string',
      description: 'Glob a file must match to be searched, for example "*.ts".',
    },
    case_insensitive: {
      type: 'boolean',
      default: false,
      description: 'Match without regard to letter case.',
    },
    context: {
      type: 'integer',
      minimum: 0,
      maximum: 5,
      default: 0,
      description: 'Lines of context to show around each match.',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 200,
      default: 50,
      description: 'Maximum number of matches to return.',
    },
    include_ignored: {
      type: 'boolean',
      default: false,
      description: 'In a Git repository, also search files that ignore rules exclude (still skipping heavy dependency/build directories such as node_modules and target).',
    },
  },
}

/**
 * @param {string} path - a path with `/` separators.
 * @returns {string} its last segment.
 */
function basenameOf(path) {
  return path.slice(path.lastIndexOf('/') + 1)
}

/**
 * @param {string} value - model-supplied relative directory.
 * @returns {string} the directory without `./` or trailing slashes; `""` for the root.
 */
function normalizeRelative(value) {
  const trimmed = value.replace(/^\.\//, '').replace(/\/+$/, '')
  return trimmed === '.' ? '' : trimmed
}

/**
 * @param {string} line - one source line.
 * @returns {string} the line, clipped for display.
 */
function clip(line) {
  return line.length > MAX_LINE_LENGTH ? `${line.slice(0, MAX_LINE_LENGTH)}…` : line
}

/**
 * Locate the workspace for this call.
 *
 * @param {object} platform - the platform adapter.
 * @param {any} exec - the tool execution context.
 * @returns {{ session: any, workspace: string }} the session and its directory.
 */
function openWorkspace(platform, exec) {
  const session = exec.agent?.session
  if (session === undefined || session === null) {
    throw ideError(IDE_CODES.CONTEXT_UNAVAILABLE, 'this tool needs an agent session to locate the workspace')
  }
  const workingDirectory = platform.workingDirectory
  if (workingDirectory === undefined) {
    throw ideError(IDE_CODES.CAPABILITY_UNAVAILABLE, 'the working-directory service is unavailable')
  }
  return { session, workspace: workingDirectory.get(session) }
}

/**
 * Resolve the optional search directory and require that it is a directory.
 *
 * @param {object} platform - the platform adapter.
 * @param {{ workspace: string, path: unknown, signal?: AbortSignal }} options - workspace and optional directory.
 * @returns {Promise<{ target: object, rel: string }>} the directory target and its workspace-relative path.
 */
async function resolveSearchRoot(platform, { workspace, path, signal }) {
  if (path === undefined) {
    return { target: await platform.fs.resolve(workspace, { signal }), rel: '', isFile: false }
  }
  if (typeof path !== 'string' || path.startsWith('/') || path.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(path)) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, 'path must be relative to the session workspace')
  }
  const resolved = await resolveInWorkspace(platform, { workspace, path, signal })
  const info = await platform.fs.stat(resolved.target, signal)
  if (info === undefined) {
    throw ideError(IDE_CODES.FILE_NOT_FOUND, `"${path}" does not exist`)
  }
  if (info.type !== 'directory' && info.type !== 'file') {
    throw ideError(IDE_CODES.NOT_A_DIRECTORY, `"${path}" is not a directory`)
  }
  return { target: resolved.target, rel: normalizeRelative(path), isFile: info.type === 'file' }
}

/**
 * List the candidate files under a search root.
 *
 * @param {{ platform: object, runner: { run: Function }, workspace: string, root: { target: object, rel: string }, signal?: AbortSignal, includeIgnored: boolean }} options - what to list.
 * @returns {Promise<{ paths: string[], source: 'git' | 'walk' | 'path', truncated: boolean }>} workspace-relative paths.
 */
async function listCandidates({ platform, runner, workspace, root, signal, includeIgnored }) {
  // A file named explicitly is the whole candidate list; ignore rules do not
  // apply to it.
  if (root.isFile === true) {
    return { paths: [root.rel], source: 'path', truncated: false }
  }
  const heavyExcludes = [...HEAVY_SKIP_DIRS]
    .filter(dir => dir !== '.git')
    .map(dir => `--exclude=${dir}/`)
  const argv = ['ls-files', '-z', '--cached', '--others', ...includeIgnored ? heavyExcludes : ['--exclude-standard']]
  let result
  try {
    result = await runner.run(gitArgv(argv), { cwd: workspace, signal })
  } catch (error) {
    // Without git, or without the subprocess capability, file search still
    // works from a bounded walk; every other failure is reported as it is.
    if (!(error instanceof IdeError) || (error.code !== IDE_CODES.GIT_NOT_FOUND && error.code !== IDE_CODES.CAPABILITY_UNAVAILABLE)) {
      throw error
    }
  }
  if (result !== undefined && result.code === 0) {
    const complete = result.stdout.endsWith('\u0000')
    const tokens = result.stdout.split('\u0000')
    if (!complete) tokens.pop()
    // `ls-files --cached` still lists an index entry whose file was deleted
    // from the worktree; drop those so a result never names a missing file.
    let gone = new Set()
    try {
      const deleted = await runner.run(gitArgv(['ls-files', '-z', '--deleted']), { cwd: workspace, signal })
      if (deleted.code === 0) gone = new Set(deleted.stdout.split('\u0000').filter(token => token !== ''))
    } catch {
      // Best effort: without this list the candidates may name a deleted file.
    }
    const prefix = root.rel === '' ? '' : `${root.rel}/`
    const paths = tokens.filter(token => token !== ''
      && !gone.has(token)
      && (root.rel === '' || token.startsWith(prefix)))
    return { paths, source: 'git', truncated: result.truncated || !complete }
  }
  const walked = await walkFiles(platform, { root: root.target, signal })
  const prefix = root.rel === '' ? '' : `${root.rel}/`
  return {
    paths: walked.files.map(file => `${prefix}${file.rel}`),
    source: 'walk',
    truncated: walked.truncated,
  }
}

/**
 * Render one file's matches with merged context windows.
 *
 * @param {string} rel - workspace-relative path.
 * @param {readonly string[]} lines - the file's lines.
 * @param {readonly number[]} hits - 0-based matching line indexes.
 * @param {number} context - context lines around each hit.
 * @returns {string} one summary block.
 */
function renderMatchBlock(rel, lines, hits, context) {
  const hitSet = new Set(hits)
  const wanted = new Set()
  for (const hit of hits) {
    for (let index = Math.max(0, hit - context); index <= Math.min(lines.length - 1, hit + context); index += 1) {
      wanted.add(index)
    }
  }
  const ordered = [...wanted].sort((left, right) => left - right)
  /** @type {string[]} */
  const rendered = []
  let previous = -2
  for (const index of ordered) {
    if (previous !== -2 && index !== previous + 1) rendered.push('  …')
    rendered.push(`${hitSet.has(index) ? '>' : ' '} ${index + 1}: ${clip(lines[index])}`)
    previous = index
  }
  return `${rel}\n${rendered.join('\n')}`
}

/**
 * Build the read-only file tool definitions.
 *
 * @param {{ platform: object, runner: { run: Function } }} deps - the platform adapter and git runner.
 * @returns {object[]} tool definitions ready for `ctx.tools.register`.
 */
export function createFileReadTools({ platform, runner }) {
  const findTool = {
    name: 'dsh_ide_file_find',
    description:
      'Find files in the session workspace by path or file name pattern. In a Git repository, when git is '
      + 'available, ignore rules apply; otherwise the workspace is walked with a cap and ignore rules are not '
      + 'applied. Read-only; results are capped and report truncation.',
    parameters: FIND_SCHEMA,
    output,
    timeoutMs: TOOL_TIMEOUT_MS,
    isConcurrencySafe: () => true,
    /**
     * @param {unknown} rawArgs - model arguments.
     * @param {any} exec - tool execution context.
     * @returns {Promise<object>} the canonical envelope.
     */
    async execute(rawArgs, exec) {
      const args = parseArgs('dsh_ide_file_find', FIND_SCHEMA, rawArgs)
      const { workspace } = openWorkspace(platform, exec)
      const matcher = globToRegExp(args.pattern)
      const matchBasename = !args.pattern.includes('/')
      const root = await resolveSearchRoot(platform, { workspace, path: args.path, signal: exec.signal })
      const candidates = await listCandidates({
        platform,
        runner,
        workspace,
        root,
        signal: exec.signal,
        includeIgnored: args.include_ignored,
      })
      const matched = candidates.paths
        .filter(path => matcher.test(path) || (matchBasename && matcher.test(basenameOf(path))))
        .sort()
      const shown = matched.slice(0, args.limit)
      const truncated = candidates.truncated || matched.length > shown.length
      const scope = root.rel === '' ? '' : ` under ${root.rel}`
      /** @type {string[]} */
      const parts = [`${matched.length} file(s) matching "${args.pattern}"${scope} (source: ${candidates.source})`]
      if (shown.length === 0) {
        parts.push('no matching file')
      } else {
        parts.push(...shown)
        if (matched.length > shown.length) {
          parts.push(`… and ${matched.length - shown.length} more; raise limit or narrow the pattern`)
        }
      }
      if (candidates.truncated) parts.push('the candidate list was cut short; narrow the path or the pattern')
      return envelope(
        parts.join('\n'),
        {
          pattern: args.pattern,
          path: root.rel,
          source: candidates.source,
          files: shown,
          total: matched.length,
        },
        truncated,
      )
    },
  }

  const searchTool = {
    name: 'dsh_ide_file_search',
    description:
      'Search file contents in the session workspace with a regular expression and return matching lines with '
      + 'their line numbers and optional context. In a Git repository, when git is available, ignore rules apply; '
      + 'otherwise a bounded walk is used and ignore rules are not applied. Read-only; the number of matches and '
      + 'of opened files is capped and truncation is reported. A pattern that repeats a group containing a '
      + 'quantifier or an alternation is refused, and lines longer than 8192 characters are skipped and counted.',
    parameters: SEARCH_SCHEMA,
    output,
    timeoutMs: TOOL_TIMEOUT_MS,
    isConcurrencySafe: () => true,
    /**
     * @param {unknown} rawArgs - model arguments.
     * @param {any} exec - tool execution context.
     * @returns {Promise<object>} the canonical envelope.
     */
    async execute(rawArgs, exec) {
      const args = parseArgs('dsh_ide_file_search', SEARCH_SCHEMA, rawArgs)
      const { workspace } = openWorkspace(platform, exec)
      let regex
      try {
        regex = new RegExp(args.pattern, args.case_insensitive ? 'i' : '')
      } catch (error) {
        throw ideError(
          IDE_CODES.INVALID_ARGUMENT,
          `pattern is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      if (hasNestedQuantifier(args.pattern)) {
        throw ideError(
          IDE_CODES.INVALID_ARGUMENT,
          'pattern repeats a group that itself contains a quantifier or an alternation, which can take '
          + 'exponential time; rewrite it without a nested repetition, or search for the alternatives separately',
        )
      }
      const includeMatcher = args.include === undefined ? undefined : globToRegExp(args.include)
      const includeBasename = args.include === undefined || !args.include.includes('/')
      const root = await resolveSearchRoot(platform, { workspace, path: args.path, signal: exec.signal })
      const candidates = await listCandidates({
        platform,
        runner,
        workspace,
        root,
        signal: exec.signal,
        includeIgnored: args.include_ignored,
      })

      /** @type {Array<{ path: string, line: number, text: string }>} */
      const matches = []
      /** @type {string[]} */
      const blocks = []
      let budget = MAX_RENDER_CHARS
      let scanned = 0
      let truncated = candidates.truncated
      const skipped = { binary: 0, large: 0, unreadable: 0, long_lines: 0 }

      for (const rel of candidates.paths) {
        if (includeMatcher !== undefined && !(includeMatcher.test(rel) || (includeBasename && includeMatcher.test(basenameOf(rel))))) {
          continue
        }
        if (scanned >= MAX_SEARCH_FILES) {
          truncated = true
          break
        }
        scanned += 1

        let target
        try {
          ;({ target } = await resolveInWorkspace(platform, { workspace, path: rel, signal: exec.signal }))
        } catch {
          skipped.unreadable += 1
          continue
        }
        const info = await platform.fs.stat(target, exec.signal)
        if (info === undefined || info.type !== 'file') continue
        if (typeof info.size === 'number' && info.size >= MAX_FILE_BYTES) {
          skipped.large += 1
          continue
        }
        let text
        try {
          text = await platform.fs.readText(target, exec.signal)
        } catch (error) {
          const mapped = mapFsError(error)
          if (mapped instanceof IdeError && mapped.code === IDE_CODES.NOT_TEXT_FILE) skipped.binary += 1
          else if (mapped instanceof IdeError && mapped.code === IDE_CODES.FILE_TOO_LARGE) skipped.large += 1
          else skipped.unreadable += 1
          continue
        }

        const lines = text.replaceAll('\r\n', '\n').split('\n')
        if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
        /** @type {number[]} */
        const hits = []
        for (let index = 0; index < lines.length; index += 1) {
          if (lines[index].length > MAX_MATCH_LINE) {
            skipped.long_lines += 1
            continue
          }
          if (regex.test(lines[index])) hits.push(index)
        }
        if (hits.length === 0) continue

        // A full match list is only "truncated" when another matching line
        // actually exists; reaching the limit exactly is not truncation.
        const capacity = args.limit - matches.length
        const taken = hits.slice(0, capacity)
        const moreHits = hits.length > taken.length
        if (taken.length > 0) {
          const block = renderMatchBlock(rel, lines, taken, args.context)
          if (block.length + 1 > budget) {
            truncated = true
            break
          }
          for (const hit of taken) {
            matches.push({ path: rel, line: hit + 1, text: clip(lines[hit]) })
          }
          blocks.push(block)
          budget -= block.length + 1
        }
        if (moreHits) {
          truncated = true
          break
        }
      }

      const flags = args.case_insensitive ? 'i' : ''
      /** @type {string[]} */
      const parts = [`${matches.length} match(es) for /${args.pattern}/${flags} in ${scanned} file(s) (source: ${candidates.source})`]
      if (blocks.length === 0) {
        parts.push('no matching line')
      } else {
        parts.push(...blocks)
      }
      if (truncated) parts.push('output truncated; raise limit or narrow the search')
      /** @type {string[]} */
      const skippedParts = []
      if (skipped.binary > 0) skippedParts.push(`${skipped.binary} binary file(s)`)
      if (skipped.large > 0) skippedParts.push(`${skipped.large} oversized file(s)`)
      if (skipped.unreadable > 0) skippedParts.push(`${skipped.unreadable} unreadable file(s)`)
      if (skipped.long_lines > 0) skippedParts.push(`${skipped.long_lines} line(s) longer than ${MAX_MATCH_LINE} characters`)
      if (skippedParts.length > 0) parts.push(`skipped ${skippedParts.join(', ')}`)
      return envelope(
        parts.join('\n'),
        {
          pattern: args.pattern,
          path: root.rel,
          source: candidates.source,
          matches,
          files_scanned: scanned,
          skipped,
        },
        truncated,
      )
    },
  }

  return [findTool, searchTool]
}
