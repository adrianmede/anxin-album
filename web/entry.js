(() => {
  'use strict'

  const button = document.getElementById('open')
  const status = document.getElementById('status')
  const config = window.ANXIN_ENTRY
  // Only accept the opaque ticket returned by WeChat's generateScheme API.
  // Never take a destination from the URL, storage, or a message.
  if (!config || config.published !== true || typeof config.scheme !== 'string' ||
      !/^weixin:\/\/dl\/business\/\?t=[a-zA-Z0-9_-]{6,256}$/.test(config.scheme)) return

  const scheme = config.scheme
  function refresh() {
    button.disabled = !navigator.onLine
    status.textContent = button.disabled ? '网络不好，等一下再点' : '弹出提示时，请点「打开」'
  }

  button.addEventListener('click', event => {
    if (!event.isTrusted || button.disabled) return
    if (!navigator.onLine) return refresh()
    // Keep the original tap's user activation. Do not open on load or a timer.
    window.location.assign(scheme)
  })
  window.addEventListener('online', refresh)
  window.addEventListener('offline', refresh)
  window.addEventListener('pageshow', refresh)
  refresh()
})()
