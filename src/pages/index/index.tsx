import { useEffect, useRef, useState } from 'react'
import { Button, Text, View } from '@tarojs/components'
import { useDidHide, useDidShow, useLoad, useShareAppMessage } from '@tarojs/taro'
import { describe, family } from '../../api'
import { inviteCode } from '../../domain'
import type { Family, Hub, Run } from '../../domain'
import { quiet } from '../../sound'
import { Welcome } from '../../Household'
import { Elder } from '../../Elder'
import { Care } from '../../Care'

export default function Index() {
  const [data, setData] = useState<Family>()
  const [start, entry] = useState({
    code: '',
    role: '',
    elderId: '',
    today: false,
    focusId: '',
    focusDay: '',
  })
  const [error, fail] = useState('')
  const [note, message] = useState('')
  const [busy, loading] = useState(false)
  const [visible, show] = useState(false)
  const lock = useRef(false)
  const generation = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const notify = (text: string) => {
    message(text)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => message(''), 4500)
  }
  const refresh = async () => {
    const request = ++generation.current
    try {
      const state = await family<Family>('state')
      if (request === generation.current) {
        setData(state)
        fail('')
      }
    } catch (e) {
      if (request === generation.current) fail(describe(e))
    }
  }
  useLoad((q) => {
    entry({
      code: inviteCode(q.code || ''),
      role: q.role || '',
      elderId: q.elderId || '',
      today: q.tab === 'today',
      focusId: q.reminderId || '',
      focusDay: q.day || '',
    })
  })
  useShareAppMessage(({ from, target }) => {
    const card = (target as { dataset?: { code?: string; role?: string; expiry?: number } } | undefined)
      ?.dataset
    const code =
      from === 'button' && card && data?.me?.role === 'admin' && Number(card.expiry) > Date.now()
        ? inviteCode(card.code || '')
        : ''
    const role = card?.role === 'elder' ? 'elder' : 'child'
    return {
      title: code ? '邀请你加入安心相册' : '安心相册 · 家庭相册与提醒',
      imageUrl: '/assets/welcome.png',
      path: '/pages/index/index' + (code ? '?code=' + code + '&role=' + role : ''),
    }
  })
  useDidShow(() => {
    show(true)
    if (!lock.current) void refresh()
  })
  useDidHide(() => {
    show(false)
    quiet()
  })
  useEffect(() => {
    if (!visible) return
    const sync = setInterval(() => {
      if (!lock.current) void refresh()
    }, 30000)
    return () => clearInterval(sync)
  }, [visible])
  useEffect(
    () => () => {
      quiet()
      clearTimeout(timer.current)
    },
    []
  )

  const run: Run = async (task, success = '') => {
    if (lock.current) return false
    lock.current = true
    generation.current++
    loading(true)
    try {
      const feedback = await task()
      if (
        feedback &&
        typeof feedback === 'object' &&
        'cleanupPending' in feedback &&
        feedback.cleanupPending
      )
        notify('云端文件正在重试删除')
      else notify(typeof feedback === 'string' ? feedback : success)
      return true
    } catch (e) {
      notify(describe(e))
      return false
    } finally {
      await refresh()
      lock.current = false
      loading(false)
    }
  }
  const props = { data: data as Hub, busy, run, focusId: start.focusId, focusDay: start.focusDay }
  return (
    <View className={'page ' + (data?.me?.role === 'elder' ? 'large' : '')}>
      {error && (
        <View className='warn' onClick={refresh}>
          {error}
        </View>
      )}
      {note && (
        <View className='notice' onClick={() => message('')}>
          {note}
        </View>
      )}
      {busy && !note && <View className='notice'>正在处理…</View>}
      {!data ? (
        error ? (
          <Button onClick={refresh}>再试一次</Button>
        ) : (
          <Text>正在打开相册…</Text>
        )
      ) : !data.me ? (
        <Welcome run={run} busy={busy} initial={start.code} role={start.role} />
      ) : data.me.role === 'elder' ? (
        <Elder {...props} visible={visible} openToday={start.today} />
      ) : (
        <Care {...props} initialId={start.elderId} />
      )}
    </View>
  )
}
