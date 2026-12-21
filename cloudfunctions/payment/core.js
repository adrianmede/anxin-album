'use strict'
const { createHmac } = require('node:crypto')

const UNCONFIRMED = '微信暂未确认到账，请稍后恢复购买'
const MISMATCH = '支付信息与订单不符，请联系管理员核对'
const LOGIN = '微信登录失效，请重新进入小程序'

class PaymentError extends Error {}
function check(condition, message) {
  if (!condition) throw new PaymentError(message)
}

function config(source, contextAppid) {
  const read = (key) => (source[key] || '').trim()
  const appid = read('WX_APPID')
  const secret = read('WX_APP_SECRET')
  const appKey = read('WX_PAY_APP_KEY')
  const offerId = read('WX_PAY_OFFER_ID')
  const productId = read('WX_PAY_YEAR_PRODUCT_ID')
  const price = read('PRICE_YEAR')
  const amount = Number(price)
  check(
    source.PAYWALL_ENABLED === '1' &&
      ['0', '1'].includes(source.WX_PAY_ENV) &&
      appid &&
      (!contextAppid || contextAppid === appid) &&
      secret &&
      appKey &&
      offerId &&
      productId &&
      /^\d+$/.test(price) &&
      amount > 0 &&
      amount <= 100000000,
    '支付未配置'
  )
  return { appid, secret, appKey, offerId, productId, amount, env: Number(source.WX_PAY_ENV) }
}

// Extend through the same local time next year, clamping February 29 to February 28.
function nextYear(until = 0) {
  check(Number.isSafeInteger(until) && until >= 0, '家庭年卡期限异常，请联系管理员核对')
  const offset = 8 * 3600000
  const date = new Date(Math.max(until, Date.now()) + offset)
  const month = date.getUTCMonth()
  date.setUTCFullYear(date.getUTCFullYear() + 1)
  if (date.getUTCMonth() !== month) date.setUTCDate(0)
  check(Number.isFinite(date.getTime()), '家庭年卡期限异常，请联系管理员核对')
  return date.getTime() - offset
}

const sign = (key, data) => createHmac('sha256', key).update(data).digest('hex')

async function request(path, params, body, failure) {
  try {
    const url = new URL(path, 'https://api.weixin.qq.com')
    url.search = new URLSearchParams(params)
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: body ? { 'content-type': 'application/json' } : {},
    })
    check(response.ok, failure)
    const raw = await response.text()
    if (!raw.trim() && path === '/xpay/notify_provide_goods' && [200, 204].includes(response.status)) {
      return { errcode: 0 }
    }
    const result = JSON.parse(raw)
    check(result && (result.errcode === undefined || result.errcode === 0), failure)
    return result
  } catch {
    // Keep credentials, request URLs and provider error text out of client responses.
    throw new PaymentError(failure)
  }
}

async function paymentOrder(order, code, wx) {
  check(typeof code === 'string' && code.trim(), LOGIN)
  const session = await request(
    '/sns/jscode2session',
    {
      appid: wx.appid,
      secret: wx.secret,
      js_code: code,
      grant_type: 'authorization_code',
    },
    undefined,
    LOGIN
  )
  check(
    session.openid === order.openid && typeof session.session_key === 'string' && session.session_key,
    LOGIN
  )
  const signData = JSON.stringify({
    offerId: wx.offerId,
    buyQuantity: 1,
    env: order.env,
    currencyType: 'CNY',
    productId: wx.productId,
    goodsPrice: order.amount,
    outTradeNo: order.outTradeNo,
    attach: JSON.stringify({ plan: 'family_year' }),
  })
  return {
    mode: 'short_series_goods',
    signData,
    paySig: sign(wx.appKey, 'requestVirtualPayment&' + signData),
    signature: sign(session.session_key, signData),
  }
}

async function queryWechatOrder(order, wx) {
  const token = await request(
    '/cgi-bin/stable_token',
    {},
    JSON.stringify({
      grant_type: 'client_credential',
      appid: wx.appid,
      secret: wx.secret,
    }),
    UNCONFIRMED
  )
  const access_token = token.access_token
  check(typeof access_token === 'string' && access_token, UNCONFIRMED)
  const path = '/xpay/query_order'
  const body = JSON.stringify({ openid: order.openid, env: order.env, order_id: order.outTradeNo })
  const value = await request(
    path,
    { access_token, pay_sig: sign(wx.appKey, path + '&' + body) },
    body,
    UNCONFIRMED
  )
  const receipt = value.order
  check(value.errcode === 0 && receipt, UNCONFIRMED)
  // WeChat scopes the lookup by openid, but does not normally echo it. env_type is 1/2, not 0/1.
  check(
    receipt.order_id === order.outTradeNo &&
      receipt.env_type === order.env + 1 &&
      [value, receipt].every(
        (item) =>
          (item.openid === undefined || item.openid === order.openid) &&
          (item.env === undefined || item.env === order.env) &&
          (item.appid === undefined || item.appid === order.appid) &&
          (item.productId === undefined || item.productId === order.productId) &&
          (item.product_id === undefined || item.product_id === order.productId)
      ),
    MISMATCH
  )
  if ([2, 3, 4].includes(receipt.status)) {
    check(
      [0, 7].includes(receipt.order_type) &&
        receipt.order_fee === order.amount &&
        receipt.paid_fee === order.amount &&
        (receipt.refund_fee ?? 0) === 0 &&
        (receipt.left_fee === undefined || receipt.left_fee === order.amount),
      MISMATCH
    )
  }
  return { status: receipt.status, access_token }
}

async function notifyDelivered(order, access_token) {
  const body = JSON.stringify({ order_id: order.outTradeNo, env: order.env })
  const result = await request('/xpay/notify_provide_goods', { access_token }, body, '发货确认待重试')
  check(result.errcode === 0, '发货确认待重试')
}

module.exports = {
  PaymentError,
  check,
  config,
  nextYear,
  paymentOrder,
  queryWechatOrder,
  notifyDelivered,
  UNCONFIRMED,
  MISMATCH,
}
