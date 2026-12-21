const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

// Load the same client modules as the mini program, substituting only the native bridge.
function fixture() {
  const taro = { login: async () => ({ code: 'test' }), cloud: {} }
  const wx = {}
  const external = {
    '@tarojs/taro': { default: taro, useDidHide: () => {}, useDidShow: () => {} },
    '@tarojs/components': { View: 'div', Text: 'span', Button: 'button', Image: 'img' },
    './sound': { RecordButton: 'button', quiet: () => {} },
  }
  function load(file) {
    const name = require.resolve('../src/' + file)
    const { outputText } = ts.transpileModule(fs.readFileSync(name, 'utf8'), {
      fileName: name,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2019,
        jsx: ts.JsxEmit.ReactJSX,
      },
    })
    const exports = {}
    vm.compileFunction(outputText, ['require', 'exports', 'wx', 'VOICE_PLUGIN'], { filename: name })(
      (id) => external[id] || require(id),
      exports,
      wx,
      ''
    )
    return exports
  }
  const domain = (external['./domain'] = load('domain.ts'))
  const api = (external['./api'] = load('api.ts'))
  return { taro, wx, api, domain, load }
}

test('elder home renders only the three actions, without member or billing controls', () => {
  const { load } = fixture()
  const { Elder } = load('Elder.tsx')
  const data = { members: [], photos: [], me: { role: 'elder', active: true }, today: [] }
  const markup = renderToStaticMarkup(React.createElement(Elder, { data, visible: true }))
  assert.equal((markup.match(/<button/g) || []).length, 3)
  for (const title of ['看照片', '今天的事', '给孩子说话']) assert.ok(markup.includes(title))
  assert.doesNotMatch(markup, /支付|订阅|删除|收费|设置|年费/)
})

test('binding codes are validated and due announcements do not repeat on refresh', () => {
  const { domain } = fixture()
  assert.equal(domain.inviteCode('ANXIN:0123-4567-89ab-cdef'), '0123456789ABCDEF')
  assert.equal(domain.inviteCode('https://example.invalid'), '')
  const now = Date.now()
  const reminder = { id: 'one', dueAt: now, status: 'pending' }
  const list = [
    reminder,
    { ...reminder, dueAt: now + 100 },
    { ...reminder, dueAt: now - 90001 },
    { ...reminder, status: 'done' },
  ]
  assert.deepEqual(domain.dueNow(list, now, new Set()), [reminder])
  assert.equal(domain.dueNow(list, now, new Set(['one:' + now])).length, 0)
})

test('only an explicit subscription acceptance triggers a single service call', async () => {
  const { api, taro } = fixture()
  const sent = []
  taro.cloud.callFunction = async ({ data }) => {
    sent.push(data)
    return { result: { ok: true } }
  }
  taro.requestSubscribeMessage = async () => ({ a: 'reject' })
  assert.equal(await api.subscribe('a'), false)
  assert.equal(await api.subscribe(''), false)
  taro.requestSubscribeMessage = async () => ({ a: 'accept' })
  assert.equal(await api.subscribe('a'), true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].templateId, 'a')
  assert.equal(sent[0].action, 'subscribe')
  assert.match(sent[0].requestId, /^[a-z0-9-]+$/)
})

test('safety checks compare displayed price and environment before invoking WeChat', async () => {
  const { api, taro, wx } = fixture()
  let calls = 0
  wx.requestVirtualPayment = ({ success }) => {
    calls++
    success()
  }
  taro.cloud.callFunction = async ({ data }) => ({
    result:
      data.action === 'create'
        ? {
            ok: true,
            outTradeNo: 'o',
            paymentOrder: {
              mode: 'short_series_goods',
              signData: JSON.stringify({ env: 1, goodsPrice: 700, outTradeNo: 'o' }),
            },
          }
        : { ok: true, paid: true, deliveryPending: false },
  })
  await assert.rejects(api.buy(false, 700), /环境或价格/)
  await assert.rejects(api.buy(true, 600), /环境或价格/)
  await assert.rejects(api.buy(true, 0), /支付未配置/)
  assert.equal(calls, 0)
  assert.match(await api.buy(true, 700), /到账/)
  assert.equal(calls, 1)
})

test('a failed stageUpload removes the uploaded object before showing the error', async () => {
  const { api, taro } = fixture()
  const removed = []
  taro.cloud.uploadFile = async ({ cloudPath }) => ({ fileID: cloudPath })
  taro.cloud.callFunction = async () => ({ result: { ok: false, error: '无法登记' } })
  taro.cloud.deleteFile = async ({ fileList }) => {
    removed.push(...fileList)
    return { fileList: [{ fileID: fileList[0], status: 0 }] }
  }
  await assert.rejects(api.upload('mine/', 'voice', true), /无法登记/)
  assert.equal(removed.length, 1)
  assert.match(removed[0], /^mine\/[a-z0-9-]+\.mp3$/)
})
