declare const CLOUD_ENV: string,
  OPERATOR: string,
  CONTACT: string,
  HOME_LINK: string,
  VOICE_PLUGIN: string
declare function requirePlugin(name: string): {
  textToSpeech(options: {
    lang: string
    tts: boolean
    content: string
    success(res: { filename: string }): void
    fail(): void
  }): void
}
declare const wx: {
  requestVirtualPayment?: (
    data: Record<string, unknown> & { success(): void; fail(error: { errMsg: string }): void }
  ) => void
}
