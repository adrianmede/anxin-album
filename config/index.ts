import { defineConfig } from '@tarojs/cli'
const pub = (name: string) => JSON.stringify(process.env['TARO_APP_' + name] || '')
export default defineConfig({
  projectName: 'anxin-album',
  date: '2026-12-21',
  designWidth: 750,
  deviceRatio: { 640: 2.34 / 2, 750: 1, 828: 1.81 / 2 },
  sourceRoot: 'src',
  outputRoot: 'dist',
  framework: 'react',
  plugins: ['@tarojs/plugin-framework-react'],
  compiler: 'webpack5',
  defineConstants: {
    CLOUD_ENV: pub('CLOUD_ENV_ID'),
    OPERATOR: pub('OPERATOR'),
    CONTACT: pub('CONTACT'),
    HOME_LINK: pub('HOME_URL'),
    VOICE_PLUGIN: pub('WECHAT_SI_VERSION'),
  },
  copy: { options: {}, patterns: [{ from: 'src/assets', to: 'dist/assets' }] },
  mini: { postcss: { pxtransform: { enable: true }, cssModules: { enable: false } } },
})
