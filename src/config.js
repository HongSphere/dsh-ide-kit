/**
 * Plugin configuration.
 *
 * The bundle declares no schemastery `Config` export (the profile cannot
 * resolve DSH packages at runtime), so `apply` validates the row's `config`
 * itself and fails loudly on a bad value.
 *
 * @module dsh-ide-kit/config
 */

/** @type {Readonly<Record<string, number>>} */
export const DEFAULTS = Object.freeze({
  maxOutputBytes: 1_048_576,
  gitTimeoutMs: 15_000,
  gitMutatingTimeoutMs: 60_000,
})

/**
 * @param {unknown} value - candidate number.
 * @param {string} key - configuration key for the message.
 * @returns {number} the validated positive integer.
 */
function positiveInteger(value, key) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`dsh-ide-kit: config.${key} must be a positive integer`)
  }
  return value
}

/**
 * @param {unknown} config - the plugin row's `config` object.
 * @returns {{ maxOutputBytes: number, gitTimeoutMs: number, gitMutatingTimeoutMs: number }} resolved values.
 */
export function resolveConfig(config) {
  const raw = config === null || config === undefined ? {} : config
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('dsh-ide-kit: config must be an object')
  }
  /** @type {Record<string, unknown>} */
  const source = /** @type {Record<string, unknown>} */ (raw)
  for (const key of Object.keys(source)) {
    if (!Object.hasOwn(DEFAULTS, key)) {
      throw new Error(`dsh-ide-kit: unknown config key "${key}"`)
    }
  }
  return {
    maxOutputBytes: positiveInteger(source.maxOutputBytes ?? DEFAULTS.maxOutputBytes, 'maxOutputBytes'),
    gitTimeoutMs: positiveInteger(source.gitTimeoutMs ?? DEFAULTS.gitTimeoutMs, 'gitTimeoutMs'),
    gitMutatingTimeoutMs: positiveInteger(
      source.gitMutatingTimeoutMs ?? DEFAULTS.gitMutatingTimeoutMs,
      'gitMutatingTimeoutMs',
    ),
  }
}
