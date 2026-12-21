import Taro, { useDidHide } from '@tarojs/taro'
import { Button } from '@tarojs/components'
import { useEffect, useRef, useState } from 'react'
import { network } from './api'

let sound: ReturnType<typeof Taro.createInnerAudioContext> | undefined
let generation = 0
export function quiet() {
  generation++
  sound?.destroy()
  sound = undefined
}
export function play(url: string, heard?: () => void) {
  quiet()
  if (!url) return
  const player = Taro.createInnerAudioContext()
  sound = player
  player.onError(() => {
    if (sound === player) void Taro.showToast({ title: network, icon: 'none' })
  })
  player.onEnded(() => {
    if (sound === player) {
      quiet()
      heard?.()
    }
  })
  player.src = url
  player.play()
}
export function readAloud(text: string, reminder = false) {
  quiet()
  const token = generation
  const fallback = () => {
    if (token !== generation) return
    if (reminder) play('/assets/remind.mp3')
    else void Taro.showToast({ title: '暂时不能朗读', icon: 'none' })
  }
  if (!VOICE_PLUGIN || !text) return fallback()
  const timeout = setTimeout(fallback, 5000)
  try {
    requirePlugin('WechatSI').textToSpeech({
      lang: 'zh_CN',
      tts: true,
      content: text,
      success({ filename }) {
        clearTimeout(timeout)
        if (token === generation) filename ? play(filename) : fallback()
      },
      fail() {
        clearTimeout(timeout)
        fallback()
      },
    })
  } catch {
    clearTimeout(timeout)
    fallback()
  }
}

// WeChat exposes a single recorder. Register one set of handlers for both roles.
type Session = { end: (file: string) => void; cancel: boolean; released: boolean; started: boolean }
let current: Session | undefined
let recorder: ReturnType<typeof Taro.getRecorderManager> | undefined
function manager() {
  if (recorder) return recorder
  const mic = Taro.getRecorderManager()
  mic.onStart(() => {
    if (!current) {
      mic.stop()
      return
    }
    current.started = true
    if (current.released) mic.stop()
  })
  mic.onStop(({ tempFilePath, duration }) => {
    const old = current
    current = undefined
    if (!old) return
    if (!old.cancel && !old.released) {
      old.end('')
      void Taro.showToast({ title: '录音过长，请再说一次', icon: 'none' })
      return
    }
    if (!old.cancel && duration < 500) void Taro.showToast({ title: '请按住说久一点', icon: 'none' })
    old.end(old.cancel || duration < 500 ? '' : tempFilePath)
  })
  mic.onError(() => {
    const old = current
    current = undefined
    old?.end('')
    void Taro.showToast({ title: '请允许使用麦克风', icon: 'none' })
  })
  recorder = mic
  return mic
}
export function RecordButton({
  label,
  onFile,
  disabled,
}: {
  label: string
  onFile: (file: string) => void
  disabled: boolean
}) {
  const [active, setActive] = useState(false)
  const mine = useRef<Session>()
  function down() {
    if (disabled || current) return
    quiet()
    const mic = manager()
    current = mine.current = {
      cancel: false,
      released: false,
      started: false,
      end(file) {
        mine.current = undefined
        setActive(false)
        if (file) onFile(file)
      },
    }
    setActive(true)
    mic.start({
      duration: 60000,
      format: 'mp3',
      sampleRate: 16000,
      numberOfChannels: 1,
      encodeBitRate: 48000,
    })
  }
  function up(cancel: boolean) {
    if (!current || mine.current !== current) return
    current.cancel = cancel
    current.released = true
    if (current.started) recorder?.stop()
  }
  useDidHide(() => up(true))
  useEffect(() => () => up(true), [])
  return (
    <Button
      className='record'
      disabled={disabled && !active}
      onTouchStart={down}
      onTouchEnd={() => up(false)}
      onTouchCancel={() => up(true)}
    >
      {active ? '正在录音，松开结束' : label}
    </Button>
  )
}
