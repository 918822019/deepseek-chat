import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import * as nodeModule from 'node:module'

const src = new URL('../../src/', import.meta.url).href
if (typeof nodeModule.registerHooks === 'function') {
  nodeModule.registerHooks({
    resolve(name, ctx, next) {
      if (ctx.parentURL?.startsWith(src) && name.startsWith('.') && name.endsWith('.js')) {
        const path = new URL(name.slice(0, -3) + '.ts', ctx.parentURL)
        if (existsSync(path)) {
          return next(path.href, ctx)
        }
      }
      return next(name, ctx)
    },
  })
}

globalThis.__API_ORIGIN__ = 'https://fixture.invalid'
globalThis.__NVIDIA_RELAY_BASE_URL__ = '/proxy/nvidia/v1'
globalThis.location = { origin: globalThis.__API_ORIGIN__, protocol: 'https:', hostname: 'fixture.invalid' }
globalThis.window = {}

const { splitSpeechSentences, stripMarkdownForSpeech } = await import(
  '../../src/services/speech/markdownFilter.ts'
)
const {
  buildSpeechModelFileUrl,
  normalizeCustomMirrorOrigin,
  SPEECH_MODEL_CATALOG,
} = await import('../../src/services/speech/modelCatalog.ts')
const { getRecommendedModelId, isHeavyForMobile } = await import(
  '../../src/services/speech/platform.ts'
)
const { downsampleTo16k } = await import('../../src/services/speech/recorder.ts')
const { parseWavPcm } = await import('../../src/services/speech/localEngine.ts')

const spoken = stripMarkdownForSpeech(
  '# 标题\n\n**重点**见[文档](https://a.com/x)。\n\n```js\nconsole.log(1)\n```\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n公式 $$x^2$$ 结束[citation:1]'
)
assert.ok(!spoken.includes('console'))
assert.ok(!spoken.includes('http'))
assert.ok(!spoken.includes('---'))
assert.ok(!spoken.includes('citation'))
assert.ok(spoken.includes('重点见文档'))

const parts = splitSpeechSentences('第一句话很短。第二句话也不长。' + '很长的一句，'.repeat(60) + '结束。')
assert.ok(parts.length >= 3)
assert.ok(parts.every((part) => part.length <= 140))
assert.deepEqual(splitSpeechSentences('```\ncode\n```'), [])

assert.equal(
  buildSpeechModelFileUrl('a/b', 'onnx/m.onnx', 'hf-mirror'),
  'https://hf-mirror.com/a/b/resolve/main/onnx/m.onnx'
)
assert.equal(normalizeCustomMirrorOrigin('ftp://x'), null)
assert.equal(normalizeCustomMirrorOrigin('https://u:p@x.com'), null)
assert.equal(normalizeCustomMirrorOrigin('https://x.com/hf/'), 'https://x.com/hf')

for (const model of SPEECH_MODEL_CATALOG) {
  assert.ok(model.files.length > 0 && model.estimatedBytes > 0, model.id)
}

// 跨平台模型推荐与移动端高内存标记
assert.equal(getRecommendedModelId('asr', 'android'), 'whisper-tiny')
assert.equal(getRecommendedModelId('tts', 'android'), 'kokoro-zh-q8')
assert.equal(getRecommendedModelId('asr', 'ios'), 'whisper-tiny')
assert.equal(getRecommendedModelId('tts', 'ios'), 'kokoro-zh-q8')
assert.equal(getRecommendedModelId('asr', 'windows'), 'whisper-base')
assert.equal(getRecommendedModelId('tts', 'windows'), 'kokoro-zh-fp16')
assert.equal(getRecommendedModelId('asr', 'macos'), 'whisper-base')
assert.equal(getRecommendedModelId('tts', 'macos'), 'kokoro-zh-fp16')
assert.equal(isHeavyForMobile('whisper-small'), true)
assert.equal(isHeavyForMobile('kokoro-zh-fp16'), true)
assert.equal(isHeavyForMobile('whisper-tiny'), false)
assert.equal(isHeavyForMobile('kokoro-zh-q8'), false)

// iOS / 蓝牙设备 48kHz 与 44.1kHz 录音降采样至 16kHz
const tone48k = new Float32Array(48000)
for (let i = 0; i < tone48k.length; i++) {
  tone48k[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5
}
const down48 = downsampleTo16k([tone48k.subarray(0, 24000), tone48k.subarray(24000)], 48000, 48000)
assert.equal(down48.length, 16000)
assert.ok(Math.abs(down48[100] - tone48k[300]) < 1e-5)

const down44 = downsampleTo16k([new Float32Array(44100).fill(0.25)], 44100, 44100)
assert.equal(down44.length, 16000)
assert.ok(Math.abs(down44[8000] - 0.25) < 1e-5)

// 标准 44 字节 WAV、带额外子块的 WAV 以及立体声混音解析
const buildWav = ({
  sampleRate,
  channels,
  samples,
  extraChunk = false,
}) => {
  const extraSize = extraChunk ? 12 : 0
  const dataSize = samples.length * 2
  const buf = new ArrayBuffer(44 + extraSize + dataSize)
  const view = new DataView(buf)
  const writeStr = (offset, s) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i))
    }
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + extraSize + dataSize, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * 2, true)
  view.setUint16(32, channels * 2, true)
  view.setUint16(34, 16, true)
  let pos = 36
  if (extraChunk) {
    writeStr(pos, 'JUNK')
    view.setUint32(pos + 4, 4, true)
    view.setUint32(pos + 8, 0, true)
    pos += 12
  }
  writeStr(pos, 'data')
  view.setUint32(pos + 4, dataSize, true)
  pos += 8
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(pos + i * 2, samples[i], true)
  }
  return buf
}

const stdWav = buildWav({ sampleRate: 16000, channels: 1, samples: [0, 16384, -16384] })
const parsedStd = parseWavPcm(stdWav)
assert.equal(parsedStd.sampleRate, 16000)
assert.equal(parsedStd.samples.length, 3)
assert.ok(Math.abs(parsedStd.samples[1] - 0.5) < 1e-4)
assert.ok(Math.abs(parsedStd.samples[2] + 0.5) < 1e-4)

const junkStereoWav = buildWav({
  sampleRate: 48000,
  channels: 2,
  samples: [16384, 0, -16384, 16384],
  extraChunk: true,
})
const parsedJunk = parseWavPcm(junkStereoWav)
assert.equal(parsedJunk.sampleRate, 48000)
assert.equal(parsedJunk.samples.length, 2)
assert.ok(Math.abs(parsedJunk.samples[0] - 0.25) < 1e-4)
assert.ok(Math.abs(parsedJunk.samples[1]) < 1e-4)

console.log('speech tests passed')
