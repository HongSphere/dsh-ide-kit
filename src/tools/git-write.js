/**
 * Git mutation tools: stage, commit, branch and merge.
 *
 * Every mutation runs through the process sandbox under the session's file
 * policy, is serialized per repository, and requires the repository root to be
 * the session workspace. Nothing here can discard work: there is no reset
 * --hard, no clean, no forced branch deletion, no forced switch and no force
 * push, and conflicts are never resolved automatically.
 *
 * @module dsh-ide-kit/tools/git-write
 */

import { IDE_CODES, gitFailure, ideError } from '../errors.js'
import { assertBranchName, assertRef, assertRepoPaths, gitArgv, pathspecArgs } from '../git-args.js'
import { parseStatusV2, summarizeStatus } from '../git-parse.js'
import { envelope, envelopeSchema, renderEnvelope } from '../output.js'
import { readRepoState } from '../repo.js'
import { parseArgs } from '../validate.js'
import { openRepository } from './git-read.js'

/**
 * @param {Record<string, any>} args - validated arguments.
 * @param {string} what - operation label.
 * @returns {void}
 */
function requireConfirm(args, what) {
  if (args.confirm !== true) {
    throw ideError(IDE_CODES.CONFIRMATION_REQUIRED, `${what} needs confirm: true`)
  }
}

/** Cooperative tool-call budget; each git run has its own shorter deadline. */
const TOOL_TIMEOUT_MS = 180_000

/**
 * `git for-each-ref` format: name, short id, upstream, current marker.
 *
 * `for-each-ref` expands only `%(...)` placeholders, so the fields are
 * separated by a literal tab; a ref name can never contain one.
 */
const BRANCH_FORMAT = '%(refname:short)\t%(objectname:short)\t%(upstream:short)\t%(HEAD)'

/** Shared canonical output declaration. */
const output = { schema: envelopeSchema(), render: renderEnvelope }

const STAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'paths'],
  properties: {
    action: {
      type: 'string',
      enum: ['stage', 'unstage'],
      description: 'stage: add the paths to the index; unstage: take them out of the index and keep their content.',
    },
    paths: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: { type: 'string', minLength: 1 },
      description: 'Repository-relative paths, matched literally. There is no implicit "stage everything".',
    },
  },
}

const COMMIT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['message'],
  properties: {
    message: {
      type: 'string',
      minLength: 1,
      maxLength: 4000,
      description: 'Commit message. Only what is already staged is committed; nothing is staged automatically.',
    },
    amend: {
      type: 'boolean',
      default: false,
      description: 'Rewrite the last commit instead of adding one. Needs confirm: true.',
    },
    allow_empty: {
      type: 'boolean',
      default: false,
      description: 'Allow a commit that records no change.',
    },
    confirm: { type: 'boolean', description: 'Must be true when amend is true.' },
  },
}

const BRANCH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: ['list', 'create', 'switch', 'delete'],
      description: 'list: local branches; create: a new branch without switching; switch: move to an existing local branch; delete: remove a fully merged branch.',
    },
    name: { type: 'string', description: 'Branch name. Required for create, switch and delete.' },
    from: { type: 'string', description: 'Base ref for create. Defaults to HEAD.' },
    confirm: { type: 'boolean', description: 'Must be true for delete.' },
  },
}

const MERGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: ['start', 'continue', 'abort'],
      description: 'start: merge a branch into the current one; continue: finish the merge after every conflict is resolved and staged; abort: return to the state before the merge.',
    },
    branch: { type: 'string', description: 'Branch to merge. Required for start.' },
    confirm: { type: 'boolean', description: 'Must be true for abort.' },
  },
}

/**
 * Open the repository for a mutating call: its root must be the session
 * workspace, so a session opened in a subdirectory cannot commit or merge
 * changes staged elsewhere in the repository.
 *
 * @param {object} platform - the platform adapter.
 * @param {{ run: Function, runOk: Function }} runner - the git runner.
 * @param {any} exec - the tool execution context.
 * @returns {Promise<{ session: any, workspace: string, repo: object, relation: object }>} the repository context.
 */
async function openWritableRepository(platform, runner, exec) {
  const context = await openRepository(platform, runner, exec)
  if (!context.relation.same) {
    throw ideError(
      IDE_CODES.REPO_ROOT_OUTSIDE_WORKSPACE,
      `the repository root ${context.repo.root} is not the session workspace ${context.workspace}; `
      + 'git write tools need the session workspace to be the repository root',
    )
  }
  return context
}

/**
 * @param {object} platform - the platform adapter.
 * @param {{ run: Function, runOk: Function }} runner - the git runner.
 * @param {{ workspace: string, repo: object, signal?: AbortSignal }} options - the repository.
 * @returns {Promise<{ branch: object, lists: object, state: object, truncated: boolean }>} status and operation state.
 */
async function repoSnapshot(platform, runner, { workspace, repo, signal }) {
  const status = await runner.runOk('status', gitArgv(['status', '--porcelain=v2', '-z', '--branch']), { cwd: workspace, signal })
  const parsed = parseStatusV2(status.stdout)
  const state = await readRepoState(platform, { gitDir: repo.gitDir, signal })
  return {
    branch: parsed.branch,
    lists: summarizeStatus(parsed),
    state,
    truncated: status.truncated || parsed.truncated,
  }
}

/**
 * @param {{ run: Function }} runner - the git runner.
 * @param {{ workspace: string, signal?: AbortSignal }} options - where to look.
 * @returns {Promise<string | null>} the short HEAD id, or null when there is no commit yet.
 */
async function shortHead(runner, { workspace, signal }) {
  const result = await runner.run(gitArgv(['rev-parse', '--short', 'HEAD']), { cwd: workspace, signal })
  return result.code === 0 ? result.stdout.trim() : null
}

/**
 * @param {object} state - operation flags.
 * @param {string} hint - what to do instead.
 * @returns {void}
 */
function assertNoOperation(state, hint) {
  if (state.merging || state.rebasing || state.cherryPicking || state.reverting) {
    throw ideError(IDE_CODES.GIT_OPERATION_IN_PROGRESS, `another git operation is in progress; ${hint}`)
  }
}

/**
 * @param {string} text - `git for-each-ref` output.
 * @returns {Array<{ name: string, head: string, upstream: string | null, current: boolean }>} the branches.
 */
function parseBranchList(text) {
  /** @type {Array<{ name: string, head: string, upstream: string | null, current: boolean }>} */
  const branches = []
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue
    const [name, head, upstream, marker] = line.split('\t')
    if (name === undefined || name === '') continue
    branches.push({
      name,
      head: head ?? '',
      upstream: upstream === undefined || upstream === '' ? null : upstream,
      current: (marker ?? '').trim() === '*',
    })
  }
  return branches
}

/**
 * @param {readonly string[]} paths - paths to render.
 * @returns {string} one indented line per path.
 */
function pathBlock(paths) {
  return paths.map(path => `  ${path}`).join('\n')
}

/**
 * Build the git mutation tool definitions.
 *
 * @param {{ platform: object, runner: { run: Function, runOk: Function } }} deps - the platform adapter and git runner.
 * @returns {object[]} tool definitions ready for `ctx.tools.register`.
 */
export function createGitWriteTools({ platform, runner }) {
  const stageTool = {
    name: 'dsh_ide_git_stage',
    description:
      'Stage or unstage explicit paths in the git repository at the session workspace. Paths are matched '
      + 'literally and nothing else is touched: there is no implicit "stage everything". Unstaging keeps the '
      + 'file content.',
    parameters: STAGE_SCHEMA,
    output,
    timeoutMs: TOOL_TIMEOUT_MS,
    /**
     * @param {unknown} rawArgs - model arguments.
     * @param {any} exec - tool execution context.
     * @returns {Promise<object>} the canonical envelope.
     */
    async execute(rawArgs, exec) {
      const args = parseArgs('dsh_ide_git_stage', STAGE_SCHEMA, rawArgs)
      const { workspace, session } = await openWritableRepository(platform, runner, exec)
      const paths = assertRepoPaths(args.paths)
      let argv
      if (args.action === 'stage') {
        argv = ['add', ...pathspecArgs(paths)]
      } else {
        // `git restore --staged` cannot resolve HEAD in a repository with no
        // commits yet; there every index entry is an addition, so removing it
        // from the index is the exact unstage.
        const head = await runner.run(gitArgv(['rev-parse', '--verify', '--quiet', 'HEAD']), {
          cwd: workspace,
          signal: exec.signal,
        })
        argv = head.code === 0
          ? ['restore', '--staged', ...pathspecArgs(paths)]
          : ['rm', '--cached', '-r', '-q', ...pathspecArgs(paths)]
      }
      await runner.runOk(args.action, gitArgv(argv, { readOnly: false }), {
        cwd: workspace,
        signal: exec.signal,
        readOnly: false,
        session,
      })
      const verb = args.action === 'stage' ? 'staged' : 'unstaged'
      return envelope(`${verb} ${paths.length} path(s):\n${pathBlock(paths)}`, { action: args.action, paths })
    },
  }

  const commitTool = {
    name: 'dsh_ide_git_commit',
    description:
      'Commit what is already staged in the git repository at the session workspace. Nothing is staged '
      + 'automatically, no identity is configured, and an empty commit is refused unless allow_empty is set. '
      + 'Amending the last commit needs confirm: true.',
    parameters: COMMIT_SCHEMA,
    output,
    timeoutMs: TOOL_TIMEOUT_MS,
    /**
     * @param {unknown} rawArgs - model arguments.
     * @param {any} exec - tool execution context.
     * @returns {Promise<object>} the canonical envelope.
     */
    async execute(rawArgs, exec) {
      const args = parseArgs('dsh_ide_git_commit', COMMIT_SCHEMA, rawArgs)
      if (args.message.trim() === '' || args.message.includes('\u0000')) {
        throw ideError(IDE_CODES.INVALID_ARGUMENT, 'message must contain text and no NUL byte')
      }
      const { workspace, repo, session } = await openWritableRepository(platform, runner, exec)
      const state = await readRepoState(platform, { gitDir: repo.gitDir, signal: exec.signal })
      assertNoOperation(
        state,
        'finish or abort it first; complete a merge in the merge view before committing',
      )
      if (args.amend === true) {
        requireConfirm(args, 'amending the last commit')
      }
      const argv = [
        'commit',
        '-m',
        args.message,
        ...args.amend === true ? ['--amend'] : [],
        ...args.allow_empty === true ? ['--allow-empty'] : [],
      ]
      await runner.runOk('commit', gitArgv(argv, { readOnly: false }), {
        cwd: workspace,
        signal: exec.signal,
        readOnly: false,
        session,
      })
      const head = await shortHead(runner, { workspace, signal: exec.signal })
      const subject = args.message.split('\n')[0]
      return envelope(
        `committed ${head ?? '(unknown)'} ${subject}`,
        { head, amend: args.amend === true, message: args.message },
      )
    },
  }

  const branchTool = {
    name: 'dsh_ide_git_branch',
    description:
      'List, create, switch or delete local branches of the git repository at the session workspace. Creating '
      + 'does not switch; switching refuses to discard local changes and never guesses a remote branch; deleting '
      + 'only removes a fully merged branch and needs confirm: true.',
    parameters: BRANCH_SCHEMA,
    output,
    timeoutMs: TOOL_TIMEOUT_MS,
    /**
     * @param {unknown} rawArgs - model arguments.
     * @param {any} exec - tool execution context.
     * @returns {Promise<object>} the canonical envelope.
     */
    async execute(rawArgs, exec) {
      const args = parseArgs('dsh_ide_git_branch', BRANCH_SCHEMA, rawArgs)

      if (args.action === 'list') {
        const { workspace } = await openRepository(platform, runner, exec)
        const result = await runner.runOk(
          'for-each-ref',
          gitArgv(['for-each-ref', '--sort=refname', `--format=${BRANCH_FORMAT}`, 'refs/heads']),
          { cwd: workspace, signal: exec.signal },
        )
        const branches = parseBranchList(result.stdout)
        /** @type {string[]} */
        const parts = [`${branches.length} local branch(es)`]
        if (branches.length === 0) {
          parts.push('no branch yet')
        } else {
          for (const branch of branches) {
            const marker = branch.current ? '*' : ' '
            const upstream = branch.upstream === null ? '' : ` (upstream ${branch.upstream})`
            parts.push(`${marker} ${branch.name} ${branch.head}${upstream}`)
          }
        }
        return envelope(parts.join('\n'), { action: 'list', branches }, result.truncated)
      }

      const { workspace, repo, session } = await openWritableRepository(platform, runner, exec)
      const name = assertBranchName(args.name, 'name')
      /** @type {{ cwd: string, signal: AbortSignal | undefined, readOnly: false, session: any }} */
      const mutating = { cwd: workspace, signal: exec.signal, readOnly: false, session }

      if (args.action === 'create') {
        const from = args.from === undefined ? undefined : assertRef(args.from, 'from')
        const argv = ['branch', name, ...from === undefined ? [] : [from]]
        await runner.runOk('branch', gitArgv(argv, { readOnly: false }), mutating)
        return envelope(`created branch ${name}${from === undefined ? '' : ` from ${from}`}`, {
          action: 'create',
          name,
          from: from ?? null,
        })
      }

      if (args.action === 'switch') {
        const state = await readRepoState(platform, { gitDir: repo.gitDir, signal: exec.signal })
        assertNoOperation(state, 'finish or abort it first')
        await runner.runOk('switch', gitArgv(['switch', '--no-guess', name], { readOnly: false }), mutating)
        return envelope(`switched to ${name}`, { action: 'switch', name })
      }

      requireConfirm(args, 'deleting a branch')
      await runner.runOk('branch', gitArgv(['branch', '-d', name], { readOnly: false }), mutating)
      return envelope(`deleted branch ${name}`, { action: 'delete', name })
    },
  }

  const mergeTool = {
    name: 'dsh_ide_git_merge',
    description:
      'Merge a branch into the current one in the git repository at the session workspace. Conflicts are never '
      + 'resolved automatically: start reports the conflicted files, then resolve them, stage them and continue, '
      + 'or abort. Aborting needs confirm: true.',
    parameters: MERGE_SCHEMA,
    output,
    timeoutMs: TOOL_TIMEOUT_MS,
    /**
     * @param {unknown} rawArgs - model arguments.
     * @param {any} exec - tool execution context.
     * @returns {Promise<object>} the canonical envelope.
     */
    async execute(rawArgs, exec) {
      const args = parseArgs('dsh_ide_git_merge', MERGE_SCHEMA, rawArgs)
      const { workspace, repo, session } = await openWritableRepository(platform, runner, exec)
      /** @type {{ cwd: string, signal: AbortSignal | undefined, readOnly: false, session: any }} */
      const mutating = { cwd: workspace, signal: exec.signal, readOnly: false, session }

      if (args.action === 'start') {
        const branch = assertRef(args.branch, 'branch')
        const before = await readRepoState(platform, { gitDir: repo.gitDir, signal: exec.signal })
        assertNoOperation(before, 'finish or abort it first')

        const result = await runner.run(gitArgv(['merge', '--no-edit', branch], { readOnly: false }), mutating)
        if (result.code === 0) {
          const head = await shortHead(runner, { workspace, signal: exec.signal })
          const upToDate = /Already up to date/i.test(`${result.stdout}${result.stderr}`)
          return envelope(
            upToDate
              ? `${branch} is already merged into the current branch`
              : `merged ${branch}; HEAD is now ${head ?? '(unknown)'}`,
            { action: 'start', state: upToDate ? 'up-to-date' : 'merged', branch, head, conflicts: [] },
          )
        }

        const snapshot = await repoSnapshot(platform, runner, { workspace, repo, signal: exec.signal })
        if (snapshot.lists.conflicts.length > 0 || snapshot.state.merging) {
          return envelope(
            `merge of ${branch} stopped with conflicts in ${snapshot.lists.conflicts.length} file(s):\n`
            + `${pathBlock(snapshot.lists.conflicts)}\n`
            + 'Resolve them, stage them, then continue; or abort the merge.',
            {
              action: 'start',
              state: 'conflicted',
              branch,
              head: snapshot.branch.oid,
              conflicts: snapshot.lists.conflicts,
            },
          )
        }
        throw gitFailure('merge', result, { mutating: true })
      }

      const state = await readRepoState(platform, { gitDir: repo.gitDir, signal: exec.signal })
      if (state.rebasing || state.cherryPicking || state.reverting) {
        throw ideError(
          IDE_CODES.GIT_OPERATION_IN_PROGRESS,
          'a rebase, cherry-pick or revert is in progress; this tool only continues and aborts merges',
        )
      }
      if (!state.merging) {
        throw ideError(IDE_CODES.GIT_NO_MERGE_IN_PROGRESS, 'no merge is in progress')
      }

      if (args.action === 'continue') {
        const snapshot = await repoSnapshot(platform, runner, { workspace, repo, signal: exec.signal })
        if (snapshot.lists.conflicts.length > 0) {
          throw ideError(
            IDE_CODES.GIT_CONFLICT,
            `${snapshot.lists.conflicts.length} file(s) still have unresolved conflicts; resolve and stage them first:\n`
            + pathBlock(snapshot.lists.conflicts),
          )
        }
        await runner.runOk('commit', gitArgv(['commit', '--no-edit'], { readOnly: false }), mutating)
        const head = await shortHead(runner, { workspace, signal: exec.signal })
        return envelope(`merge completed; HEAD is now ${head ?? '(unknown)'}`, {
          action: 'continue',
          state: 'merged',
          head,
          conflicts: [],
        })
      }

      requireConfirm(args, 'aborting a merge')
      await runner.runOk('merge', gitArgv(['merge', '--abort'], { readOnly: false }), mutating)
      const head = await shortHead(runner, { workspace, signal: exec.signal })
      return envelope(`merge aborted; HEAD is back at ${head ?? '(unknown)'}`, {
        action: 'abort',
        state: 'aborted',
        head,
        conflicts: [],
      })
    },
  }

  return [stageTool, commitTool, branchTool, mergeTool]
}
