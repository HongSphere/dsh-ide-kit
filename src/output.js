/**
 * The canonical success envelope every tool in this plugin returns.
 *
 * `output.schema` is enforced by the executor against the returned value, so
 * the shape here is the contract: a short model-facing `summary`, a
 * `truncated` flag, and structured `data` for durable projections.
 *
 * @module dsh-ide-kit/output
 */

/**
 * @returns {Record<string, any>} the JSON Schema of the success envelope.
 */
export function envelopeSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['ok', 'summary', 'truncated', 'data'],
    properties: {
      ok: { type: 'boolean' },
      summary: { type: 'string' },
      truncated: { type: 'boolean' },
      data: { type: 'object' },
    },
  }
}

/**
 * @param {string} summary - model-facing text.
 * @param {Record<string, any>} [data] - structured detail.
 * @param {boolean} [truncated] - whether output was cut.
 * @returns {{ ok: true, summary: string, truncated: boolean, data: Record<string, any> }} the envelope.
 */
export function envelope(summary, data = {}, truncated = false) {
  return { ok: true, summary, truncated: truncated === true, data }
}

/**
 * Render one envelope as model-facing content.
 *
 * @param {unknown} _args - the call's arguments (unused).
 * @param {any} value - the canonical envelope.
 * @returns {{ type: 'text', text: string }[]} one text block.
 */
export function renderEnvelope(_args, value) {
  const text = value.truncated === true
    ? `${value.summary}\n[ide: output truncated — more results exist than were shown; follow the note above to retrieve them]`
    : value.summary
  return [{ type: 'text', text }]
}
