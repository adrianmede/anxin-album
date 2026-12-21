'use strict'
const cloud = require('wx-server-sdk')
const { randomBytes } = require('node:crypto')
const {
  RuleError,
  requireThat,
  config,
  templateFor,
  credit,
  accept,
  MINUTE,
  DAY,
  dayOf,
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
  schedule,
  occurrences,
  answer,
} = require('./rules')
const media = require('./media')
const { dispatch } = require('./notifications')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database({ throwOnNotFound: false })

function member(openid, role, name, phone, now) {
  return { id: id(), openid, role, name, phone, lastSeen: now, desktop: false, subscriptions: 0 }
}

function publicMember(f, v, cfg, now, isElder) {
  const { id, role, name } = v
  return {
    id,
    role,
    name,
    active: active(f, v, cfg, now),
    phone: isElder ? '' : v.phone,
    desktop: !isElder && v.desktop,
    lastSeen: isElder ? 0 : v.lastSeen,
    subscriptions: isElder ? 0 : credit(v, cfg),
  }
}

function summaries(f, m, cfg, now) {
  const usable = active(f, m, cfg, now)
  const isElder = m.role === 'elder'
  const scope = f.members.filter((v) => active(f, v, cfg, now) && (!isElder || v.id === m.id))
  const mine = (r) => usable && scope.some((v) => v.id === r.elderId)
  const visible = isElder
    ? f.members.filter((v) => v.id === m.id || (v.role !== 'elder' && active(f, v, cfg, now)))
    : f.members
  return {
    me: publicMember(f, m, cfg, now, isElder),
    members: usable ? visible.map((v) => publicMember(f, v, cfg, now, isElder)) : [],
    today: occurrences(f, now, cfg).filter(mine),
    reminders: isElder ? [] : f.reminders.filter(mine),
    logs: isElder || !usable ? [] : f.logs.filter((v) => !v.elderId || mine(v)),
    uploadPrefix: usable ? media.prefix(f, m) : '',
    templateId: usable ? templateFor(cfg, m.role).id : '',
    premium: premium(f, cfg, now),
    paidUntil: paidUntil(f, cfg),
    voiceRemaining: isElder ? voiceRemaining(f, m, cfg, now) : null,
  }
}

const save = (tx, f) => {
  const { _id, ...data } = f
  return tx.collection('families').doc(_id).set({ data })
}
const bind = (tx, f, m) =>
  tx
    .collection('family_users')
    .doc(m.openid)
    .set({ data: { familyId: f._id, memberId: m.id, role: m.role } })

async function lookup(tx, openid, binding) {
  const f = (await tx.collection('families').doc(binding.familyId).get()).data
  const m = f?.members.find(
    (v) => v.openid === openid && v.id === binding.memberId && v.role === binding.role
  )
  requireThat(m, '家庭绑定已变化，请重新打开')
  return { f, m }
}

async function state(openid, cfg, now) {
  const base = {
    day: dayOf(now),
    serverTime: now,
    paywall: cfg.paywall,
    sandbox: cfg.sandbox,
    priceYear: cfg.priceYear,
    freeVoiceDaily: cfg.freeVoiceDaily,
    overdueMinutes: cfg.overdueMinutes,
  }
  const snapshot = await db.runTransaction(async (tx) => {
    const binding = (await tx.collection('family_users').doc(openid).get()).data
    if (!binding) return null
    const { f, m } = await lookup(tx, openid, binding)
    if (now - m.lastSeen >= MINUTE) {
      m.lastSeen = now
      await save(tx, f)
    }
    return { f, m, binding }
  })
  if (!snapshot) return { ...base, me: null }
  const { f, m, binding } = snapshot
  const view = summaries(f, m, cfg, now)
  const files = view.me.active
    ? await media.list(db, cloud, f, m, cfg, now)
    : { photos: [], messages: [] }
  // Refresh authorization after generating temporary links in case a member
  // was removed while a large album was being read.
  if (files.photos.length || files.messages.length) {
    const updated = await lookup(db, openid, binding)
    requireThat(active(updated.f, updated.m, cfg, now), '家庭权限已更新，请重新打开')
  }
  return { ...base, ...view, ...files }
}

async function create(tx, openid, input, now) {
  const admin = member(openid, 'admin', text(input.name, 20), '', now)
  const f = {
    _id: id(),
    members: [admin],
    reminders: [],
    events: {},
    logs: [],
    createdAt: now,
    paidUntil: 0,
    sandboxPaidUntil: 0,
    phone_reminder: { enabled: false, provider: '', unitPrice: 0 },
  }
  log(f, admin, '创建了家庭', now)
  await save(tx, f)
  await bind(tx, f, admin)
}

async function invite(tx, f, m, input, cfg, now) {
  requireThat(m.role === 'admin', '请让管理员发出邀请')
  const role = input.role
  canAdd(f, role, cfg, now)
  const isElder = role === 'elder'
  const name = text(input.name, 20, !isElder)
  const phone = isElder ? text(input.phone, 11) : ''
  requireThat(!isElder || /^1\d{10}$/.test(phone), '请填写老人手机号')
  const code = randomBytes(8).toString('hex').toUpperCase()
  const expiresAt = now + DAY
  await tx
    .collection('family_invites')
    .doc(key(code))
    .set({
      data: {
        familyId: f._id,
        adminId: m.id,
        role,
        name,
        phone,
        expiresAt,
      },
    })
  log(f, m, isElder ? '邀请了老人' : '邀请了子女', now)
  return { code, expiresAt }
}

async function join(tx, openid, input, cfg, now) {
  const code = text(input.code, 40).replace(/[\s-]/g, '').toUpperCase()
  requireThat(/^[0-9A-F]{16}$/.test(code), '请检查邀请码')
  const ref = tx.collection('family_invites').doc(key(code))
  const invitation = (await ref.get()).data
  requireThat(invitation && invitation.expiresAt > now, '邀请已失效，请联系家人重新邀请')
  const f = (await tx.collection('families').doc(invitation.familyId).get()).data
  requireThat(
    f?.members.some((v) => v.id === invitation.adminId && v.role === 'admin'),
    '家庭邀请已失效'
  )
  canAdd(f, invitation.role, cfg, now)
  const name = invitation.role === 'elder' ? invitation.name : text(input.name || invitation.name, 20)
  const m = member(openid, invitation.role, name, invitation.phone, now)
  f.members.push(m)
  log(f, m, '加入了家庭', now, m.role === 'elder' ? m.id : '')
  await ref.remove()
  await bind(tx, f, m)
  await save(tx, f)
}

async function detach(tx, f, m, input, now) {
  requireThat(m.role === 'admin', '只有管理员可移除家人')
  const target = f.members.find((v) => v.id === input.memberId && v.role !== 'admin')
  requireThat(target, '请选择要移除的家人')
  const familyId = f._id
  const filters = [{ familyId, memberId: target.id }]
  f.members = f.members.filter((v) => v.id !== target.id)
  for (const r of f.reminders) {
    if (r.ownerId === target.id) r.ownerId = ''
    for (const day of Object.values(f.events)) {
      if (r.elderId === target.id) delete day[r.id]
      else if (day[r.id]?.notifications) delete day[r.id].notifications[target.id]
    }
  }
  if (target.role === 'elder') {
    filters.push({ familyId, elderId: target.id })
    f.reminders = f.reminders.filter((v) => v.elderId !== target.id)
    f.logs = f.logs.filter((v) => v.elderId !== target.id)
  } else {
    filters.push({ familyId, toId: target.id })
  }
  await tx.collection('family_users').doc(target.openid).remove()
  log(f, m, target.role === 'elder' ? '解绑了老人' : '移除了子女', now)
  return media.enqueue(tx, filters, now)
}

async function removeFamily(tx, f, m, now) {
  requireThat(m.role === 'admin', '只有管理员可删除家庭')
  for (const v of f.members) await tx.collection('family_users').doc(v.openid).remove()
  await tx.collection('families').doc(f._id).remove()
  return media.enqueue(tx, [{ familyId: f._id }], now)
}

async function change(tx, { OPENID, ENV }, input, cfg, now) {
  const binding = (await tx.collection('family_users').doc(OPENID).get()).data
  if (input.action === 'create' || input.action === 'join') {
    requireThat(!binding, '您已绑定家庭，请勿重复加入')
    if (input.action === 'create') await create(tx, OPENID, input, now)
    else await join(tx, OPENID, input, cfg, now)
    return {}
  }
  requireThat(binding, '请先创建或加入家庭')
  const { f, m } = await lookup(tx, OPENID, binding)
  requireThat(active(f, m, cfg, now), '请联系家人')
  const mayManage = m.role !== 'elder'
  const result = {}
  switch (input.action) {
    case 'invite':
      Object.assign(result, await invite(tx, f, m, input, cfg, now))
      break
    case 'deleteFamily':
      return { jobId: await removeFamily(tx, f, m, now) }
    case 'remove':
      result.jobId = await detach(tx, f, m, input, now)
      break
    case 'desktop': {
      requireThat(mayManage, '请由子女操作')
      const target = elder(f, input.elderId, cfg, now)
      target.desktop = true
      log(f, m, '已协助放到桌面', now, target.id)
      break
    }
    case 'saveReminder': {
      requireThat(mayManage, '请由子女操作')
      const rule = schedule(input, f, m, cfg, now)
      result.id = rule.id
      log(f, m, (input.id ? '修改' : '设置') + '了「' + rule.title + '」', now, rule.elderId)
      break
    }
    case 'deleteReminder': {
      requireThat(mayManage, '请由子女操作')
      const r = f.reminders.find((v) => v.id === input.id)
      requireThat(r, '找不到这条提醒')
      elder(f, r.elderId, cfg, now)
      f.reminders = f.reminders.filter((v) => v.id !== r.id)
      for (const day of Object.values(f.events)) delete day[r.id]
      log(f, m, '删除了「' + r.title + '」', now, r.elderId)
      break
    }
    case 'subscribe':
      accept(m, input, cfg)
      break
    case 'confirm':
    case 'call':
      answer(f, m, input, now, cfg)
      break
    case 'stageUpload':
      await media.stage(tx, f, m, input, ENV, now)
      return result
    case 'addPhoto':
    case 'sendVoice':
      await media.attach(tx, f, m, input, ENV, cfg, now)
      break
    case 'movePhoto':
      await media.move(db, tx, f, m, input, cfg, now)
      break
    case 'heard':
      await media.heard(tx, f, m, input, cfg, now)
      return result
    case 'deletePhoto':
      result.jobId = await media.removePhoto(tx, f, m, input, cfg, now)
      break
    default:
      throw new RuleError('不支持的操作')
  }
  await save(tx, f)
  return result
}

async function timer(cfg, now) {
  const counts = await dispatch(db, cloud, cfg, now)
  await db
    .collection('family_invites')
    .where({ expiresAt: db.command.lte(now) })
    .remove()
  await media.sweep(db, cloud, now)
  return { ok: true, ...counts }
}

exports.main = async (event = {}) => {
  try {
    const wx = cloud.getWXContext()
    const now = Date.now()
    const cfg = config(process.env)
    // Type and TriggerName are ordinary JSON. Never trust them alone.
    if (
      !wx.OPENID &&
      !/client|devtools/i.test(wx.SOURCE || '') &&
      event.Type === 'Timer' &&
      event.TriggerName === 'anxin'
    )
      return await timer(cfg, now)
    requireThat(typeof wx.OPENID === 'string' && wx.OPENID.trim(), '请在微信内打开')
    if (event.action === 'state') return { ok: true, ...(await state(wx.OPENID, cfg, now)) }
    if (event.action === 'stageUpload') {
      const binding = (await db.collection('family_users').doc(wx.OPENID).get()).data
      requireThat(binding, '请先创建或加入家庭')
      const { f, m } = await lookup(db, wx.OPENID, binding)
      requireThat(active(f, m, cfg, now), '请联系家人')
      await media.verifyUpload(cloud, f, m, event.fileID, wx.ENV)
    }
    const result = await db.runTransaction((tx) => change(tx, wx, event, cfg, now))
    if (result.jobId) {
      return { ok: true, cleanupPending: !(await media.cleanup(db, cloud, result.jobId)) }
    }
    return { ok: true, ...result }
  } catch (error) {
    if (error instanceof RuleError) return { ok: false, error: error.message }
    console.warn('家庭服务请求失败，请检查云端配置与网络')
    return { ok: false, error: '网络不好，等一下再点' }
  }
}
