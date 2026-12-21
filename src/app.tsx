import { PropsWithChildren } from 'react'
import Taro, { useLaunch } from '@tarojs/taro'
import './app.scss'
export default function App({ children }: PropsWithChildren) {
  useLaunch(() => Taro.cloud.init(CLOUD_ENV ? { env: CLOUD_ENV } : {}))
  return children
}
