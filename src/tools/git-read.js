/**
 * Read-only git tools: status, diff and log.
 *
 * They never change the repository: optional locks, fsmonitor, external diff
 * and textconv are disabled, and no editor or credential prompt can appear.
 *
 * @module dsh-ide-kit/tools/git-read
 */

import { IDE_CODES, gitFailure, ideError } from '../errors.js'
import { NO_EXTERNAL_DIFF, assertRef, assertRepoPaths, gitArgv, pathspecArgs } from '../git-args.js'
import { LOG_FORMAT, parseLogRecords, parseStatusV2, summarizeStatus } from '../git-parse.js'
import { envelope, envelopeSchema, renderEnvelope } from '../output.js'
import { classifyRepo, discoverRepo, readRepoState } from '../repo.js'
import { parseArgs } from '../validate.js'

/** Paths listed per group before the summary says "and N more". */
const LIST_LIMIT = 100

/** Cooperative tool-call budget; each git run has its own shorter deadline. */
const TOOL_TIMEOUT_MS = 60_000

/** Shared canonical output declaration. */
const output = { schema: envelopeSchema(), render: renderEnvelope }

/**
 * @param {string} label - group name.
 * @param {readonly string[]} paths - paths in the group.
 * @returns {string} one summary block.
 */
function listBlock(label, paths) {
  if (paths.length === 0) return `${label}: none`
  const shown = paths.slice(0, LIST_LIMIT)
  const body = shown.map(path => `  ${path}`).join('\n')
  const more = paths.length - shown.length
  return more > 0
    ? `${label} (${paths.length}):\n${body}\n  … and ${more} more`
    : `${label} (${paths.length}):\n${body}`
}

/**
 * @param {import('../git-parse.js').StatusBranch} branch - parsed branch headers.
 * @returns {string} one summary line.
 */
function branchLine(branch) {
  if (branch.detached) {
    return `branch: detached at ${branch.oid === null ? 'unknown' : branch.oid.slice(0, 12)}`
  }
  const name = branch.head ?? '(unknown)'
  if (branch.oid === null) return `branch: ${name} (no commits yet)`
  if (branch.upstream === null) return `branch: ${name} (no upstream)`
  return `branch: ${name} (upstream ${branch.upstream}, ahead ${branch.ahead}, behind ${branch.behind})`
}

/**
 * @param {import('../repo.js').RepoState} state - in-progress operation flags.
 * @returns {string} one summary line.
 */
function operationLine(state) {
  /** @type {string[]} */
  const active = []
  if (state.merging) active.push('merge')
  if (state.rebasing) active.push('rebase')
  if (state.cherryPicking) active.push('cherry-pick')
  if (state.reverting) active.push('revert')
  return active.length === 0 ? 'operation: none' : `operation: ${active.join(', ')} in progress`
}

/**
 * @param {import('../repo.js').RepoRelation} relation - repository/workspace relation.
 * @returns {string} one summary line.
 */
function writeAccessLine(relation) {
  return relation.same
    ? 'write scope: the repository root is the session workspace (git write tools would apply here)'
    : 'write scope: the repository root is above the session workspace (git write tools would be refused here)'
}

/**
 * Locate the repository for this call and how it relates to the workspace.
 *
 * @param {object} platform - the platform adapter.
 * @param {{ run: Function, runOk: Function }} runner - the git runner.
 * @param {any} exec - the tool execution context.
 * @returns {Promise<{ session: any, workspace: string, repo: import('../repo.js').Repo, relation: import('../repo.js').RepoRelation }>} the call's repository context.
 */
export async function openRepository(platform, runner, exec) {
  const session = exec.agent?.session
  if (session === undefined || session === null) {
    throw ideError(IDE_CODES.CONTEXT_UNAVAILABLE, 'this tool needs an agent session to locate the workspace')
  }
  const workingDirectory = platform.workingDirectory
  if (workingDirectory === undefined) {
    throw ideError(IDE_CODES.CAPABILITY_UNAVAILABLE, 'the working-directory service is unavailable')
  }
  const workspace = workingDirectory.get(session)
  const repo = await discoverRepo(runner, { cwd: workspace, signal: exec.signal })
  const relation = await classifyRepo(platform, { repoRoot: repo.root, workspace, signal: exec.signal })
  return { session, workspace, repo, relation }
}

const STATUS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    include_ignored: {
      type: 'boolean',
      default: false,
      description: 'Also list ignored files. Off by default.',
    },
  },
}

const LOG_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ref: { type: 'string', default: 'HEAD', description: 'Ref to read history from.' },
    limit: { type: 'integer', minimum: 1, maximum: 200, default: 20, description: 'Maximum number of commits to return.' },
    skip: { type: 'integer', minimum: 0, maximum: 100000, default: 0, description: 'Number of commits to skip before collecting.' },
    paths: {
      type: 'array',
      items: { type: 'string' },
      maxItems: 50,
      description: 'Repository-relative paths to limit history to. Paths are matched literally.',
    },
  },
}

/**
 * Build the read-only git handler definitions.
 *
 * @param {{ platform: object, runner: { run: Function, runOk: Function } }} deps - the platform adapter and git runner.
 * @returns {object[]} tool definitions ready for `ctx.tools.register`.
 */
export function createGitReadTools({ platform, runner }) {
  const statusTool = {
    name: 'dsh_ide_git_status',
    description:
      'Show the git repository at the session workspace: current branch and upstream, staged, unstaged and untracked files, '
      + 'unresolved conflicts, and whether a merge or rebase is in progress. Read-only; it never changes the repository.',
    parameters: STATUS_SCHEMA,
    output,
    timeoutMs: TOOL_TIMEOUT_MS,
    isConcurrencySafe: () => true,
    /**
     * @param {unknown} rawArgs - model arguments.
     * @param {any} exec - tool execution context.
     * @returns {Promise<object>} the canonical envelope.
     */
    async execute(rawArgs, exec) {
      const args = parseArgs('dsh_ide_git_status', STATUS_SCHEMA, rawArgs)
      const { workspace, repo, relation } = await openRepository(platform, runner, exec)
      const argv = ['status', '--porcelain=v2', '-z', '--branch', ...args.include_ignored ? ['--ignored'] : []]
      const result = await runner.runOk('status', gitArgv(argv), { cwd: workspace, signal: exec.signal })
      const parsed = parseStatusV2(result.stdout)
      const lists = summarizeStatus(parsed)
      const state = await readRepoState(platform, { gitDir: repo.gitDir, signal: exec.signal })
      const groups = [lists.staged, lists.unstaged, lists.untracked, lists.conflicts]
      if (args.include_ignored) groups.push(lists.ignored)
      const truncated = result.truncated || parsed.truncated || groups.some(group => group.length > LIST_LIMIT)
      const summary = [
        `repository: ${repo.root}`,
        `workspace: ${workspace}`,
        branchLine(parsed.branch),
        operationLine(state),
        listBlock('staged', lists.staged),
        listBlock('unstaged', lists.unstaged),
        listBlock('untracked', lists.untracked),
        listBlock('conflicts', lists.conflicts),
        ...args.include_ignored ? [listBlock('ignored', lists.ignored)] : [],
        writeAccessLine(relation),
      ].join('\n')
      return envelope(
        summary,
        {
          repository: repo.root,
          gitDir: repo.gitDir,
          workspace,
          branch: parsed.branch,
          operation: state,
          ...lists,
          writeAllowed: relation.same,
        },
        truncated,
      )
    },
  }

  const logTool = {
    name: 'dsh_ide_git_log',
    description:
      'List commits of the git repository at the session workspace, newest first, with author, date and subject; '
      + 'merge commits also name their parents. Read-only. Page with skip and limit.',
    parameters: LOG_SCHEMA,
    output,
    timeoutMs: TOOL_TIMEOUT_MS,
    isConcurrencySafe: () => true,
    /**
     * @param {unknown} rawArgs - model arguments.
     * @param {any} exec - tool execution context.
     * @returns {Promise<object>} the canonical envelope.
     */
    async execute(rawArgs, exec) {
      const args = parseArgs('dsh_ide_git_log', LOG_SCHEMA, rawArgs)
      const { workspace } = await openRepository(platform, runner, exec)
      const ref = assertRef(args.ref, 'ref')
      const paths = assertRepoPaths(args.paths)
      const argv = [
        'log',
        ...NO_EXTERNAL_DIFF,
        `--max-count=${args.limit}`,
        `--skip=${args.skip}`,
        `--format=${LOG_FORMAT}`,
        ref,
        ...pathspecArgs(paths),
      ]
      const result = await runner.run(gitArgv(argv), { cwd: workspace, signal: exec.signal })
      if (result.code !== 0) {
        if (/unknown revision|bad revision|ambiguous argument|does not have any commits yet/i.test(result.stderr)) {
          // A repository with no commits and a repository that does not know
          // the ref fail with the same message; only HEAD tells them apart.
          const head = await runner.run(gitArgv(['rev-parse', '--verify', '--quiet', 'HEAD']), {
            cwd: workspace,
            signal: exec.signal,
          })
          if (head.code !== 0) {
            return envelope(`log ${ref} — no commits yet`, { ref, limit: args.limit, skip: args.skip, paths, commits: [] })
          }
        }
        throw gitFailure('log', result)
      }
      const commits = parseLogRecords(result.stdout, { truncated: result.truncated })
      /** @type {string[]} */
      const parts = [`log ${ref} — ${commits.length} commit(s), skip ${args.skip}`]
      if (commits.length === 0) {
        parts.push('no commits matched')
      } else {
        for (const commit of commits) {
          const merge = commit.parents.length > 1
            ? `  [merge: ${commit.parents.map(parent => parent.slice(0, 7)).join(' ')}]`
            : ''
          parts.push(`${commit.shortSha} ${commit.authorDate} ${commit.authorName}  ${commit.subject}${merge}`)
        }
      }
      if (result.truncated) parts.push('git output hit the byte cap; lower limit or narrow with paths')
      return envelope(
        parts.join('\n'),
        { ref, limit: args.limit, skip: args.skip, paths, commits },
        result.truncated,
      )
    },
  }

  return [statusTool, logTool]
}
