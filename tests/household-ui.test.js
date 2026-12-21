const fs = require('node:fs'),
  vm = require('node:vm'),
  ts = require('typescript'),
  assert = require('node:assert/strict'),
  path = require('node:path')
const test = require('node:test')
const { JSDOM } = require('jsdom')
const { fixture } = require('./family-fixture')
const backend = fixture()
const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.invalid/' })
global.window = dom.window
global.document = window.document
if (!global.navigator) global.navigator = window.navigator
global.IS_REACT_ACT_ENVIRONMENT = true
const React = require('react'),
  { createRoot } = require('react-dom/client'),
  { act, Simulate } = require('react-dom/test-utils')
const native =
  (tag) =>
  ({ onClick, children, className, src, value, disabled, placeholder, onInput }) =>
    React.createElement(
      tag,
      {
        onClick,
        className,
        src,
        value,
        disabled,
        placeholder,
        onChange: onInput ? (e) => onInput({ detail: { value: e.target.value } }) : undefined,
      },
      children
    )
const kit = {
  Button: native('button'),
  Input: native('input'),
  Text: native('span'),
  Image: native('img'),
  View: native('div'),
  Picker: native('div'),
  Navigator: native('a'),
}
let id = 'admin',
  link = {},
  share = () => {},
  phone,
  renew = 0
const taro = {
  cloud: { callFunction: async ({ data }) => ({ result: await backend.call(id, data.action, data) }) },
  requestSubscribeMessage: async ({ tmplIds }) => {
    renew++
    return { [tmplIds[0]]: 'accept' }
  },
  makePhoneCall: async ({ phoneNumber }) => (phone = phoneNumber),
  vibrateLong: async () => {},
  createInnerAudioContext: () => ({ onError() {}, onEnded() {}, play() {}, destroy() {} }),
}
const mods = {
  '@tarojs/components': kit,
  '@tarojs/taro': {
    default: taro,
    useLoad: (cb) =>
      React.useEffect(() => {
        cb(link)
      }, []),
    useDidShow: (cb) =>
      React.useEffect(() => {
        cb()
      }, []),
    useDidHide: () => {},
    useShareAppMessage: (cb) => {
      share = cb
    },
  },
}
function compile(file) {
  if (mods[file]) return mods[file]
  const full = path.resolve(__dirname, '..', file)
  if (!fs.existsSync(full)) return require(file)
  const res = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
    fileName: full,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2019,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  })
  const exports = {}
  vm.compileFunction(res.outputText, ['require', 'exports', 'VOICE_PLUGIN', 'HOME_LINK'])(
    (name) => {
      if (name[0] === '.') {
        const base = path.resolve(path.dirname(full), name)
        return compile(base + (fs.existsSync(base + '.ts') ? '.ts' : '.tsx'))
      }
      if (mods[name]) return { ...mods[name], __esModule: true }
      return require(name)
    },
    exports,
    '',
    ''
  )
  return (mods[file] = exports)
}
const Index = compile('src/pages/index/index.tsx').default
const root = createRoot(document.querySelector('#root'))
const click = async (text) => {
  const btn = [...document.querySelectorAll('button')].find((el) => el.textContent === text)
  assert.ok(btn && !btn.disabled, 'no ' + text + document.body.textContent)
  await act(async () => Simulate.click(btn))
}
const input = async (index, value) =>
  act(async () => Simulate.change(document.querySelectorAll('input')[index], { target: { value } }))
let key = 0
const visit = async (who, params = {}) => {
  id = who
  link = params
  await act(async () => root.render(React.createElement(Index, { key: ++key })))
}
test('two roles share one family from QR invitation through phone follow-up and renewal', async (t) => {
  t.after(async () => {
    await act(async () => root.unmount())
    window.close()
  })
  await visit('admin')
  await click('我是子女，创建家庭')
  await input(0, '大姐')
  await click('同意并创建')
  await click('家庭')
  await input(0, '妈妈')
  await input(1, '13800000000')
  await click('生成一次性邀请')
  const code = (document.body.textContent.match(/[A-F0-9]{16}/) || [])[0]
  assert.ok(code, document.body.textContent)
  assert.ok(document.querySelector('img.qr').src.startsWith('data:image/'))
  assert.equal(share({ from: 'menu' }).path, '/pages/index/index')
  await visit('parent', { code, role: 'elder' })
  await click('同意并加入')
  assert.equal(document.querySelectorAll('button').length, 3)
  await visit('admin')
  await click('提醒')
  await click('＋ 新建提醒')
  await input(0, '喝水')
  await click('保存')
  assert.equal((await backend.state('admin')).today.length, 1)
  await click('概览')
  await click('给妈妈打电话')
  assert.equal(phone, '13800000000')
  await click('没接通')
  assert.equal((await backend.state('admin')).today[0].callResult, 'missed')
  await visit('parent')
  await click('今天的事')
  await click('知道了，做完了')
  assert.equal(renew, 1)
  const report = await backend.state('admin')
  assert.equal(report.today[0].status, 'done')
  assert.equal(report.members.find((m) => m.role === 'elder').subscriptions, 1)
  await visit('admin')
  assert.ok(document.body.textContent.includes('已完成 1'))
})
