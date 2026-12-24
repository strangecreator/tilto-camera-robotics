import test from 'node:test'
import assert from 'node:assert/strict'

import { chooseLanguage, linkedLanguage } from '../site/language.js'

test('shared URLs accept supported languages and prefer lang over the ln alias', () => {
  const resolve = (query) => linkedLanguage(new URLSearchParams(query))

  assert.equal(resolve('lang=en'), 'en')
  assert.equal(resolve('source=email&lang=RU'), 'ru')
  assert.equal(resolve('ln=ru'), 'ru')
  assert.equal(resolve('ln=ru&lang=en'), 'en')
  assert.equal(resolve('lang=toString'), undefined)
  assert.equal(resolve('lang=fr'), undefined)
  assert.equal(resolve(''), undefined)
})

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
