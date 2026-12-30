/**
 * Repository discovery, repository/workspace relation and in-progress
 * operation state.
 *
 * @module dsh-ide-kit/repo
 */

import { join } from 'node:path'

import { IDE_CODES, gitFailure, ideError } from './errors.js'
import { gitArgv } from './git-args.js'

/** Git-dir entries whose presence marks an interrupted operation. */
const STATE_FILES = Object.freeze(['MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'])
const STATE_DIRS = Object.freeze(['rebase-merge', 'rebase-apply'])

/**
 * @typedef {object} Repo
 * @property {string} root - absolute work-tree root.
 * @property {string} gitDir - absolute git directory (the worktree's own for linked worktrees).
 */

/**
 * @typedef {object} RepoRelation
 * @property {boolean} same - the repository root is the session workspace.
 * @property {boolean} rootContainsWorkspace - the workspace lies inside the repository.
 */

/**
 * @typedef {object} RepoState
 * @property {boolean} merging
 * @property {boolean} rebasing
 * @property {boolean} cherryPicking
 * @property {boolean} reverting
 */

/**
 * Find the repository that contains `cwd`.
 *
 * @param {{ run: Function, runOk: Function }} runner - the git runner.
 * @param {{ cwd: string, signal?: AbortSignal }} options - where to look.
 * @returns {Promise<Repo>} the repository.
 * @throws {import('./errors.js').IdeError} `IDE_NOT_A_REPOSITORY` when there is none.
 */
export async function discoverRepo(runner, { cwd, signal }) {
  const top = await runner.run(gitArgv(['rev-parse', '--show-toplevel']), { cwd, signal })
  if (top.code !== 0) {
    if (/not a git repository/i.test(top.stderr)) {
      throw ideError(IDE_CODES.NOT_A_REPOSITORY, `no git repository at or above ${cwd}`)
    }
    throw gitFailure('rev-parse', top)
  }
  const root = top.stdout.trim()
  if (root === '') throw ideError(IDE_CODES.NOT_A_REPOSITORY, `no git work tree at or above ${cwd}`)

  const inside = await runner.run(gitArgv(['rev-parse', '--is-inside-work-tree']), { cwd, signal })
  if (inside.code !== 0) throw gitFailure('rev-parse', inside)
  if (inside.stdout.trim() !== 'true') {
    throw ideError(IDE_CODES.NOT_A_REPOSITORY, `${root} has no work tree (bare repository)`)
  }

  const gitDir = await runner.run(gitArgv(['rev-parse', '--absolute-git-dir']), { cwd, signal })
  if (gitDir.code !== 0) throw gitFailure('rev-parse', gitDir)
  return { root, gitDir: gitDir.stdout.trim() }
}

/**
 * Compare the repository root with the session workspace using the
 * filesystem provider's own canonical identity.
 *
 * @param {object} platform - the platform adapter.
 * @param {{ repoRoot: string, workspace: string, signal?: AbortSignal }} options - paths to compare.
 * @returns {Promise<RepoRelation>} the relation.
 */
export async function classifyRepo(platform, { repoRoot, workspace, signal }) {
  const fs = platform.fs
  const workspaceTarget = await fs.resolve(workspace, { signal })
  const rootTarget = await fs.resolve(repoRoot, { signal })
  const same = workspaceTarget.targetKey === rootTarget.targetKey
  return {
    same,
    rootContainsWorkspace: same || fs.contains(rootTarget, workspaceTarget),
  }
}

/**
 * @param {object} fs - the filesystem service.
 * @param {string} path - absolute path to probe.
 * @param {AbortSignal | undefined} signal - cancellation.
 * @returns {Promise<boolean>} whether the path exists.
 */
async function exists(fs, path, signal) {
  const target = await fs.resolve(path, { signal })
  return (await fs.stat(target, signal)) !== undefined
}

/**
 * Read which interrupted git operation, if any, is in progress.
 *
 * @param {object} platform - the platform adapter.
 * @param {{ gitDir: string, signal?: AbortSignal }} options - the repository's git directory.
 * @returns {Promise<RepoState>} the state flags.
 */
export async function readRepoState(platform, { gitDir, signal }) {
  const fs = platform.fs
  const [mergeHead, rebaseHead, cherryPickHead, revertHead, rebaseMerge, rebaseApply] = await Promise.all([
    ...STATE_FILES.map(name => exists(fs, join(gitDir, name), signal)),
    ...STATE_DIRS.map(name => exists(fs, join(gitDir, name), signal)),
  ])
  return {
    merging: mergeHead,
    rebasing: rebaseHead || rebaseMerge || rebaseApply,
    cherryPicking: cherryPickHead,
    reverting: revertHead,
  }
}
