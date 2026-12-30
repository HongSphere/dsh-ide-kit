import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hasNestedQuantifier } from '../src/regex-guard.js'

test('patterns that repeat a group containing a quantifier are refused', () => {
  for (const pattern of [
    '(a+)+',
    '(a*)*',
    '(.*)*',
    '(\\w+)*',
    '(a{2,})+',
    '(a?)+',
    'x(a+)+y',
    '(?:a+)+',
    '([a-z]+)*',
  ]) {
    assert.equal(hasNestedQuantifier(pattern), true, `expected ${pattern} to be refused`)
  }
})

test('patterns that repeat a group containing an alternation are refused', () => {
  for (const pattern of ['(a|aa)+', '(?:foo|bar)+', '(a|b)*']) {
    assert.equal(hasNestedQuantifier(pattern), true, `expected ${pattern} to be refused`)
  }
})

test('ordinary patterns are accepted', () => {
  for (const pattern of [
    'needle',
    '^import .* from',
    'TODO|FIXME',
    '(\\d{4})-(\\d{2})-(\\d{2})',
    'https?://[^\\s]+',
    '(foo|bar)',
    '^(a|b)$',
    '[()]+',
    '\\(a+\\)+',
    'a{2,3}',
    '(\\w+)@(\\w+)',
    '',
  ]) {
    assert.equal(hasNestedQuantifier(pattern), false, `expected ${pattern} to be accepted`)
  }
})

test('group prefixes and named groups are read as groups, not as quantifiers', () => {
  assert.equal(hasNestedQuantifier('(?:abc)'), false)
  assert.equal(hasNestedQuantifier('(?=abc)x'), false)
  assert.equal(hasNestedQuantifier('(?!abc)x'), false)
  assert.equal(hasNestedQuantifier('(?<name>abc)'), false)
  assert.equal(hasNestedQuantifier('(?<name>a+)'), false)
  assert.equal(hasNestedQuantifier('(?<name>a+)+'), true)
})
