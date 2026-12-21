'use strict'
const { createHash, randomBytes } = require('node:crypto')

const MINUTE = 60_000
const DAY = 1440 * MINUTE
const SHANGHAI = 8 * 60 * MINUTE
const id = () => randomBytes(12).toString('hex')
const hash = (value) => createHash('sha256').update(value).digest('hex')
const key = (value) => hash(value).slice(0, 32)
const dayOf = (ms) => new Date(ms + SHANGHAI).toISOString().slice(0, 10)
const timeOf = (ms) => new Date(ms + SHANGHAI).toISOString().slice(0, 16).replace('T', ' ')
const midnight = (day) => Date.parse(day + 'T00:00:00+08:00')
const integer = (v, fallback, min, max) => {
  const n = Number(v)
  return v !== '' && Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback
}

class RuleError extends Error {}
function requireThat(value, message) {
  if (!value) throw new RuleError(message)
}

function config(env) {
  requireThat(
    ['0', '1'].includes(env.WX_PAY_ENV ?? '0') && ['0', '1'].includes(env.PAYWALL_ENABLED ?? '0'),
    '请检查家庭服务配置'
  )
  const template = (prefix) => ({
    id: (env[prefix + '_TEMPLATE_ID'] || '').trim(),
    titleField: env[prefix + '_TITLE_FIELD'] || 'thing1',
    timeField: env[prefix + '_TIME_FIELD'] || 'time2',
  })
  return {
    paywall: env.PAYWALL_ENABLED === '1',
    priceYear: /^\d+$/.test((env.PRICE_YEAR || '').trim())
      ? integer(env.PRICE_YEAR, 0, 1, 100000000)
      : 0,
    sandbox: env.WX_PAY_ENV === '1',
    freeVoiceDaily: integer(env.FREE_VOICE_DAILY, 3, 0, 1000),
    overdueMinutes: integer(env.OVERDUE_MINUTES, 10, 1, 720),
    elder: template('ELDER'),
    child: template('CHILD'),
  }
}

const templateFor = (cfg, role) => (role === 'elder' ? cfg.elder : cfg.child)
const credit = (m, cfg) =>
  m.templateId && m.templateId === templateFor(cfg, m.role).id ? m.subscriptions || 0 : 0

function accept(m, input, cfg) {
  const templateId = templateFor(cfg, m.role).id
  requireThat(templateId && input.templateId === templateId, '请先开启对应的微信订阅通知')
  requireThat(typeof input.requestId === 'string' && /^[\w-]{8,80}$/.test(input.requestId), '请重新订阅')
  const receipt = key(input.requestId)
  // Local tally of accepted requests. WeChat is the final authority when sending.
  if ((m.receipts || []).includes(receipt)) return
  m.receipts = [receipt, ...(m.receipts || [])].slice(0, 64)
  m.subscriptions = credit(m, cfg) + 1
  m.templateId = templateId
}

function text(value, max, optional = false) {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  requireThat(optional || trimmed, '请填写必填项')
  requireThat(Array.from(trimmed).length <= max, '内容太长，请控制在 ' + max + ' 字内')
  return trimmed
}

function paidUntil(f, cfg) {
  return Number((cfg.sandbox ? f.sandboxPaidUntil : f.paidUntil) || 0)
}

const premium = (f, cfg, now) => !cfg.paywall || paidUntil(f, cfg) > now
function active(f, m, cfg, now) {
  return (
    m &&
    (premium(f, cfg, now) ||
      m.role === 'admin' ||
      f.members.find((v) => v.role === 'elder')?.id === m.id)
  )
}

function canAdd(f, role, cfg, now) {
  requireThat(role === 'child' || role === 'elder', '请选择正确的家庭角色')
  requireThat(
    premium(f, cfg, now) || (role === 'elder' && !f.members.some((m) => m.role === 'elder')),
    '请开通家庭年卡后再添加多位家人'
  )
}

function elder(f, elderId, cfg, now) {
  const target = f.members.find((m) => m.id === elderId && m.role === 'elder')
  requireThat(target, '请先绑定这位家人')
  requireThat(active(f, target, cfg, now), '请续费家庭年卡后管理其他老人')
  return target
}

function voiceRemaining(f, m, cfg, now) {
  if (premium(f, cfg, now)) return null
  return Math.max(0, cfg.freeVoiceDaily - (m.voiceDay === dayOf(now) ? m.voices || 0 : 0))
}

function countVoice(f, m, cfg, now) {
  if (premium(f, cfg, now)) return
  requireThat(voiceRemaining(f, m, cfg, now) !== 0, '今天的留言已用完，明天再来')
  if (m.voiceDay !== dayOf(now)) {
    m.voiceDay = dayOf(now)
    m.voices = 0
  }
  m.voices++
}

function schedule(input, f, m, cfg, now) {
  const existing = input.id && f.reminders.find((r) => r.id === input.id)
  requireThat(!input.id || existing, '这条提醒已删除')
  const target = elder(f, input.elderId, cfg, now)
  requireThat(!existing || target.id === existing.elderId, '请为另一位老人单独设置提醒')
  const { time, repeat } = input
  requireThat(typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time), '请检查提醒时间')
  requireThat(['daily', 'weekly', 'once'].includes(repeat), '请检查重复规则')
  const date = repeat === 'once' ? input.date : ''
  if (repeat === 'once') {
    requireThat(
      typeof date === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        Number.isFinite(midnight(date)) &&
        dayOf(midnight(date)) === date &&
        date >= dayOf(now),
      '请检查提醒日期'
    )
  }
  let weekdays = []
  if (repeat === 'weekly') {
    requireThat(
      Array.isArray(input.weekdays) &&
        input.weekdays.length &&
        input.weekdays.every((v) => Number.isInteger(v) && v >= 1 && v <= 7),
      '请勾选每周提醒日'
    )
    weekdays = [...new Set(input.weekdays)].sort()
  }
  const ownerId = input.ownerId || ''
  const owner = f.members.find((v) => v.id === ownerId && v.role !== 'elder')
  requireThat(!ownerId || active(f, owner, cfg, now), '跟进人不在本家庭')
  const rule = {
    startDay: existing?.startDay || dayOf(now),
    id: existing?.id || id(),
    elderId: target.id,
    title: text(input.title, 40),
    time,
    repeat,
    weekdays,
    date,
    note: text(input.note, 120, true),
    ownerId,
    by: m.name,
  }
  if (existing) {
    f.reminders = f.reminders.filter((r) => r.id !== existing.id)
    if (existing.time !== time) {
      for (const d of Object.keys(f.events)) delete f.events[d][existing.id]
    }
  }
  f.reminders.push(rule)
  return rule
}

function occurs(r, day) {
  if (r.repeat === 'once') return r.date === day
  const weekday = new Date(day + 'T12:00:00+08:00').getUTCDay() || 7
  return r.repeat === 'daily' || r.weekdays.includes(weekday)
}

function calculate(r, day, event, now, cfg) {
  const dueAt = event?.snoozeUntil || Date.parse(day + 'T' + r.time + ':00+08:00')
  const late = Math.floor((now - dueAt) / MINUTE)
  const status = event?.done ? 'done' : late >= cfg.overdueMinutes ? 'overdue' : 'pending'
  return {
    ...r,
    time: timeOf(dueAt).slice(-5),
    day,
    dueAt,
    status,
    overdueMinutes: Math.max(0, late),
    callResult: event?.callResult || '',
    callBy: event?.callBy || '',
  }
}

// Keep a reminder close to midnight visible until its follow-up can be delivered.
function occurrences(f, now, cfg) {
  const day = dayOf(now)
  const yesterday = dayOf(now - DAY)
  const tasks = []
  for (const r of f.reminders) {
    for (const d of [day, yesterday]) {
      if (d < r.startDay || !occurs(r, d)) continue
      const item = calculate(r, d, f.events[d]?.[r.id], now, cfg)
      if (
        d !== day &&
        (item.status === 'done' || item.dueAt + cfg.overdueMinutes * MINUTE < midnight(day))
      )
        continue
      tasks.push(item)
    }
  }
  return tasks.sort((a, b) => a.dueAt - b.dueAt)
}

function eventFor(f, task, now) {
  const oldest = dayOf(now - DAY)
  for (const day of Object.keys(f.events)) if (day < oldest) delete f.events[day]
  f.events[task.day] ||= {}
  f.events[task.day][task.id] ||= {}
  return f.events[task.day][task.id]
}

function log(f, member, text, now, elderId = '') {
  f.logs.unshift({ by: member.name, memberId: member.id, elderId, text, createdAt: now })
  f.logs = f.logs.slice(0, 200)
}

function answer(f, m, input, now, cfg) {
  const task = occurrences(f, now, cfg).find((v) => v.id === input.id && v.day === input.day)
  requireThat(task, '提醒有变化，请刷新')
  elder(f, task.elderId, cfg, now)
  const event = eventFor(f, task, now)
  if (input.action === 'confirm') {
    requireThat(m.role === 'elder' && m.id === task.elderId, '只能确认自己的提醒')
    if (event.done) return
    event.done = true
    log(f, m, '确认了「' + task.title + '」', now, m.id)
    return
  }
  requireThat(m.role !== 'elder' && task.status === 'overdue', '这条提醒已处理或尚未超时')
  const result = input.result
  requireThat(['done', 'later', 'missed'].includes(result), '请选择通话结果')
  if (result === 'done') event.done = true
  if (result === 'later') {
    event.snoozeUntil = now + 10 * MINUTE
    event.notifications = {}
  }
  event.callResult = result
  event.callBy = m.name
  const labels = { done: '已提醒并完成', later: '10 分钟后再提醒', missed: '没接通' }
  log(f, m, '打电话跟进「' + task.title + '」，' + labels[result], now, task.elderId)
}

module.exports = {
  RuleError,
  requireThat,
  config,
  templateFor,
  credit,
  accept,
  MINUTE,
  DAY,
  dayOf,
  timeOf,
  hash,
  key,
  id,
  text,
  log,
  paidUntil,
  premium,
  active,
  canAdd,
  elder,
  voiceRemaining,
  countVoice,
  schedule,
  occurrences,
  eventFor,
  answer,
}
