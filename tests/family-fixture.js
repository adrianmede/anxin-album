'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { compileFunction } = require('node:vm')
const { createRequire } = require('node:module')

const filename = require.resolve('../cloudfunctions/family')
const local = createRequire(filename)
const entry = compileFunction(
  fs.readFileSync(filename, 'utf8'),
  ['require', 'exports', 'process', 'Date', 'console'],
  { filename }
)
const minute = 60_000
const start = Date.parse('2026-12-21T09:00:00+08:00') // Monday
const clone = (value) => structuredClone(value)

function fixture(settings = {}) {
  let dbRows = {
    families: {},
    family_users: {},
    family_media: {},
    family_cleanup: {},
    family_invites: {},
  }
  let queue = Promise.resolve()
  const env = { ELDER_TEMPLATE_ID: 'elder-template', CHILD_TEMPLATE_ID: 'child-template', ...settings }
  const api = { now: start, sent: [], removed: [], links: [], warnings: [], env }
  const command = Object.fromEntries(
    ['lte', 'set', 'inc'].map((type) => [type, (value) => ({ type, value })])
  )
  function collection(name, db) {
    const table = db[name]
    assert.ok(table)
    const doc = (id) => ({
      async get() {
        return { data: table[id] ? clone({ _id: id, ...table[id] }) : null }
      },
      async remove() {
        delete table[id]
      },
      async set({ data }) {
        assert.ok(!Object.hasOwn(data, '_id'))
        if (name === api.failWrite) throw new Error('write refused')
        table[id] = clone(data)
      },
      async update({ data }) {
        const current = table[id]
        assert.ok(current)
        for (const [key, value] of Object.entries(data)) {
          if (value?.type === 'inc') current[key] += value.value
          else if (value?.type === 'set') current[key] = clone(value.value)
          else current[key] = clone(value)
        }
      },
    })
    const query = (filter = {}, order, skip = 0, limit = 100) => ({
      where: (value) => query(value, order, skip, limit),
      orderBy: (field) => query(filter, field, skip, limit),
      skip: (count) => query(filter, order, count, limit),
      limit: (count) => query(filter, order, skip, count),
      async get() {
        const rows = Object.entries(table)
          .map(([id, row]) => ({ _id: id, ...row }))
          .filter((row) =>
            Object.entries(filter).every(([k, v]) =>
              v?.type === 'lte' ? row[k] <= v.value : row[k] === v
            )
          )
        rows.sort((a, b) => (a[order] < b[order] ? -1 : a[order] > b[order] ? 1 : 0))
        return { data: clone(rows.slice(skip, skip + limit)) }
      },
      async remove() {
        for (const row of (await this.get()).data) delete table[row._id]
      },
    })
    return { doc, ...query() }
  }

  const db = {
    command,
    collection: (name) => collection(name, dbRows),
    runTransaction(callback) {
      const work = queue.then(async () => {
        const snapshot = clone(dbRows)
        const result = await callback({ collection: (name) => collection(name, snapshot) })
        dbRows = snapshot
        return result
      })
      queue = work.catch(() => {})
      return work
    },
  }
  const cloud = {
    init() {},
    database(options) {
      assert.equal(options.throwOnNotFound, false)
      return db
    },
    async getTempFileURL({ fileList }) {
      if (api.offline) throw new Error('cloud storage unavailable')
      const files = fileList.map(({ fileID, maxAge }) => {
        assert.ok(maxAge <= 600)
        api.links.push(fileID)
        return { fileID, status: 0, tempFileURL: 'https://example.invalid/' + fileID.split('/').at(-1) }
      })
      return { fileList: files }
    },
    async deleteFile({ fileList }) {
      api.removed.push(...fileList)
      if (api.failDelete === true) throw new Error('offline')
      return {
        fileList: fileList.map((fileID) => ({
          fileID,
          status: api.failDelete === fileID ? -1 : 0,
        })),
      }
    },
    openapi: {
      subscribeMessage: {
        async send(options) {
          api.sent.push(options)
          if (api.throwOnSend) throw api.throwOnSend
          return { errCode: api.code || 0 }
        },
      },
    },
  }
  function call(openid, action, data = {}) {
    const exports = {}
    const context = { OPENID: openid, SOURCE: openid ? 'wx_client' : 'wx_trigger', ENV: 'test' }
    const sdk = { ...cloud, getWXContext: () => context }
    entry(
      (name) => (name === 'wx-server-sdk' ? sdk : local(name)),
      exports,
      { env },
      { now: () => api.now },
      { warn: (message) => api.warnings.push(message) }
    )
    return exports.main({ ...data, action })
  }
  async function ok(...args) {
    const response = await call(...args)
    assert.ok(response.ok, args[1] + ' failed: ' + response.error)
    return response
  }
  const state = (who) => ok(who, 'state')
  const create = (who = 'admin') => ok(who, 'create', { name: '小玲' })
  async function join(who = 'parent', role = 'elder', owner = 'admin') {
    const { code } = await ok(owner, 'invite', { role, name: who, phone: '13800000000' })
    await ok(who, 'join', { code })
    return (await state(who)).me.id
  }
  async function reminder(elderId, extra = {}) {
    const { id } = await ok('admin', 'saveReminder', {
      elderId,
      time: '09:00',
      title: '去散步',
      repeat: 'daily',
      ...extra,
    })
    return id
  }
  async function stage(who, file) {
    const fileID = 'cloud://test.bucket/' + (await state(who)).uploadPrefix + file
    await ok(who, 'stageUpload', { fileID })
    return fileID
  }
  function subscribe(who, requestId = 'click-0001') {
    const templateId = who === 'parent' ? env.ELDER_TEMPLATE_ID : env.CHILD_TEMPLATE_ID
    return ok(who, 'subscribe', { templateId, requestId })
  }
  return Object.assign(api, {
    call,
    ok,
    create,
    join,
    state,
    reminder,
    stage,
    subscribe,
    rows: () => dbRows,
    family: (owner = 'admin') => dbRows.families[dbRows.family_users[owner].familyId],
    tick: () => ok('', undefined, { Type: 'Timer', TriggerName: 'anxin' }),
  })
}

module.exports = { fixture, minute }
