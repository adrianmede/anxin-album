'use strict'
const cloud = require('wx-server-sdk')
const { randomBytes } = require('node:crypto')
const {
  PaymentError,
  check,
  config,
  nextYear,
  paymentOrder,
  queryWechatOrder,
  notifyDelivered,
  UNCONFIRMED,
  MISMATCH,
} = require('./core')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database({ throwOnNotFound: false })
const orders = db.collection('payment_orders')
const DENIED = '仅本家庭的管理员或子女可办理年卡'
const NOT_FOUND = '未找到本家庭的订单'
const CLOSED = '订单已关闭或已退款'
const BATCH_SIZE = 10

async function payer(scope, openid, expectedFamily) {
  const { data: link } = await scope.collection('family_users').doc(openid).get()
  check(
    link?.familyId &&
      link.memberId &&
      ['admin', 'child'].includes(link.role) &&
      (!expectedFamily || link.familyId === expectedFamily),
    DENIED
  )
  const ref = scope.collection('families').doc(link.familyId)
  const { data: family } = await ref.get()
  const member = family?.members?.find(
    (item) => item.id === link.memberId && item.openid === openid && item.role === link.role
  )
  check(member, DENIED)
  return { familyId: link.familyId, family, member, ref }
}

exports.main = async (event = {}) => {
  try {
    const { OPENID: openid, APPID } = cloud.getWXContext()
    const wx = config(process.env, APPID)
    check(typeof openid === 'string' && openid.trim(), '请先登录微信')
    const { familyId } = await payer(db, openid)
    const owner = { openid, familyId, env: wx.env }
    if (event.action === 'create') return await create(owner, wx, event.code)
    if (event.action === 'pending') return await pending(owner)
    if (event.action === 'query') return await query(owner, wx, event.outTradeNo)
    throw new PaymentError('不支持的支付操作')
  } catch (error) {
    return {
      ok: false,
      error: error instanceof PaymentError ? error.message : '支付服务暂不可用，请稍后重试',
    }
  }
}

async function create(owner, wx, code) {
  const outTradeNo = 'ax_' + randomBytes(14).toString('hex')
  const { amount, productId, appid, offerId } = wx
  const order = {
    ...owner,
    outTradeNo,
    amount,
    productId,
    appid,
    offerId,
    status: 'created',
    needsQuery: true,
    lastListedAt: 0,
    createdAt: db.serverDate(),
  }
  const signed = await paymentOrder(order, code, wx)
  // Membership may have changed while exchanging the login code with WeChat.
  await db.runTransaction(async (tx) => {
    await payer(tx, owner.openid, owner.familyId)
    const ref = tx.collection('payment_orders').doc(outTradeNo)
    check(!(await ref.get()).data, '订单号已占用，请重试')
    await ref.set({ data: order })
  })
  return { ok: true, outTradeNo, paymentOrder: signed }
}

async function pending(owner) {
  const filter = { ...owner, needsQuery: true }
  const { data } = await orders.where(filter).orderBy('lastListedAt', 'asc').limit(BATCH_SIZE).get()
  // Rotate full batches even if WeChat cannot yet confirm the first few orders.
  if (data.length === BATCH_SIZE) {
    await orders
      .where({ ...filter, _id: db.command.in(data.map((item) => item._id)) })
      .update({ data: { lastListedAt: Date.now() } })
  }
  return { ok: true, orders: data.map(({ outTradeNo }) => ({ outTradeNo })) }
}

function verifyOrder(order, owner, wx, outTradeNo) {
  check(
    order &&
      order.outTradeNo === outTradeNo &&
      order.openid === owner.openid &&
      order.familyId === owner.familyId &&
      order.env === owner.env,
    NOT_FOUND
  )
  check(order.status === 'created' || order.status === 'paid', CLOSED)
  // Use the original signed price for orders that predate a price change.
  check(
    order.appid === wx.appid &&
      order.offerId === wx.offerId &&
      order.productId === wx.productId &&
      Number.isSafeInteger(order.amount) &&
      order.amount > 0,
    MISMATCH
  )
}

const paid = (deliveryPending) => ({ ok: true, paid: true, deliveryPending })

async function query(owner, wx, outTradeNo) {
  check(typeof outTradeNo === 'string' && /^ax_[a-f0-9]{28}$/.test(outTradeNo), NOT_FOUND)
  const ref = orders.doc(outTradeNo)
  const { data: order } = await ref.get()
  verifyOrder(order, owner, wx, outTradeNo)
  if (order.status === 'paid' && !order.needsQuery) return paid(false)

  let receipt
  try {
    receipt = await queryWechatOrder(order, wx)
  } catch (error) {
    if (order.status === 'paid' && error.message === UNCONFIRMED) return paid(true)
    throw error
  }
  const result = await db.runTransaction(async (tx) => {
    const { family, member, ref: familyRef } = await payer(tx, owner.openid, owner.familyId)
    const orderRef = tx.collection('payment_orders').doc(outTradeNo)
    const { data: current } = await orderRef.get()
    verifyOrder(current, owner, wx, outTradeNo)
    check(current.amount === order.amount, MISMATCH)
    const granted = current.status === 'paid'
    if (granted && (!current.needsQuery || order.status !== 'paid')) {
      return paid(current.needsQuery)
    }
    if (![2, 3, 4].includes(receipt.status)) {
      if (granted) return paid(true)
      if ([5, 6, 7, 8, 9, 10].includes(receipt.status)) {
        await orderRef.update({ data: { status: 'closed', needsQuery: false } })
        return { ok: false, error: CLOSED }
      }
      return { ok: false, error: UNCONFIRMED }
    }

    const notify = receipt.status !== 4
    const changes = { status: 'paid', needsQuery: notify }
    if (!granted) {
      const field = owner.env === 1 ? 'sandboxPaidUntil' : 'paidUntil'
      const until = nextYear(family[field])
      const entry = {
        by: member.name || (member.role === 'admin' ? '管理员' : '子女'),
        memberId: member.id,
        elderId: '',
        createdAt: Date.now(),
        text: owner.env === 1 ? '完成家庭年卡沙箱测试' : '购买了一年家庭年卡',
      }
      await familyRef.update({
        data: { [field]: until, logs: [entry, ...(family.logs || [])].slice(0, 200) },
      })
      changes.paidAt = db.serverDate()
      changes.grantedUntil = until
    }
    if (!notify) changes.deliveredAt = db.serverDate()
    await orderRef.update({ data: changes })
    return notify ? { notify: true } : paid(false)
  })

  // External requests stay outside the transaction. A failed delivery acknowledgement
  // remains discoverable in pending, but a retry never extends the family twice.
  if (!result.notify) return result
  try {
    await notifyDelivered(order, receipt.access_token)
  } catch {
    return paid(true)
  }
  await ref.update({ data: { needsQuery: false, deliveredAt: db.serverDate() } })
  return paid(false)
}
