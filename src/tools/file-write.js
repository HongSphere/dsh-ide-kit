/**
 * File mutation tools: edit, write, delete and move.
 *
 * Every mutation goes through `ctx.fs` under the session's resolved sandbox
 * policy and carries a version token, so a file that changed since it was read
 * is refused instead of overwritten. There is no escalation parameter: a
 * sandbox denial is reported as it is.
 *
 * @module dsh-ide-kit/tools/file-write
 */

import { IDE_CODES, ideError } from '../errors.js'
import { mapFsError, resolveInWorkspace } from '../files.js'
import { envelope, envelopeSchema, renderEnvelope } from '../output.js'
import { parseArgs } from '../validate.js'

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

/** Cooperative tool-call budget. */
const TOOL_TIMEOUT_MS = 60_000

/** Shared canonical output declaration. */
const output = { schema: envelopeSchema(), render: renderEnvelope }

const VERSION_DESCRIPTION = 'Version token returned when the file was read.'

const WRITE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['path', 'content'],
  properties: {
    path: { type: 'string', minLength: 1, description: 'File to write, relative to the session workspace or absolute inside it.' },
    content: { type: 'string', description: 'Full UTF-8 text content of the file.' },
    version: {
      type: 'string',
      minLength: 1,
      description: `${VERSION_DESCRIPTION} Omit it to create a file that must not exist yet.`,
    },
  },
}

const DELETE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['path', 'version', 'confirm'],
  properties: {
    path: { type: 'string', minLength: 1, description: 'File to delete, relative to the session workspace or absolute inside it.' },
    version: { type: 'string', minLength: 1, description: VERSION_DESCRIPTION },
    confirm: { type: 'boolean', description: 'Must be true. Deleting a file cannot be undone by this plugin.' },
  },
}

const MOVE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['from', 'to', 'version', 'confirm'],
  properties: {
    from: { type: 'string', minLength: 1, description: 'Existing file to move.' },
    to: { type: 'string', minLength: 1, description: 'New path; it must not exist yet.' },
    version: { type: 'string', minLength: 1, description: VERSION_DESCRIPTION },
    confirm: { type: 'boolean', description: 'Must be true.' },
  },
}

/**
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
 * @param {object} platform - the platform adapter.
 * @param {any} session - the calling session.
 * @returns {object} the per-call sandbox policy.
 */
function policyOf(platform, session) {
  const sandboxPolicy = platform.sandboxPolicy
  if (sandboxPolicy === undefined) {
    throw ideError(
      IDE_CODES.CAPABILITY_UNAVAILABLE,
      'the sandbox policy service is unavailable; refusing to modify a file',
    )
  }
  return sandboxPolicy.resolve({ session })
}

/**
 * Build the file mutation tool definitions.
 *
 * @param {{ platform: object }} deps - the platform adapter.
 * @returns {object[]} tool definitions ready for `ctx.tools.register`.
 */
export function createFileWriteTools({ platform }) {
  const writeTool = {
    name: 'dsh_ide_file_write',
    description:
      'Create a new text file in the session workspace, or replace an existing one when its version token is '
      + 'given. There is no unconditional overwrite: without a version the file must not exist yet.',
    parameters: WRITE_SCHEMA,
    output,
    timeoutMs: TOOL_TIMEOUT_MS,
    /**
     * @param {unknown} rawArgs - model arguments.
     * @param {any} exec - tool execution context.
     * @returns {Promise<object>} the canonical envelope.
     */
    async execute(rawArgs, exec) {
      const args = parseArgs('dsh_ide_file_write', WRITE_SCHEMA, rawArgs)
      const { session, workspace } = openWorkspace(platform, exec)
      const resolved = await resolveInWorkspace(platform, { workspace, path: args.path, signal: exec.signal })
      const creating = args.version === undefined
      const intent = creating
        ? { kind: 'createIfAbsent' }
        : { kind: 'replaceIfVersion', version: args.version }
      const policy = policyOf(platform, session)
      let outcome
      try {
        outcome = await platform.fs.writeText(resolved.target, args.content, intent, exec.signal, policy)
      } catch (error) {
        throw mapFsError(error, { createIntent: creating })
      }
      platform.emit('fs/observed', resolved.target, { kind: 'present', version: outcome.version }, exec)
      return envelope(
        `${outcome.operation === 'create' ? 'created' : 'replaced'} ${resolved.displayPath}; version ${outcome.version}`,
        { path: resolved.path, version: outcome.version, operation: outcome.operation },
      )
    },
  }

  const deleteTool = {
    name: 'dsh_ide_file_delete',
    description:
      'Delete one file in the session workspace. It needs the file\'s version token and confirm: true; '
      + 'without them nothing is deleted.',
    parameters: DELETE_SCHEMA,
    output,
    timeoutMs: TOOL_TIMEOUT_MS,
    /**
     * @param {unknown} rawArgs - model arguments.
     * @param {any} exec - tool execution context.
     * @returns {Promise<object>} the canonical envelope.
     */
    async execute(rawArgs, exec) {
      const args = parseArgs('dsh_ide_file_delete', DELETE_SCHEMA, rawArgs)
      requireConfirm(args, 'deleting a file')
      const { session, workspace } = openWorkspace(platform, exec)
      const resolved = await resolveInWorkspace(platform, { workspace, path: args.path, signal: exec.signal })
      const info = await platform.fs.stat(resolved.target, exec.signal)
      if (info === undefined) {
        throw ideError(IDE_CODES.FILE_NOT_FOUND, `"${resolved.displayPath}" does not exist`)
      }
      if (info.type !== 'file') {
        throw ideError(IDE_CODES.NOT_A_FILE, `"${resolved.displayPath}" is not a regular file`)
      }
      if (info.version !== args.version) {
        throw ideError(
          IDE_CODES.VERSION_CONFLICT,
          `"${resolved.displayPath}" changed since it was read; read it again and use the new version`,
        )
      }

      const policy = policyOf(platform, session)
      try {
        await platform.fs.deleteFile(resolved.target, { version: args.version }, exec.signal, policy)
      } catch (error) {
        throw mapFsError(error)
      }
      platform.emit('fs/observed', resolved.target, { kind: 'absent' }, exec)
      return envelope(`deleted ${resolved.displayPath}`, { path: resolved.path })
    },
  }

  const moveTool = {
    name: 'dsh_ide_file_move',
    description:
      'Move one file inside the session workspace. It needs the source file\'s version token and confirm: true; '
      + 'the destination must not exist yet, so nothing is overwritten. A destination that was published while the '
      + 'source could not be removed is reported explicitly.',
    parameters: MOVE_SCHEMA,
    output,
    timeoutMs: TOOL_TIMEOUT_MS,
    /**
     * @param {unknown} rawArgs - model arguments.
     * @param {any} exec - tool execution context.
     * @returns {Promise<object>} the canonical envelope.
     */
    async execute(rawArgs, exec) {
      const args = parseArgs('dsh_ide_file_move', MOVE_SCHEMA, rawArgs)
      requireConfirm(args, 'moving a file')
      const { session, workspace } = openWorkspace(platform, exec)
      const from = await resolveInWorkspace(platform, { workspace, path: args.from, signal: exec.signal })
      const to = await resolveInWorkspace(platform, { workspace, path: args.to, signal: exec.signal })
      const fs = platform.fs

      const info = await fs.stat(from.target, exec.signal)
      if (info === undefined) {
        throw ideError(IDE_CODES.FILE_NOT_FOUND, `"${from.displayPath}" does not exist`)
      }
      if (info.type !== 'file') {
        throw ideError(IDE_CODES.NOT_A_FILE, `"${from.displayPath}" is not a regular file`)
      }
      if (info.version !== args.version) {
        throw ideError(
          IDE_CODES.VERSION_CONFLICT,
          `"${from.displayPath}" changed since it was read; read it again and use the new version`,
        )
      }
      const existing = await fs.stat(to.target, exec.signal)
      if (existing !== undefined) {
        throw ideError(
          IDE_CODES.FILE_EXISTS,
          `"${args.to}" already exists; this tool never overwrites a destination`,
        )
      }

      const policy = policyOf(platform, session)
      let outcome
      try {
        outcome = await fs.moveFile(
          from.target,
          to.target,
          {
            expectedSource: { version: args.version },
            expectedDestination: { kind: 'createIfAbsent' },
          },
          exec.signal,
          policy,
        )
      } catch (error) {
        throw mapFsError(error, { createIntent: true })
      }

      platform.emit('fs/observed', to.target, { kind: 'present', version: outcome.destination.version }, exec)
      if (outcome.sourceDeleted === false) {
        const failure = outcome.sourceFailure
        return envelope(
          `moved ${from.displayPath} to ${to.displayPath}, but the source could not be removed `
          + `(${failure.code}: ${failure.message}); both paths now exist`,
          {
            path: to.path,
            version: outcome.destination.version,
            source_deleted: false,
            source_failure: { code: failure.code, message: failure.message },
          },
        )
      }
      platform.emit('fs/observed', from.target, { kind: 'absent' }, exec)
      return envelope(
        `moved ${from.displayPath} to ${to.displayPath}; version ${outcome.destination.version}`,
        { path: to.path, version: outcome.destination.version, source_deleted: true },
      )
    },
  }

  return [writeTool, deleteTool, moveTool]
}
