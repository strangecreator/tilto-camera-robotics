import assert from 'node:assert/strict'

const endings = {
  en: [
    'See what you want, from the angle you choose.',
    'Take control of your point of view.',
    'Explore the room on your own terms.',
    'Look around as if you were there.',
    'Your perspective is yours to control.'
  ],
  ru: [
    'Выбирайте, куда смотреть.',
    'Осмотритесь, будто вы в гостях.',
    'Будто вы за одним столом.',
    'Рассмотрите всё так, словно вы рядом.'
  ]
}

async function switchTo(page, language) {
  await page.locator('.language-toggle').click()
  await page.locator('#languages [lang="' + language + '"]').click()

  assert.equal(await page.locator('html').getAttribute('lang'), language)
  assert.equal(new URL(page.url()).searchParams.get('lang'), language)
  assert.equal(await page.locator('#languages').isHidden(), true)
  assert.equal(await page.locator('#languages [aria-pressed=true]').getAttribute('lang'), language)
}

export async function checkHeadlineLoop(browser, server) {
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const page = await browser.newPage({ reducedMotion, viewport: { width: 360, height: 780 } })
    const cycle = page.locator('#cycle')
    const actions = page.locator('.intro .actions')

    try {
      await page.clock.install()
      await page.goto(server + '/?lang=en')
      await page.evaluate(() => document.fonts.ready)
      await cycle.waitFor({ state: 'visible' })

      for (const [language, sentences] of Object.entries(endings)) {
        if (language === 'ru') await switchTo(page, language)

        const bounds = await actions.boundingBox()
        assert.equal(await cycle.evaluate(element => element.tabIndex), -1)
        assert.equal(await page.locator('#cycle > span').count(), sentences.length)
        assert.equal(await cycle.innerText(), sentences[0])

        // Reading or selecting the sentence must not pause the five-second cycle.
        await cycle.click()

        for (const sentence of [...sentences.slice(1), sentences[0]]) {
          await page.clock.fastForward(5000)

          // The browser's CSS timeline runs independently of the mocked JavaScript clock.
          const animated = await cycle.evaluate(element => {
            const words = element.querySelectorAll(':scope > span > span')
            const moving = [...words].some(word => getComputedStyle(word).animationName !== 'none')

            for (const animation of element.getAnimations({ subtree: true })) animation.finish()

            return moving
          })

          assert.equal(animated, reducedMotion === 'no-preference')
          assert.equal(await cycle.innerText(), sentence)
          assert.deepEqual(await actions.boundingBox(), bounds)
        }
      }
    } finally {
      await page.close()
    }
  }
}

async function checkFilmAndDetails(page, language) {
  const video = page.locator('#film video')
  const captions = page.locator('media-captions-button')
  const photo = page.locator('#media')

  assert.equal(await page.locator('video').count(), 0)
  await page.locator('#watch').click()
  await page.locator('media-play-button[role=button]').waitFor()
  await page.waitForFunction(() => document.querySelector('#film video').currentTime > 0)
  assert.equal(await video.getAttribute('controls'), null)
  assert.equal(await video.locator('track').getAttribute('srclang'), language)
  assert.equal(await captions.getAttribute('aria-label'), language === 'ru' ? 'Включить субтитры' : 'Enable captions')

  await page.locator('media-play-button').click()
  await page.waitForFunction(() => document.querySelector('#film video').paused)
  await captions.click()
  await page.waitForFunction(() => document.querySelector('#film video').textTracks[0].mode === 'showing')
  await page.keyboard.press('Escape')
  await video.waitFor({ state: 'detached' })

  await page.locator('.details a').first().click()
  await photo.locator('img').evaluate((image) => image.decode())
  assert.equal(await photo.locator('button').count(), 1)
  assert.equal(await page.locator('video, media-controls').count(), 0)
  await photo.locator('.dismiss').click()
}

export async function checkSiteLanguage(browser, server) {
  await checkHeadlineLoop(browser, server)
  const page = await browser.newPage({ locale: 'ru-RU', viewport: { width: 360, height: 780 }, reducedMotion: 'reduce' })

  try {
    await page.goto(server + '/')
    assert.equal(await page.locator('html').getAttribute('lang'), 'ru')
    await checkFilmAndDetails(page, 'ru')
    await page.locator('[data-color=clay]').click()
    await page.locator('.sequence img').scrollIntoViewIfNeeded()
    // Firefox schedules the lazy image request after scrolling into view.
    await page.waitForFunction(() => document.querySelector('.sequence img').naturalWidth > 0)
    await page.locator('.sequence img').evaluate(image => image.decode())
    await page.locator('[data-pose=reach]').click()
    assert.equal(await page.locator('[data-pose=reach]').getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('.sequence img').getAttribute('src'), '/product/reach-clay.webp')
    assert.equal(await page.locator('#pose-reading').innerText(), 'Вылет по горизонтали · 37 см')
    assert.equal(await page.locator('.preview img').getAttribute('src'), '/product/receiver-ru-clay.webp')

    await page.locator('.language-toggle').focus()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')

    assert.equal(await page.locator('html').getAttribute('lang'), 'en')
    assert.equal(await page.locator('.palette span').textContent(), 'Terracotta')
    assert.match(await page.locator('.sequence img').getAttribute('alt'), /Full reach/)
    assert.equal(await page.locator('#pose-reading').innerText(), 'Horizontal reach · 37 cm')
    assert.equal(await page.locator('.preview img').getAttribute('src'), '/product/receiver-clay.webp')
    await page.locator('.language-toggle').click()
    await page.keyboard.press('Escape')
    assert(await page.locator('#languages').isHidden())

    assert(await page.locator('#cycle').isVisible())
    assert.match(await page.locator('.intro .lead').innerText(), /See what you want/)
    await checkFilmAndDetails(page, 'en')
    await page.goto(server + '/?ln=ru&source=share#overview')
    assert.equal(await page.locator('html').getAttribute('lang'), 'ru')
    assert.equal(await page.evaluate(() => localStorage.getItem('tilto.language')), 'en')
    assert.equal(new URL(page.url()).hash, '#overview')
    assert.equal(new URL(page.url()).searchParams.get('source'), 'share')
    assert.equal(new URL(page.url()).searchParams.has('ln'), false)
    assert.equal(await page.locator('#watch').getAttribute('href'), '/product/tilto.mp4')

    const downloads = page.locator('#links a[href^="/downloads/"]')
    assert.equal(await downloads.getAttribute('href'), '/downloads/?lang=ru')
    await switchTo(page, 'en')
    assert.equal(await downloads.getAttribute('href'), '/downloads/?lang=en')
    await page.goto(server + '/downloads/?lang=en')
    await page.locator('[data-os=mac]').click()
    await page.locator('#receiver select').selectOption('x64')
    await page.locator('#receiver-releases summary').first().click()
    const files = () => page.locator('a[download]').evaluateAll(links => links.map(link => link.href))
    const before = await files()
    assert.equal(await page.locator('h1').textContent(), 'Downloads')

    await switchTo(page, 'ru')
    assert.equal(await page.locator('h1').textContent(), 'Загрузки')
    assert.equal(await page.locator('#receiver select').inputValue(), 'x64')
    assert.equal(await page.locator('details[open]').count(), 1)
    assert.deepEqual(await files(), before)

    await page.goto(server + '/demo/?lang=ru')
    assert.equal(await page.locator('a.download').getAttribute('href'), '/downloads/?lang=ru#receiver')
    await page.locator('#autoRoll').click()
    await page.locator('[data-axis=forward]').last().click()
    await page.locator('#speed').fill('0.4')
    await page.locator('body[data-moving=false]').waitFor()
    const position = await page.locator('#readings').allTextContents()

    await switchTo(page, 'en')
    assert.equal(await page.locator('#autoRoll').textContent(), 'Off')
    assert.equal(await page.locator('#speed').inputValue(), '0.4')

    await switchTo(page, 'ru')
    assert.equal(await page.locator('#autoRoll').textContent(), 'Выкл')
    assert.deepEqual(await page.locator('#readings').allTextContents(), position)
  } finally {
    await page.close()
  }
}

export async function checkMeetingLanguage(page) {
  const sameMeeting = await page.evaluateHandle(() => {
    const preview = document.querySelector('#local')
    const stream = preview.srcObject
    const peer = window.sender
    const codes = [...document.querySelectorAll('#live input')].map(input => input.value)

    return () => peer === window.sender && stream === preview.srcObject && stream.active &&
      [...document.querySelectorAll('#live input')].every((input, i) => input.value && input.value === codes[i])
  })

  await switchTo(page, 'ru')
  assert.equal(await page.locator('#mute').getAttribute('aria-label'), 'Снова подключить микрофон')
  assert.match(await page.locator('#micNotice').textContent(), /^Доступ к микрофону/)
  assert(await sameMeeting.evaluate(check => check()))

  await switchTo(page, 'en')
  assert(await sameMeeting.evaluate(check => check()))
  await sameMeeting.dispose()
}
