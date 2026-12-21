import { useEffect, useRef, useState } from 'react'
import Taro from '@tarojs/taro'
import { Button, Image, Text, View } from '@tarojs/components'
import { family, permission, subscribe, upload } from './api'
import { dueNow } from './domain'
import type { Props, Today } from './domain'
import { play, quiet, readAloud, RecordButton } from './sound'

export function Elder({
  data,
  busy,
  run,
  openToday,
  visible,
  focusId,
  focusDay,
}: Props & { openToday: boolean; visible: boolean; focusId: string; focusDay: string }) {
  const [tab, setTab] = useState(openToday ? 'today' : 'home')
  const [index, setIndex] = useState(0)
  const [recipient, to] = useState('')
  const seen = useRef(new Set<string>())
  useEffect(() => {
    if (index >= data.photos.length) setIndex(Math.max(0, data.photos.length - 1))
  }, [data.photos.length, index])
  const priority = (item: Today) => Number(item.id === focusId && (!focusDay || item.day === focusDay))
  const photo = data.photos[index]
  const children = data.members.filter((item) => item.role !== 'elder' && item.active !== false)
  const target = children.find((item) => item.id === recipient)
  useEffect(() => {
    if (tab === 'photos' && visible && photo) {
      if (photo.audioUrl) play(photo.audioUrl)
      else if (VOICE_PLUGIN && photo.caption) readAloud(photo.caption)
    }
    return quiet
  }, [tab, photo?.id, visible])
  useEffect(() => {
    if (!visible || !data.me.active) return
    const offset = data.serverTime - Date.now()
    let voice: ReturnType<typeof setTimeout>
    const tick = () => {
      const due = dueNow(data.today, Date.now() + offset, seen.current)
      if (!due.length) return
      due.forEach((item) => seen.current.add(item.id + ':' + item.dueAt))
      void Taro.vibrateLong().catch(() => undefined)
      setTab('today')
      voice = setTimeout(() => readAloud(due.map((item) => item.title).join('。'), true), 150)
    }
    tick()
    const timer = setInterval(tick, 3000)
    return () => {
      clearInterval(timer)
      clearTimeout(voice)
    }
  }, [data.serverTime, visible])
  if (data.me.active === false) return <View className='elder'>请联系家人</View>

  const confirm = (item: Today) =>
    run(async () => {
      // Request from the tap, even if WeChat declines it the reminder must be acknowledged.
      const consent = permission(data.templateId).catch(() => '')
      await family('confirm', { id: item.id, day: item.day })
      const requestId = await consent
      const renewed =
        requestId &&
        (await family('subscribe', { templateId: data.templateId, requestId }).then(
          () => true,
          () => false
        ))
      return renewed ? '做好了，下次微信通知您' : '做好了'
    })
  const send = (path: string) =>
    run(async () => {
      const fileID = await upload(data.uploadPrefix, path, true)
      await family('sendVoice', { fileID, toId: recipient })
      setTab('home')
      return '语音发出去了'
    })

  return (
    <View className='elder'>
      {tab === 'home' ? (
        <View className='bigMenu'>
          <Button
            onClick={() => {
              setIndex(0)
              setTab('photos')
            }}
          >
            <Image src='/assets/photo.png' />
            看照片
          </Button>
          <Button onClick={() => setTab('today')}>
            <Image src='/assets/clock.png' />
            今天的事
          </Button>
          <Button onClick={() => setTab('voice')}>
            <Image src='/assets/mic.png' />
            给孩子说话
          </Button>
        </View>
      ) : (
        <Button className='back' disabled={busy} onClick={() => setTab('home')}>
          ‹ 回首页
        </Button>
      )}
      {tab === 'photos' &&
        (photo ? (
          <View>
            <Image
              className='slide'
              src={photo.url}
              mode='aspectFit'
              onClick={() => Taro.previewImage({ urls: [photo.url] })}
            />
            <View>{photo.caption}</View>
            <View>{photo.by}传的</View>
            {photo.audioUrl ? (
              <Button onClick={() => play(photo.audioUrl)}>再听一遍</Button>
            ) : (
              !!VOICE_PLUGIN &&
              !!photo.caption && <Button onClick={() => readAloud(photo.caption)}>读给我听</Button>
            )}
            <View className='pair'>
              <Button disabled={!index} onClick={() => setIndex(index - 1)}>
                上一张
              </Button>
              <Button disabled={index + 1 >= data.photos.length} onClick={() => setIndex(index + 1)}>
                下一张
              </Button>
            </View>
          </View>
        ) : (
          <View>{data.mediaUnavailable ? '照片暂时打不开' : '还没有照片'}</View>
        ))}
      {tab === 'today' && (
        <View>
          {!data.today.length && <View>今天没有安排</View>}
          {[...data.today]
            .sort((a, b) => priority(b) - priority(a))
            .map((item) => (
              <View key={item.id + item.day} className='panel'>
                <Text className='hour'>
                  {item.day !== data.day ? '昨天 ' : ''}
                  {item.time}
                </Text>
                <View>{item.title}</View>
                {item.note && <View>{item.note}</View>}
                {item.status === 'done' ? (
                  <Text>已完成 ✓</Text>
                ) : (
                  <Button disabled={busy} onClick={() => confirm(item)}>
                    知道了，做完了
                  </Button>
                )}
              </View>
            ))}
          {data.templateId && (
            <Button
              className='back'
              disabled={busy}
              onClick={() =>
                run(async () => ((await subscribe(data.templateId)) ? '下次微信通知您' : '没有开启通知'))
              }
            >
              再订一次微信通知
            </Button>
          )}
        </View>
      )}
      {tab === 'voice' && (
        <View>
          <View>发给谁？</View>
          {[{ id: '', name: '所有孩子' }, ...children].map((person) => (
            <Button
              key={person.id || 'all'}
              className={recipient === person.id ? 'chosen' : 'back'}
              onClick={() => to(person.id)}
            >
              {recipient === person.id ? '✓ ' : ''}
              {person.name}
            </Button>
          ))}
          {data.voiceRemaining === 0 ? (
            <Text>今天已发完，明天再说</Text>
          ) : (
            <RecordButton
              disabled={busy || (!!recipient && !target)}
              onFile={send}
              label='按住说话，松开发送'
            />
          )}
        </View>
      )}
    </View>
  )
}
