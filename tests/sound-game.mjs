// Check that the real app wires its controls, board, reward and settings
// to the audio mixer. This script has no server or network dependency.
import { chromium, webkit } from 'playwright'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { campaignPuzzle, createGame, fresh, place } from '../public/solo.js'

const files = new URL('../public/', import.meta.url)
const types = {
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  webp: 'image/webp',
  png: 'image/png',
  svg: 'image/svg+xml',
  webmanifest: 'application/manifest+json',
}

async function run(browser) {
  const page = await browser.newPage({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 414, height: 896 },
    serviceWorkers: 'block',
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(10000)
  await page.route('http://block.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1) || 'index.html'
    const url = new URL(path, files)
    if (!url.href.startsWith(files.href)) return route.abort()
    const body = await readFile(url).catch(() => null)
    if (!body) return route.fulfill({ status: 404, body: '' })
    return route.fulfill({ body, contentType: types[path.split('.').pop()] })
  })
  await page.goto('http://block.test/')
  await page.evaluate(async () => {
    const { Mixer } = await import('./sound.js')
    window.cues = []
    window.musicScenes = []
    window.contexts = new Set()
    // Observe actual calls after the volume, visibility and debounce gates.
    for (const method of ['play', 'beat']) {
      const original = Mixer.prototype[method]
      Mixer.prototype[method] = function (...args) {
        const result = original.apply(this, args)
        contexts.add(this.ctx)
        if (method === 'play') cues.push(args[0])
        else musicScenes.push(args[1])
        return result
      }
    }
  })
  const tap = (selector) => page.tap(selector)
  const settings = () => page.evaluate(() => JSON.parse(localStorage.getItem('block-evolution-feedback-v40')))
  await tap('[data-action=settings]')
  assert.equal(await page.inputValue('#music'), '38')
  assert.equal(await page.inputValue('#sfx'), '80')
  await page.waitForFunction(() => musicScenes.includes('home'))
  await page.fill('#music', '0')
  await page.fill('#sfx', '0')
  await tap('#haptic')
  assert.deepEqual(await settings(), { music: 0, sfx: 0, haptic: false })
  await page.waitForFunction(() => [...contexts][0].state === 'suspended')
  const before = await page.evaluate(() => cues.length)
  await tap('[data-action=close]')
  await tap('[data-mode=campaign]')
  await tap('[data-stage="1"]')
  await tap('[data-action=pause]')
  await tap('#prefs')
  assert.equal(await page.evaluate(() => cues.length), before, 'unexpected sound while muted')
  await page.fill('#music', '27')
  await page.fill('#sfx', '72')
  await tap('[data-action=close]')
  await tap('#resume')
  await page.waitForFunction(() => musicScenes.includes('campaign'))
  await page.evaluate(() => {
    cues.length = 0
  })

  // Tap each real tray button followed by the centre of its intended area.
  const game = createGame('campaign', fresh(), 1, 721)
  for (const [i, r, c] of campaignPuzzle(1).answer) {
    if (game.ended) break
    const cells = game.parts[i].s
    const w = 1 + Math.max(...cells.map(([y, x]) => x))
    const h = 1 + Math.max(...cells.map(([y]) => y))
    await tap('[data-slot="' + i + '"]')
    const rect = await page.locator('canvas.be-grid').boundingBox()
    await page.touchscreen.tap(
      rect.x + (rect.width * (c + w / 2)) / 8,
      rect.y + (rect.height * (r + h / 2)) / 8,
    )
    assert(place(game, i, r, c))
  }
  assert.equal(game.reason, 'win')
  await page.waitForSelector('#quit')
  const puzzleCues = await page.evaluate(() => [...cues])
  for (const cue of ['pick', 'drop', 'clear', 'win']) assert(puzzleCues.includes(cue), cue)

  await tap('#quit')
  await tap('[data-action=home]')
  await tap('[data-mode=evolution]')
  await tap('[data-pick]')
  await page.waitForFunction(() => cues.includes('skill') && musicScenes.includes('evolution'))
  assert.equal(await page.evaluate(() => contexts.size), 1)
  const scenes = await page.evaluate(() => [...new Set(musicScenes)])

  await page.reload()
  await tap('[data-action=settings]')
  assert.equal(await page.inputValue('#music'), '27')
  assert.equal(await page.inputValue('#sfx'), '72')
  assert.equal(await page.getAttribute('#haptic', 'aria-checked'), 'false')
  assert.deepEqual(errors, [])
  console.log({ engine: browser.version(), puzzleCues, scenes, skill: true, prefs: await settings() })
  await page.close()
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    await run(browser)
  } finally {
    await browser.close()
  }
}
