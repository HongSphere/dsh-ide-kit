import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DEFAULTS, resolveConfig } from '../src/config.js'

test('resolveConfig returns the defaults for an empty row', () => {
  assert.deepEqual(resolveConfig(undefined), { ...DEFAULTS })
  assert.deepEqual(resolveConfig({}), { ...DEFAULTS })
  assert.deepEqual(resolveConfig(null), { ...DEFAULTS })
})

test('resolveConfig accepts overrides and rejects anything else', () => {
  assert.deepEqual(
    resolveConfig({ maxOutputBytes: 2048, gitTimeoutMs: 1000, gitMutatingTimeoutMs: 2000 }),
    { maxOutputBytes: 2048, gitTimeoutMs: 1000, gitMutatingTimeoutMs: 2000 },
  )
  assert.throws(() => resolveConfig({ unknown: 1 }), /unknown config key "unknown"/)
  assert.throws(() => resolveConfig({ gitTimeoutMs: 0 }), /gitTimeoutMs must be a positive integer/)
  assert.throws(() => resolveConfig({ gitTimeoutMs: 1.5 }), /gitTimeoutMs must be a positive integer/)
  assert.throws(() => resolveConfig({ maxOutputBytes: 'big' }), /maxOutputBytes must be a positive integer/)
  assert.throws(() => resolveConfig([]), /config must be an object/)
})
