/**
 * Pure parsers for git output.
 *
 * Everything here is string-in / data-out so it can be unit tested without a
 * repository. Truncated output (the runner's byte cap) is reported rather than
 * silently parsed as if complete.
 *
 * @module dsh-ide-kit/git-parse
 */

/**
 * @typedef {object} StatusEntry
 * @property {'ordinary' | 'rename' | 'unmerged' | 'untracked' | 'ignored'} kind
 * @property {string} xy - two-letter index/worktree status.
 * @property {string} path - repository-relative path.
 * @property {string} [origPath] - rename source.
 * @property {string} [sub] - submodule state.
 * @property {string} [score] - rename/copy score.
 */

/**
 * @typedef {object} StatusBranch
 * @property {string | null} oid - HEAD commit id, null before the first commit.
 * @property {string | null} head - branch name, null when detached.
 * @property {boolean} detached
 * @property {string | null} upstream
 * @property {number} ahead
 * @property {number} behind
 */

/**
 * @typedef {object} LogRecord
 * @property {string} sha
 * @property {string} shortSha
 * @property {string} authorName
 * @property {string} authorEmail
 * @property {string} authorDate
 * @property {string} committerName
 * @property {string} committerEmail
 * @property {string} committerDate
 * @property {string[]} parents
 * @property {string} subject
 * @property {string} body
 */

/** `git log --format` value: records separated by RS, fields by US. */
export const LOG_FORMAT = '%x1e%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%cn%x1f%ce%x1f%cI%x1f%P%x1f%s%x1f%b'

const RECORD_SEPARATOR = '\u001e'
const FIELD_SEPARATOR = '\u001f'

/**
 * @param {string} line - one `# branch.*` header line.
 * @param {StatusBranch} branch - accumulator.
 * @returns {void}
 */
function parseBranchHeader(line, branch) {
  const match = /^# branch\.(oid|head|upstream|ab) (.*)$/.exec(line)
  if (match === null) return
  const [, key, value] = match
  if (key === 'oid') {
    branch.oid = value === '(initial)' ? null : value
    return
  }
  if (key === 'head') {
    if (value === '(detached)') {
      branch.detached = true
      branch.head = null
    } else {
      branch.head = value
    }
    return
  }
  if (key === 'upstream') {
    branch.upstream = value
    return
  }
  const counts = /^([+-]\d+) ([+-]\d+)$/.exec(value)
  if (counts !== null) {
    branch.ahead = Number(counts[1].slice(1))
    branch.behind = Number(counts[2].slice(1))
  }
}

/**
 * Parse `git status --porcelain=v2 -z --branch` output.
 *
 * @param {string} text - raw NUL-separated status output.
 * @returns {{ branch: StatusBranch, entries: StatusEntry[], truncated: boolean }} parsed status.
 */
export function parseStatusV2(text) {
  /** @type {StatusBranch} */
  const branch = { oid: null, head: null, detached: false, upstream: null, ahead: 0, behind: 0 }
  /** @type {StatusEntry[]} */
  const entries = []
  let truncated = false
  if (typeof text !== 'string' || text === '') return { branch, entries, truncated }

  const complete = text.endsWith('\u0000')
  const tokens = text.split('\u0000')
  if (!complete) {
    truncated = true
    tokens.pop()
  }

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '') continue
    if (token.startsWith('# ')) {
      for (const line of token.split('\n')) {
        if (line.startsWith('# ')) parseBranchHeader(line, branch)
      }
      continue
    }
    const kind = token[0]
    if (kind === '1' || kind === '2') {
      const fields = token.split(' ')
      /** @type {StatusEntry} */
      const entry = {
        kind: kind === '1' ? 'ordinary' : 'rename',
        xy: fields[1] ?? '..',
        path: fields.slice(kind === '1' ? 8 : 9).join(' '),
        sub: fields[2],
      }
      if (kind === '2') {
        entry.score = fields[8]
        const original = tokens[index + 1]
        if (original !== undefined && original !== '') {
          entry.origPath = original
          index += 1
        }
      }
      entries.push(entry)
      continue
    }
    if (kind === 'u') {
      const fields = token.split(' ')
      entries.push({
        kind: 'unmerged',
        xy: fields[1] ?? 'UU',
        path: fields.slice(10).join(' '),
        sub: fields[2],
      })
      continue
    }
    if (kind === '?') {
      entries.push({ kind: 'untracked', xy: '??', path: token.slice(2) })
      continue
    }
    if (kind === '!') {
      entries.push({ kind: 'ignored', xy: '!!', path: token.slice(2) })
    }
  }

  return { branch, entries, truncated }
}

/**
 * Group parsed status entries into the lists a caller cares about.
 *
 * @param {{ entries: readonly StatusEntry[] }} parsed - parsed status.
 * @returns {{ staged: string[], unstaged: string[], untracked: string[], ignored: string[], conflicts: string[] }} grouped paths.
 */
export function summarizeStatus(parsed) {
  /** @type {string[]} */
  const staged = []
  /** @type {string[]} */
  const unstaged = []
  /** @type {string[]} */
  const untracked = []
  /** @type {string[]} */
  const ignored = []
  /** @type {string[]} */
  const conflicts = []
  for (const entry of parsed.entries) {
    if (entry.kind === 'untracked') {
      untracked.push(entry.path)
      continue
    }
    if (entry.kind === 'ignored') {
      ignored.push(entry.path)
      continue
    }
    if (entry.kind === 'unmerged') {
      conflicts.push(entry.path)
      continue
    }
    const index = entry.xy[0] ?? '.'
    const worktree = entry.xy[1] ?? '.'
    if (index !== '.' && index !== '?') staged.push(entry.path)
    if (worktree !== '.' && worktree !== '?') unstaged.push(entry.path)
  }
  return { staged, unstaged, untracked, ignored, conflicts }
}

/**
 * Parse `git log --format=${LOG_FORMAT}` output.
 *
 * @param {string} text - raw log output.
 * @param {{ truncated?: boolean }} [options] - whether the runner cut the output.
 * @returns {LogRecord[]} parsed commits, oldest last.
 */
export function parseLogRecords(text, options = {}) {
  /** @type {LogRecord[]} */
  const records = []
  if (typeof text !== 'string' || text === '') return records
  const truncated = options.truncated === true
  const chunks = text.split(RECORD_SEPARATOR).slice(1)
  for (let index = 0; index < chunks.length; index += 1) {
    const raw = chunks[index]
    const isLast = index === chunks.length - 1
    if (isLast && truncated && !raw.endsWith('\n')) continue
    const fields = raw.replace(/[\r\n]+$/, '').split(FIELD_SEPARATOR)
    if (fields.length < 11 || fields[0] === '') continue
    records.push({
      sha: fields[0],
      shortSha: fields[1],
      authorName: fields[2],
      authorEmail: fields[3],
      authorDate: fields[4],
      committerName: fields[5],
      committerEmail: fields[6],
      committerDate: fields[7],
      parents: fields[8] === '' ? [] : fields[8].split(' '),
      subject: fields[9],
      body: fields[10] ?? '',
    })
  }
  return records
}
