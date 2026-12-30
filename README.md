# dsh-ide-kit

A **visual IDE panel** for DeepSeek Harness — file browsing, full-text search,
in-place editing and local Git (changes, diff, history, branches, merge, commit)
inside the current session's workspace — built for human inspection and manual
adjustments while directing the agent.

The plugin is a standalone bundle: zero runtime npm dependencies, no build step,
no agent tools registered (zero extra tool-schema tokens), and no dependency on
other community plugins.

## Visual panel

Open the **IDE** card on the right Sidebar's start ("开始") page, beside 工作区
文件 / 新建终端 / 浏览器. It opens as a right-Sidebar tab following the current
session's workspace (and automatically reconnects if the session is still
activating after a Harness restart):

- **Explorer**: VS Code-style per-directory lazy-loaded file tree (no file-count
  truncation when browsing, and git-ignored files/folders like `.env`,
  `application-local.yml`, `node_modules` or `target` stay natively visible and
  dimmed without scanning unexpanded directories), real-time path filtering,
  hover `+` inline file creation inside any folder, top `+` pre-filled with the
  active file's directory, and one-click file creation when a filter has no
  match. Works even when the workspace is not a Git repository.
- **Editor**: in-place editing with line numbers, lightweight zero-dependency
  syntax highlighting (covering JS/TS, Python, Go, Rust, Java, C/C++, Ruby, PHP,
  Shell, SQL/MyBatis, YAML, TOML/INI/`.env`, `Dockerfile`, `Makefile`,
  HTML/CSS/JSON and Markdown; automatically adapting to Harness light/dark
  themes and falling back on files >200 KB or wrapped mode), built-in safe
  **Markdown Preview** toggle (headings, tables, lists, task lists, blockquotes
  and highlighted code fences), word-wrap toggle, in-file search (`Ctrl/Cmd+F`),
  go-to-definition (`Cmd/Ctrl+Click`, `F12`, or toolbar button for JS/TS,
  Java/Kotlin, Go, Python, Rust, SQL and MyBatis imports/symbols with workspace
  fallback), one-click **Copy ref** (`path:line` or `path:start-end` for pasting
  into the agent chat), quick **View Diff**, rename/delete, and version-guarded
  save (`Ctrl/Cmd+S`).
- **Agent Sync**: refreshing, re-opening a clean tab, or refocusing the window
  automatically syncs unmodified open tabs with edits made by the agent; tabs
  with unsaved local edits are preserved and flagged with a banner to compare
  diff or reload from disk.
- **Search**: full-text content search with case-sensitivity (`Aa`), regex
  (`.*`), and optional file glob filter (`include`, e.g. `*.js` or `src/**`).
  Clicking a match opens the file and jumps directly to that line; clearing the
  input immediately clears previous results.
- **Changes**: staged, unstaged, untracked and conflicted files; stage/unstage
  single files or whole groups (automatically batched in groups of 50) without
  layout flicker, plus a confirmed single-file discard for unstaged changes.
- **Diff**: unified patch view (including untracked and deleted files), rendered
  by the host's own `DiffBlock` when available, with a themed fallback and an
  "open in editor" action for non-commit diffs.
- **History & Branches**: inspect recent commits and their full patches; switch
  branches from the header or create a new branch (with confirmation) in the
  源代码管理 view.
- **Merge & Commit**: merge another branch into the current one, inspect
  conflicts (click to open in editor), continue once resolved and staged, or
  abort after confirmation; commit explicitly staged files with a
  message.
- **Layout**: collapsible, resizable side panel (drag splitter, arrow keys, or
  double-click to reset), tabbed editor, and a fixed-height status bar for
  branch/change counts and transient notices. "在主区打开" expands the panel to
  full width in the main area, where "返回对话" returns to the conversation.

## Install

1. Open **Plugins** → **Add plugin** and choose this directory, or install it
   from the workspace with `plugin_manager` (`install_bundle` with the absolute
   package directory).
2. Open a session and click the **IDE** card on the right Sidebar's start
   ("开始") page.

The bundle declares `engines.dsh: "^0.4.0-rc.2"`.

## Safety & Sandbox

- **Version guards**: file reads return an opaque version token; saving,
  renaming and deleting verify that version so concurrent agent edits are never
  silently overwritten (`IDE_VERSION_CONFLICT`).
- **Workspace only**: every path is resolved against the session workspace
  (following symlinks) and rejected if it escapes. Git writes additionally
  require the repository root to equal the session workspace; in a repository
  subdirectory Git operations stay read-only while file editing still works.
- **Sandbox, or nothing**: file mutations run through Harness's confined `fs`,
  and Git mutations follow the session's `sandboxPolicy` (`read-only` refuses
  writes, `workspace-write` confines via Harness's process `sandbox`, and
  `danger-full-access` skips confinement just like Harness's shell tool). When a
  write capability is missing, the panel reports capabilities upfront and
  disables unavailable controls.
- **Confirmation**: destructive or high-impact UI actions (deleting a file,
  aborting a merge, discarding a single file's unstaged changes, and creating a
  branch) require explicit UI confirmation and run only over authenticated
  owner-only Host routes.
- **Cross-platform**: works on macOS, Linux and Windows — uses fixed argv arrays
  (no POSIX shell), handles Windows drive paths and CRLF line endings, and
  supports both `Cmd` and `Ctrl` shortcuts.
- **Bounded & serialized**: Git runs have timeouts and output caps; mutating Git
  operations in a directory are serialized and never overlap; read-only Git
  disables optional locks, `core.fsmonitor`, external diff and textconv.

## Host Routes (`/api/dsh-ide/*`)

All panel operations go through authenticated same-origin Host routes scoped to
the active `sessionId`:

- Read: `GET /status`, `/branches`, `/dir`, `/files`, `/file`, `/search`, `/log`, `/diff`
- Write: `POST /file-write`, `/file-move`, `/file-delete`, `/stage`, `/discard`,
  `/commit`, `/branch`, `/merge`

## Configuration

Optional keys in `cordis.patch.yml`:

| Key | Default | Meaning |
|---|---|---|
| `maxOutputBytes` | `1048576` | stdout cap for one git run. |
| `gitTimeoutMs` | `15000` | deadline for a read-only git run. |
| `gitMutatingTimeoutMs` | `60000` | deadline for a mutating git run. |

## Limits

- Requires `git` on the machine for Git views; without `git` (or outside a Git
  repository), Explorer, Search and Editor still work via a bounded directory
  walk (up to 20000 files, skipping heavy build/dependency directories).
- Files of 4 MiB or more are not read or searched; syntax highlighting
  automatically falls back to plain text above 200 KB.
- Search scans at most 2000 files, returns up to 200 matches, skips lines longer
  than 8192 characters, and rejects exponential-backtracking regexes.
- Declared Harness services: `fs`, `workingDirectory`, `subprocess`.

## Development

```sh
npm test          # unit tests (requires Node 20+)
node --test test/*.test.js test/integration/*.test.js   # unit + real-git integration tests
```
