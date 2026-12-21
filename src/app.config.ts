const version = process.env.TARO_APP_WECHAT_SI_VERSION
export default {
  pages: ['pages/index/index', 'pages/privacy/index', 'pages/terms/index'],
  window: {
    navigationBarTitleText: '安心相册',
    navigationBarBackgroundColor: '#fff8eb',
    navigationBarTextStyle: 'black',
    backgroundColor: '#fff8eb',
  },
  permission: { 'scope.record': { desc: '用于录制家庭语音留言和照片讲解' } },
  ...(version ? { plugins: { WechatSI: { version, provider: 'wx069ba97219f66d99' } } } : {}),
  lazyCodeLoading: 'requiredComponents',
}
