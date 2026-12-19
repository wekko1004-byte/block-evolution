// 方塊進化 V40 • 海光
// Original score and instruments. No downloads, decoding or audio threads in JS.
const STORE = 'block-evolution-feedback-v40'
const LEGACY = 'block-evolution-feedback-v1'
const clamp = (n) => Math.max(0, Math.min(1, n))
const own = (object, name) => Object.prototype.hasOwnProperty.call(object, name)
const rate = (semitones) => 2 ** (semitones / 12)
const HZ = 24000
const TAU = 2 * Math.PI

function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key)) || {}
  } catch {
    return {}
  }
}

function settings() {
  const p = read(STORE),
    old = read(LEGACY)
  const volume = (n, fallback) => (Number.isFinite(n) ? clamp(n) : old.sound === false ? 0 : fallback)
  return {
    music: volume(p.music, 0.38),
    sfx: volume(p.sfx, 0.8),
    haptic: typeof p.haptic === 'boolean' ? p.haptic : old.haptic !== false,
  }
}

// Each struck object is a sum of resonant modes with independent decay times.
// The two-sample recurrence uses no trigonometry in its inner loop.
function modes(data, fundamental, partials, start = 0) {
  for (const [multiple, strength, decay] of partials) {
    const angle = (TAU * fundamental * multiple) / HZ
    const damping = Math.exp(-1 / (HZ * decay))
    const a = 2 * damping * Math.cos(angle),
      b = damping * damping
    const end = Math.min(data.length, start + Math.ceil(7 * HZ * decay))
    let older = 0,
      last = Math.sin(angle) * strength
    for (let i = start; i < end; i++) {
      data[i] += last
      const next = a * last - b * older
      older = last
      last = next
    }
  }
}

function random(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

// A short membrane strike and a longer, lower resonance for multi-line clears.
function membrane(data, deep) {
  const noise = random(846)
  let phase = 0,
    surface = 0
  for (let i = 0; i < data.length; i++) {
    const t = i / HZ
    phase += (TAU / HZ) * ((deep ? 53 : 88) + (deep ? 112 : 157) * Math.exp(-t * (deep ? 24 : 66)))
    surface += 0.56 * (noise() - 0.5 - surface)
    data[i] =
      (Math.sin(phase) + 0.39 * Math.sin(2.02 * phase) + 0.19 * Math.sin(3.14 * phase)) *
        Math.exp(-t * (deep ? 11 : 26)) +
      surface * Math.exp(-t * 123)
  }
}

function shards(data, seed) {
  const next = random(seed)
  for (let j = 0; j < 13; j++) {
    const t = 0.24 * (j / 13) ** 1.55 + next() * 0.007
    const pitch = 870 + 1320 * next()
    const intensity = (0.55 + 0.45 * next()) * (1 - j / 15)
    modes(
      data,
      pitch,
      [
        [1, intensity, 0.013 + next() * 0.019],
        [1.47, intensity * 0.33, 0.011],
        [2.32, intensity * 0.18, 0.007],
      ],
      Math.round(HZ * t),
    )
  }
}

function swell(data) {
  const next = random(9091)
  let hi = 0,
    lo = 0
  for (let i = 0; i < data.length; i++) {
    const x = i / data.length
    const cutoff = 0.05 + 0.35 * (1 - x) ** 2
    hi += cutoff * (next() - 0.5 - hi)
    lo += cutoff * 0.32 * (hi - lo)
    data[i] = (hi - lo) * Math.sin(Math.PI * x ** 0.52)
  }
}

// [seconds, attack, release, generator]. Each buffer is generated once.
// prettier-ignore
const INSTRUMENTS = {
  wood: [.132, .0007, .02, x => modes(x, 645, [[1, 1, .022], [1.64, .63, .014],
    [2.79, .46, .012], [4.13, .38, .008], [6.02, .13, .006]])],
  drop: [.206, .0013, .03, x => membrane(x, false)],
  bass: [.45, .003, .08, x => membrane(x, true)],
  left: [.38, .002, .08, x => shards(x, 24881)],
  right: [.38, .002, .08, x => shards(x, 477)],
  air: [.47, .006, .09, swell],
  glass: [1.28, .003, .16, x => modes(x, 440, [[1, 1, .235], [1.004, .34, .198],
    [2.007, .41, .123], [2.754, .18, .068], [4.108, .24, .052], [5.389, .11, .021]])],
  felt: [2.68, .009, .39, x => modes(x, 293.665, [[1, .83, .57], [1.002, .36, .41],
    [2.001, .36, .21], [3.005, .19, .154], [4.012, .12, .082], [6.07, .05, .052]])],
  nylon: [3.18, .012, .74, x => modes(x, 123.471, [[1, .81, .79], [2.001, .47, .52],
    [3.004, .29, .38], [4.012, .105, .31], [5.017, .07, .19], [7.033, .043, .11]])],
  tide: [4.89, .78, 2.51, x => modes(x, 246.942, [[1, .72, 4], [.9963, .27, 3.8],
    [1.0039, .22, 2.9], [1.998, .2, 3.1], [2.007, .17, 2.1], [3.002, .06, 1.86]])],
}

function sample(ctx, name) {
  const [length, attack, release, fill] = INSTRUMENTS[name]
  const buffer = ctx.createBuffer(1, Math.ceil(length * HZ), HZ)
  const x = buffer.getChannelData(0)
  fill(x)
  let peak = 0.0001
  for (let i = 0; i < x.length; i++) {
    const a = Math.min(1, i / (HZ * attack), (x.length - 1 - i) / (HZ * release))
    x[i] *= a * (2 - a)
    peak = Math.max(peak, Math.abs(x[i]))
  }
  for (let i = 0; i < x.length; i++) x[i] /= peak
  return buffer
}

function panNode(ctx, position) {
  if (!position) return null
  if (ctx.createStereoPanner) {
    const node = ctx.createStereoPanner()
    node.pan.value = position
    return node
  }
  if (ctx.createPanner) {
    // WebKit releases predating StereoPannerNode.
    const node = ctx.createPanner()
    node.panningModel = 'equalpower'
    node.setPosition(position, 0, -Math.sqrt(1 - position ** 2))
    return node
  }
  return null
}

function channel(ctx, destination, isMusic) {
  const input = ctx.createGain(),
    output = ctx.createGain()
  input.connect(output)
  output.connect(destination)
  // Short damped reflections on effects. A wider, slower pair on the score.
  const filter = ctx.createBiquadFilter()
  filter.frequency.value = isMusic ? 1950 : 2750
  filter.Q.value = 0.5
  input.connect(filter)
  for (const side of [-1, 1]) {
    const delay = ctx.createDelay()
    delay.delayTime.value = isMusic ? 0.37 + side * 0.066 : 0.101 + side * 0.024
    const send = ctx.createGain()
    send.gain.value = isMusic ? 0.21 : 0.107
    filter.connect(delay)
    delay.connect(send)
    const panner = panNode(ctx, side * 0.81)
    if (panner) {
      send.connect(panner)
      panner.connect(output)
    } else send.connect(output)
  }
  // A bus reuses at most 16 stereo positions instead of constructing a
  // panner for each shard, note or tap during fast successive clears.
  const routes = new Map([[0, input]])
  function route(position) {
    const pan = Math.round(position * 8) / 8
    if (!routes.has(pan)) {
      const node = panNode(ctx, pan)
      node?.connect(input)
      routes.set(pan, node || input)
    }
    return routes.get(pan)
  }
  return { input, output, route, active: new Set(), max: isMusic ? 16 : 26 }
}

const SCALE = [62, 64, 66, 69, 71, 74, 76, 78, 81, 83]
const TUNING = { nylon: 47, tide: 59, felt: 62, glass: 69 }
// Tempo, mix level and optional rhythmic layer.
const SCENES = {
  home: [68, 1],
  classic: [72, 0.85],
  evolution: [75, 0.89],
  speed: [86, 0.73, true],
  arena: [80, 0.74, true],
  campaign: [64, 0.82],
  pause: [62, 0.51],
}

// 海光 • 32 measures. Each row holds bass, inner voices and upper colour.
// A second pass changes the melody, echo octave and location of the rests.
// prettier-ignore
const SCORE = [
  [38, 57, 61, 66], [35, 54, 57, 62], [43, 55, 59, 64], [45, 57, 62, 64],
  [42, 54, 57, 61], [35, 54, 59, 62], [40, 55, 59, 62], [45, 52, 57, 61],
  [43, 54, 59, 62], [42, 57, 61, 64], [40, 55, 59, 64], [38, 54, 57, 62],
  [35, 54, 59, 61], [45, 52, 57, 64], [43, 55, 59, 62], [45, 57, 61, 64],
  [47, 54, 57, 62], [45, 52, 57, 64], [43, 54, 59, 66], [42, 57, 62, 66],
  [40, 55, 59, 62], [42, 54, 57, 61], [43, 55, 59, 64], [45, 57, 62, 64],
  [38, 54, 57, 64], [42, 54, 61, 66], [43, 55, 59, 62], [47, 54, 59, 62],
  [40, 55, 59, 64], [45, 57, 61, 64], [38, 54, 57, 62], [38, 57, 62, 64],
]
// [eighth note within bar, MIDI pitch] pairs
// prettier-ignore
const MELODY = [
  [[2, 69], [5, 66], [7, 64]], [[0, 62], [6, 66]], [[1, 71], [4, 69]], [],
  [[3, 64], [5, 66]], [[0, 69], [4, 71], [6, 74]], [[2, 71], [5, 67]], [[0, 64]],
  [[2, 66], [4, 69], [7, 71]], [[1, 69], [5, 64]], [[3, 67], [6, 64]], [[0, 62]],
  [[0, 66], [4, 71]], [[1, 73], [3, 76], [6, 69]], [[0, 71], [4, 66]], [[2, 64]],
  [[0, 74], [3, 71], [5, 66]], [[2, 64], [6, 69]], [[2, 71], [5, 74]], [[0, 69]],
  [[2, 67], [5, 71]], [[1, 69], [4, 64]], [[3, 62], [5, 66]], [[0, 64], [6, 69]],
  [[1, 66], [5, 64]], [[0, 61], [3, 64], [6, 66]], [[2, 71], [5, 69]], [[0, 66]],
  [[1, 67], [4, 64], [7, 62]], [[1, 61], [4, 64]], [[2, 62]], [],
]

// All timing is in audio seconds so the same mixer can render to an
// OfflineAudioContext during QA. No timers are needed for game effects.
export class Mixer {
  constructor(ctx) {
    this.ctx = ctx
    this.samples = new Map()
    const lowpass = ctx.createBiquadFilter()
    lowpass.frequency.value = 6350
    lowpass.Q.value = 0.55
    const compressor = ctx.createDynamicsCompressor()
    compressor.threshold.value = -14
    compressor.knee.value = 12
    compressor.ratio.value = 6
    compressor.attack.value = 0.002
    compressor.release.value = 0.13
    const master = ctx.createGain()
    master.gain.value = 0.84
    lowpass.connect(compressor)
    compressor.connect(master)
    master.connect(ctx.destination)
    this.sfx = channel(ctx, lowpass, false)
    this.music = channel(ctx, lowpass, true)
    this.count = 0
  }

  volume(prefs, scene) {
    const now = this.ctx.currentTime
    for (const [bus, level] of [
      [this.sfx, prefs.sfx],
      [this.music, prefs.music * SCENES[scene][1]],
    ]) {
      const gain = bus.output.gain
      gain.cancelScheduledValues(now)
      if (!this.initialized || now === 0) gain.value = level
      else gain.setTargetAtTime(level, now, 0.012)
      if (!level) this.stop(bus, 0.018)
    }
    this.initialized = true
  }

  stop(bus, fade = 0) {
    for (const voice of bus.active) this.release(bus, voice, fade)
  }

  release(bus, voice, fade) {
    bus.active.delete(voice)
    const now = this.ctx.currentTime
    if (fade) voice.gain.gain.setTargetAtTime(0, now, fade / 5)
    voice.source.stop(now + fade)
  }

  instrument(name) {
    if (!this.samples.has(name)) this.samples.set(name, sample(this.ctx, name))
    return this.samples.get(name)
  }

  strike(bus, name, time, volume, pitch = 1, pan = 0) {
    if (bus.active.size >= bus.max) this.release(bus, bus.active.values().next().value, 0.014)
    const ctx = this.ctx
    const source = ctx.createBufferSource(),
      gain = ctx.createGain()
    source.buffer = this.instrument(name)
    source.playbackRate.value = pitch
    gain.gain.value = volume
    source.connect(gain)
    gain.connect(bus.route(pan))
    const voice = { source, gain }
    bus.active.add(voice)
    source.onended = () => {
      bus.active.delete(voice)
      source.disconnect()
      gain.disconnect()
      source.onended = null
    }
    source.start(time)
  }

  play(kind, combo = 1, lines = 1, time = this.ctx.currentTime) {
    const hit = (instrument, delay, gain, pitch, pan) =>
      this.strike(this.sfx, instrument, time + delay, gain, pitch, pan)
    const chime = (midi, delay, gain, pan) => hit('glass', delay, gain, rate(midi - 69), pan)
    const keys = (midi, delay, gain, pan) => {
      const name = midi < 54 ? 'nylon' : 'felt'
      hit(name, delay, gain, rate(midi - TUNING[name]), pan)
    }
    const variant = [1, 0.985, 1.02, 0.994][this.count++ % 4]
    // Make room for long cues without interrupting the musical phrase.
    const finish = kind === 'win' || kind === 'lose'
    if (finish || kind === 'level' || kind === 'skill' || (kind === 'clear' && lines > 1)) {
      const gain = this.music.input.gain
      gain.cancelScheduledValues(time)
      gain.setTargetAtTime(finish ? 0.37 : 0.71, time, 0.019)
      gain.setTargetAtTime(1, time + (finish ? 1.18 : 0.27), 0.24)
    }
    switch (kind) {
      case 'tap':
        hit('wood', 0, 0.185, 1.23 * variant)
        break
      case 'pick':
        hit('wood', 0, 0.216, 1.01 * variant, -0.09)
        hit('wood', 0.024, 0.111, 1.5 * variant, 0.09)
        break
      case 'drop':
        hit('drop', 0, 0.38, variant)
        hit('wood', 0.001, 0.26, 0.61 * variant, 0.07)
        hit('wood', 0.021, 0.053, 1.36, -0.16)
        break
      case 'return':
        hit('air', 0, 0.097, 2.43)
        hit('wood', 0.069, 0.142, 0.51)
        break
      case 'clear': {
        const level = Math.max(1, Math.min(4, lines | 0))
        const step = Math.max(0, Math.min(SCALE.length - 1, (combo | 0) - 1))
        const root = SCALE[step]
        const width = 0.27 + 0.17 * level
        hit('left', 0, 0.145 + level * 0.013, variant, -width)
        hit('right', 0.012, 0.15 + level * 0.013, 1.08 / variant, width)
        hit('air', 0.006, 0.076 + 0.032 * level, 1.43 - level * 0.12)
        chime(root, 0.013, 0.225, -0.12)
        chime(root + (root > 78 ? -5 : 7), 0.078, 0.126, 0.22)
        if (level >= 2) hit('bass', 0.014, 0.317 + level * 0.023, 1.24 - level * 0.076)
        if (level >= 2 || step >= 2) chime(root + (root > 74 ? -12 : 12), 0.136, 0.107, -width)
        if (level >= 3 || step >= 4) {
          hit('right', 0.105, 0.087, 1.28, -width)
          keys(root - 12, 0.19, 0.143, width)
        }
        if (level === 4 || step >= 7) {
          hit('bass', 0.191, 0.238, 0.84)
          chime(root, 0.248, 0.132, width)
          chime(root - 5, 0.299, 0.13, -width)
        }
        break
      }
      case 'level':
        hit('air', 0, 0.135, 1.25)
        ;[62, 66, 71, 74, 81].forEach((n, i) => chime(n, 0.024 + i * 0.075, 0.173, -0.6 + i * 0.3))
        break
      case 'skill':
        hit('air', 0, 0.21, 1.57, -0.36)
        keys(57, 0.033, 0.19)
        ;[78, 76, 69, 74].forEach((n, i) => chime(n, 0.055 * i, 0.134, 0.57 - i * 0.34))
        break
      case 'win':
        hit('bass', 0.02, 0.32)
        ;[50, 57, 62, 66].forEach((n, i) => keys(n, i * 0.045, 0.176, -0.38 + i * 0.17))
        ;[69, 74, 78, 81, 78, 86].forEach((n, i) => chime(n, 0.13 + i * 0.105, 0.17, i % 2 ? -0.52 : 0.52))
        hit('left', 0.65, 0.085, 0.82, -0.71)
        hit('right', 0.68, 0.092, 0.87, 0.71)
        break
      case 'lose':
        ;[66, 64, 59, 47].forEach((n, i) => keys(n, i * 0.155, 0.178, 0.28 - i * 0.18))
        break
      case 'attack':
        hit('air', 0, 0.206, 1.14, -0.6)
        hit('air', 0.083, 0.19, 1.5, 0.62)
        hit('bass', 0.043, 0.36, 1.38)
        hit('wood', 0.15, 0.147, 1.28, 0.58)
        break
      case 'defend':
        hit('drop', 0, 0.26, 1.17)
        chime(62, 0.008, 0.193, -0.54)
        chime(69, 0.062, 0.169, 0.54)
        break
      case 'alarm':
        hit('wood', 0, 0.27, 0.76)
        hit('wood', 0.123, 0.23, 0.89)
        keys(57, 0.025, 0.174)
        break
      case 'match':
        chime(69, 0, 0.2, -0.31)
        chime(76, 0.09, 0.2, 0.31)
        keys(62, 0.09, 0.194)
        break
      case 'rise':
        hit('air', 0, 0.148, 1.54)
        hit('wood', 0.026, 0.124, 0.42)
        hit('wood', 0.082, 0.119, 0.63)
        break
    }
  }

  beat(index, scene, time) {
    const bar = Math.floor(index / 8) % SCORE.length,
      beat = index % 8
    const variation = Math.floor(index / (8 * SCORE.length)) % 2
    const [bass, left, right, top] = SCORE[bar]
    const note = (name, n, volume, pan, delay = 0) =>
      this.strike(this.music, name, time + delay, volume, rate(n - TUNING[name]), pan)
    if (beat === 0) {
      note('nylon', bass, 0.102, 0)
      note('tide', left, 0.064, -0.48, 0.04)
      note('tide', right, 0.061, 0.49, 0.12)
      if (bar % 2 === variation) note('felt', top, 0.073, 0.21, 0.036)
    }
    if (scene === 'pause') return
    if (beat === 4 && bar % 4 !== 3) note('felt', variation ? left : right, 0.059, -0.32, 0.034)
    const phrase = MELODY[bar]
    const entry = phrase.find(([pos]) => pos === beat)
    if (entry && !(variation && bar % 3 === 1)) {
      const pitch = variation && bar % 2 ? entry[1] - 12 : entry[1]
      note('felt', pitch, 0.112 - beat * 0.0035, bar % 2 ? -0.16 : 0.16, beat % 2 ? 0.029 : 0)
      if (!beat && bar % 4 !== 0) note('glass', pitch + 12, 0.026, 0.48, 0.053)
    }
    if (variation && beat === 6 && bar % 3 === 1) note('glass', top + 12, 0.047, -0.42)
    if (SCENES[scene][2] && beat % 4 === 0) this.strike(this.music, 'drop', time, 0.061, 0.82, 0)
  }
}

const prefs = settings()
let ctx,
  mixer,
  timer,
  cursor = 0,
  nextBeat = 0,
  scene = 'home',
  away = false
let lastBuzz = -Infinity,
  gesture = -Infinity
const recent = new Map()
const hidden = () => typeof document === 'undefined' || away || document.hidden
const accompaniment = ['nylon', 'felt', 'tide']
const effects = ['wood', 'drop', 'left', 'right', 'air', 'glass', 'bass', 'felt', 'nylon']
let warming = false

// Spread the first-use cost across idle turns. A live action can always load
// a missing buffer immediately, without waiting on a promise or a timer.
function warm() {
  if (warming || hidden() || ctx.state !== 'running') return
  const missing = (name) => !mixer.samples.has(name)
  const name = (prefs.music && accompaniment.find(missing)) || (prefs.sfx && effects.find(missing))
  if (!name) return
  warming = true
  const load = () => {
    warming = false
    if (hidden() || ctx.state !== 'running') return
    try {
      mixer.instrument(name)
    } catch {
      return
    }
    warm()
  }
  if (window.requestIdleCallback) window.requestIdleCallback(load, { timeout: 90 })
  else setTimeout(load, 26)
}

function stopClock() {
  if (timer) clearInterval(timer)
  timer = null
}

function pump() {
  if (hidden() || !prefs.music || ctx.state !== 'running') return stopClock()
  const now = ctx.currentTime
  if (nextBeat < now) nextBeat = now + 0.03
  while (nextBeat < now + 0.31) {
    mixer.beat(cursor++, scene, nextBeat)
    nextBeat += 30 / SCENES[scene][0]
  }
}

function syncClock() {
  warm()
  if (hidden() || !prefs.music || ctx.state !== 'running') return stopClock()
  if (!timer) {
    // Do not build the three backing instruments inside the first input event.
    nextBeat = ctx.currentTime + 0.185
    timer = setInterval(pump, 155)
  }
}

function unlock() {
  if (hidden() || (!prefs.music && !prefs.sfx)) return
  try {
    if (!ctx || ctx.state === 'closed') {
      const AC = window.AudioContext || window.webkitAudioContext
      if (!AC) return
      let fresh
      try {
        fresh = new AC({ latencyHint: 'interactive' })
      } catch {
        fresh = new AC()
      }
      try {
        mixer = new Mixer(fresh)
        mixer.volume(prefs, scene)
        ctx = fresh
      } catch {
        fresh.close().catch(() => {})
        return
      }
      ctx.onstatechange = () => {
        if (ctx === fresh && ctx.state === 'interrupted') stopVoices()
        syncClock()
      }
      // A one-frame silent source within the gesture unlocks older WebKit.
      const silent = ctx.createBufferSource()
      silent.buffer = ctx.createBuffer(1, 1, ctx.sampleRate)
      silent.connect(ctx.destination)
      silent.onended = () => silent.disconnect()
      silent.start()
    }
    if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
      ctx
        .resume()
        .then(syncClock)
        .catch(() => {})
    } else syncClock()
  } catch {
    /* The game also works without Web Audio. */
  }
}

function stopVoices() {
  stopClock()
  mixer.stop(mixer.music)
  mixer.stop(mixer.sfx)
  recent.clear()
}

function background() {
  if (!ctx || ctx.state === 'closed') return
  stopVoices()
  const current = ctx
  current
    .suspend()
    .then(() => {
      // A fast mute/unmute or app switch may finish before suspend() does.
      if (ctx === current && !hidden() && (prefs.music || prefs.sfx)) unlock()
    })
    .catch(() => {})
}

function foreground() {
  if (ctx && !hidden()) unlock()
}

const HAPTICS = {
  pick: 5,
  drop: 10,
  return: 6,
  clear: [13, 22, 18],
  level: [9, 26, 14],
  skill: [8, 18, 10],
  win: [14, 34, 22],
  lose: 22,
  attack: 16,
  defend: 12,
  alarm: [9, 36, 9],
  match: [12, 24, 12],
  rise: 8,
  tap: 4,
}

export const sound = {
  unlock,
  get prefs() {
    return { ...prefs }
  },
  set(key, value) {
    if (key === 'haptic') {
      prefs.haptic = !!value
      if (!prefs.haptic) {
        try {
          navigator.vibrate?.(0)
        } catch {}
      }
    } else if ((key === 'sfx' || key === 'music') && Number.isFinite(value)) {
      prefs[key] = clamp(value)
      if (mixer) mixer.volume(prefs, scene)
      if (prefs.music || prefs.sfx) unlock()
      else background()
    } else return
    try {
      localStorage.setItem(STORE, JSON.stringify(prefs))
    } catch {}
  },
  scene(name) {
    if (!own(SCENES, name) || scene === name) return
    scene = name
    if (mixer) mixer.volume(prefs, scene)
  },
  play(kind, combo, lines) {
    if (!prefs.sfx || hidden() || !own(HAPTICS, kind)) return
    if (!ctx || ctx.state !== 'running') unlock()
    if (!mixer) return
    const now = performance.now()
    if (ctx.state !== 'running' && now - gesture > 160) return
    if (now - (recent.get(kind) ?? -Infinity) < (kind === 'alarm' ? 420 : 34)) return
    recent.set(kind, now)
    try {
      mixer.play(kind, combo, lines)
    } catch {}
  },
  buzz(kind) {
    if (!prefs.haptic || hidden() || !navigator.vibrate || !own(HAPTICS, kind)) return
    const now = performance.now()
    if (now - lastBuzz < 34 && !['clear', 'win', 'lose'].includes(kind)) return
    lastBuzz = now
    try {
      navigator.vibrate(HAPTICS[kind])
    } catch {}
  },
}

if (typeof document !== 'undefined') {
  const activate = () => {
    gesture = performance.now()
    unlock()
  }
  for (const event of ['pointerdown', 'touchend', 'keydown', 'click']) {
    document.addEventListener(event, activate, { capture: true, passive: true })
  }
  document.addEventListener('visibilitychange', () => (hidden() ? background() : foreground()))
  window.addEventListener('pagehide', () => {
    away = true
    background()
  })
  window.addEventListener('pageshow', () => {
    away = false
    foreground()
  })
  window.addEventListener('focus', foreground)
}
