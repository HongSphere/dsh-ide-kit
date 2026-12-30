/**
 * The only module that touches Cordis services.
 *
 * Tools and the git runner depend on this small adapter instead of on `ctx`,
 * so tests can drive them with fakes. Services are read on every access
 * because an optional service may appear or disappear during a session.
 *
 * @module dsh-ide-kit/platform
 */

/**
 * @param {any} ctx - the plugin context.
 * @param {string} name - service key.
 * @returns {any} the service, or undefined when it is not mounted.
 */
function serviceOf(ctx, name) {
  if (typeof ctx.get === 'function') {
    const found = ctx.get(name)
    if (found !== undefined && found !== null) return found
  }
  return ctx[name]
}

/**
 * @param {any} ctx - the plugin context.
 * @returns {{
 *   ctx: any,
 *   readonly fs: any,
 *   readonly subprocess: any,
 *   readonly sandbox: any,
 *   readonly sandboxPolicy: any,
 *   readonly workingDirectory: any,
 *   emit: (event: string, ...args: unknown[]) => void,
 * }} the adapter.
 */
export function createPlatform(ctx) {
  return {
    ctx,
    get fs() {
      return serviceOf(ctx, 'fs')
    },
    get subprocess() {
      return serviceOf(ctx, 'subprocess')
    },
    get sandbox() {
      return serviceOf(ctx, 'sandbox')
    },
    get sandboxPolicy() {
      return serviceOf(ctx, 'sandboxPolicy')
    },
    get workingDirectory() {
      return serviceOf(ctx, 'workingDirectory')
    },
    emit(event, ...args) {
      ctx.emit(event, ...args)
    },
  }
}
