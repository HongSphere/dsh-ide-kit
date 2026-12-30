import assert from 'node:assert/strict'
import { test } from 'node:test'

import { IDE_CODES } from '../src/errors.js'
import { UI_ROUTE_PREFIX, createUiHandlers, registerUiRoutes } from '../src/ui-routes.js'
import { memoryFs } from './helpers.js'

const session = { id: 'session-1' }

/**
 * @param {{ tools?: object[], fs?: object, sessions?: Map<string, object>, cwd?: string }} [options] - overrides.
 * @returns {{ handlers: Record<string, Function>, calls: object[], runner: object }} handlers and captured calls.
 */
function setup(options = {}) {
  const calls = []
  /** @type {Map<string, object>} */
  const sessions = options.sessions ?? new Map([['session-1', session]])
  const fakeTools = options.tools ?? [
    'dsh_ide_git_status', 'dsh_ide_git_branch', 'dsh_ide_git_log',
    'dsh_ide_git_stage', 'dsh_ide_git_commit',
  ].map(name => ({
    name,
    async execute(args, exec) {
      calls.push({ name, args, exec })
      if (name === 'dsh_ide_git_branch' && args.action === 'list') return { ok: true, data: { branches: [{ name: 'main', current: true }] }, summary: '', truncated: false }
      if (name === 'dsh_ide_git_log') return { ok: true, data: { commits: [{ sha: 'a'.repeat(40), subject: 'first' }] }, summary: '', truncated: false }
      if (name === 'dsh_ide_git_status') return { ok: true, data: { repository: '/repo', staged: ['a'], writeAllowed: true }, summary: '', truncated: false }
      return { ok: true, data: { action: args.action ?? null }, summary: 'done', truncated: false }
    },
  }))
  const fs = options.fs ?? memoryFs({ '/repo/a.txt': 'one\ntwo\n' })
  const ctx = {
    get(name) {
      if (name === 'sessions') return { get: id => sessions.get(id) }
      return undefined
    },
  }
  const platform = {
    ctx,
    fs,
    workingDirectory: { get: () => options.cwd ?? '/repo' },
  }
  /** @type {Array<{ args: string[] }>} */
  const runnerCalls = []
  const runner = {
    async runOk(_label, args) {
      runnerCalls.push({ args })
      return { code: 0, stdout: 'diff --git a/a.txt b/a.txt\n+changed\n', stderr: '', truncated: false }
    },
  }
  return {
    handlers: createUiHandlers({ platform, runner, definitions: fakeTools }),
    calls,
    runnerCalls,
  }
}

test('status, branches and log handlers read the named session', async () => {
  const { handlers, calls } = setup()
  const status = await (await handlers.status(new Request('http://x/api/dsh-ide/status?sessionId=session-1'))).json()
  assert.equal(status.ok, true)
  assert.equal(status.data.repository, '/repo')
  assert.equal(calls[0].exec.agent.session, session)

  const branches = await (await handlers.branches(new Request('http://x/api/dsh-ide/branches?sessionId=session-1'))).json()
  assert.equal(branches.data.branches[0].name, 'main')

  const log = await (await handlers.log(new Request('http://x/api/dsh-ide/log?sessionId=session-1&limit=5&skip=2'))).json()
  assert.equal(log.data.commits[0].subject, 'first')
  assert.equal(calls.at(-1).args.limit, 5)
  assert.equal(calls.at(-1).args.skip, 2)
})

test('a missing or inactive session is refused', async () => {
  const { handlers } = setup()
  await assert.rejects(
    () => handlers.status(new Request('http://x/api/dsh-ide/status')),
    error => error.code === IDE_CODES.CONTEXT_UNAVAILABLE,
  )
  await assert.rejects(
    () => handlers.status(new Request('http://x/api/dsh-ide/status?sessionId=other')),
    error => error.code === IDE_CODES.CONTEXT_UNAVAILABLE,
  )
})

test('diff handler reads worktree, staged and commit patches with root-relative paths', async () => {
  const { handlers, runnerCalls } = setup()
  const worktree = await (await handlers.diff(new Request('http://x/api/dsh-ide/diff?sessionId=session-1&mode=worktree&path=a.txt'))).json()
  assert.equal(worktree.ok, true)
  assert.match(worktree.patch, /\+changed/)
  assert.deepEqual(runnerCalls.at(-1).args.slice(-2), ['--', ':(top,literal)a.txt'])
  assert.ok(runnerCalls.at(-1).args.includes('--no-ext-diff'))
  assert.ok(runnerCalls.at(-1).args.includes('diff'))

  await handlers.diff(new Request('http://x/api/dsh-ide/diff?sessionId=session-1&mode=staged'))
  assert.ok(runnerCalls.at(-1).args.includes('--cached'))

  await handlers.diff(new Request('http://x/api/dsh-ide/diff?sessionId=session-1&mode=commit&commit=HEAD'))
  assert.ok(runnerCalls.at(-1).args.includes('show'))
  assert.ok(runnerCalls.at(-1).args.includes('HEAD'))

  await assert.rejects(
    () => handlers.diff(new Request('http://x/api/dsh-ide/diff?sessionId=session-1&mode=commit')),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
  await assert.rejects(
    () => handlers.diff(new Request('http://x/api/dsh-ide/diff?sessionId=session-1&mode=worktree&path=../x')),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
})

test('diff handler renders an untracked workspace file as an addition', async () => {
  const { handlers } = setup({ fs: memoryFs({ '/repo/new.txt': 'one\ntwo\n' }) })
  const result = await (await handlers.diff(new Request('http://x/api/dsh-ide/diff?sessionId=session-1&mode=untracked&path=new.txt'))).json()
  assert.equal(result.ok, true)
  assert.match(result.patch, /new file mode/)
  assert.match(result.patch, /\n\+one\n\+two\n/)
  assert.equal(result.mode, 'untracked')
  await assert.rejects(
    () => handlers.diff(new Request('http://x/api/dsh-ide/diff?sessionId=session-1&mode=untracked')),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
})

test('stage, commit and branch handlers reuse the tool implementations', async () => {
  const { handlers, calls } = setup()
  const stage = await (await handlers.stage(new Request('http://x/api/dsh-ide/stage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'session-1', action: 'stage', paths: ['a.txt'] }),
  }))).json()
  assert.equal(stage.ok, true)
  assert.equal(calls.at(-1).name, 'dsh_ide_git_stage')
  assert.deepEqual(calls.at(-1).args, { action: 'stage', paths: ['a.txt'] })

  const commit = await (await handlers.commit(new Request('http://x/api/dsh-ide/commit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'session-1', message: 'update', amend: true }),
  }))).json()
  assert.equal(commit.ok, true)
  assert.deepEqual(calls.at(-1).args, { message: 'update' })

  const branch = await (await handlers.branch(new Request('http://x/api/dsh-ide/branch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'session-1', action: 'create', name: 'feature/x' }),
  }))).json()
  assert.equal(branch.ok, true)
  assert.deepEqual(calls.at(-1).args, { action: 'create', name: 'feature/x' })
})

test('mutation handlers refuse bad input', async () => {
  const { handlers } = setup()
  const post = body => new Request('http://x/api/dsh-ide/stage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  await assert.rejects(
    () => handlers.stage(post({ sessionId: 'session-1', action: 'delete', paths: ['a'] })),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
  await assert.rejects(
    () => handlers.commit(post({ sessionId: 'session-1', message: 42 })),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
  await assert.rejects(
    () => handlers.branch(post({ sessionId: 'session-1', action: 'delete', name: 'main' })),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
  await assert.rejects(
    () => handlers.stage(new Request('http://x/api/dsh-ide/stage', { method: 'POST', body: 'not json' })),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
})

test('a handler reports a missing write tool as unavailable', async () => {
  const { handlers } = setup({ tools: [] })
  const post = new Request('http://x/api/dsh-ide/commit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'session-1', message: 'x' }),
  })
  await assert.rejects(
    () => handlers.commit(post),
    error => error.code === IDE_CODES.CAPABILITY_UNAVAILABLE,
  )
})

test('merge handler forwards start, continue and abort with the panel confirmation', async () => {
  const tools = [{
    name: 'dsh_ide_git_merge',
    async execute(args, exec) {
      tools.calls.push({ args, exec })
      return { ok: true, data: { action: args.action, state: 'merged', head: 'abc', conflicts: [] }, summary: 'merged', truncated: false }
    },
  }]
  tools.calls = []
  const sessions = new Map([['session-1', session]])
  const platform = {
    ctx: { get: name => (name === 'sessions' ? { get: id => sessions.get(id) } : undefined) },
    fs: memoryFs({}),
    workingDirectory: { get: () => '/repo' },
  }
  const handlers = createUiHandlers({ platform, runner: { async runOk() { throw new Error('unused') } }, definitions: tools })
  const post = body => new Request('http://x/api/dsh-ide/merge', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

  const started = await (await handlers.merge(post({ sessionId: 'session-1', action: 'start', branch: 'side' }))).json()
  assert.equal(started.ok, true)
  assert.deepEqual(tools.calls.at(-1).args, { action: 'start', branch: 'side' })

  await handlers.merge(post({ sessionId: 'session-1', action: 'continue' }))
  assert.deepEqual(tools.calls.at(-1).args, { action: 'continue' })

  await handlers.merge(post({ sessionId: 'session-1', action: 'abort' }))
  assert.deepEqual(tools.calls.at(-1).args, { action: 'abort', confirm: true })

  await assert.rejects(
    () => handlers.merge(post({ sessionId: 'session-1', action: 'start' })),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
  await assert.rejects(
    () => handlers.merge(post({ sessionId: 'session-1', action: 'reset' })),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
})

test('file explorer, file read, file write and search handlers are wired to the tools', async () => {
  const tools = [
    {
      name: 'dsh_ide_file_find',
      async execute(args, exec) {
        tools.calls.push({ name: this.name, args, exec })
        return { ok: true, data: { files: ['a.txt', 'src/b.js'] }, truncated: false }
      },
    },
    {
      name: 'dsh_ide_file_write',
      async execute(args, exec) {
        tools.calls.push({ name: this.name, args, exec })
        return { ok: true, data: { path: args.path, version: 'v2', operation: 'update' }, summary: 'saved', truncated: false }
      },
    },
    {
      name: 'dsh_ide_file_search',
      async execute(args, exec) {
        tools.calls.push({ name: this.name, args, exec })
        return { ok: true, data: { matches: [{ path: 'a.txt', line: 1, text: 'needle' }], skipped: {} }, summary: '', truncated: false }
      },
    },
  ]
  tools.calls = []
  const fs = memoryFs({ '/repo/a.txt': 'needle\n' })
  const sessions = new Map([['session-1', session]])
  const platform = {
    ctx: { get: name => (name === 'sessions' ? { get: id => sessions.get(id) } : undefined) },
    fs,
    workingDirectory: { get: () => '/repo' },
  }
  const handlers = createUiHandlers({ platform, runner: { async runOk() { throw new Error('unused') } }, definitions: tools })

  const files = await (await handlers.files(new Request('http://x/api/dsh-ide/files?sessionId=session-1'))).json()
  assert.deepEqual(files.data.files, ['a.txt', 'src/b.js'])
  assert.deepEqual(tools.calls[0].args, { pattern: '**', limit: 20000 })

  const file = await (await handlers.file(new Request('http://x/api/dsh-ide/file?sessionId=session-1&path=a.txt'))).json()
  assert.equal(file.text, 'needle\n')
  assert.equal(file.version, fs.entry('/repo/a.txt').version)
  assert.match(file.displayPath, /a\.txt$/)

  const saved = await (await handlers.fileWrite(new Request('http://x/api/dsh-ide/file-write', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'session-1', path: 'a.txt', content: 'changed\n', version: 'v1' }),
  }))).json()
  assert.equal(saved.ok, true)
  assert.deepEqual(tools.calls.at(-1).args, { path: 'a.txt', content: 'changed\n', version: 'v1' })

  const search = await (await handlers.search(new Request('http://x/api/dsh-ide/search?sessionId=session-1&pattern=needle&case_insensitive=1&limit=10'))).json()
  assert.equal(search.data.matches[0].line, 1)
  assert.deepEqual(tools.calls.at(-1).args, { pattern: 'needle', limit: 10, case_insensitive: true, context: 0 })

  await assert.rejects(
    () => handlers.file(new Request('http://x/api/dsh-ide/file?sessionId=session-1')),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
  await assert.rejects(
    () => handlers.search(new Request('http://x/api/dsh-ide/search?sessionId=session-1')),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
})

test('dir handler lists one directory level, hides .git and non-file/dir entries, marks git-ignored entries and blocks escapes', async () => {
  const fs = memoryFs({
    '/repo/.git/HEAD': 'ref: refs/heads/main\n',
    '/repo/.env': 'PORT=8080\n',
    '/repo/README.md': '# hi\n',
    '/repo/src/Main.java': 'class Main {}\n',
    '/repo/node_modules/pkg/index.js': 'module.exports = 1\n',
  })
  const baseListDir = fs.listDir
  const listDirSignals = []
  fs.listDir = async (target, signal) => {
    listDirSignals.push(signal)
    const list = await baseListDir(target)
    if (target.targetKey === '/repo') {
      return [...list, { name: 'broken.sock', type: 'other', target: { targetKey: '/repo/broken.sock', displayPath: '/repo/broken.sock' } }]
    }
    return list
  }
  const sessions = new Map([['session-1', session]])
  const platform = {
    ctx: { get: name => (name === 'sessions' ? { get: id => sessions.get(id) } : undefined) },
    fs,
    workingDirectory: { get: () => '/repo' },
  }
  const runnerCalls = []
  const runner = {
    async run(args) {
      runnerCalls.push(args)
      if (args.includes('check-ignore')) {
        return { code: 0, stdout: '.env\nnode_modules/\n', stderr: '', truncated: false }
      }
      return { code: 1, stdout: '', stderr: '', truncated: false }
    },
    async runOk() { throw new Error('unused') },
  }
  const handlers = createUiHandlers({ platform, runner, definitions: [] })

  const rootReq = new Request('http://x/api/dsh-ide/dir?sessionId=session-1')
  const rootRes = await (await handlers.dir(rootReq)).json()
  assert.equal(rootRes.ok, true)
  assert.equal(listDirSignals[0], rootReq.signal, 'fs.listDir must receive AbortSignal directly as 2nd argument')
  assert.ok(runnerCalls[0].includes('core.quotePath=false'), 'git check-ignore must disable core.quotePath')
  assert.equal(rootRes.data.path, '')
  assert.deepEqual(
    rootRes.data.entries.map(e => [e.name, e.type, e.ignored]),
    [
      ['node_modules', 'directory', true],
      ['src', 'directory', false],
      ['.env', 'file', true],
      ['README.md', 'file', false],
    ],
  )

  const subRes = await (await handlers.dir(new Request('http://x/api/dsh-ide/dir?sessionId=session-1&path=src'))).json()
  assert.equal(subRes.ok, true)
  assert.equal(subRes.data.path, 'src')
  assert.deepEqual(subRes.data.entries.map(e => e.path), ['src/Main.java'])

  await assert.rejects(
    () => handlers.dir(new Request('http://x/api/dsh-ide/dir?sessionId=session-1&path=../outside')),
    error => error.code === IDE_CODES.PATH_OUTSIDE_WORKSPACE,
  )
  await assert.rejects(
    () => handlers.dir(new Request('http://x/api/dsh-ide/dir?sessionId=session-1&path=/etc')),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
})

test('registerUiRoutes mounts every panel route through the optional connection registry', async () => {
  /** @type {object[]} */
  const routes = []
  /** @type {string[] | undefined} */
  let injected
  let effects = 0
  const ctx = {
    inject(deps, callback) {
      injected = deps
      callback({
        effect(run) {
          effects += 1
          run()
        },
        connection: {
          fetch: {
            register(route) {
              routes.push(route)
              return function () {}
            },
          },
        },
      })
    },
  }
  const platform = {
    ctx: { get: () => undefined },
    fs: memoryFs({}),
    workingDirectory: { get: () => '/repo' },
  }
  registerUiRoutes(ctx, { platform, runner: { async runOk() { throw new Error('unused') } }, definitions: [] })

  assert.deepEqual(injected, ['connection'])
  assert.equal(effects, 16)
  assert.deepEqual(
    routes.map(route => `${route.methods.join(',')} ${route.path}`),
    [
      `GET ${UI_ROUTE_PREFIX}/status`,
      `GET ${UI_ROUTE_PREFIX}/branches`,
      `GET ${UI_ROUTE_PREFIX}/dir`,
      `GET ${UI_ROUTE_PREFIX}/files`,
      `GET ${UI_ROUTE_PREFIX}/file`,
      `POST ${UI_ROUTE_PREFIX}/file-write`,
      `POST ${UI_ROUTE_PREFIX}/file-move`,
      `POST ${UI_ROUTE_PREFIX}/file-delete`,
      `GET ${UI_ROUTE_PREFIX}/search`,
      `GET ${UI_ROUTE_PREFIX}/log`,
      `GET ${UI_ROUTE_PREFIX}/diff`,
      `POST ${UI_ROUTE_PREFIX}/stage`,
      `POST ${UI_ROUTE_PREFIX}/discard`,
      `POST ${UI_ROUTE_PREFIX}/commit`,
      `POST ${UI_ROUTE_PREFIX}/branch`,
      `POST ${UI_ROUTE_PREFIX}/merge`,
    ],
  )
  for (const route of routes) assert.equal(route.requestBody, 'buffered')

  const statusRoute = routes.find(route => route.path.endsWith('/status'))
  const response = await statusRoute.fetch(new Request('http://x/api/dsh-ide/status'))
  const payload = await response.json()
  assert.equal(payload.ok, false)
  assert.equal(payload.code, IDE_CODES.CONTEXT_UNAVAILABLE)
})

test('fileMove, fileDelete and discard handlers enforce arguments and reuse tools/runner', async () => {
  const calls = []
  const tools = [
    {
      name: 'dsh_ide_file_move',
      async execute(args) {
        calls.push({ name: this.name, args })
        return { ok: true, data: { path: args.to, version: 'v2' }, summary: 'moved', truncated: false }
      },
    },
    {
      name: 'dsh_ide_file_delete',
      async execute(args) {
        calls.push({ name: this.name, args })
        return { ok: true, data: { path: args.path }, summary: 'deleted', truncated: false }
      },
    },
    {
      name: 'dsh_ide_git_stage',
      async execute(args) {
        calls.push({ name: this.name, args })
        return { ok: true, data: args, summary: 'staged', truncated: false }
      },
    },
  ]
  const runnerCalls = []
  const runner = {
    async run(args) {
      runnerCalls.push({ kind: 'run', args })
      if (args.includes('--show-toplevel')) return { code: 0, stdout: '/repo\n', stderr: '', truncated: false }
      if (args.includes('--is-inside-work-tree')) return { code: 0, stdout: 'true\n', stderr: '', truncated: false }
      if (args.includes('--absolute-git-dir')) return { code: 0, stdout: '/repo/.git\n', stderr: '', truncated: false }
      return { code: 0, stdout: '', stderr: '', truncated: false }
    },
    async runOk(label, args, options) {
      runnerCalls.push({ kind: 'runOk', label, args, options })
      return { code: 0, stdout: '', stderr: '', truncated: false }
    },
  }
  const sessions = new Map([['session-1', session]])
  const platform = {
    ctx: { get: name => (name === 'sessions' ? { get: id => sessions.get(id) } : undefined) },
    fs: memoryFs({ '/repo/a.txt': 'hi\n' }),
    workingDirectory: { get: () => '/repo' },
  }
  const handlers = createUiHandlers({ platform, runner, definitions: tools })
  const post = (path, body) => new Request(`http://x/api/dsh-ide/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

  const moved = await (await handlers.fileMove(post('file-move', { sessionId: 'session-1', from: 'a.txt', to: 'b.txt', version: 'v1' }))).json()
  assert.equal(moved.ok, true)
  assert.deepEqual(calls.at(-1), { name: 'dsh_ide_file_move', args: { from: 'a.txt', to: 'b.txt', version: 'v1', confirm: true } })

  const deleted = await (await handlers.fileDelete(post('file-delete', { sessionId: 'session-1', path: 'b.txt', version: 'v2' }))).json()
  assert.equal(deleted.ok, true)
  assert.deepEqual(calls.at(-1), { name: 'dsh_ide_file_delete', args: { path: 'b.txt', version: 'v2', confirm: true } })

  const discarded = await (await handlers.discard(post('discard', { sessionId: 'session-1', path: 'a.txt' }))).json()
  assert.equal(discarded.ok, true)
  assert.equal(discarded.data.path, 'a.txt')
  const restoreCall = runnerCalls.find(call => call.kind === 'runOk' && call.label === 'restore')
  assert.ok(restoreCall)
  assert.equal(restoreCall.options.readOnly, false)
  assert.deepEqual(restoreCall.args.slice(-3), ['--worktree', '--', ':(top,literal)a.txt'])

  await assert.rejects(
    () => handlers.discard(post('discard', { sessionId: 'session-1', path: '../escape.txt' })),
    error => error.code === IDE_CODES.INVALID_ARGUMENT,
  )
})

test('status and diff scope subdirectory workspaces to workspace-relative paths and report capabilities', async () => {
  const runnerCalls = []
  const runner = {
    async run(args) {
      if (args.includes('--show-toplevel')) return { code: 0, stdout: '/repo\n', stderr: '', truncated: false }
      if (args.includes('--is-inside-work-tree')) return { code: 0, stdout: 'true\n', stderr: '', truncated: false }
      if (args.includes('--absolute-git-dir')) return { code: 0, stdout: '/repo/.git\n', stderr: '', truncated: false }
      return { code: 0, stdout: '', stderr: '', truncated: false }
    },
    async runOk(label, args) {
      runnerCalls.push({ label, args })
      return { code: 0, stdout: 'diff --git a/inside.js b/inside.js\n+ok\n', stderr: '', truncated: false }
    },
  }
  const tools = [
    {
      name: 'dsh_ide_git_status',
      async execute() {
        return {
          ok: true,
          data: {
            repository: '/repo',
            workspace: '/repo/sub',
            staged: ['sub/a.js', 'other/b.js'],
            unstaged: ['sub/inside.js', 'outside.js'],
            untracked: ['sub/new.js', 'root.txt'],
            conflicts: ['sub/c.js', 'other/c.js'],
            writeAllowed: false,
          },
          summary: '',
          truncated: false,
        }
      },
    },
    {
      name: 'dsh_ide_file_find',
      async execute() {
        return { ok: true, data: { files: ['a.js', 'inside.js'] }, summary: '', truncated: false }
      },
    },
    { name: 'dsh_ide_file_write', async execute() { return { ok: true, data: {}, summary: '' } } },
    { name: 'dsh_ide_git_stage', async execute() { return { ok: true, data: {}, summary: '' } } },
  ]
  let policyMode = 'workspace-write'
  const sessions = new Map([['session-1', session]])
  const platform = {
    ctx: { get: name => (name === 'sessions' ? { get: id => sessions.get(id) } : undefined) },
    fs: memoryFs({ '/repo/sub/inside.js': 'x\n', '/repo/outside.js': 'y\n' }),
    workingDirectory: { get: () => '/repo/sub' },
    sandbox: { confine: async argv => ({ argv }) },
    sandboxPolicy: { resolve: () => ({ mode: policyMode }) },
  }
  const handlers = createUiHandlers({ platform, runner, definitions: tools })

  const status = await (await handlers.status(new Request('http://x/api/dsh-ide/status?sessionId=session-1'))).json()
  assert.deepEqual(status.data.staged, ['a.js'])
  assert.deepEqual(status.data.unstaged, ['inside.js'])
  assert.deepEqual(status.data.untracked, ['new.js'])
  assert.deepEqual(status.data.conflicts, ['c.js'])
  assert.equal(status.data.subdirectory, 'sub')
  assert.equal(status.data.writeAllowed, false)
  assert.deepEqual(status.data.capabilities, { fileWrite: true, gitWrite: false, policyMode: 'workspace-write' })

  await handlers.diff(new Request('http://x/api/dsh-ide/diff?sessionId=session-1&mode=worktree&path=inside.js'))
  const diffArgs = runnerCalls.at(-1).args
  assert.ok(diffArgs.includes('--relative'), 'subdirectory diff must pass --relative')
  assert.deepEqual(diffArgs.slice(-2), ['--', ':(literal)inside.js'])

  // Read-only session policy reports fileWrite: false and gitWrite: false in both /files and /status.
  policyMode = 'read-only'
  const files = await (await handlers.files(new Request('http://x/api/dsh-ide/files?sessionId=session-1'))).json()
  assert.deepEqual(files.data.capabilities, { fileWrite: false, gitWrite: false, policyMode: 'read-only' })
  const roStatus = await (await handlers.status(new Request('http://x/api/dsh-ide/status?sessionId=session-1'))).json()
  assert.deepEqual(roStatus.data.capabilities, { fileWrite: false, gitWrite: false, policyMode: 'read-only' })
})

test('status resolves subdirectory prefix via git rev-parse even when targetKey is opaque', async () => {
  const runner = {
    async run(args) {
      if (args.includes('--show-prefix')) return { code: 0, stdout: 'packages/ui/\n', stderr: '', truncated: false }
      return { code: 0, stdout: '', stderr: '', truncated: false }
    },
    async runOk() {
      return { code: 0, stdout: '', stderr: '', truncated: false }
    },
  }
  const tools = [{
    name: 'dsh_ide_git_status',
    async execute() {
      return {
        ok: true,
        data: {
          repository: 'C:\\Repo',
          workspace: 'c:\\Repo\\packages\\ui',
          staged: ['packages/ui/index.js', 'packages/api/server.js'],
          unstaged: ['packages/ui/app.js'],
          untracked: [],
          conflicts: [],
          writeAllowed: false,
        },
        summary: '',
        truncated: false,
      }
    },
  }]
  const sessions = new Map([['session-1', session]])
  const platform = {
    ctx: { get: name => (name === 'sessions' ? { get: id => sessions.get(id) } : undefined) },
    // Opaque non-path targetKey values (e.g. remote/custom fs provider).
    fs: {
      async resolve(p) {
        return { targetKey: `opaque:${p.length}`, displayPath: p }
      },
      contains: () => true,
    },
    workingDirectory: { get: () => 'c:\\Repo\\packages\\ui' },
  }
  const handlers = createUiHandlers({ platform, runner, definitions: tools })
  const status = await (await handlers.status(new Request('http://x/api/dsh-ide/status?sessionId=session-1'))).json()
  assert.equal(status.ok, true)
  assert.equal(status.data.subdirectory, 'packages/ui')
  assert.deepEqual(status.data.staged, ['index.js'])
  assert.deepEqual(status.data.unstaged, ['app.js'])
})
