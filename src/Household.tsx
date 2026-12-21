import { useState } from 'react'
import { Button, Image, Input, Navigator, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import qrcode from 'qrcode-generator'
import { buy, confirmAction, family, Notice, restore, subscribe } from './api'
import { dateTime, inviteCode } from './domain'
import type { Props, Run } from './domain'

export function Welcome({
  run,
  busy,
  initial,
  role,
}: {
  run: Run
  busy: boolean
  initial: string
  role: string
}) {
  const [mode, switchTo] = useState(initial ? 'join' : 'first')
  const [name, setName] = useState('')
  const [code, setCode] = useState(initial)
  const [elder, setElder] = useState(role === 'elder')
  const scan = async () => {
    try {
      const response = await Taro.scanCode({ scanType: ['qrCode'] })
      const value = inviteCode(response.result)
      if (!value) {
        void Taro.showToast({ title: '请扫描家庭绑定码', icon: 'none' })
        return
      }
      setElder(response.result.startsWith('ANXIN:'))
      setCode(value)
      switchTo('join')
    } catch (err) {
      if (!/cancel/.test(String((err as { errMsg: string }).errMsg)))
        void Taro.showToast({ title: '请允许使用相机', icon: 'none' })
    }
  }
  return (
    <View className='welcome'>
      <Image className='welcomePic' src='/assets/welcome.png' mode='aspectFit' />
      <View className='title'>
        {mode === 'first'
          ? '把家人的日常放在一起'
          : mode === 'create'
          ? '创建家庭'
          : elder
          ? '绑定家人的相册'
          : '加入家庭'}
      </View>
      <Text className='hint'>和家人分享照片、设置提醒、听语音留言</Text>
      <View className='panel'>
        {mode === 'first' ? (
          <>
            <Button disabled={busy} onClick={() => switchTo('create')}>
              我是子女，创建家庭
            </Button>
            <Button className='soft' onClick={scan}>
              扫描家庭绑定码
            </Button>
            <Button className='link' onClick={() => switchTo('join')}>
              我有邀请码
            </Button>
          </>
        ) : (
          <>
            {mode === 'join' && !elder && (
              <Input
                className='field'
                placeholder='输入家人给的邀请码'
                value={code}
                onInput={(e) => setCode(e.detail.value)}
              />
            )}
            {!elder && (
              <Input
                className='field'
                maxlength={20}
                placeholder={mode === 'create' ? '家人怎么称呼你？' : '你的称呼（老人绑定留空）'}
                value={name}
                onInput={(e) => setName(e.detail.value)}
              />
            )}
            <Text className='hint'>仅接受家人邀请，加入后家人可查看共享资料。</Text>
            <Button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  if (mode === 'join' && !inviteCode(code)) throw new Notice('请核对邀请码')
                  return mode === 'create'
                    ? family('create', { name: name.trim() })
                    : family('join', { code: inviteCode(code), name: name.trim() })
                })
              }
            >
              {mode === 'create' ? '同意并创建' : '同意并加入'}
            </Button>
            <Button
              className='link'
              onClick={() => {
                switchTo('first')
                setElder(false)
                setCode('')
              }}
            >
              返回
            </Button>
          </>
        )}
        <LegalLinks />
      </View>
    </View>
  )
}
export const LegalLinks = () => (
  <View className='legal'>
    <Navigator url='/pages/privacy/index'>隐私政策</Navigator>
    <Navigator url='/pages/terms/index'>用户协议</Navigator>
  </View>
)

type Invite = { code: string; expiresAt: number; role: string }
function qrImage(data: string) {
  const code = qrcode(0, 'M')
  code.addData(data)
  code.make()
  return code.createDataURL(8, 32)
}
export function Household({ data, run, busy }: Props) {
  const [role, setRole] = useState('elder')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [invitation, show] = useState<Invite>()
  const admin = data.me.role === 'admin'
  const invite = () =>
    run(async () => {
      const issued = await family<Invite>('invite', { role, name: name.trim(), phone: phone.trim() })
      show({ ...issued, role })
      setPhone('')
      setName('')
    })
  return (
    <View>
      <View className='panel'>
        <View className='heading'>家庭成员</View>
        {data.members.map((person) => (
          <View className='line divided' key={person.id}>
            <View>
              <Text>{person.name}</Text>
              <Text className='hint'>
                {person.role === 'elder' ? '老人' : person.role === 'admin' ? '管理员' : '子女'}
                {person.active === false ? ' · 暂停使用' : ''}
              </Text>
            </View>
            {admin && person.id !== data.me.id && (
              <Button
                className='danger'
                disabled={busy}
                onClick={() =>
                  confirmAction(
                    '确认移除' + person.name + '？',
                    '该成员将失去访问权限，相关的私人资料和文件将按规则删除。',
                    () => run(() => family('remove', { memberId: person.id }))
                  )
                }
              >
                {person.role === 'elder' ? '解绑' : '移除'}
              </Button>
            )}
          </View>
        ))}
        {admin && (
          <>
            <View className='pair'>
              {['elder', 'child'].map((r) => (
                <Button
                  key={r}
                  className={role === r ? '' : 'soft'}
                  onClick={() => {
                    setRole(r)
                    show(undefined)
                    setPhone('')
                    setName('')
                  }}
                >
                  {r === 'elder' ? '绑定老人' : '邀请子女'}
                </Button>
              ))}
            </View>
            {role === 'elder' && (
              <>
                <Input
                  value={name}
                  maxlength={20}
                  className='field'
                  placeholder='老人的称呼'
                  onInput={(e) => setName(e.detail.value)}
                />
                <Input
                  value={phone}
                  type='number'
                  maxlength={11}
                  className='field'
                  placeholder='老人的手机号，供家人拨号'
                  onInput={(e) => setPhone(e.detail.value)}
                />
              </>
            )}
            <Button disabled={busy} onClick={invite}>
              生成一次性邀请
            </Button>
            {invitation && (
              <View className='center'>
                <Image
                  className='qr'
                  src={qrImage((invitation.role === 'elder' ? 'ANXIN:' : '') + invitation.code)}
                />
                <View className='heading'>{invitation.code}</View>
                <Text className='hint'>
                  请用对方手机打开安心相册扫码，或点邀请卡加入。有效至 {dateTime(invitation.expiresAt)}
                  ，请勿公开。
                </Text>
                <View className='pair'>
                  <Button
                    className='soft'
                    onClick={() => Taro.setClipboardData({ data: invitation.code })}
                  >
                    复制邀请码
                  </Button>
                  <Button
                    openType='share'
                    data-code={invitation.code}
                    data-role={invitation.role}
                    data-expiry={invitation.expiresAt}
                  >
                    发送邀请卡
                  </Button>
                </View>
              </View>
            )}
          </>
        )}
      </View>
      <View className='panel'>
        <View className='heading'>未确认时提醒我</View>
        <Text className='hint'>
          老人超时 {data.overdueMinutes} 分钟还未确认时，可给子女发微信通知。一次授权仅发一条，预计还可发{' '}
          {data.me.subscriptions} 条。
        </Text>
        {data.templateId ? (
          <Button
            className='soft'
            disabled={busy}
            onClick={() =>
              run(async () => ((await subscribe(data.templateId)) ? '已订阅一次' : '未授权通知'))
            }
          >
            订阅一次超时通知
          </Button>
        ) : (
          <Text>子女通知模板尚未配置</Text>
        )}
      </View>
      <View className='panel'>
        <View className='heading'>家庭权益</View>
        {data.paywall ? (
          <>
            <Text className='hint'>
              免费版可管理 1 位老人，每天可发 {data.freeVoiceDaily}{' '}
              条留言。年费版支持多位老人和子女，语音留言不限量。
            </Text>
            {data.paidUntil > 0 && <Text>到期时间 {dateTime(data.paidUntil)}</Text>}
            {data.sandbox && <View className='warn'>当前为微信支付沙箱，测试权益仅在沙箱有效。</View>}
            <Button disabled={busy} onClick={() => run(() => buy(data.sandbox, data.priceYear))}>
              {data.priceYear > 0 ? '家庭年费 ¥' + (data.priceYear / 100).toFixed(2) : '支付未配置'}
            </Button>
            <Button className='link' disabled={busy} onClick={() => run(restore)}>
              已付款未到账？恢复购买
            </Button>
          </>
        ) : (
          <Text className='hint'>当前未开启收费，所有家庭功能均可使用。</Text>
        )}
      </View>
      <View className='panel'>
        <View className='heading'>家人操作记录</View>
        {data.logs.map((log, i) => (
          <View className='divided' key={i}>
            <Text>
              {log.by} · {log.text}
            </Text>
            <Text className='hint'>{dateTime(log.createdAt)}</Text>
          </View>
        ))}
      </View>
      <LegalLinks />
      {admin && (
        <Button
          className='danger'
          disabled={busy}
          onClick={() =>
            confirmAction('删除整个家庭？', '全家将被解绑，照片、提醒和留言会删除，无法恢复。', () =>
              run(() => family('deleteFamily'))
            )
          }
        >
          删除家庭
        </Button>
      )}
    </View>
  )
}
