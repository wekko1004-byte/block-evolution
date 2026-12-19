// Chromium / WebKit Web Audio and settings acceptance tests.
// Runs the real ES module with an intercepted same-origin fixture, no network.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium, webkit } from 'playwright'

const source = await readFile(new URL('../public/sound.js', import.meta.url), 'utf8')
const html = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
  <button id="hit" style="height:64px;width:180px">Play</button>
  <script type="module">
    import { sound, Mixer } from './sound.js'
    window.sound = sound
    window.Mixer = Mixer
    document.getElementById('hit').onclick = () => {
      if (window.enable) sound.set('sfx', .64)
      sound.play('pick')
    }
  </script>`

const kinds = [
  'tap',
  'pick',
  'drop',
  'return',
  'clear',
  'level',
  'skill',
  'win',
  'lose',
  'attack',
  'defend',
  'alarm',
  'match',
  'rise',
]

function instrument(noAudio) {
  if (noAudio) {
    Object.defineProperty(Storage.prototype, 'getItem', {
      value: () => {
        throw Error('private')
      },
    })
    Object.defineProperty(Storage.prototype, 'setItem', {
      value: () => {
        throw Error('private')
      },
    })
    Object.defineProperty(window, 'AudioContext', { value: undefined })
    Object.defineProperty(window, 'webkitAudioContext', { value: undefined })
    return
  }
  localStorage.setItem('block-evolution-feedback-v1', JSON.stringify({ sound: false, haptic: false }))
  const stats = (window.stats = { starts: 0, active: 0, peak: 0, contexts: 0, buzzes: [] })
  Object.defineProperty(navigator, 'vibrate', { value: (pattern) => stats.buzzes.push(pattern) })
  const Native = window.AudioContext || window.webkitAudioContext
  // Wrap only the live factory to observe source lifetime and context reuse.
  Object.defineProperty(window, 'AudioContext', {
    value: function (...args) {
      const ctx = (window.ctx = new Native(...args))
      if (window.useOldPanner) Object.defineProperty(ctx, 'createStereoPanner', { value: undefined })
      stats.contexts++
      const source = ctx.createBufferSource.bind(ctx)
      ctx.createBufferSource = () => {
        const node = source()
        const start = node.start.bind(node)
        node.start = (...params) => {
          start(...params)
          stats.starts++
          stats.active++
          stats.peak = Math.max(stats.peak, stats.active)
          node.addEventListener('ended', () => stats.active--)
        }
        return node
      }
      return ctx
    },
  })
}

async function fixture(browser, errors, noAudio = false) {
  const page = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 414, height: 896 } })
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('https://audio.test/**', (route) => {
    const js = route.request().url().endsWith('/sound.js')
    return route.fulfill({ contentType: js ? 'application/javascript' : 'text/html', body: js ? source : html })
  })
  await page.addInitScript(instrument, noAudio)
  await page.goto('https://audio.test/')
  await page.waitForFunction(() => !!window.sound)
  return page
}

async function live(page) {
  const prefs = () => page.evaluate(() => sound.prefs)
  const wait = (predicate) => page.waitForFunction(predicate, undefined, { timeout: 6000 })
  assert.deepEqual(await prefs(), { music: 0, sfx: 0, haptic: false }, 'V30 mute migration')
  await page.tap('#hit')
  assert.equal(await page.evaluate(() => stats.contexts), 0)
  await page.evaluate(() => (window.enable = true))
  await page.tap('#hit')
  await wait(() => window.ctx?.state === 'running' && stats.starts >= 3)
  await page.evaluate(() => {
    sound.set('music', 0.32)
    sound.set('sfx', Infinity)
    sound.set('haptic', true)
    sound.buzz('clear')
    sound.set('haptic', false)
    sound.buzz('win')
  })
  assert.deepEqual(await prefs(), { music: 0.32, sfx: 0.64, haptic: false })
  assert.deepEqual(await page.evaluate(() => stats.buzzes), [[13, 22, 18], 0])
  assert.deepEqual(
    await page.evaluate(() => JSON.parse(localStorage.getItem('block-evolution-feedback-v1'))),
    { sound: false, haptic: false },
    'must not change the V30 key',
  )
  await wait(() => stats.starts >= 6)
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    await wait(() => ctx.state === 'suspended')
    const silence = await page.evaluate(() => {
      const before = stats.starts
      sound.play('win')
      sound.unlock()
      return stats.starts === before
    })
    assert(silence)
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
    await wait(() => ctx.state === 'running')
  }
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await wait(() => ctx.state === 'suspended')
  await page.evaluate(() => {
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await wait(() => ctx.state === 'running')
  // Timings here include the instrumentation overhead. No disk/network loads.
  // Exercise the iOS state branch with a simulated interruption; Linux has
  // no native incoming-call audio session.
  await page.evaluate(async () => {
    await ctx.suspend()
    const resume = ctx.resume.bind(ctx)
    Object.defineProperty(ctx, 'state', { value: 'interrupted', configurable: true })
    ctx.dispatchEvent(new Event('statechange'))
    ctx.resume = () => {
      delete ctx.state
      delete ctx.resume
      return resume()
    }
    sound.unlock()
  })
  await wait(() => ctx.state === 'running')
  const turns = await page.evaluate(async () => {
    const costs = []
    for (let i = 0; i < 24; i++) {
      sound.play('pick')
      await new Promise((resolve) => setTimeout(resolve, 42))
      const start = performance.now()
      sound.play('drop')
      if (i % 3) sound.play('clear', 1 + (i % 10), 1 + (i % 4))
      if (i % 3 && i % 4) sound.play('attack')
      costs.push(performance.now() - start)
      await new Promise((resolve) => setTimeout(resolve, 42))
    }
    costs.sort((a, b) => a - b)
    return { turnMedianMs: costs[12], turnP95Ms: costs[22] }
  })
  await page.evaluate(() => {
    sound.set('music', 0)
    sound.set('sfx', 0)
    sound.set('sfx', 0.64)
    sound.set('music', 0.32)
  })
  await wait(() => ctx.state === 'running')
  const rounds = 36
  const timing = await page.evaluate(
    async ({ kinds, rounds }) => {
      const samples = []
      for (let i = 0; i < rounds; i++) {
        const start = performance.now()
        sound.scene(['home', 'speed', 'classic', 'campaign', 'evolution', 'arena', 'pause'][i % 7])
        for (const kind of kinds) sound.play(kind, 1 + (i % 12), 1 + (i % 4))
        samples.push(performance.now() - start)
        await new Promise((resolve) => setTimeout(resolve, 42))
      }
      sound.set('music', 0)
      samples.sort((a, b) => a - b)
      return { stressMedianMs: samples[rounds / 2], stressP95Ms: samples[Math.floor(rounds * 0.95)] }
    },
    { kinds, rounds },
  )
  // Allow the slowest transposed note and pending end callbacks to finish.
  await page.waitForFunction(() => stats.active === 0, undefined, { timeout: 10000 })
  const report = await page.evaluate(() => stats)
  assert.equal(report.contexts, 1)
  assert(report.starts > rounds * 10)
  assert.equal(report.active, 0)
  await page.evaluate(() => sound.set('sfx', 0))
  await wait(() => ctx.state === 'suspended')
  await page.evaluate(() => {
    sound.set('music', 0.19)
    sound.set('sfx', 0.72)
    sound.set('haptic', true)
  })
  await wait(() => ctx.state === 'running')
  await page.evaluate(() => {
    window.useOldPanner = true
    return ctx.close()
  })
  await page.tap('#hit')
  await wait(() => ctx.state === 'running' && stats.contexts === 2)
  await page.reload()
  await wait(() => !!window.sound)
  assert.deepEqual(await prefs(), { music: 0.19, sfx: 0.64, haptic: true }, 'V40 persisted settings')
  return { ...report, ...turns, ...timing }
}

async function offline(kinds) {
  const sampleRate = 44100
  async function render({
    effects = [],
    music,
    firstBeat = 0,
    beats = 16,
    seconds = 1.2,
    volumes = { sfx: 1, music: 0.38 },
  }) {
    const ctx = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate)
    const mixer = new Mixer(ctx)
    mixer.volume(volumes, music || 'home')
    if (music) for (let i = 0; i < beats; i++) mixer.beat(firstBeat + i, music, (i * 30) / 68)
    for (const [kind, combo = 1, lines = 1, delay = 0] of effects) mixer.play(kind, combo, lines, delay)
    const buffer = await ctx.startRendering()
    const l = buffer.getChannelData(0),
      r = buffer.getChannelData(1)
    let peak = 0,
      power = 0,
      side = 0,
      bass = 0,
      low = 0,
      onset = -1
    let hash = 831
    for (let i = 0; i < l.length; i++) {
      const mx = Math.max(Math.abs(l[i]), Math.abs(r[i]))
      if (mx > 0.0005 && onset < 0) onset = i
      peak = Math.max(peak, mx)
      power += l[i] ** 2 + r[i] ** 2
      side += (l[i] - r[i]) ** 2
      low += 0.019 * ((l[i] + r[i]) / 2 - low)
      bass += low ** 2
      hash = Math.imul(hash, 31) + Math.round(l[i] * 100000)
    }
    const result = {
      peak,
      rms: Math.sqrt(power / l.length / 2),
      side: Math.sqrt(side / power),
      bass: Math.sqrt(bass / l.length),
      onsetMs: (onset / sampleRate) * 1000,
      hash,
    }
    if (effects[0]?.[0] === 'clear') {
      const notes = [62, 64, 66, 69, 71, 74, 76, 78, 81, 83]
      const magnitudes = notes.map((midi) => {
        const w = (Math.PI * 2 * 440 * 2 ** ((midi - 69) / 12)) / sampleRate
        let re = 0,
          im = 0
        for (let i = 1024; i < 7100; i++) {
          re += (l[i] + r[i]) * Math.cos(w * i)
          im += (l[i] + r[i]) * Math.sin(w * i)
        }
        return re * re + im * im
      })
      result.pitch = notes[magnitudes.indexOf(Math.max(...magnitudes))]
    }
    return result
  }
  const fx = {}
  for (const kind of kinds) fx[kind] = await render({ effects: [[kind]] })
  const combos = []
  for (let i = 1; i <= 10; i++) combos.push((await render({ effects: [['clear', i]] })).pitch)
  const lines = []
  for (let i = 1; i <= 4; i++) lines.push(await render({ effects: [['clear', 1, i]] }))
  const stress = await render({
    effects: [['drop'], ['clear', 9, 4], ['attack'], ['skill']],
    music: 'speed',
    beats: 3,
    volumes: { sfx: 1, music: 1 },
  })
  const bg = await render({ music: 'home', seconds: 7.1 })
  const mute = await render({ effects: [['win']], music: 'home', volumes: { sfx: 0, music: 0 } })
  const fxOnly = await render({ effects: [['pick']], music: 'home', volumes: { sfx: 1, music: 0 } })
  const bgOnly = await render({
    effects: [['pick']],
    music: 'home',
    seconds: 7.1,
    volumes: { sfx: 0, music: 0.38 },
  })
  // Cover both passages, with each measure rendered from rest for a clean comparison.
  const score = []
  for (let bar = 0; bar < 64; bar++) {
    score.push(await render({ music: 'home', firstBeat: bar * 8, beats: 8, seconds: 3.53 }))
  }
  return { fx, combos, lines, bg, stress, mute: mute.peak, fxOnly, bgOnly, score }
}

function check(audio) {
  const { fx, combos, lines, bg, stress, mute, fxOnly, bgOnly, score } = audio
  assert.equal(new Set(Object.values(fx).map((m) => m.hash)).size, kinds.length)
  for (const [name, m] of Object.entries({ ...fx, bg, stress })) {
    assert(m.peak < 0.99 && m.rms > 0.001 && Number.isFinite(m.side), name + ' invalid waveform')
    assert(m.onsetMs >= 0 && m.onsetMs < 30, name + ' offline onset too late')
  }
  assert.equal(mute, 0)
  assert(Math.abs(fxOnly.rms - fx.pick.rms) < 0.0001, 'music slider affects sound effects')
  assert(Math.abs(bgOnly.rms - bg.rms) < 0.0001, 'sound effect slider affects music')
  assert(score.every((m) => m.rms > 0.002 && m.peak < 0.4))
  assert(new Set(score.map((m) => m.hash)).size > 50, 'score has insufficient variation')
  assert.deepEqual(combos, [62, 64, 66, 69, 71, 74, 76, 78, 81, 83], 'ascending clear pitches')
  assert(fx.drop.bass > fx.pick.bass * 2)
  assert(lines[1].bass > lines[0].bass && lines[3].bass > lines[1].bass)
  assert(
    lines.every((m, i) => !i || m.side > lines[i - 1].side),
    'multi-line clear should be wider',
  )
  assert(bg.side > 0.08 && bg.rms < fx.clear.rms)
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    const errors = []
    const page = await fixture(browser, errors)
    const usage = await live(page)
    const audio = await page.evaluate(offline, kinds)
    const { fx, combos, lines, bg, stress, mute, score } = audio
    const output = {
      engine: engine.name(),
      version: browser.version(),
      ...usage,
      combos,
      maxEffectPeak: Math.max(...Object.values(fx).map((m) => m.peak)),
      onsetMs: Math.max(...Object.values(fx).map((m) => m.onsetMs)),
      bass: lines.map((m) => m.bass),
      width: lines.map((m) => m.side),
      bgRms: bg.rms,
      stressPeak: stress.peak,
      mute,
      measures: score.length,
      maxMeasurePeak: Math.max(...score.map((m) => m.peak)),
    }
    console.log(
      JSON.stringify(
        process.argv.includes('--verbose') ? { output, audio } : output,
        (key, value) => (typeof value === 'number' ? +value.toFixed(5) : value),
        2,
      ),
    )
    check(audio)
    await page.close()
    const denied = await fixture(browser, errors, true)
    await denied.tap('#hit')
    await denied.evaluate(() => {
      sound.set('music', 0.3)
      sound.set('sfx', 0.6)
      sound.buzz('win')
      sound.play('drop')
    })
    await denied.close()
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}
