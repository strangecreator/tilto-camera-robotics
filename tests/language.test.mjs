import test from 'node:test'
import assert from 'node:assert/strict'

import { chooseLanguage } from '../site/language.js'

test('the first supported browser language wins, with English as fallback', () => {
  assert.equal(chooseLanguage(null, ['de-DE', 'ru-RU', 'en']), 'ru')
  assert.equal(chooseLanguage(null, ['en-GB', 'ru']), 'en')
  assert.equal(chooseLanguage(null, ['ja']), 'en')
  assert.equal(chooseLanguage(null, []), 'en')
})

test('an explicit language overrides the browser, and stale preferences are ignored', () => {
  assert.equal(chooseLanguage('en', ['ru']), 'en')
  assert.equal(chooseLanguage('ru', ['en']), 'ru')
  assert.equal(chooseLanguage('invalid', ['ru']), 'ru')
})
