import assert from 'node:assert/strict'
import { test } from 'node:test'

import { IDE_CODES } from '../src/errors.js'
import { parseArgs, schemaViolations } from '../src/validate.js'

const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: {
    name: { type: 'string', minLength: 1 },
    count: { type: 'integer', minimum: 1, maximum: 10, default: 3 },
    mode: { type: 'string', enum: ['a', 'b'], default: 'a' },
    paths: { type: 'array', items: { type: 'string' }, maxItems: 2 },
    flag: { type: 'boolean' },
  },
}

const isInvalid = error => error.code === IDE_CODES.INVALID_ARGUMENT

test('parseArgs applies defaults and keeps given values', () => {
  assert.deepEqual(parseArgs('t', schema, { name: 'x' }), { name: 'x', count: 3, mode: 'a' })
  assert.deepEqual(
    parseArgs('t', schema, { name: 'x', count: 5, mode: 'b', paths: ['p'], flag: true }),
    { name: 'x', count: 5, mode: 'b', paths: ['p'], flag: true },
  )
})

test('parseArgs rejects every violation with IDE_INVALID_ARGUMENT', () => {
  const cases = [
    {},
    { name: '' },
    { name: 'x', count: 0 },
    { name: 'x', count: 1.5 },
    { name: 'x', count: 11 },
    { name: 'x', mode: 'c' },
    { name: 'x', paths: ['a', 'b', 'c'] },
    { name: 'x', paths: [1] },
    { name: 'x', extra: true },
    { name: 1 },
    'not an object',
    null,
  ]
  for (const args of cases) {
    assert.throws(() => parseArgs('t', schema, args), isInvalid, `expected rejection for ${JSON.stringify(args)}`)
  }
})

test('parseArgs names the tool and every violation', () => {
  assert.throws(
    () => parseArgs('dsh_ide_x', schema, { count: 0, extra: 1 }),
    error => error.message.includes('dsh_ide_x')
      && error.message.includes('name: required')
      && error.message.includes('count: must be at least 1')
      && error.message.includes('extra: unexpected property'),
  )
})

test('parseArgs defaults nested objects and array items', () => {
  const nested = {
    type: 'object',
    additionalProperties: false,
    properties: {
      options: {
        type: 'object',
        additionalProperties: false,
        properties: { deep: { type: 'boolean', default: true } },
      },
      list: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: { on: { type: 'boolean', default: false } },
        },
      },
    },
  }
  assert.deepEqual(
    parseArgs('t', nested, { options: {}, list: [{}] }),
    { options: { deep: true }, list: [{ on: false }] },
  )
})

test('schemaViolations validates a value without defaulting it', () => {
  assert.deepEqual(schemaViolations(schema, { name: 'x' }), [])
  assert.deepEqual(schemaViolations(schema, { name: 'x', count: 3, mode: 'a', paths: [], flag: false }), [])
  assert.ok(schemaViolations(schema, { count: 3 }).length > 0)
  assert.ok(schemaViolations(schema, { name: 'x', mode: 'z' }).length > 0)
})
