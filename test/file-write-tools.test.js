import assert from 'node:assert/strict'
import { test } from 'node:test'

import { IDE_CODES } from '../src/errors.js'
import { createFileWriteTools } from '../src/tools/file-write.js'
import { schemaViolations } from '../src/validate.js'
import { fakeApproval, filePlatform, memoryFs } from './helpers.js'

/**
 * @param {Record<string, string>} [files] - initial files.
 * @param {{ fs?: object, approval?: object, sandboxPolicy?: object }} [options] - overrides.
 * @returns {{ fs: object, platform: object, tools: object[] }} the tools under test.
 */
function setup(files = {}, options = {}) {
  const fs = memoryFs(files, options.fs ?? {})
  const platform = filePlatform(fs, { approval: options.approval, sandboxPolicy: options.sandboxPolicy })
  return { fs, platform, tools: createFileWriteTools({ platform }) }
}

/**
 * @param {object[]} tools - tool definitions.
 * @param {string} name - tool name.
 * @returns {object} the tool.
 */
function toolNamed(tools, name) {
  const found = tools.find(tool => tool.name === name)
  assert.ok(found !== undefined, `missing tool ${name}`)
  return found
}

/** @returns {{ agent: { session: { id: string } }, callId: string, signal: undefined }} an execution context. */
function exec() {
  return { agent: { session: { id: 'session-1' } }, callId: 'call-1', signal: undefined }
}

test('write creates with create-if-absent and never overwrites without a version', async () => {
  const { fs, tools } = setup({ '/repo/a.js': 'x\n' })
  const write = toolNamed(tools, 'dsh_ide_file_write')

  await assert.rejects(
    () => write.execute({ path: 'a.js', content: 'y\n' }, exec()),
    error => error.code === IDE_CODES.FILE_EXISTS,
  )

  const created = await write.execute({ path: 'new.js', content: 'y\n' }, exec())
  assert.equal(created.data.operation, 'create')
  assert.deepEqual(fs.calls.at(-1).expected, { kind: 'createIfAbsent' })
  assert.equal(fs.entry('/repo/new.js').text, 'y\n')

  const replaced = await write.execute({ path: 'a.js', content: 'z\n', version: fs.entry('/repo/a.js').version }, exec())
  assert.equal(replaced.data.operation, 'update')
  assert.equal(fs.entry('/repo/a.js').text, 'z\n')

  await assert.rejects(
    () => write.execute({ path: 'a.js', content: 'q\n', version: 'v999' }, exec()),
    error => error.code === IDE_CODES.VERSION_CONFLICT,
  )
})

test('write refuses a path outside the workspace', async () => {
  const { tools } = setup({ '/repo/a.js': 'x\n' })
  await assert.rejects(
    () => toolNamed(tools, 'dsh_ide_file_write').execute({ path: '../outside.js', content: 'y' }, exec()),
    error => error.code === IDE_CODES.PATH_OUTSIDE_WORKSPACE,
  )
})

test('delete needs confirm and the current version, and never calls agent approval', async () => {
  const approval = {
    async request() {
      throw new Error('approval.request() outside an open turn')
    },
  }
  const { fs, platform, tools } = setup({ '/repo/a.js': 'x\n' }, { approval })
  const remove = toolNamed(tools, 'dsh_ide_file_delete')
  const version = fs.entry('/repo/a.js').version

  await assert.rejects(
    () => remove.execute({ path: 'a.js', version, confirm: false }, exec()),
    error => error.code === IDE_CODES.CONFIRMATION_REQUIRED,
  )

  await assert.rejects(
    () => remove.execute({ path: 'a.js', version: 'v999', confirm: true }, exec()),
    error => error.code === IDE_CODES.VERSION_CONFLICT,
  )
  assert.equal(fs.calls.length, 0)

  const result = await remove.execute({ path: 'a.js', version, confirm: true }, exec())
  assert.equal(fs.entry('/repo/a.js'), undefined)
  assert.deepEqual(fs.calls[0].expected, { version })
  assert.deepEqual(platform.events.at(-1).args[1], { kind: 'absent' })
  assert.match(result.summary, /deleted \/repo\/a\.js/)
})

test('delete works when no approval service is mounted', async () => {
  const { fs, tools } = setup({ '/repo/a.js': 'x\n' })
  const version = fs.entry('/repo/a.js').version
  const result = await toolNamed(tools, 'dsh_ide_file_delete').execute({
    path: 'a.js',
    version,
    confirm: true,
  }, exec())
  assert.equal(fs.entry('/repo/a.js'), undefined)
  assert.match(result.summary, /deleted \/repo\/a\.js/)
})

test('move guards both ends and never overwrites a destination', async () => {
  const { fs, tools } = setup({ '/repo/a.js': 'x\n', '/repo/taken.js': 'y\n' })
  const move = toolNamed(tools, 'dsh_ide_file_move')
  const version = fs.entry('/repo/a.js').version

  await assert.rejects(
    () => move.execute({ from: 'a.js', to: 'b.js', version, confirm: false }, exec()),
    error => error.code === IDE_CODES.CONFIRMATION_REQUIRED,
  )
  await assert.rejects(
    () => move.execute({ from: 'a.js', to: 'taken.js', version, confirm: true }, exec()),
    error => error.code === IDE_CODES.FILE_EXISTS,
  )
  await assert.rejects(
    () => move.execute({ from: 'a.js', to: 'b.js', version: 'v999', confirm: true }, exec()),
    error => error.code === IDE_CODES.VERSION_CONFLICT,
  )
  assert.equal(fs.calls.length, 0)

  const moved = await move.execute({ from: 'a.js', to: 'b.js', version, confirm: true }, exec())
  assert.equal(moved.data.source_deleted, true)
  assert.equal(fs.entry('/repo/a.js'), undefined)
  assert.equal(fs.entry('/repo/b.js').text, 'x\n')
  assert.deepEqual(fs.calls[0].options, {
    expectedSource: { version },
    expectedDestination: { kind: 'createIfAbsent' },
  })
})

test('move reports a destination that was published while the source stayed', async () => {
  const { fs, tools } = setup({ '/repo/a.js': 'x\n' }, { fs: { failSourceRemoval: true } })
  const result = await toolNamed(tools, 'dsh_ide_file_move').execute({
    from: 'a.js',
    to: 'b.js',
    version: fs.entry('/repo/a.js').version,
    confirm: true,
  }, exec())

  assert.equal(result.data.source_deleted, false)
  assert.equal(result.data.source_failure.code, 'FS_PERMISSION_DENIED')
  assert.match(result.summary, /both paths now exist/)
  assert.ok(fs.entry('/repo/a.js') !== undefined)
  assert.ok(fs.entry('/repo/b.js') !== undefined)
})

test('every file write tool declares a lossless schema and is not marked concurrency safe', () => {
  const { tools } = setup({ '/repo/a.js': 'x\n' })
  assert.deepEqual(tools.map(tool => tool.name), [
    'dsh_ide_file_write',
    'dsh_ide_file_delete',
    'dsh_ide_file_move',
  ])

  for (const tool of tools) {
    assert.ok(tool.description.length > 40)
    assert.equal(tool.parameters.type, 'object')
    assert.deepEqual(JSON.parse(JSON.stringify(tool.parameters)), tool.parameters)
    assert.equal(tool.output.schema.type, 'object')
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(tool.isConcurrencySafe, undefined)
    assert.ok(tool.timeoutMs > 0)
  }
})
