/**
 * Argument validation for plain-object tool definitions.
 *
 * `ctx.tools.register()` accepts a raw {@link ToolDefinition}; unlike
 * `defineTool` it does not validate the model's arguments, so every tool in
 * this plugin validates its own input against the same JSON Schema it
 * advertises. Only the subset this plugin uses is implemented.
 *
 * @module dsh-ide-kit/validate
 */

import { IDE_CODES, ideError } from './errors.js'

/**
 * @param {unknown} value - candidate value.
 * @returns {string} the JSON Schema type name of the value.
 */
function typeOf(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/**
 * @param {unknown} value - candidate value.
 * @returns {boolean} whether the value is a plain object.
 */
function isPlainObject(value) {
  return typeOf(value) === 'object'
}

/**
 * @param {string} path - JSON pointer-ish label used in messages.
 * @returns {string} the label with a leading dot removed.
 */
function label(path) {
  return path === '' ? 'arguments' : path.replace(/^\./, '')
}

/**
 * Collect every violation of `schema` by `value`.
 *
 * @param {Record<string, any>} schema - JSON Schema subset.
 * @param {unknown} value - value to check.
 * @param {string} path - current path for messages.
 * @param {string[]} out - collected violation messages.
 * @returns {void}
 */
function check(schema, value, path, out) {
  if (schema.type !== undefined) {
    const actual = typeOf(value)
    const matches = schema.type === 'integer'
      ? actual === 'number' && Number.isInteger(value)
      : actual === schema.type
    if (!matches) {
      out.push(`${label(path)}: expected ${schema.type}`)
      return
    }
  }
  if (schema.enum !== undefined && !schema.enum.includes(value)) {
    out.push(`${label(path)}: must be one of ${schema.enum.join(', ')}`)
    return
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      out.push(`${label(path)}: must not be empty`)
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      out.push(`${label(path)}: must be at most ${schema.maxLength} characters`)
    }
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      out.push(`${label(path)}: must be at least ${schema.minimum}`)
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      out.push(`${label(path)}: must be at most ${schema.maximum}`)
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      out.push(`${label(path)}: must have at least ${schema.minItems} item(s)`)
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      out.push(`${label(path)}: must have at most ${schema.maxItems} item(s)`)
    }
    if (schema.items !== undefined) {
      for (let index = 0; index < value.length; index += 1) {
        check(schema.items, value[index], `${path}[${index}]`, out)
      }
    }
  }
  if (isPlainObject(value)) {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) out.push(`${label(`${path}.${key}`)}: required`)
    }
    const properties = schema.properties ?? {}
    for (const [key, subSchema] of Object.entries(properties)) {
      if (Object.hasOwn(value, key)) check(subSchema, value[key], `${path}.${key}`, out)
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(properties, key)) out.push(`${label(`${path}.${key}`)}: unexpected property`)
      }
    }
  }
}

/**
 * Fill in declared defaults for absent object properties, recursively.
 *
 * @param {Record<string, any>} schema - JSON Schema subset.
 * @param {unknown} value - validated value.
 * @returns {unknown} a copy with defaults applied.
 */
function applyDefaults(schema, value) {
  if (Array.isArray(value)) {
    return schema.items === undefined ? value.slice() : value.map(item => applyDefaults(schema.items, item))
  }
  if (!isPlainObject(value)) return value
  const properties = schema.properties ?? {}
  /** @type {Record<string, unknown>} */
  const result = {}
  for (const [key, subSchema] of Object.entries(properties)) {
    if (Object.hasOwn(value, key)) {
      result[key] = applyDefaults(subSchema, value[key])
    } else if (subSchema.default !== undefined) {
      result[key] = applyDefaults(subSchema, subSchema.default)
    }
  }
  if (schema.additionalProperties !== false) {
    for (const [key, item] of Object.entries(value)) {
      if (!Object.hasOwn(properties, key)) result[key] = item
    }
  }
  return result
}

/**
 * List every violation of `schema` by `value`.
 *
 * @param {Record<string, any>} schema - JSON Schema subset.
 * @param {unknown} value - value to check.
 * @returns {string[]} violation messages, empty when the value is valid.
 */
export function schemaViolations(schema, value) {
  /** @type {string[]} */
  const violations = []
  check(schema, value, '', violations)
  return violations
}

/**
 * Validate and default one tool call's arguments.
 *
 * @param {string} toolName - tool name for the error message.
 * @param {Record<string, any>} schema - the advertised JSON Schema.
 * @param {unknown} args - raw model arguments.
 * @returns {Record<string, any>} a validated copy with defaults applied.
 * @throws {IdeError} `IDE_INVALID_ARGUMENT` listing every violation.
 */
export function parseArgs(toolName, schema, args) {
  if (!isPlainObject(args)) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${toolName}: arguments must be a JSON object`)
  }
  /** @type {string[]} */
  const violations = []
  check(schema, args, '', violations)
  if (violations.length > 0) {
    throw ideError(IDE_CODES.INVALID_ARGUMENT, `${toolName}: ${violations.join('; ')}`)
  }
  return /** @type {Record<string, any>} */ (applyDefaults(schema, args))
}
