/**
 * A guard against regular expressions that can take exponential time.
 *
 * `dsh_ide_file_search` matches model-supplied patterns synchronously in the
 * Harness process, where a runaway match cannot be interrupted by a timeout.
 * A group that repeats and that itself contains a repetition or an alternation
 * (`(a+)+`, `(a|aa)+`, `(.*)*`) is the classic source of that blow-up, so
 * such patterns are refused instead of being run.
 *
 * The scan is a heuristic: it reads the pattern's structure (groups, classes,
 * escapes) and errs on the side of refusing.
 *
 * @module dsh-ide-kit/regex-guard
 */

/**
 * @param {string} pattern - a JavaScript regular expression source.
 * @returns {boolean} whether a repeated group contains a quantifier or an alternation.
 */
export function hasNestedQuantifier(pattern) {
  /** Risk carried by each enclosing group, innermost last. */
  const outerRisk = []
  let groupRisk = false
  let inClass = false

  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index]
    if (character === '\\') {
      index += 1
      continue
    }
    if (inClass) {
      if (character === ']') inClass = false
      continue
    }
    if (character === '[') {
      inClass = true
      continue
    }
    if (character === '(') {
      // Skip a group prefix: `(?:`, `(?=`, `(?!`, `(?<=`, `(?<!` and `(?<name>`.
      let cursor = index + 1
      if (pattern[cursor] === '?') {
        cursor += 1
        if (pattern[cursor] === '<') {
          const close = pattern.indexOf('>', cursor)
          cursor = close === -1 ? cursor + 1 : close + 1
        } else {
          cursor += 1
        }
      }
      outerRisk.push(groupRisk)
      groupRisk = false
      index = cursor - 1
      continue
    }
    if (character === ')') {
      const inner = groupRisk
      groupRisk = outerRisk.pop() ?? false
      const next = pattern[index + 1]
      const repeated = next === '+' || next === '*' || next === '{'
      if (repeated && inner) return true
      if (repeated) groupRisk = true
      continue
    }
    // A quantifier (`+`, `*`, `?`, `{n,m}`) or an alternation makes the
    // enclosing group risky when that group is itself repeated.
    if (character === '|' || character === '+' || character === '*' || character === '?' || character === '{') {
      groupRisk = true
    }
  }
  return false
}
