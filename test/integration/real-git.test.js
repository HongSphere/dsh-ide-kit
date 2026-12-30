/**
 * Real-git integration tests.
 *
 * These drive the actual tools and the actual runner against a real
 * repository, using a small stand-in for the Harness services: `subprocess`
 * over `node:child_process` and `fs` over `node:fs`, both shaped like the
 * service contracts the plugin depends on. They prove the git-facing
 * behaviour (argv, parsing, read-only guarantees, truncation) without a
 * running Harness.
 *
 * The whole suite is skipped when `git` is not installed.
 */

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve as resolvePath, sep } from 'node:path'
import { after, before, test } from 'node:test'

import { IDE_CODES } from '../../src/errors.js'
import { createGitRunner } from '../../src/git-run.js'
import { createFileReadTools } from '../../src/tools/file-read.js'
import { createGitReadTools } from '../../src/tools/git-read.js'
import { createGitWriteTools } from '../../src/tools/git-write.js'
import { createUiHandlers } from '../../src/ui-routes.js'
import { schemaViolations } from '../../src/validate.js'
import { fakeApproval } from '../helpers.js'

// Isolate from the developer's own git configuration and identity.
process.env.GIT_CONFIG_GLOBAL = '/dev/null'
process.env.GIT_CONFIG_SYSTEM = '/dev/null'
process.env.GIT_CONFIG_NOSYSTEM = '1'
process.env.GIT_AUTHOR_NAME = 'Fixture'
process.env.GIT_AUTHOR_EMAIL = 'fixture@example.invalid'
process.env.GIT_COMMITTER_NAME = 'Fixture'
process.env.GIT_COMMITTER_EMAIL = 'fixture@example.invalid'

const CONFIG = { maxOutputBytes: 1_048_576, gitTimeoutMs: 15_000, gitMutatingTimeoutMs: 60_000 }

let gitAvailable = true
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' })
} catch {
  gitAvailable = false
}
const skip = gitAvailable ? false : 'git is not installed'

/** @type {string} */
let root
/** @type {string} */
let repo
/** @type {string} */
let marker
/** @type {object} */
let tools

/**
 * Run git in the fixture repository with a fixed identity.
 *
 * @param {readonly string[]} args - git arguments.
 * @param {string} [cwd] - directory to run in.
 * @returns {string} stdout.
 */
function git(args, cwd = repo) {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    },
  })
}

/**
 * A `subprocess` service over `node:child_process` with the same contract:
 * bounded collected output that keeps the tail, and a `done` promise.
 *
 * @returns {object} the stand-in service.
 */
function nodeSubprocess() {
  /**
   * @param {number} maxBytes - in-memory cap.
   * @returns {{ push: (chunk: Buffer) => void, readFrom: (from: number) => object }} one collected stream.
   */
  function collector(maxBytes) {
    /** @type {Buffer[]} */
    let chunks = []
    let kept = 0
    let total = 0
    return {
      push(chunk) {
        total += chunk.length
        chunks.push(chunk)
        kept += chunk.length
        while (kept > maxBytes && chunks.length > 1) {
          const dropped = chunks.shift()
          if (dropped !== undefined) kept -= dropped.length
        }
        const first = chunks[0]
        if (first !== undefined && first.length > maxBytes) {
          chunks = [first.subarray(first.length - maxBytes)]
          kept = maxBytes
        }
      },
      readFrom() {
        return { text: Buffer.concat(chunks).toString('utf8'), nextOffset: total, lossy: total > kept }
      },
    }
  }

  return {
    async resolveExecutable(command) {
      return execFileSync('which', [command], { encoding: 'utf8' }).trim()
    },
    spawn(spec) {
      const child = spawn(spec.argv[0], spec.argv.slice(1), {
        cwd: spec.cwd,
        env: { ...process.env, ...spec.env },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const stdout = collector(spec.stdio.stdout.maxBytes)
      const stderr = collector(spec.stdio.stderr.maxBytes)
      child.stdout.on('data', chunk => stdout.push(chunk))
      child.stderr.on('data', chunk => stderr.push(chunk))
      const done = new Promise((resolvePromise, reject) => {
        child.on('error', reject)
        child.on('close', (exitCode, signal) => resolvePromise({ exitCode, signal }))
      })
      if (spec.signal !== undefined) {
        spec.signal.addEventListener('abort', () => child.kill('SIGTERM'), { once: true })
      }
      return { done, collected: { stdout, stderr }, terminate: () => child.kill('SIGTERM') }
    },
  }
}

/**
 * An `fs` service over `node:fs` with canonical target identity.
 *
 * @returns {object} the stand-in service.
 */
function nodeFs() {
  return {
    async resolve(path, options) {
      const absolute = options?.cwd ? resolvePath(options.cwd, path) : resolvePath(path)
      let key = absolute
      try {
        key = realpathSync(absolute)
      } catch {
        // An absent path keeps its resolved spelling.
      }
      return { targetKey: key, displayPath: absolute }
    },
    processPath(target) {
      return target.targetKey
    },
    async listDir(target) {
      const names = readdirSync(target.targetKey)
      return names.map(name => {
        const full = join(target.targetKey, name)
        const info = statSync(full)
        let key = full
        try {
          key = realpathSync(full)
        } catch {
          // keep full
        }
        return {
          name,
          type: info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'other',
          target: { targetKey: key, displayPath: full },
        }
      })
    },
    async stat(target) {
      try {
        const info = statSync(target.targetKey)
        return {
          version: `${info.mtimeMs}:${info.size}`,
          type: info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'other',
          size: info.size,
        }
      } catch {
        return undefined
      }
    },
    contains(parent, child) {
      return child.targetKey === parent.targetKey || child.targetKey.startsWith(`${parent.targetKey}${sep}`)
    },
  }
}

/**
 * @param {string} workspace - directory the tools treat as the session workspace.
 * @param {object} [config] - runner config overrides.
 * @returns {object[]} the read-only git tools.
 */
function toolsFor(workspace, config = CONFIG) {
  const platform = {
    workingDirectory: { get: () => workspace },
    fs: nodeFs(),
    subprocess: nodeSubprocess(),
  }
  return createGitReadTools({ platform, runner: createGitRunner(platform, { ...CONFIG, ...config }) })
}

/**
 * @param {object[]} definitions - tool definitions.
 * @param {string} name - tool name.
 * @returns {object} the tool.
 */
function toolNamed(definitions, name) {
  const found = definitions.find(definition => definition.name === name)
  assert.ok(found !== undefined, `missing tool ${name}`)
  return found
}

/** @returns {{ agent: { session: { id: string } }, signal: undefined }} an execution context. */
function exec() {
  return { agent: { session: { id: 'integration' } }, signal: undefined }
}

before(() => {
  if (!gitAvailable) return
  root = mkdtempSync(join(tmpdir(), 'dsh-ide-kit-'))
  repo = join(root, 'repo')
  mkdirSync(repo)
  marker = join(root, 'helper-was-run')

  git(['init', '-q', '-b', 'main', '.'])
  writeFileSync(join(repo, 'README.md'), 'line one\n')
  writeFileSync(join(repo, 'notes.txt'), 'alpha\n')
  writeFileSync(join(repo, '.gitattributes'), 'notes.txt diff=smoke\n')
  git(['add', '-A'])
  git(['commit', '-q', '-m', 'first commit'])

  writeFileSync(join(repo, 'second.txt'), 'second\n')
  git(['add', '-A'])
  git(['commit', '-q', '-m', 'second commit'])

  writeFileSync(join(repo, 'README.md'), 'line one\nline two\n')
  writeFileSync(join(repo, 'notes.txt'), 'alpha\nbeta\n')
  writeFileSync(join(repo, 'staged.txt'), 'staged\n')
  git(['add', 'staged.txt'])
  writeFileSync(join(repo, 'untracked.txt'), 'untracked\n')

  tools = toolsFor(repo)
})

after(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true })
})

test('status reports branch, groups, operation and write access', { skip }, async () => {
  const status = toolNamed(tools, 'dsh_ide_git_status')
  const result = await status.execute({}, exec())

  assert.deepEqual(schemaViolations(status.output.schema, result), [])
  assert.match(result.summary, /branch: main \(no upstream\)/)
  assert.match(result.summary, /operation: none/)
  assert.match(result.summary, /staged \(1\):\n {2}staged\.txt/)
  assert.match(result.summary, /unstaged \(2\):/)
  assert.match(result.summary, /untracked \(1\):\n {2}untracked\.txt/)
  assert.match(result.summary, /conflicts: none/)
  assert.match(result.summary, /write scope: the repository root is the session workspace/)
  assert.equal(result.data.writeAllowed, true)
  assert.equal(result.data.branch.head, 'main')
  assert.deepEqual(result.data.staged, ['staged.txt'])
  assert.deepEqual(result.data.untracked, ['untracked.txt'])
})

test('status refuses write access from a subdirectory of the repository', { skip }, async () => {
  const nested = join(repo, 'nested')
  mkdirSync(nested, { recursive: true })
  const result = await toolNamed(toolsFor(nested), 'dsh_ide_git_status').execute({}, exec())
  assert.match(result.summary, /write scope: the repository root is above the session workspace/)
  assert.equal(result.data.writeAllowed, false)
})

test('log lists commits and pages them', { skip }, async () => {
  const log = toolNamed(tools, 'dsh_ide_git_log')
  const all = await log.execute({}, exec())
  assert.deepEqual(schemaViolations(log.output.schema, all), [])
  assert.equal(all.data.commits.length, 2)
  assert.match(all.summary, /second commit/)
  assert.match(all.summary, /first commit/)
  assert.deepEqual(all.data.commits[0].parents.length, 1)
  assert.deepEqual(all.data.commits[1].parents, [])

  const paged = await log.execute({ limit: 1, skip: 1 }, exec())
  assert.equal(paged.data.commits.length, 1)
  assert.match(paged.summary, /first commit/)

  const beyond = await log.execute({ limit: 5, skip: 9 }, exec())
  assert.equal(beyond.data.commits.length, 0)
  assert.match(beyond.summary, /no commits matched/)
})

test('read-only runs never start a repository helper process', { skip }, async () => {
  const helper = join(root, 'helper.sh')
  writeFileSync(helper, `#!/bin/sh\n: > '${marker}'\n`)
  chmodSync(helper, 0o755)
  git(['config', 'diff.smoke.textconv', helper])
  git(['config', 'core.fsmonitor', helper])

  // Control 1: with an external diff driver configured, plain git calls it.
  git(['config', 'diff.external', helper])
  try {
    git(['diff'])
  } catch {
    // The helper prints nothing; only its side effect matters.
  }
  assert.equal(existsSync(marker), true, 'the fixture must be able to invoke an external diff driver')
  rmSync(marker)

  // Control 2: without it, plain git still calls the textconv filter.
  git(['config', '--unset', 'diff.external'])
  try {
    git(['diff'])
  } catch {
    // Same as above.
  }
  assert.equal(existsSync(marker), true, 'the fixture must be able to invoke a textconv filter')
  rmSync(marker)

  // Control 3: a configured fsmonitor hook is consulted by plain git status.
  try {
    git(['status', '--porcelain'])
  } catch {
    // Same as above.
  }
  assert.equal(existsSync(marker), true, 'the fixture must be able to invoke an fsmonitor hook')
  rmSync(marker)

  await toolNamed(tools, 'dsh_ide_git_status').execute({}, exec())
  await toolNamed(tools, 'dsh_ide_git_log').execute({}, exec())

  assert.equal(existsSync(marker), false, 'a read-only tool started an external helper')
  assert.equal(existsSync(join(repo, '.git', 'index.lock')), false, 'a read-only tool left an index lock')
})

test('a directory outside a repository is reported, not guessed', { skip }, async () => {
  const plain = join(root, 'plain')
  mkdirSync(plain, { recursive: true })
  await assert.rejects(
    () => toolNamed(toolsFor(plain), 'dsh_ide_git_status').execute({}, exec()),
    error => error.code === IDE_CODES.NOT_A_REPOSITORY,
  )
})

test('an option-like ref is rejected before git runs', { skip }, async () => {
  await assert.rejects(
    () => toolNamed(tools, 'dsh_ide_git_log').execute({ ref: '--upload-pack=touch' }, exec()),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
})

/** @type {string[]} */
const extraRoots = []

after(() => {
  for (const extra of extraRoots) rmSync(extra, { recursive: true, force: true })
})

/**
 * The git tools with a pass-through sandbox, so mutations reach real git.
 * Confinement itself is verified against the running Harness, not here.
 *
 * @param {string} workspace - directory the tools treat as the session workspace.
 * @returns {{ tools: object[] }} the read and write git tools.
 */
function writeToolsFor(workspace) {
  const platform = {
    workingDirectory: { get: () => workspace },
    fs: nodeFs(),
    subprocess: nodeSubprocess(),
    sandbox: {
      async confine(argv) {
        return { argv: [...argv], enforcement: 'none', denialSignatures: [], runnerFailureRules: [] }
      },
    },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: workspace }) },
    approval: fakeApproval('allowed-once'),
  }
  const runner = createGitRunner(platform, CONFIG)
  return {
    tools: [...createGitReadTools({ platform, runner }), ...createGitWriteTools({ platform, runner })],
    platform,
    runner,
  }
}

/**
 * @returns {string} a fresh repository with one commit containing `a.txt`.
 */
function makeRepo() {
  const base = mkdtempSync(join(tmpdir(), 'dsh-ide-kit-write-'))
  extraRoots.push(base)
  const dir = join(base, 'repo')
  mkdirSync(dir)
  git(['init', '-q', '-b', 'main', '.'], dir)
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  git(['add', '-A'], dir)
  git(['commit', '-q', '-m', 'first'], dir)
  return dir
}

/**
 * The file tools over a real filesystem and real git.
 *
 * @param {string} workspace - directory the tools treat as the session workspace.
 * @returns {{ tools: object[] }} the read-only file tools.
 */
function fileToolsFor(workspace) {
  const platform = {
    workingDirectory: { get: () => workspace },
    fs: nodeFs(),
    subprocess: nodeSubprocess(),
  }
  const runner = createGitRunner(platform, CONFIG)
  return { tools: createFileReadTools({ platform, runner }) }
}

test('stage, commit and status work against a real repository', { skip }, async () => {
  const dir = makeRepo()
  const { tools } = writeToolsFor(dir)
  const stage = toolNamed(tools, 'dsh_ide_git_stage')
  const commit = toolNamed(tools, 'dsh_ide_git_commit')
  const status = toolNamed(tools, 'dsh_ide_git_status')

  writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n')
  writeFileSync(join(dir, 'b.txt'), 'new\n')

  await assert.rejects(
    () => commit.execute({ message: 'nothing staged' }, exec()),
    error => error.code === IDE_CODES.GIT_NOTHING_TO_COMMIT,
  )

  const staged = await stage.execute({ action: 'stage', paths: ['a.txt', 'b.txt'] }, exec())
  assert.match(staged.summary, /staged 2 path\(s\)/)
  assert.deepEqual((await status.execute({}, exec())).data.staged.sort(), ['a.txt', 'b.txt'])

  const committed = await commit.execute({ message: 'add two lines' }, exec())
  assert.match(committed.summary, /committed [0-9a-f]+ add two lines/)

  const after = await status.execute({}, exec())
  assert.deepEqual(after.data.staged, [])
  assert.deepEqual(after.data.unstaged, [])
  assert.deepEqual(after.data.untracked, [])

  const unstaged = await stage.execute({ action: 'unstage', paths: ['a.txt'] }, exec())
  assert.match(unstaged.summary, /unstaged 1 path\(s\)/)
})

test('branch create, switch and safe delete work against a real repository', { skip }, async () => {
  const dir = makeRepo()
  const { tools } = writeToolsFor(dir)
  const branch = toolNamed(tools, 'dsh_ide_git_branch')
  const stage = toolNamed(tools, 'dsh_ide_git_stage')
  const commit = toolNamed(tools, 'dsh_ide_git_commit')
  const status = toolNamed(tools, 'dsh_ide_git_status')

  assert.deepEqual((await branch.execute({ action: 'list' }, exec())).data.branches.map(entry => entry.name), ['main'])

  await branch.execute({ action: 'create', name: 'side' }, exec())
  assert.deepEqual(
    (await branch.execute({ action: 'list' }, exec())).data.branches.map(entry => entry.name),
    ['main', 'side'],
  )

  await branch.execute({ action: 'switch', name: 'side' }, exec())
  assert.equal((await status.execute({}, exec())).data.branch.head, 'side')

  writeFileSync(join(dir, 'a.txt'), 'side\n')
  await stage.execute({ action: 'stage', paths: ['a.txt'] }, exec())
  await commit.execute({ message: 'side change' }, exec())
  await branch.execute({ action: 'switch', name: 'main' }, exec())

  // `-d` refuses a branch that is not fully merged: nothing is ever forced.
  await assert.rejects(
    () => branch.execute({ action: 'delete', name: 'side', confirm: true }, exec()),
    error => error.code === IDE_CODES.GIT_FAILED,
  )

  await toolNamed(tools, 'dsh_ide_git_merge').execute({ action: 'start', branch: 'side' }, exec())
  const deleted = await branch.execute({ action: 'delete', name: 'side', confirm: true }, exec())
  assert.match(deleted.summary, /deleted branch side/)
  assert.deepEqual((await branch.execute({ action: 'list' }, exec())).data.branches.map(entry => entry.name), ['main'])
})

test('merge reports conflicts, refuses to continue over them, then completes', { skip }, async () => {
  const dir = makeRepo()
  const { tools } = writeToolsFor(dir)
  const branch = toolNamed(tools, 'dsh_ide_git_branch')
  const stage = toolNamed(tools, 'dsh_ide_git_stage')
  const commit = toolNamed(tools, 'dsh_ide_git_commit')
  const merge = toolNamed(tools, 'dsh_ide_git_merge')

  await branch.execute({ action: 'create', name: 'side' }, exec())
  await branch.execute({ action: 'switch', name: 'side' }, exec())
  writeFileSync(join(dir, 'a.txt'), 'side\n')
  await stage.execute({ action: 'stage', paths: ['a.txt'] }, exec())
  await commit.execute({ message: 'side change' }, exec())
  await branch.execute({ action: 'switch', name: 'main' }, exec())
  writeFileSync(join(dir, 'a.txt'), 'main\n')
  await stage.execute({ action: 'stage', paths: ['a.txt'] }, exec())
  await commit.execute({ message: 'main change' }, exec())

  const conflicted = await merge.execute({ action: 'start', branch: 'side' }, exec())
  assert.equal(conflicted.ok, true)
  assert.equal(conflicted.data.state, 'conflicted')
  assert.deepEqual(conflicted.data.conflicts, ['a.txt'])
  assert.match(conflicted.summary, /stopped with conflicts in 1 file\(s\)/)

  await assert.rejects(
    () => merge.execute({ action: 'continue' }, exec()),
    error => error.code === IDE_CODES.GIT_CONFLICT,
  )

  writeFileSync(join(dir, 'a.txt'), 'merged\n')
  await stage.execute({ action: 'stage', paths: ['a.txt'] }, exec())
  const completed = await merge.execute({ action: 'continue' }, exec())
  assert.equal(completed.data.state, 'merged')

  const status = await toolNamed(tools, 'dsh_ide_git_status').execute({}, exec())
  assert.deepEqual(status.data.conflicts, [])
  assert.equal(status.data.operation.merging, false)
  const log = await toolNamed(tools, 'dsh_ide_git_log').execute({ limit: 1 }, exec())
  assert.match(log.summary, /Merge branch 'side'/)
})

test('merge abort needs confirm and restores the previous state', { skip }, async () => {
  const dir = makeRepo()
  const { tools } = writeToolsFor(dir)
  const branch = toolNamed(tools, 'dsh_ide_git_branch')
  const stage = toolNamed(tools, 'dsh_ide_git_stage')
  const commit = toolNamed(tools, 'dsh_ide_git_commit')
  const merge = toolNamed(tools, 'dsh_ide_git_merge')

  await branch.execute({ action: 'create', name: 'side' }, exec())
  await branch.execute({ action: 'switch', name: 'side' }, exec())
  writeFileSync(join(dir, 'a.txt'), 'side\n')
  await stage.execute({ action: 'stage', paths: ['a.txt'] }, exec())
  await commit.execute({ message: 'side change' }, exec())
  await branch.execute({ action: 'switch', name: 'main' }, exec())
  writeFileSync(join(dir, 'a.txt'), 'main\n')
  await stage.execute({ action: 'stage', paths: ['a.txt'] }, exec())
  await commit.execute({ message: 'main change' }, exec())

  const conflicted = await merge.execute({ action: 'start', branch: 'side' }, exec())
  assert.equal(conflicted.data.state, 'conflicted')

  await assert.rejects(
    () => merge.execute({ action: 'abort' }, exec()),
    error => error.code === IDE_CODES.CONFIRMATION_REQUIRED,
  )
  const aborted = await merge.execute({ action: 'abort', confirm: true }, exec())
  assert.equal(aborted.data.state, 'aborted')

  const status = await toolNamed(tools, 'dsh_ide_git_status').execute({}, exec())
  assert.deepEqual(status.data.conflicts, [])
  assert.equal(status.data.operation.merging, false)
  assert.equal(status.data.branch.head, 'main')
})

test('git write tools refuse a workspace that is not the repository root', { skip }, async () => {
  const dir = makeRepo()
  const nested = join(dir, 'nested')
  mkdirSync(nested, { recursive: true })
  const { tools } = writeToolsFor(nested)

  await assert.rejects(
    () => toolNamed(tools, 'dsh_ide_git_stage').execute({ action: 'stage', paths: ['a.txt'] }, exec()),
    error => error.code === IDE_CODES.REPO_ROOT_OUTSIDE_WORKSPACE,
  )
  const listed = await toolNamed(tools, 'dsh_ide_git_branch').execute({ action: 'list' }, exec())
  assert.deepEqual(listed.data.branches.map(entry => entry.name), ['main'])
})

test('unstage works in a repository with no commits yet', { skip }, async () => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-ide-kit-unborn-'))
  extraRoots.push(base)
  const dir = join(base, 'repo')
  mkdirSync(dir)
  git(['init', '-q', '-b', 'main', '.'], dir)
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  const { tools } = writeToolsFor(dir)
  const stage = toolNamed(tools, 'dsh_ide_git_stage')
  const status = toolNamed(tools, 'dsh_ide_git_status')

  await stage.execute({ action: 'stage', paths: ['a.txt'] }, exec())
  assert.deepEqual((await status.execute({}, exec())).data.staged, ['a.txt'])

  const unstaged = await stage.execute({ action: 'unstage', paths: ['a.txt'] }, exec())
  assert.match(unstaged.summary, /unstaged 1 path\(s\)/)
  const after = await status.execute({}, exec())
  assert.deepEqual(after.data.staged, [])
  assert.deepEqual(after.data.untracked, ['a.txt'])
})

test('log tells an unknown ref apart from a repository with no commits', { skip }, async () => {
  const dir = makeRepo()
  const { tools } = writeToolsFor(dir)
  const log = toolNamed(tools, 'dsh_ide_git_log')

  await assert.rejects(
    () => log.execute({ ref: 'no-such-branch' }, exec()),
    error => error.code === IDE_CODES.GIT_UNKNOWN_REF,
  )
  assert.equal((await log.execute({}, exec())).data.commits.length, 1)

  const base = mkdtempSync(join(tmpdir(), 'dsh-ide-kit-unborn-log-'))
  extraRoots.push(base)
  const unborn = join(base, 'repo')
  mkdirSync(unborn)
  git(['init', '-q', '-b', 'main', '.'], unborn)
  const empty = await toolNamed(writeToolsFor(unborn).tools, 'dsh_ide_git_log').execute({}, exec())
  assert.match(empty.summary, /no commits yet/)
  assert.deepEqual(empty.data.commits, [])
})

test('find drops deleted index entries and can include ignored files', { skip }, async () => {
  const dir = makeRepo()
  writeFileSync(join(dir, '.gitignore'), 'ignored.log\n.env.local\nnode_modules/\n')
  writeFileSync(join(dir, 'ignored.log'), 'log\n')
  writeFileSync(join(dir, '.env.local'), 'VITE_API=http://localhost\n')
  mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true })
  writeFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), 'export default 1\n')
  git(['add', '.gitignore'], dir)
  git(['commit', '-q', '-m', 'ignore rule'], dir)
  rmSync(join(dir, 'a.txt'))

  const { tools } = fileToolsFor(dir)
  const find = toolNamed(tools, 'dsh_ide_file_find')

  const listed = await find.execute({ pattern: '*' }, exec())
  assert.ok(!listed.data.files.includes('a.txt'), 'a deleted file must not be listed')
  assert.ok(listed.data.files.includes('.gitignore'))
  assert.ok(!listed.data.files.includes('.env.local'))

  const allWithIgnored = await find.execute({ pattern: '**', include_ignored: true }, exec())
  assert.ok(allWithIgnored.data.files.includes('.env.local'))
  assert.ok(allWithIgnored.data.files.includes('ignored.log'))
  assert.ok(!allWithIgnored.data.files.includes('node_modules/pkg/index.js'))

  const hidden = await find.execute({ pattern: '*.log' }, exec())
  assert.deepEqual(hidden.data.files, [])

  const withIgnored = await find.execute({ pattern: '*.log', include_ignored: true }, exec())
  assert.deepEqual(withIgnored.data.files, ['ignored.log'])
})

test('git read tools treat paths as repository-root relative from a subdirectory', { skip }, async () => {
  const dir = makeRepo()
  mkdirSync(join(dir, 'sub'))
  writeFileSync(join(dir, 'sub', 'b.txt'), 'b\n')
  git(['add', '-A'], dir)
  git(['commit', '-q', '-m', 'second'], dir)
  writeFileSync(join(dir, 'a.txt'), 'changed\n')
  writeFileSync(join(dir, 'sub', 'b.txt'), 'b changed\n')

  const nested = join(dir, 'sub')
  const { tools } = writeToolsFor(nested)
  const log = toolNamed(tools, 'dsh_ide_git_log')
  const history = await log.execute({ paths: ['a.txt'], limit: 5 }, exec())
  assert.ok(history.data.commits.some(commit => commit.subject === 'first'))
})

test('ui-routes scopes subdirectory status and diff to workspace-relative paths against real git', { skip }, async () => {
  const dir = makeRepo()
  mkdirSync(join(dir, 'sub'))
  writeFileSync(join(dir, 'sub', 'inside.txt'), 'initial\n')
  git(['add', '-A'], dir)
  git(['commit', '-q', '-m', 'add sub'], dir)
  writeFileSync(join(dir, 'a.txt'), 'outside changed\n')
  writeFileSync(join(dir, 'sub', 'inside.txt'), 'inside changed\n')

  const nested = join(dir, 'sub')
  const { tools, platform, runner } = writeToolsFor(nested)
  const session = { id: 'sub-session' }
  const uiPlatform = {
    ...platform,
    ctx: { get: name => (name === 'sessions' ? { get: id => (id === session.id ? session : undefined) } : undefined) },
  }
  const handlers = createUiHandlers({ platform: uiPlatform, runner, definitions: tools })

  const status = await (await handlers.status(new Request('http://x/api/dsh-ide/status?sessionId=sub-session'))).json()
  assert.equal(status.ok, true)
  assert.deepEqual(status.data.unstaged, ['inside.txt'])
  assert.equal(status.data.subdirectory, 'sub')
  assert.equal(status.data.writeAllowed, false)

  const diff = await (await handlers.diff(new Request('http://x/api/dsh-ide/diff?sessionId=sub-session&mode=worktree'))).json()
  assert.equal(diff.ok, true)
  assert.match(diff.patch, /inside\.txt/)
  assert.match(diff.patch, /\+inside changed/)
  assert.ok(!diff.patch.includes('outside changed'), 'subdirectory diff must not leak changes outside workspace')
})

test('ui-routes dir lists workspace root lazily and marks git-ignored entries against real git', { skip }, async () => {
  const dir = makeRepo()
  writeFileSync(join(dir, '.gitignore'), '.env.local\nnode_modules/\n本地配置.yml\n')
  writeFileSync(join(dir, '.env.local'), 'PORT=3000\n')
  writeFileSync(join(dir, '本地配置.yml'), 'port: 8080\n')
  mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true })
  writeFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), 'export default 1\n')
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'src', 'index.ts'), 'export const x = 1\n')
  git(['add', '.gitignore', 'src/index.ts'], dir)
  git(['commit', '-q', '-m', 'add gitignore and src'], dir)

  const { tools, platform, runner } = writeToolsFor(dir)
  const session = { id: 'dir-session' }
  const uiPlatform = {
    ...platform,
    ctx: { get: name => (name === 'sessions' ? { get: id => (id === session.id ? session : undefined) } : undefined) },
  }
  const handlers = createUiHandlers({ platform: uiPlatform, runner, definitions: tools })

  const rootRes = await (await handlers.dir(new Request('http://x/api/dsh-ide/dir?sessionId=dir-session'))).json()
  assert.equal(rootRes.ok, true)
  const byName = Object.fromEntries(rootRes.data.entries.map(e => [e.name, e]))
  assert.equal(byName['.git'], undefined)
  assert.equal(byName.node_modules.type, 'directory')
  assert.equal(byName.node_modules.ignored, true)
  assert.equal(byName.src.type, 'directory')
  assert.equal(byName.src.ignored, false)
  assert.equal(byName['.env.local'].type, 'file')
  assert.equal(byName['.env.local'].ignored, true)
  assert.equal(byName['本地配置.yml'].type, 'file')
  assert.equal(byName['本地配置.yml'].ignored, true)

  const srcRes = await (await handlers.dir(new Request('http://x/api/dsh-ide/dir?sessionId=dir-session&path=src'))).json()
  assert.deepEqual(srcRes.data.entries.map(e => e.path), ['src/index.ts'])
})
