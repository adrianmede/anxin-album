'use strict'
const { MINUTE, id, key, hash, requireThat, text, log, elder, active, countVoice } = require('./rules')
const prefix = (f, m) => 'families/' + hash(f._id + ':' + m.id + ':' + m.openid) + '/'
const audio = /\.(mp3|m4a|aac|wav)$/i
const photo = /\.(jpe?g|png|webp)$/i

function validatePath(fileID, env, f, m) {
  const match =
    typeof fileID === 'string' &&
    /^cloud:\/\/([\w-]+)\.[\w-]+\/(families\/[0-9a-f]{64}\/)[\w-]{1,128}\.\w+$/i.exec(fileID)
  requireThat(
    match && match[1] === env && match[2] === prefix(f, m) && (audio.test(fileID) || photo.test(fileID)),
    '上传文件无效，请重新选择'
  )
  return key(fileID)
}

async function verifyUpload(cloud, f, m, fileID, env) {
  validatePath(fileID, env, f, m)
  const found = await temporaryURLs(cloud, [fileID])
  requireThat(found.has(fileID), '文件上传未完成，请重试')
}

async function stage(tx, f, m, input, env, now) {
  const fileID = input.fileID
  const ref = tx.collection('family_media').doc(validatePath(fileID, env, f, m))
  const old = (await ref.get()).data
  if (old) {
    requireThat(old.kind === 'staged' && old.fileID === fileID, '请重新上传文件')
    return
  }
  await ref.set({ data: { familyId: f._id, memberId: m.id, kind: 'staged', fileID, createdAt: now } })
}

async function staged(tx, fileID, type, f, m, env, now) {
  const mediaId = validatePath(fileID, env, f, m)
  const ref = tx.collection('family_media').doc(mediaId)
  const existing = (await ref.get()).data
  requireThat(
    type.test(fileID) &&
      existing?.kind === 'staged' &&
      existing.familyId === f._id &&
      existing.memberId === m.id &&
      existing.fileID === fileID &&
      existing.createdAt + 60 * MINUTE > now,
    '文件未登记或已过期，请重新上传'
  )
  return { ref, mediaId }
}

async function attach(tx, f, m, input, env, cfg, now) {
  const isPhoto = input.action === 'addPhoto'
  requireThat(isPhoto ? m.role !== 'elder' : m.role === 'elder', '当前身份不能执行此操作')
  const elderId = isPhoto ? input.elderId : m.id
  elder(f, elderId, cfg, now)
  const { ref, mediaId } = await staged(tx, input.fileID, isPhoto ? photo : audio, f, m, env, now)
  const data = { group: mediaId, elderId, by: m.name, createdAt: now }
  if (isPhoto) {
    data.kind = 'photo'
    data.caption = text(input.caption, 120, true)
    data.rank = f.lastPhotoRank = Math.max(now, (f.lastPhotoRank || 0) + 1)
    if (input.audioID) {
      const attachment = await staged(tx, input.audioID, audio, f, m, env, now)
      await attachment.ref.update({ data: { kind: 'narration', elderId, group: mediaId } })
      data.audioID = input.audioID
    }
    log(f, m, '上传了照片', now, elderId)
  } else {
    const toId = input.toId || ''
    const to = f.members.find((v) => v.id === toId && v.role !== 'elder')
    requireThat(!toId || active(f, to, cfg, now), '请重新选择收件人')
    countVoice(f, m, cfg, now)
    Object.assign(data, { kind: 'voice', toId, toName: to?.name || '所有孩子', heardBy: [] })
    // No public log for directed voice messages.
  }
  await ref.update({ data })
}

async function visibleRow(tx, f, m, mediaId, kind) {
  requireThat(typeof mediaId === 'string' && /^[0-9a-f]{32}$/.test(mediaId), '找不到这条内容')
  const ref = tx.collection('family_media').doc(mediaId)
  const item = (await ref.get()).data
  requireThat(
    item &&
      item.kind === kind &&
      item.familyId === f._id &&
      m.role !== 'elder' &&
      f.members.some((v) => v.id === item.memberId) &&
      (!item.toId || item.toId === m.id),
    '找不到这条内容'
  )
  return { ref, item }
}

async function heard(tx, f, m, input, cfg, now) {
  const { ref, item } = await visibleRow(tx, f, m, input.id, 'voice')
  elder(f, item.elderId, cfg, now)
  if (!item.heardBy.includes(m.id)) await ref.update({ data: { heardBy: [...item.heardBy, m.id] } })
}

// The server SDK returns at most 100 rows per read. Never assume one batch is a family.
async function readAll(collection, filter = {}) {
  const out = []
  for (;;) {
    const { data } = await collection
      .where(filter)
      .orderBy('_id', 'asc')
      .skip(out.length)
      .limit(100)
      .get()
    out.push(...data)
    if (data.length < 100) return out
  }
}

async function photoOrder(db, f, m) {
  const rows = await readAll(db.collection('family_media'), { familyId: f._id, kind: 'photo' })
  return rows
    .filter(
      (p) => f.members.some((v) => v.id === p.memberId) && (m.role !== 'elder' || m.id === p.elderId)
    )
    .sort((a, b) => b.rank - a.rank)
}

async function move(db, tx, f, m, input, cfg, now) {
  requireThat(['up', 'down'].includes(input.direction), '请选择移动方向')
  const { ref, item } = await visibleRow(tx, f, m, input.id, 'photo')
  elder(f, item.elderId, cfg, now)
  const ordered = (await photoOrder(db, f, m)).filter((p) => p.elderId === item.elderId)
  const index = ordered.findIndex((p) => p._id === item._id)
  requireThat(index >= 0, '请刷新相册')
  const neighbor = ordered[index + (input.direction === 'up' ? -1 : 1)]
  if (!neighbor) return
  const other = await visibleRow(tx, f, m, neighbor._id, 'photo')
  requireThat(
    other.item.rank === neighbor.rank &&
      item.rank === ordered[index].rank &&
      other.item.elderId === item.elderId,
    '相册顺序已更新，请刷新'
  )
  await ref.update({ data: { rank: other.item.rank } })
  await other.ref.update({ data: { rank: item.rank } })
  log(f, m, '调整了照片顺序', now, item.elderId)
}

// A cleanup job is inserted in the SAME transaction that revokes access.
// Only server-built, family-scoped filters ever reach privileged storage calls.
async function enqueue(tx, filters, now) {
  const jobId = id()
  await tx
    .collection('family_cleanup')
    .doc(jobId)
    .set({ data: { filters, attempts: 0, createdAt: now } })
  return jobId
}

async function removePhoto(tx, f, m, input, cfg, now) {
  const { ref, item } = await visibleRow(tx, f, m, input.id, 'photo')
  elder(f, item.elderId, cfg, now)
  await ref.update({ data: { kind: 'deleted' } })
  log(f, m, '删除了照片', now, item.elderId)
  return enqueue(tx, [{ familyId: f._id, group: item.group }], now)
}

async function temporaryURLs(cloud, ids) {
  const urls = new Map()
  for (let i = 0; i < ids.length; i += 40) {
    const batch = ids.slice(i, i + 40)
    let response
    try {
      response = await cloud.getTempFileURL({
        fileList: batch.map((fileID) => ({ fileID, maxAge: 600 })),
      })
    } catch {
      // A storage outage should not hide today's reminders or phone follow-up.
      continue
    }
    for (const file of response.fileList || []) {
      if (file.status === 0 && batch.includes(file.fileID) && file.tempFileURL?.startsWith('https://')) {
        urls.set(file.fileID, file.tempFileURL)
      }
    }
  }
  return urls
}

async function list(db, cloud, f, m, cfg, now) {
  const rows = await readAll(db.collection('family_media'), { familyId: f._id })
  const visible = rows.filter((r) => {
    if (!['photo', 'voice'].includes(r.kind)) return false
    const target = f.members.find((v) => v.role === 'elder' && v.id === r.elderId)
    if (!active(f, target, cfg, now) || !f.members.some((v) => v.id === r.memberId)) return false
    if (m.role === 'elder') return r.kind === 'photo' && r.elderId === m.id
    return r.kind === 'photo' || !r.toId || r.toId === m.id
  })
  const urls = await temporaryURLs(
    cloud,
    visible.flatMap((row) => (row.audioID ? [row.fileID, row.audioID] : [row.fileID]))
  )
  const mediaUnavailable = visible.some(
    (v) => !urls.has(v.fileID) || (v.audioID && !urls.has(v.audioID))
  )
  const photos = visible
    .filter((v) => v.kind === 'photo' && (m.role !== 'elder' || urls.has(v.fileID)))
    .sort((a, b) => b.rank - a.rank)
    .map((v) => ({
      id: v._id,
      elderId: v.elderId,
      by: v.by,
      caption: v.caption,
      url: urls.get(v.fileID) || '',
      audioUrl: urls.get(v.audioID) || '',
      createdAt: v.createdAt,
    }))
  const messages = visible
    .filter((v) => v.kind === 'voice' && urls.has(v.fileID))
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((v) => ({
      id: v._id,
      elderId: v.elderId,
      toId: v.toId,
      toName: v.toName,
      url: urls.get(v.fileID),
      heard: v.heardBy.includes(m.id),
      createdAt: v.createdAt,
    }))
  return { photos, messages, mediaUnavailable }
}

async function cleanBatch(db, cloud, rows) {
  let remaining = rows
  for (let i = 0; i < 3 && remaining.length; i++) {
    try {
      const answer = await cloud.deleteFile({ fileList: remaining.map((v) => v.fileID) })
      const gone = remaining.filter((v) =>
        answer.fileList?.some(
          (result) => result.fileID === v.fileID && [0, -503003].includes(result.status)
        )
      )
      // Only remove metadata for positively deleted or already absent files.
      await Promise.all(gone.map((v) => db.collection('family_media').doc(v._id).remove()))
      remaining = remaining.filter((v) => !gone.includes(v))
    } catch {
      /* Lost replies are safe to retry. */
    }
  }
  return remaining.length === 0
}

async function cleanup(db, cloud, jobId) {
  const ref = db.collection('family_cleanup').doc(jobId)
  try {
    const job = (await ref.get()).data
    if (!job) return true
    for (const filter of job.filters) {
      if (!filter.familyId) throw new Error('Missing scope')
      if (Object.keys(filter).length === 1) {
        await db.collection('family_invites').where({ familyId: filter.familyId }).remove()
      }
      const { data } = await db.collection('family_media').where(filter).limit(25).get()
      if (data.length && !(await cleanBatch(db, cloud, data))) throw new Error('Not confirmed')
      if (
        data.length === 25 &&
        (await db.collection('family_media').where(filter).limit(1).get()).data.length
      )
        return false
    }
    await ref.remove()
    return true
  } catch {
    // The original job persists even if writing the diagnostic fails.
    await ref
      .update({
        data: { attempts: db.command.inc(1), lastFailedAt: Date.now(), reason: 'DELETE_UNCONFIRMED' },
      })
      .catch(() => console.warn('家庭文件清理待重试'))
    return false
  }
}

async function sweep(db, cloud, now) {
  const stale = await db
    .collection('family_media')
    .where({
      kind: 'staged',
      createdAt: db.command.lte(now - 60 * MINUTE),
    })
    .limit(25)
    .get()
  for (const row of stale.data) {
    // Re-read transactionally so a just-attached upload never gets purged.
    await db.runTransaction(async (tx) => {
      const ref = tx.collection('family_media').doc(row._id)
      const current = (await ref.get()).data
      if (current?.kind !== 'staged' || current.createdAt + 60 * MINUTE > now) return
      await ref.update({ data: { kind: 'deleted', group: row._id } })
      await enqueue(tx, [{ familyId: current.familyId, group: row._id }], now)
    })
  }
  const jobs = await db.collection('family_cleanup').orderBy('attempts', 'asc').limit(20).get()
  for (const job of jobs.data) await cleanup(db, cloud, job._id)
}

module.exports = {
  prefix,
  verifyUpload,
  stage,
  attach,
  move,
  heard,
  removePhoto,
  list,
  enqueue,
  cleanup,
  sweep,
  readAll,
}
