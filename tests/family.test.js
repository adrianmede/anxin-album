'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { fixture, minute } = require('./family-fixture')

test('single-use invitations bind the server identity, keep elder name and phone private and expire', async () => {
  const f = fixture()
  assert.equal((await f.state('visitor')).me, null)
  await f.create()
  const { code } = await f.ok('admin', 'invite', { name: '妈妈', phone: '13800000000', role: 'elder' })
  const attempts = await Promise.all(
    ['parent', 'racer'].map((who) => f.call(who, 'join', { code, name: '覆盖', role: 'admin' }))
  )
  assert.equal(attempts.filter((r) => r.ok).length, 1)
  const view = await f.state('parent')
  assert.equal(view.me.name, '妈妈')
  assert.equal(view.me.role, 'elder')
  assert.equal(view.me.phone, '')
  assert.ok(!JSON.stringify(view).includes('openid'))
  assert.equal((await f.state('admin')).members[1].phone, '13800000000')
  const second = await f.ok('admin', 'invite', { role: 'child' })
  f.now += 24 * 60 * minute
  assert.equal((await f.call('late', 'join', { code: second.code, name: '小强' })).ok, false)
  await f.tick()
  assert.deepEqual(f.rows().family_invites, {})
})

test('server membership and role checks prevent cross-family state, reminder or asset access', async () => {
  const f = fixture()
  await f.create()
  const elderId = await f.join()
  const id = await f.reminder(elderId)
  const child = await f.join('child', 'child')
  const before = f.family()
  const wrong = {
    elderId,
    id,
    memberId: child,
    role: 'admin',
    openid: 'admin',
    familyId: f.rows().family_users.admin.familyId,
  }
  assert.equal((await f.call('stranger', 'desktop', wrong)).ok, false)
  await f.create('stranger')
  assert.equal((await f.call('stranger', 'state', wrong)).today.length, 0)
  for (const action of ['deleteReminder', 'saveReminder', 'desktop', 'remove']) {
    assert.equal((await f.call('stranger', action, wrong)).ok, false)
  }
  for (const action of ['remove', 'invite', 'deleteFamily']) {
    assert.equal((await f.call('child', action, wrong)).ok, false)
    assert.equal((await f.call('parent', action, wrong)).ok, false)
  }
  assert.equal((await f.call('parent', 'deleteReminder', wrong)).ok, false)
  f.rows().family_users.stranger = { ...f.rows().family_users.admin }
  assert.equal((await f.call('stranger', 'state')).ok, false)
  assert.deepEqual(f.family(), before)
})

test('paywall limits concurrent joins, separates sandbox grants and suspends extras after expiry', async () => {
  const f = fixture({ PAYWALL_ENABLED: '1', WX_PAY_ENV: '1', PRICE_YEAR: '1000' })
  await f.create()
  const payload = { name: '家人', phone: '13800000000', role: 'elder' }
  const invitations = await Promise.all([1, 2].map(() => f.ok('admin', 'invite', payload)))
  const joins = await Promise.all(invitations.map(({ code }, i) => f.call('p' + i, 'join', { code })))
  assert.equal(joins.filter((v) => v.ok).length, 1)
  assert.equal((await f.call('admin', 'invite', { role: 'child', premium: true })).ok, false)
  f.family().paidUntil = f.now + minute
  assert.equal((await f.state('admin')).premium, false)
  f.family().sandboxPaidUntil = f.now + minute
  assert.equal((await f.state('admin')).premium, true)
  const second = await f.join('second')
  await f.join('child', 'child')
  await f.reminder(second)
  f.now += minute
  assert.equal((await f.state('child')).me.active, false)
  assert.equal((await f.state('second')).today.length, 0)
  assert.equal((await f.call('admin', 'desktop', { elderId: second })).ok, false)
  assert.equal(
    (await f.call('child', 'subscribe', { templateId: 'child-template', requestId: 'click-001' })).ok,
    false
  )
  await f.ok('admin', 'remove', { memberId: second })
})

test('daily, weekly and once schedules are calculated in Beijing time with isolated desktop flags', async () => {
  const f = fixture()
  await f.create()
  const elderId = await f.join()
  const other = await f.join('second')
  await f.ok('admin', 'desktop', { elderId })
  const members = (await f.state('admin')).members
  assert.equal(members.find((v) => v.id === elderId).desktop, true)
  assert.equal(members.find((v) => v.id === other).desktop, false)
  await f.reminder(elderId, { repeat: 'weekly', weekdays: [1, 7] })
  await f.reminder(elderId, { repeat: 'once', date: '2026-12-21' })
  const daily = await f.reminder(elderId)
  assert.equal((await f.state('parent')).today.length, 3)
  assert.equal((await f.state('second')).today.length, 0)
  assert.equal((await f.call('second', 'confirm', { id: daily, day: '2026-12-21' })).ok, false)
  await f.ok('parent', 'confirm', { id: daily, day: '2026-12-21' })
  assert.equal((await f.state('admin')).today.find((v) => v.id === daily).status, 'done')
  f.now += 15 * 60 * minute
  const tomorrow = await f.state('parent')
  assert.equal(tomorrow.day, '2026-12-22')
  assert.equal(tomorrow.today.length, 1)
  assert.equal(tomorrow.today[0].status, 'pending')
  await f.ok('admin', 'deleteReminder', { id: daily })
  assert.equal((await f.state('parent')).today.length, 0)
})

test('only authorized subscriptions are counted, one grant spent once, renewed delivery and assigned follow-up', async () => {
  const f = fixture()
  await f.create()
  const elderId = await f.join()
  const ownerId = await f.join('helper', 'child')
  const id = await f.reminder(elderId, { ownerId })
  assert.equal(
    (await f.call('parent', 'subscribe', { templateId: 'other', requestId: 'click-001' })).ok,
    false
  )
  for (const who of ['admin', 'helper', 'parent', 'parent']) await f.subscribe(who)
  assert.equal((await f.state('admin')).members.find((m) => m.id === elderId).subscriptions, 1)
  assert.equal((await f.call('admin', undefined, { Type: 'Timer', TriggerName: 'anxin' })).ok, false)
  await Promise.all([f.tick(), f.tick()])
  assert.equal(f.sent.length, 1)
  assert.equal(f.sent[0].touser, 'parent')
  assert.ok(f.sent[0].page.includes('reminderId=' + id))
  assert.ok(!JSON.stringify(f.sent[0]).includes('去散步'))
  assert.equal(f.sent[0].data.time2.value, '2026-12-21 09:00')
  assert.equal((await f.state('admin')).members.find((m) => m.id === elderId).subscriptions, 0)
  f.now += 10 * minute
  await f.tick()
  assert.equal(f.sent[1].touser, 'helper')
  await f.ok('parent', 'confirm', { id, day: '2026-12-21' })
  await f.subscribe('parent', 'click-0002')
  await f.tick()
  assert.equal(f.sent.length, 2)
  f.now += (1440 - 10) * minute
  await f.tick()
  assert.equal(f.sent.length, 3)
  assert.equal(f.sent[2].touser, 'parent')
})

test('definite send errors restore quota, denied permissions reset it, ambiguous replies do not double send', async () => {
  const f = fixture()
  await f.create()
  await f.reminder(await f.join())
  await f.subscribe('parent')
  f.code = 40037
  assert.equal((await f.tick()).retry, 1)
  assert.equal((await f.state('admin')).members[1].subscriptions, 1)
  assert.equal((await f.tick()).retry, 0)
  f.now += 5 * minute
  f.code = 43101
  assert.equal((await f.tick()).denied, 1)
  assert.equal((await f.state('admin')).members[1].subscriptions, 0)
  f.now += 1440 * minute
  await f.subscribe('parent', 'click-new')
  f.throwOnSend = new Error('timeout')
  assert.equal((await f.tick()).uncertain, 1)
  assert.equal((await f.tick()).uncertain, 0)
  assert.equal(f.sent.length, 3)
})

test('late threshold, missed call, snooze, completion and family log are synchronized', async () => {
  const f = fixture()
  await f.create()
  const elderId = await f.join()
  const id = await f.reminder(elderId)
  const input = { id, day: '2026-12-21' }
  f.now += 10 * minute - 1
  assert.equal((await f.state('admin')).today[0].status, 'pending')
  assert.equal((await f.call('admin', 'call', { ...input, result: 'done' })).ok, false)
  f.now += 1
  assert.equal((await f.state('admin')).today[0].overdueMinutes, 10)
  await f.ok('admin', 'call', { ...input, result: 'missed' })
  assert.equal((await f.state('admin')).today[0].status, 'overdue')
  await f.ok('admin', 'call', { ...input, result: 'later' })
  const due = (await f.state('parent')).today[0]
  assert.equal(due.dueAt, f.now + 10 * minute)
  assert.equal(due.time, '09:20')
  assert.equal(due.status, 'pending')
  f.now += 20 * minute
  await f.ok('admin', 'call', { ...input, result: 'done' })
  const item = (await f.state('parent')).today[0]
  assert.equal(item.status, 'done')
  assert.equal(item.callBy, '小玲')
  assert.equal((await f.state('admin')).logs.filter((v) => v.text.includes('打电话')).length, 3)
})

test('voice quota and private recipients are server-enforced and acknowledgements are per child', async () => {
  const f = fixture({ PAYWALL_ENABLED: '1', FREE_VOICE_DAILY: '1' })
  await f.create()
  await f.join()
  const first = await f.stage('parent', 'a.mp3')
  const second = await f.stage('parent', 'b.mp3')
  const results = await Promise.all(
    [first, second].map((fileID) => f.call('parent', 'sendVoice', { fileID }))
  )
  assert.equal(results.filter((v) => v.ok).length, 1)
  assert.equal((await f.state('parent')).voiceRemaining, 0)
  f.family().paidUntil = f.now + 1440 * minute
  const child = await f.join('helper', 'child')
  const privateFile = await f.stage('parent', 'private.mp3')
  await f.ok('parent', 'sendVoice', { fileID: privateFile, toId: child })
  const inbox = (await f.state('helper')).messages
  assert.equal(inbox.length, 2)
  assert.equal((await f.state('admin')).messages.length, 1)
  const secret = inbox.find((v) => v.toId === child)
  assert.equal((await f.call('admin', 'heard', { id: secret.id })).ok, false)
  for (const item of inbox) await f.ok('helper', 'heard', { id: item.id })
  assert.ok((await f.state('helper')).messages.every((v) => v.heard))
  assert.equal((await f.state('admin')).messages[0].heard, false)
  await f.ok('admin', 'remove', { memberId: child })
  assert.equal((await f.state('helper')).me, null)
  assert.ok(f.removed.includes(privateFile))
})

test('managed photo uploads require same user + environment and support narration, sorting, deletion and cleanup retries', async () => {
  const f = fixture()
  await f.create()
  const elderId = await f.join()
  const fileID = await f.stage('admin', 'first.jpg')
  const audioID = await f.stage('admin', 'speech.mp3')
  assert.equal(
    (await f.call('admin', 'stageUpload', { fileID: fileID.replace('test.', 'foreign.') })).ok,
    false
  )
  assert.equal((await f.call('parent', 'stageUpload', { fileID })).ok, false)
  assert.equal(
    (await f.call('admin', 'addPhoto', { elderId, fileID: fileID.replace('first', 'unstaged') })).ok,
    false
  )
  await f.ok('admin', 'addPhoto', { elderId, fileID, audioID, caption: '春天' })
  assert.equal((await f.call('admin', 'addPhoto', { elderId, fileID })).ok, false)
  const next = await f.stage('admin', 'second.jpg')
  await f.ok('admin', 'addPhoto', { elderId, fileID: next })
  const photo = (await f.state('parent')).photos[1]
  assert.equal(photo.caption, '春天')
  assert.ok(photo.audioUrl.endsWith('speech.mp3'))
  await f.ok('admin', 'movePhoto', { id: photo.id, direction: 'up' })
  assert.equal((await f.state('parent')).photos[0].id, photo.id)
  assert.equal((await f.call('parent', 'deletePhoto', { id: photo.id })).ok, false)
  f.failDelete = audioID
  assert.equal((await f.ok('admin', 'deletePhoto', { id: photo.id })).cleanupPending, true)
  assert.equal(f.removed.filter((v) => v === audioID).length, 3)
  assert.equal(f.removed.filter((v) => v === fileID).length, 1)
  assert.equal((await f.state('parent')).photos.length, 1)
  assert.equal(Object.values(f.rows().family_cleanup)[0].attempts, 1)
  f.failDelete = false
  await f.tick()
  assert.deepEqual(f.rows().family_cleanup, {})
  assert.equal(f.removed.filter((v) => v === audioID).length, 4)
  assert.equal(Object.keys(f.rows().family_media).length, 1)
})

test('unbind and family deletion revoke access immediately and retry physical deletion, including orphan uploads and unused invitations', async () => {
  const f = fixture()
  await f.create()
  const elderId = await f.join()
  await f.reminder(elderId)
  const photo = await f.stage('admin', 'sample.png')
  await f.ok('admin', 'addPhoto', { elderId, fileID: photo })
  const voice = await f.stage('parent', 'voice.mp3')
  await f.ok('parent', 'sendVoice', { fileID: voice })
  f.failDelete = true
  assert.equal((await f.ok('admin', 'remove', { memberId: elderId })).cleanupPending, true)
  assert.equal((await f.state('parent')).me, null)
  assert.equal((await f.state('admin')).photos.length, 0)
  assert.equal((await f.state('admin')).messages.length, 0)
  assert.equal((await f.state('admin')).today.length, 0)
  f.failDelete = false
  await f.tick()
  assert.deepEqual(f.rows().family_media, {})
  const orphan = await f.stage('admin', 'orphan.jpg')
  f.now += 60 * minute
  await f.tick()
  assert.ok(f.removed.includes(orphan))
  await f.ok('admin', 'invite', { role: 'child' })
  const staged = await f.stage('admin', 'left.png')
  await f.ok('admin', 'deleteFamily')
  assert.ok(f.removed.includes(staged))
  for (const table of Object.values(f.rows())) assert.deepEqual(table, {})
})

test('near-midnight deadlines are carried across the date boundary without inventing a previous day', async () => {
  const f = fixture()
  f.now = Date.parse('2026-12-21T23:50:00+08:00')
  await f.create()
  const elderId = await f.join()
  const id = await f.reminder(elderId, { time: '23:55' })
  await f.subscribe('admin')
  assert.equal((await f.state('parent')).today.length, 1)
  f.now += 15 * minute
  await f.tick()
  assert.equal(f.sent[0].touser, 'admin')
  const items = (await f.state('parent')).today
  assert.deepEqual(
    items.map((item) => item.status),
    ['overdue', 'pending']
  )
  await f.ok('parent', 'confirm', { id, day: '2026-12-21' })
  assert.equal((await f.state('admin')).today[0].status, 'pending')
})

test('storage failures do not block reminders and unconfirmed uploads cannot be attached', async () => {
  const f = fixture()
  await f.create()
  const elderId = await f.join()
  await f.reminder(elderId)
  const fileID = await f.stage('admin', 'first.png')
  await f.ok('admin', 'addPhoto', { fileID, elderId })
  f.offline = true
  const bad = fileID.replace('first.png', 'new.png')
  assert.equal((await f.call('admin', 'stageUpload', { fileID: bad })).ok, false)
  assert.equal((await f.call('admin', 'addPhoto', { elderId, fileID: bad })).ok, false)
  const state = await f.state('parent')
  assert.equal(state.mediaUnavailable, true)
  assert.equal(state.today.length, 1)
  assert.equal(state.photos.length, 0)
  assert.equal((await f.state('admin')).photos[0].url, '')
  f.offline = false
  assert.equal((await f.state('parent')).photos.length, 1)
})

test('failed user bindings and cleanup registration roll back related database writes', async () => {
  const f = fixture()
  await f.create()
  const { code } = await f.ok('admin', 'invite', { role: 'elder', name: '爸爸', phone: '13800000000' })
  f.failWrite = 'family_users'
  const failed = await f.call('parent', 'join', { code })
  assert.equal(failed.ok, false)
  assert.equal(f.family().members.length, 1)
  f.failWrite = ''
  await f.ok('parent', 'join', { code })
  f.failWrite = 'family_cleanup'
  const memberId = (await f.state('parent')).me.id
  assert.equal((await f.call('admin', 'remove', { memberId })).ok, false)
  assert.equal((await f.state('parent')).me.id, memberId)
  assert.equal(f.family().members.length, 2)
  assert.equal(f.warnings.length, 2)
  assert.ok(f.warnings.every((warning) => !warning.includes('write refused')))
})
