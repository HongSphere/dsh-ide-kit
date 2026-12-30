/**
 * dsh-ide-kit — Host half.
 *
 * An independent bundle that provides a visual IDE panel in the Web client for
 * human inspection and manual edits alongside the agent. It registers only its
 * own `/api/dsh-ide/*` routes and right-Sidebar tab — it registers no agent
 * tools, commands, prompt sections, watchers or storage, and it never reads or
 * calls another plugin.
 *
 * The three declared services are hard requirements: without them the plugin
 * stays inactive (and the Plugins page shows why) instead of serving a partial
 * or unsafe surface. File mutations require a confined filesystem and a
 * `sandboxPolicy`; Git mutations follow `sandboxPolicy` (`read-only` refuses
 * writes, `workspace-write` confines via `sandbox`, and `danger-full-access`
 * skips confinement like Harness's shell tool). Without write capability the
 * panel degrades cleanly to read-only.
 *
 * @module dsh-ide-kit
 */

import { resolveConfig } from './src/config.js'
import { createGitRunner } from './src/git-run.js'
import { createPlatform } from './src/platform.js'
import { createFileReadTools } from './src/tools/file-read.js'
import { createFileWriteTools } from './src/tools/file-write.js'
import { createGitReadTools } from './src/tools/git-read.js'
import { createGitWriteTools } from './src/tools/git-write.js'
import { registerUiRoutes } from './src/ui-routes.js'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'dsh-ide-kit'

/** Services without which the IDE panel routes cannot run safely. */
export const inject = ['fs', 'workingDirectory', 'subprocess']

/**
 * Mount the IDE panel's Host routes.
 *
 * @param {any} ctx - the plugin context.
 * @param {unknown} [config] - the plugin row's `config`.
 * @returns {void}
 */
export function apply(ctx, config) {
  const settings = resolveConfig(config)
  const platform = createPlatform(ctx)
  const runner = createGitRunner(platform, settings)

  const fs = platform.fs
  const mutationsConfined = fs !== undefined
    && fs.sandboxMode !== undefined
    && platform.sandboxPolicy !== undefined
  const gitMutationsConfined = platform.sandboxPolicy !== undefined

  const definitions = [
    ...createGitReadTools({ platform, runner }),
    ...createFileReadTools({ platform, runner }),
    ...mutationsConfined ? createFileWriteTools({ platform }) : [],
    ...gitMutationsConfined ? createGitWriteTools({ platform, runner }) : [],
  ]
  registerUiRoutes(ctx, { platform, runner, definitions })
}
