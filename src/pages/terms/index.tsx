import { View } from '@tarojs/components'
export default function Terms() {
  return (
    <View className='page article'>
      <View className='title'>用户协议</View>
      <View>
        安心相册是家庭相册与提醒工具。运营主体为 {OPERATOR || '尚未配置，暂不对外开放'}。联系方式为{' '}
        {CONTACT || '尚未配置'}。
      </View>
      <View>
        请仅邀请真实家人，确保上传的内容和联系方式已经取得授权，不得侵犯他人权益。家庭管理员可移除成员、解绑老人或删除家庭，删除前请自行保存需要保留的内容。
      </View>
      <View>
        提醒内容由家人设置，本工具不提供医疗建议。小程序在前台时可震动、播报。关闭后仅可在授权范围内发送微信订阅消息，授权一次发送一条。网络、设备和微信设置都会影响送达，请勿用于紧急救助或替代照护。
      </View>
      <View>
        老人免费使用。启用年费后，子女可按页面明示的价格为当前家庭购买一年权益，不自动续费。请先核对家庭和价格。若出现扣款异常，请先恢复购买，再凭订单联系运营者核对或申请售后。
      </View>
    </View>
  )
}
