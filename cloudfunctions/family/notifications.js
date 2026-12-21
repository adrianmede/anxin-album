'use strict'
const { active, credit, templateFor, eventFor, occurrences, MINUTE, timeOf, id } = require('./rules')
const { readAll } = require('./media')

function candidates(f, cfg, now) {
  const jobs = []
  for (const task of occurrences(f, now, cfg)) {
    if (task.dueAt > now || task.status === 'done') continue
    const elder = f.members.find((v) => v.id === task.elderId && v.role === 'elder')
    if (!active(f, elder, cfg, now)) continue
    const recipients = [elder]
    if (task.status === 'overdue') {
      const children = f.members.filter((v) => v.role !== 'elder' && active(f, v, cfg, now))
      const owner = children.find((v) => v.id === task.ownerId)
      recipients.push(...(owner ? [owner] : children))
    }
    for (const member of recipients) {
      if (!credit(member, cfg)) continue
      const sent = f.events[task.day]?.[task.id]?.notifications?.[member.id]
      if (sent && (sent.state !== 'retry' || sent.after > now)) continue
      jobs.push({ member, task })
    }
  }
  return jobs
}

async function reserve(db, familyId, cfg, now) {
  return db.runTransaction(async (tx) => {
    const ref = tx.collection('families').doc(familyId)
    const f = (await ref.get()).data
    if (!f) return null
    const job = candidates(f, cfg, now)[0]
    if (!job) return null
    const { member, task } = job
    const current = eventFor(f, task, now)
    const ticket = id()
    current.notifications ||= {}
    // Do not hold a DB transaction across the network call. Parallel timers
    // see the ticket and cannot spend another authorization on this reminder.
    current.notifications[member.id] = { state: 'reserved', ticket }
    member.subscriptions--
    await ref.update({ data: { members: f.members, events: db.command.set(f.events) } })
    return { ticket, member, task }
  })
}

async function record(db, familyId, { ticket, member, task }, outcome, now) {
  await db.runTransaction(async (tx) => {
    const ref = tx.collection('families').doc(familyId)
    const f = (await ref.get()).data
    if (!f) return
    const recipient = f.members.find((v) => v.id === member.id)
    if (!recipient) return
    const delivery = f.events[task.day]?.[task.id]?.notifications?.[member.id]
    if (delivery?.ticket === ticket) {
      delivery.state = outcome
      if (outcome === 'retry') delivery.after = now + 5 * MINUTE
    }
    if (recipient.templateId === member.templateId) {
      if (outcome === 'retry') recipient.subscriptions++
      if (outcome === 'denied') {
        // WeChat reports no remaining permission. Preserve any fresh accept
        // registered while the API request was outstanding.
        recipient.subscriptions = Math.max(0, recipient.subscriptions - member.subscriptions)
      }
    }
    await ref.update({ data: { members: f.members, events: db.command.set(f.events) } })
  })
}

function resultCode(code) {
  if (code === 0 || code === '0') return 'sent'
  if (Number(code) === 43101) return 'denied'
  // A definite rejection did not consume a message. A transport timeout
  // could have happened after delivery; avoid sending a duplicate.
  return Number(code) > 0 ? 'retry' : 'uncertain'
}

async function notify(cloud, cfg, job) {
  const { member, task } = job
  const template = templateFor(cfg, member.role)
  if (!template.id || !/^thing\d+$/.test(template.titleField) || !/^time\d+$/.test(template.timeField))
    return 'retry'
  try {
    const reply = await cloud.openapi.subscribeMessage.send({
      touser: member.openid,
      templateId: template.id,
      page:
        'pages/index/index?tab=today&elderId=' +
        task.elderId +
        '&reminderId=' +
        task.id +
        '&day=' +
        task.day,
      data: {
        [template.titleField]: {
          value: member.role === 'elder' ? '家人设置的提醒到时间了' : '家人还没确认，请及时联系',
        },
        [template.timeField]: { value: timeOf(task.dueAt) },
      },
    })
    return resultCode(reply?.errCode ?? reply?.errcode)
  } catch (error) {
    if (/\b43101\b/.test(error?.errMsg || error?.message || '')) return 'denied'
    return resultCode(error?.errCode ?? error?.errcode)
  }
}

async function dispatch(db, cloud, cfg, now) {
  const families = await readAll(db.collection('families'))
  const counts = { sent: 0, denied: 0, retry: 0, uncertain: 0, failed: 0 }
  for (const f of families) {
    if (!candidates(f, cfg, now).length) continue
    try {
      for (;;) {
        const job = await reserve(db, f._id, cfg, now)
        if (!job) break
        const outcome = await notify(cloud, cfg, job)
        await record(db, f._id, job, outcome, now)
        counts[outcome]++
      }
    } catch {
      counts.failed++
      console.warn('本轮家庭订阅消息有未完成任务')
    }
  }
  return counts
}

module.exports = { dispatch }
