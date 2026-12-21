import { useEffect, useRef, useState } from 'react'
import { Button, Image, Input, Picker, Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow } from '@tarojs/taro'
import { confirmAction, family, upload } from './api'
import { dateTime, days, rule, callLabel } from './domain'
import type { Member, Props, Reminder, Today } from './domain'
import { play, quiet, RecordButton } from './sound'
import { Household } from './Household'

type ForOne = Props & { elder: Member }
const given = (m: Member) => m.role !== 'elder' && m.active !== false
const tabs = ['概览', '提醒', '相册', '留言', '家庭']

function Guide({ elder, run, busy }: ForOne) {
  const [show, setShow] = useState(false)
  if (elder.desktop) return null
  return (
    <View className='guide'>
      <View className='line' onClick={() => setShow(!show)}>
        <Text>先把安心相册放到爸妈手机桌面</Text>
        <Text>{show ? '收起' : '查看'}</Text>
      </View>
      {show && (
        <View className='steps'>
          <View className='heading'>安卓手机</View>
          <View>打开安心相册，点微信右上角「···」，选「添加到桌面」，按手机提示确认。</View>
          <Image mode='widthFix' src='/assets/android.png' />
          <View className='heading'>iPhone 先用微信收藏</View>
          <View>点「···」→「添加到我的小程序」。以后从微信首页下拉，在「我的小程序」点安心相册。</View>
          <View className='heading'>也可以放到 iPhone 主屏幕</View>
          <View>
            小程序本身不能直接添加。用 Safari
            打开入口网页，点分享，下拉选「添加到主屏幕」。打开桌面图标后还要点一次大按钮，按系统提示打开微信。浏览器拦截时请从微信下拉进入。
          </View>
          <Image mode='widthFix' src='/assets/iphone.png' />
          {/^https:\/\//.test(HOME_LINK) ? (
            <Button className='soft' onClick={() => Taro.setClipboardData({ data: HOME_LINK })}>
              复制 Safari 入口网址
            </Button>
          ) : (
            <Text className='hint'>网页入口待发布配置，先用微信收藏。</Text>
          )}
          <Button disabled={busy} onClick={() => run(() => family('desktop', { elderId: elder.id }))}>
            {elder.name}的手机已放好
          </Button>
        </View>
      )}
    </View>
  )
}

function Overview({ data, run, busy, elder, focusId, focusDay }: ForOne) {
  const priority = (r: Today) => Number(r.id === focusId && (!focusDay || r.day === focusDay))
  const items = data.today
    .filter((r) => r.elderId === elder.id)
    .sort((a, b) => priority(b) - priority(a))
  const waiting = useRef<{ item: Today; hidden: boolean; ok: boolean }>()
  const hidden = useRef(false)
  const [follow, ask] = useState<Today>()
  useDidHide(() => {
    hidden.current = true
    if (waiting.current) waiting.current.hidden = true
  })
  useDidShow(() => {
    hidden.current = false
    if (waiting.current?.hidden && waiting.current.ok) {
      ask(waiting.current.item)
      waiting.current = undefined
    }
  })
  const dial = async (item: Today) => {
    if (!elder.phone) return
    const record = { item, hidden: false, ok: false }
    waiting.current = record
    try {
      await Taro.makePhoneCall({ phoneNumber: elder.phone })
      record.ok = true
      // Some systems return success before the dialer appears, others on return.
      if (!hidden.current && waiting.current === record) {
        ask(item)
        waiting.current = undefined
      }
    } catch {
      waiting.current = undefined
    }
  }
  return (
    <View>
      {items
        .filter((r) => r.status === 'overdue')
        .map((r) => (
          <View className='alert' key={r.id + r.day}>
            <View className='heading'>
              {'day' in r && r.day !== data.day ? '昨天 ' : ''}
              {r.time} {r.title}
            </View>
            <Text>超过约定时间 {r.overdueMinutes} 分钟还没确认</Text>
            {r.callBy && (
              <View>
                上次由{r.callBy}跟进 · {callLabel[r.callResult]}
              </View>
            )}
            <Button disabled={busy || !elder.phone} onClick={() => dial(r)}>
              给{elder.name}打电话
            </Button>
            <Button className='link' onClick={() => ask(r)}>
              补记通话结果
            </Button>
          </View>
        ))}
      {follow && (
        <View className='overlay'>
          <View className='dialog'>
            <View className='heading'>{follow.title} · 通话结果</View>
            {(['done', 'later', 'missed'] as const).map((result) => (
              <Button
                key={result}
                disabled={busy}
                className={result === 'done' ? '' : 'soft'}
                onClick={async () => {
                  if (await run(() => family('call', { id: follow.id, day: follow.day, result })))
                    ask(undefined)
                }}
              >
                {result === 'done'
                  ? '已提醒并标记完成'
                  : result === 'later'
                  ? '10 分钟后再提醒'
                  : '没接通'}
              </Button>
            ))}
            <Button className='link' onClick={() => ask(undefined)}>
              暂不记录
            </Button>
          </View>
        </View>
      )}
      <View className='panel'>
        <View className='heading'>今天的事 · {elder.name}</View>
        {!items.length && <Text className='hint'>今天还没有安排，可在提醒页添加。</Text>}
        {items.map((r) => (
          <View className='divided' key={r.id + r.day}>
            <View className='line'>
              <Text>
                {'day' in r && r.day !== data.day ? '昨天 ' : ''}
                {r.time}　{r.title}
              </Text>
              <Text>
                {r.status === 'done' ? '已完成' : r.status === 'overdue' ? '已超时' : '未确认'}
              </Text>
            </View>
            <Text className='hint'>
              {r.by}设的{' '}
              {r.ownerId
                ? '· ' + (data.members.find((v) => v.id === r.ownerId)?.name || '家人') + '跟进'
                : ''}
            </Text>
            {r.callBy && (
              <Text className='hint'>
                {r.callBy}打过电话 · {callLabel[r.callResult]}
              </Text>
            )}
          </View>
        ))}
        <View className='warn'>
          预计还可发 {elder.subscriptions} 条微信通知。
          {elder.subscriptions === 0 ? '请引导老人进入「今天的事」再订一次。' : ''}
        </View>
        <Text className='hint'>
          小程序关闭时只能发送微信订阅消息，授权一次发一条。打开时才可震动和播报。
        </Text>
      </View>
    </View>
  )
}

function Reminders({ data, run, busy, elder }: ForOne) {
  const [edit, setEdit] = useState<Reminder>()
  const owners = [{ id: '', name: '所有子女' }, ...data.members.filter(given)]
  const patch = (fields: Partial<Reminder>) => edit && setEdit({ ...edit, ...fields })
  const save = async () => {
    if (!edit) return
    if (await run(() => family('saveReminder', { ...edit, elderId: elder.id }), '提醒已保存'))
      setEdit(undefined)
  }
  return (
    <View>
      {edit ? (
        <View className='panel'>
          <View className='heading'>{edit.id ? '修改' : '新建'}提醒</View>
          <Input
            className='field'
            placeholder='事项，如散步'
            maxlength={40}
            value={edit.title}
            onInput={(e) => patch({ title: e.detail.value })}
          />
          <Picker mode='time' value={edit.time} onChange={(e) => patch({ time: e.detail.value })}>
            <View className='field'>北京时间　{edit.time}　›</View>
          </Picker>
          <View className='pair'>
            {(['daily', 'weekly', 'once'] as const).map((repeat, i) => (
              <Button
                key={repeat}
                className={edit.repeat === repeat ? '' : 'soft'}
                onClick={() => patch({ repeat })}
              >
                {['每天', '每周', '一次'][i]}
              </Button>
            ))}
          </View>
          {edit.repeat === 'weekly' && (
            <View className='week'>
              {days.map((d, i) => (
                <Button
                  className={edit.weekdays.includes(i + 1) ? '' : 'soft'}
                  key={i}
                  onClick={() =>
                    patch({
                      weekdays: edit.weekdays.includes(i + 1)
                        ? edit.weekdays.filter((day) => day !== i + 1)
                        : [...edit.weekdays, i + 1].sort(),
                    })
                  }
                >
                  {d}
                </Button>
              ))}
            </View>
          )}
          {edit.repeat === 'once' && (
            <Picker
              mode='date'
              start={data.day}
              value={edit.date || data.day}
              onChange={(e) => patch({ date: e.detail.value })}
            >
              <View className='field'>日期　{edit.date || data.day}　›</View>
            </Picker>
          )}
          <Input
            className='field'
            placeholder='备注（选填）'
            maxlength={120}
            value={edit.note}
            onInput={(e) => patch({ note: e.detail.value })}
          />
          <Picker
            mode='selector'
            range={owners.map((o) => o.name)}
            value={Math.max(
              0,
              owners.findIndex((o) => o.id === edit.ownerId)
            )}
            onChange={(e) => patch({ ownerId: owners[Number(e.detail.value)].id })}
          >
            <View className='field'>
              跟进人　{owners.find((o) => o.id === edit.ownerId)?.name || '所有子女'}　›
            </View>
          </Picker>
          <View className='pair'>
            <Button className='soft' onClick={() => setEdit(undefined)}>
              取消
            </Button>
            <Button disabled={busy} onClick={save}>
              保存
            </Button>
          </View>
        </View>
      ) : (
        <Button
          onClick={() =>
            setEdit({
              id: '',
              title: '',
              time: '08:00',
              date: data.day,
              repeat: 'daily',
              weekdays: [],
              note: '',
              ownerId: '',
              elderId: elder.id,
              by: '',
            })
          }
        >
          ＋ 新建提醒
        </Button>
      )}
      {data.reminders
        .filter((r) => r.elderId === elder.id)
        .map((r) => (
          <View key={r.id} className='panel'>
            <View className='heading'>
              {'day' in r && r.day !== data.day ? '昨天 ' : ''}
              {r.time}　{r.title}
            </View>
            <View>{r.note}</View>
            <Text className='hint'>
              {rule(r)} · {r.by}设的
            </Text>
            <View className='pair'>
              <Button className='soft' onClick={() => setEdit({ ...r, date: r.date || data.day })}>
                编辑
              </Button>
              <Button
                disabled={busy}
                className='danger'
                onClick={() =>
                  confirmAction('删除提醒？', r.title, () =>
                    run(() => family('deleteReminder', { id: r.id })).then((ok) => {
                      if (ok && edit?.id === r.id) setEdit(undefined)
                    })
                  )
                }
              >
                删除
              </Button>
            </View>
          </View>
        ))}
    </View>
  )
}

function Album({ data, run, busy, elder }: ForOne) {
  const [picture, setPicture] = useState('')
  const [audio, setAudio] = useState('')
  const [caption, setCaption] = useState('')
  const photos = data.photos.filter((p) => p.elderId === elder.id)
  const reset = () => {
    quiet()
    setCaption('')
    setPicture('')
    setAudio('')
  }
  const choose = async () => {
    try {
      const res = await Taro.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sizeType: ['compressed'],
        sourceType: ['album', 'camera'],
      })
      setPicture(res.tempFiles[0].tempFilePath)
    } catch (e) {
      if (!/cancel/.test(String((e as { errMsg: string }).errMsg)))
        void Taro.showToast({ title: '请允许访问图片', icon: 'none' })
    }
  }
  const submit = async () => {
    if (
      await run(async () => {
        const fileID = await upload(data.uploadPrefix, picture)
        const audioID = audio ? await upload(data.uploadPrefix, audio, true) : ''
        return family('addPhoto', { fileID, audioID, caption, elderId: elder.id })
      }, '已放入相册')
    )
      reset()
  }
  return (
    <View>
      {!picture ? (
        <Button onClick={choose}>＋ 给{elder.name}传照片</Button>
      ) : (
        <View className='panel'>
          <Image className='cover' mode='aspectFit' src={picture} />
          <Input
            className='field'
            maxlength={120}
            value={caption}
            placeholder='给照片写一句说明'
            onInput={(e) => setCaption(e.detail.value)}
          />
          <RecordButton
            label={audio ? '按住重新讲解' : '按住录一句讲解'}
            onFile={setAudio}
            disabled={busy}
          />
          {audio && (
            <Button className='link' onClick={() => play(audio)}>
              试听讲解
            </Button>
          )}
          <View className='pair'>
            <Button className='soft' disabled={busy} onClick={reset}>
              取消
            </Button>
            <Button disabled={busy} onClick={submit}>
              上传
            </Button>
          </View>
        </View>
      )}
      {photos.map((p, i) => (
        <View className='panel' key={p.id}>
          <Image
            className='cover'
            mode='aspectFit'
            src={p.url}
            onClick={() => Taro.previewImage({ urls: [p.url] })}
          />
          <Text>{p.caption}</Text>
          <Text className='hint'>
            {p.by}传的 · {dateTime(p.createdAt)}
          </Text>
          {p.audioUrl && (
            <Button className='link' onClick={() => play(p.audioUrl)}>
              播放语音讲解
            </Button>
          )}
          <View className='pair'>
            {['up', 'down'].map((direction, k) => (
              <Button
                key={direction}
                className='soft'
                disabled={busy || (k ? i === photos.length - 1 : !i)}
                onClick={() => run(() => family('movePhoto', { id: p.id, direction }))}
              >
                {k ? '下移' : '上移'}
              </Button>
            ))}
            <Button
              disabled={busy}
              className='danger'
              onClick={() =>
                confirmAction('删除照片？', '照片和语音讲解会一起删除。', () =>
                  run(() => family('deletePhoto', { id: p.id }))
                )
              }
            >
              删除
            </Button>
          </View>
        </View>
      ))}
    </View>
  )
}

function Inbox({ data, run, elder }: ForOne) {
  const messages = data.messages.filter((m) => m.elderId === elder.id)
  return (
    <View>
      {!messages.length && <View className='panel'>还没有收到语音</View>}
      {messages.map((m) => (
        <View key={m.id} className='panel'>
          <View className='line'>
            <Text>给{m.toName || '所有孩子'}</Text>
            <Text>{m.heard ? '已听' : '未听'}</Text>
          </View>
          <Text className='hint'>{dateTime(m.createdAt)}</Text>
          <Button
            onClick={() =>
              play(m.url, () => {
                if (!m.heard) void run(() => family('heard', { id: m.id }))
              })
            }
          >
            听留言
          </Button>
        </View>
      ))}
    </View>
  )
}
export function Care(props: Props & { initialId: string }) {
  const { data, busy } = props
  const elders = data.members.filter((m) => m.role === 'elder')
  const [selected, setSelected] = useState(props.initialId)
  const [tab, go] = useState(0)
  const elder = elders.find((m) => m.id === selected) || elders[0]
  useEffect(() => quiet, [tab, elder?.id])
  return (
    <View className='care'>
      {data.mediaUnavailable && <View className='warn'>部分照片或语音暂时打不开，请稍后再试。</View>}
      {elder && <Guide {...props} elder={elder} key={'guide-' + elder.id} />}
      <View className='line'>
        <View className='title'>{tabs[tab]}</View>
        <Text className='hint'>
          {data.me.name} · {data.day}
        </Text>
      </View>
      {!tab &&
        elders.map((m) => {
          const all = data.today.filter((r) => r.elderId === m.id)
          const done = all.filter((r) => r.status === 'done').length
          const late = all.filter((r) => r.status === 'overdue').length
          const last = data.messages
            .filter((v) => v.elderId === m.id)
            .sort((a, b) => b.createdAt - a.createdAt)[0]
          return (
            <View
              key={m.id}
              className={'panel summary ' + (m.id === elder?.id ? 'selected' : '')}
              onClick={() => setSelected(m.id)}
            >
              <View className='line'>
                <Text className='heading'>{m.name}</Text>
                <Text>{m.id === elder?.id ? '当前查看' : '切换查看'}</Text>
              </View>
              <View>
                已完成 {done}　未确认 {all.length - done - late}　
                <Text className={late ? 'red' : ''}>已超时 {late}</Text>
              </View>
              {late > 0 && m.id !== elder?.id && <Text className='red'>点此查看超时事项并联系家人</Text>}
              <Text className='hint'>最近打开　{dateTime(m.lastSeen)}</Text>
              <Text className='hint'>
                最近留言　
                {last ? dateTime(last.createdAt) + (last.heard ? ' · 已听' : ' · 未听') : '暂无'}
              </Text>
            </View>
          )
        })}
      {tab > 0 && tab < 4 && (
        <View className='pair switch'>
          {elders.map((m) => (
            <Button
              disabled={busy}
              className={m.id === elder?.id ? '' : 'soft'}
              key={m.id}
              onClick={() => setSelected(m.id)}
            >
              {m.name}
            </Button>
          ))}
        </View>
      )}
      {tab === 4 ? (
        <Household {...props} />
      ) : !elder ? (
        <View className='panel'>
          {data.me.active === false
            ? '请联系管理员恢复家庭权益'
            : '还没有绑定老人。请管理员在家庭页生成邀请。'}
          <Button onClick={() => go(4)}>查看家庭</Button>
        </View>
      ) : elder.active === false ? (
        <View className='panel'>当前权益已暂停，请在家庭页查看。</View>
      ) : (
        <View key={elder.id}>
          {tab === 0 && <Overview {...props} elder={elder} />}
          {tab === 1 && <Reminders {...props} elder={elder} />}
          {tab === 2 && <Album {...props} elder={elder} />}
          {tab === 3 && <Inbox {...props} elder={elder} />}
        </View>
      )}
      <Text className='foot'>提醒内容由家人设置，本工具不提供医疗建议</Text>
      <View className='nav'>
        {tabs.map((label, i) => (
          <Button
            key={label}
            disabled={busy}
            className={tab === i ? 'active' : ''}
            onClick={() => go(i)}
          >
            {label}
          </Button>
        ))}
      </View>
    </View>
  )
}
