import Taro from '@tarojs/taro'
import { newId } from './domain'
import type { Payload } from './domain'

export class Notice extends Error {}
export const network = '网络不好，等一下再点'
export function describe(error: unknown) {
  return error instanceof Notice ? error.message : network
}
async function request<T>(name: string, action: string, data: Payload = {}) {
  const { result } = await Taro.cloud.callFunction({ name, data: { ...data, action } })
  if (!result || typeof result !== 'object') throw new Error()
  if (result.ok !== true) throw new Notice(result.error || '操作未完成，请稍后再试')
  return result as T
}
export const family = <T = { cleanupPending?: boolean }>(action: string, data?: Payload) =>
  request<T>('family', action, data)

export async function upload(prefix: string, path: string, audio = false) {
  const ext = audio ? 'mp3' : (/\.(png|jpeg|webp)$/i.exec(path)?.[1] || 'jpg').toLowerCase()
  const { fileID } = await Taro.cloud.uploadFile({
    cloudPath: prefix + newId() + '.' + ext,
    filePath: path,
  })
  try {
    await family('stageUpload', { fileID })
    return fileID
  } catch (error) {
    const deleted = await Taro.cloud.deleteFile({ fileList: [fileID] }).catch(() => null)
    if (!deleted || ![0, -503003].includes(deleted.fileList[0]?.status)) {
      throw new Notice('上传中断，临时文件删除未确认，请联系管理员')
    }
    throw error
  }
}

export async function permission(templateId: string) {
  if (!templateId) return ''
  const requestId = newId()
  const reply = await Taro.requestSubscribeMessage({
    tmplIds: [templateId],
  } as Taro.requestSubscribeMessage.Option)
  return (reply as unknown as Record<string, string>)[templateId] === 'accept' ? requestId : ''
}
export async function subscribe(templateId: string) {
  const requestId = await permission(templateId)
  if (!requestId) return false
  await family('subscribe', { templateId, requestId })
  return true
}
type Order = { outTradeNo: string; paymentOrder: { mode: string; signData: string } }
type Receipt = { paid: boolean; deliveryPending: boolean }
async function query(outTradeNo: string) {
  const result = await request<Receipt>('payment', 'query', { outTradeNo })
  if (!result.paid) throw new Notice('付款尚未确认，请稍后恢复购买')
  return result
}
export async function buy(sandbox: boolean, price: number) {
  if (!price) throw new Notice('支付未配置')
  const { code } = await Taro.login()
  const order = await request<Order>('payment', 'create', { code })
  const pay = wx.requestVirtualPayment
  if (!pay || order.paymentOrder?.mode !== 'short_series_goods')
    throw new Notice('当前微信版本或设备不支持虚拟支付')
  const signed = JSON.parse(order.paymentOrder.signData)
  if (
    signed.env !== Number(sandbox) ||
    signed.goodsPrice !== price ||
    signed.outTradeNo !== order.outTradeNo
  ) {
    throw new Notice('支付环境或价格有变化，请刷新并核对配置')
  }
  await new Promise<void>((resolve, reject) =>
    pay({
      ...order.paymentOrder,
      success: resolve,
      fail: (e) =>
        reject(new Notice(/cancel/i.test(e.errMsg) ? '已取消支付' : '支付未确认，如已扣款请恢复购买')),
    })
  )
  try {
    const result = await query(order.outTradeNo)
    return result.deliveryPending ? '权益已到账，请点恢复购买重试发货通知' : '家庭年费已到账'
  } catch {
    throw new Notice('付款未确认，请点恢复购买，切勿重复付款')
  }
}
export async function restore() {
  const { orders } = await request<{ orders: { outTradeNo: string }[] }>('payment', 'pending')
  let confirmed = 0,
    pending = 0
  for (const order of orders) {
    try {
      const receipt = await query(order.outTradeNo)
      confirmed++
      if (receipt.deliveryPending) pending++
    } catch {
      pending++
    }
  }
  return orders.length
    ? '确认 ' +
        confirmed +
        ' 笔，待核对或补发 ' +
        pending +
        ' 笔' +
        (orders.length === 10 ? '，再次点击查询其余订单' : '')
    : '没有待恢复的订单'
}
export async function confirmAction(title: string, content: string, task: () => void) {
  const reply = await Taro.showModal({ title, content, confirmText: '确认', confirmColor: '#ad351b' })
  if (reply.confirm) task()
}
