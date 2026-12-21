const test = require('node:test')
const assert = require('node:assert/strict')
const { compileFunction } = require('node:vm')
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { createHmac } = require('node:crypto')

// Run the real entry point with per-test cloud state and a fake HTTPS transport.
const filename = require.resolve('../cloudfunctions/payment/index.js')
const load = compileFunction(readFileSync(filename, 'utf8'), ['exports', 'require', 'process'], {
  filename,
})
const localRequire = createRequire(filename)
const corePath = localRequire.resolve('./core')
const loadCore = compileFunction(readFileSync(corePath, 'utf8'), ['module', 'require', 'fetch'], {
  filename: corePath,
})

function database() {
  const members = [
    { id: 'a', openid: 'alice', role: 'admin', name: '甲' },
    { id: 'b', openid: 'bob', role: 'child' },
    { id: 'e', openid: 'eve', role: 'elder' },
  ]
  const tables = {
    payment_orders: {},
    family_users: Object.fromEntries(
      members.map((m) => [m.openid, { familyId: 'home', memberId: m.id, role: m.role }])
    ),
    families: { home: { _id: 'home', members, paidUntil: 0, sandboxPaidUntil: 0 } },
  }
  const faults = {}
  function collection(name, state = tables) {
    function doc(id) {
      function write(data, update) {
        if (faults.write === name) throw new Error('private database error')
        assert.ok(!Object.hasOwn(data, '_id'))
        if (update) assert.ok(state[name][id])
        state[name][id] = { _id: id, ...(update && state[name][id]), ...data }
      }
      return {
        get() {
          if (faults.read === name) throw new Error('document store unavailable')
          return { data: structuredClone(state[name][id] ?? null) }
        },
        set: ({ data }) => write(data, false),
        update: ({ data }) => write(data, true),
      }
    }
    return {
      doc,
      where(filter) {
        const matches = Object.values(state[name]).filter((item) =>
          Object.entries(filter).every(([field, value]) =>
            Array.isArray(value) ? value.includes(item[field]) : item[field] === value
          )
        )
        return {
          update: ({ data }) => matches.forEach((item) => doc(item._id).update({ data })),
          orderBy: (key) => ({
            limit: (n) => ({
              get: () => ({
                data: matches.sort((a, b) => a[key] - b[key]).slice(0, n),
              }),
            }),
          }),
        }
      },
    }
  }
  let queue = Promise.resolve()
  const db = {
    collection,
    command: { in: (ids) => ids },
    serverDate: () => new Date(),
    runTransaction(run) {
      const tx = queue.then(async () => {
        const draft = structuredClone(tables)
        const result = await run({ collection: (name) => collection(name, draft) })
        Object.assign(tables, draft)
        return result
      })
      queue = tx.catch(() => {})
      return tx
    },
  }
  return { db, tables, faults }
}

function setup() {
  const { db, tables, faults } = database()
  const env = {
    WX_APPID: 'test-app',
    WX_APP_SECRET: 'test-secret',
    WX_PAY_APP_KEY: 'test-key',
    WX_PAY_OFFER_ID: 'test-offer',
    WX_PAY_YEAR_PRODUCT_ID: 'annual',
    WX_PAY_ENV: '1',
    PAYWALL_ENABLED: '1',
    PRICE_YEAR: '9800',
  }
  const context = { OPENID: 'alice', APPID: 'test-app' }
  const cloud = {
    init() {},
    getWXContext: () => context,
    database(options) {
      assert.equal(options.throwOnNotFound, false)
      return db
    },
  }
  const api = {}
  const replies = {
    '/sns/jscode2session': { openid: 'alice', session_key: 'test-session' },
    '/cgi-bin/stable_token': { access_token: 'test-token' },
    '/xpay/notify_provide_goods': { errcode: 0 },
  }
  const calls = []
  const core = {}
  loadCore(core, localRequire, async (url, options) => {
    const { pathname, searchParams } = new URL(url)
    calls.push({ pathname, searchParams, body: options.body })
    const value = replies[pathname]
    const reply = typeof value === 'function' ? value(options.body) : value
    if (reply === undefined) throw new Error('transport failed ' + url)
    return {
      ok: true,
      status: 200,
      text: () => (typeof reply === 'string' ? reply : JSON.stringify(reply)),
    }
  })
  load(
    api,
    (name) => {
      if (name === 'wx-server-sdk') return cloud
      if (name === './core') return core.exports
      return localRequire(name)
    },
    { env }
  )
  const create = (overrides = {}) => api.main({ action: 'create', code: 'test-code', ...overrides })
  const query = (outTradeNo) => api.main({ action: 'query', outTradeNo })
  const pending = () => api.main({ action: 'pending' })
  function receipt(order, overrides = {}) {
    replies['/xpay/query_order'] = {
      errcode: 0,
      order: {
        order_id: order.outTradeNo,
        env_type: Number(env.WX_PAY_ENV) + 1,
        order_type: 0,
        order_fee: 9800,
        paid_fee: 9800,
        status: 2,
        ...overrides,
      },
    }
  }
  return { env, context, tables, faults, replies, calls, create, query, pending, receipt }
}

test('disabled, incomplete or invalid payment configuration never requests payment', async () => {
  const { create, pending, env, context, calls, tables } = setup()
  for (const name of Object.keys(env)) {
    const original = env[name]
    delete env[name]
    assert.deepEqual(await create(), { ok: false, error: '支付未配置' }, name)
    env[name] = original
  }
  env.PAYWALL_ENABLED = '0'
  assert.equal((await create()).error, '支付未配置')
  env.PAYWALL_ENABLED = '1'
  env.WX_PAY_ENV = '2'
  assert.equal((await pending()).error, '支付未配置')
  env.WX_PAY_ENV = '1'
  for (const bad of ['0', '-2', '9.99', '1e2', '100000001']) {
    env.PRICE_YEAR = bad
    assert.equal((await create()).error, '支付未配置')
  }
  env.PRICE_YEAR = '9800'
  context.APPID = 'other-app'
  assert.equal((await create()).error, '支付未配置')
  assert.deepEqual(calls, [])
  assert.deepEqual(tables.payment_orders, {})
})

test('both membership records must agree, and an elder or non-member cannot pay', async () => {
  const { create, pending, context, calls, tables } = setup()
  for (const openid of ['', 'outsider', 'eve']) {
    context.OPENID = openid
    assert.equal((await create({ openid: 'alice', role: 'admin', familyId: 'home' })).ok, false)
    assert.equal((await pending()).ok, false)
  }
  context.OPENID = 'alice'
  tables.family_users.alice.role = 'child'
  assert.equal((await create()).ok, false)
  tables.family_users.alice = { familyId: 'home', role: 'child', memberId: 'b' }
  assert.equal((await create()).ok, false)
  assert.deepEqual(calls, [])
})

test('WeChat login, price, product and signatures are bound server-side, without exposing credentials', async () => {
  const { create, env, replies, tables, context } = setup()
  context.OPENID = 'bob'
  assert.equal((await create()).ok, false)
  assert.deepEqual(tables.payment_orders, {})
  replies['/sns/jscode2session'].openid = 'bob'
  const order = await create({ amount: 1, env: 0, familyId: 'fake', openid: 'alice' })
  assert.match(order.outTradeNo, /^ax_[a-f0-9]{28}$/)
  const record = tables.payment_orders[order.outTradeNo]
  assert.equal(record.openid, 'bob')
  assert.equal(record.familyId, 'home')
  const { signData, paySig, signature, mode } = order.paymentOrder
  assert.equal(mode, 'short_series_goods')
  assert.deepEqual(JSON.parse(signData), {
    offerId: 'test-offer',
    buyQuantity: 1,
    env: 1,
    currencyType: 'CNY',
    productId: 'annual',
    goodsPrice: 9800,
    outTradeNo: order.outTradeNo,
    attach: '{"plan":"family_year"}',
  })
  const hmac = (key, value) => createHmac('sha256', key).update(value).digest('hex')
  assert.equal(paySig, hmac(env.WX_PAY_APP_KEY, 'requestVirtualPayment&' + signData))
  assert.equal(signature, hmac(replies['/sns/jscode2session'].session_key, signData))
  assert.doesNotMatch(JSON.stringify([order, record]), /test-secret|test-key|test-session/)
})

test('orders stay with their payer, family and environment, even if the payer joins another family', async () => {
  const { create, query, pending, context, env, tables, calls } = setup()
  const { outTradeNo } = await create()
  context.OPENID = 'bob'
  assert.deepEqual((await pending()).orders, [])
  assert.equal((await query(outTradeNo)).ok, false)
  context.OPENID = 'alice'
  env.WX_PAY_ENV = '0'
  assert.deepEqual((await pending()).orders, [])
  assert.equal((await query(outTradeNo)).ok, false)
  env.WX_PAY_ENV = '1'
  tables.family_users.alice.familyId = 'other'
  tables.families.other = { ...tables.families.home, _id: 'other' }
  assert.deepEqual((await pending()).orders, [])
  assert.equal((await query(outTradeNo)).ok, false)
  assert.equal(calls.length, 1)
})

test('inconsistent WeChat receipts, unpaid and refunded orders grant no family rights', async () => {
  const { create, query, pending, receipt, tables } = setup()
  const order = await create()
  for (const bad of [
    { order_id: undefined },
    { order_id: 'forged' },
    { openid: 'bob' },
    { env_type: 1 },
    { product_id: 'other' },
    { paid_fee: 1 },
    { order_fee: 500 },
    { paid_fee: '9800' },
    { order_type: 1 },
    { left_fee: 0 },
    { refund_fee: 1 },
    { status: 1 },
  ]) {
    receipt(order, bad)
    assert.equal((await query(order.outTradeNo)).ok, false)
  }
  assert.deepEqual((await pending()).orders, [{ outTradeNo: order.outTradeNo }])
  receipt(order, { status: 5 })
  assert.equal((await query(order.outTradeNo)).ok, false)
  assert.deepEqual((await pending()).orders, [])
  assert.equal(tables.families.home.sandboxPaidUntil, 0)
  assert.equal(tables.families.home.paidUntil, 0)
})

test('recover after network loss, retry failed delivery, never grant an extra year', async () => {
  const { create, query, pending, receipt, tables, replies, calls, env } = setup()
  const order = await create()
  const no = order.outTradeNo
  assert.equal((await query(no)).ok, false)
  assert.deepEqual((await pending()).orders, [{ outTradeNo: no }])
  env.PRICE_YEAR = '10800'
  receipt(order)
  replies['/xpay/notify_provide_goods'] = { errcode: -1 }
  const first = await query(no)
  assert.deepEqual(first, { ok: true, paid: true, deliveryPending: true })
  assert.equal((await pending()).orders.length, 1)
  const until = tables.families.home.sandboxPaidUntil
  assert.ok(until > Date.now() + 364 * 86400000)
  assert.equal(tables.families.home.paidUntil, 0)
  delete replies['/xpay/query_order']
  assert.deepEqual(await query(no), first)
  const check = calls.find((call) => call.pathname === '/xpay/query_order')
  assert.deepEqual(JSON.parse(check.body), { openid: 'alice', env: 1, order_id: no })
  assert.equal(
    check.searchParams.get('pay_sig'),
    createHmac('sha256', 'test-key')
      .update('/xpay/query_order&' + check.body)
      .digest('hex')
  )
  replies['/xpay/notify_provide_goods'] = ''
  receipt(order, { status: 3 })
  assert.deepEqual(await query(no), { ...first, deliveryPending: false })
  assert.deepEqual(await query(no), { ...first, deliveryPending: false })
  const deliveries = calls.filter((call) => call.pathname === '/xpay/notify_provide_goods')
  assert.equal(deliveries.length, 2)
  assert.deepEqual(JSON.parse(deliveries[0].body), { order_id: no, env: 1 })
  assert.equal(tables.families.home.sandboxPaidUntil, until)
  assert.equal(tables.families.home.logs.length, 1)
  assert.match(tables.families.home.logs[0].text, /沙箱/)
  assert.deepEqual((await pending()).orders, [])
})

test('parallel queries renew once per order, extending the China anniversary and clamping leap days', async () => {
  const { create, query, receipt, tables, env, calls } = setup()
  env.WX_PAY_ENV = '0'
  tables.families.home.paidUntil = Date.parse('2092-02-29T01:30:00+08:00')
  const order = await create()
  receipt(order, { status: 4, order_type: 7 })
  const results = await Promise.all(Array.from({ length: 8 }, () => query(order.outTradeNo)))
  assert.ok(results.every((x) => x.paid && !x.deliveryPending))
  assert.equal(tables.families.home.paidUntil, Date.parse('2093-02-28T01:30:00+08:00'))
  assert.equal(tables.families.home.logs.length, 1)
  assert.equal(tables.families.home.logs[0].by, '甲')
  const second = await create()
  receipt(second, { status: 4 })
  assert.ok((await query(second.outTradeNo)).paid)
  assert.equal(tables.families.home.paidUntil, Date.parse('2094-02-28T01:30:00+08:00'))
  assert.equal(tables.families.home.logs.length, 2)
  assert.equal(tables.families.home.sandboxPaidUntil, 0)
  assert.ok(!calls.some((call) => call.pathname === '/xpay/notify_provide_goods'))
})

test('revoked membership and a failed database transaction block delivery and cannot partially renew', async () => {
  const { create, query, receipt, replies, tables, faults, calls } = setup()
  const order = await create()
  receipt(order)
  const response = replies['/xpay/query_order']
  const members = tables.families.home.members
  replies['/xpay/query_order'] = () => {
    tables.families.home.members = []
    return response
  }
  assert.equal((await query(order.outTradeNo)).ok, false)
  tables.families.home.members = members
  replies['/xpay/query_order'] = response
  faults.write = 'payment_orders'
  assert.equal((await query(order.outTradeNo)).ok, false)
  assert.equal(tables.families.home.sandboxPaidUntil, 0)
  assert.equal(tables.payment_orders[order.outTradeNo].status, 'created')
  assert.equal(tables.families.home.logs, undefined)
  assert.ok(!calls.some((call) => call.pathname === '/xpay/notify_provide_goods'))
  delete faults.write
  assert.ok((await query(order.outTradeNo)).paid)
})

test('pending rotates through more than one batch without leaking order details', async () => {
  const { create, pending } = setup()
  const orders = await Promise.all(Array.from({ length: 13 }, () => create()))
  const first = await pending()
  const second = await pending()
  assert.equal(first.orders.length, 10)
  assert.deepEqual(Object.keys(first.orders[0]), ['outTradeNo'])
  assert.deepEqual(
    new Set([...first.orders, ...second.orders].map((x) => x.outTradeNo)),
    new Set(orders.map((x) => x.outTradeNo))
  )
})
