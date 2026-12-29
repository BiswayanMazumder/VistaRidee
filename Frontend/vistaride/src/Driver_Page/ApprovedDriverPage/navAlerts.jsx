import { apiRequest } from '../../Components/StateTransfer'

const toBytes = (value) => {
  const base = (value + '='.repeat((4 - (value.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(base), (c) => c.charCodeAt(0))
}

export const enableNavAlerts = async () => {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      return 'unsupported'
    }
    if ((await Notification.requestPermission()) !== 'granted') return 'blocked'
    await navigator.serviceWorker.register('/nav-sw.js')
    const registration = await navigator.serviceWorker.ready
    const res = await apiRequest('/api/driver/push/key')
    if (!res || !res.key) throw new Error('No push key from server')
    const options = { userVisibleOnly: true, applicationServerKey: toBytes(res.key) }
    let subscription
    try {
      subscription = await registration.pushManager.subscribe(options)
    } catch (e) {
      // an old subscription with a different key blocks a new one
      const old = await registration.pushManager.getSubscription()
      if (!old) throw e
      await old.unsubscribe()
      subscription = await registration.pushManager.subscribe(options)
    }
    const saved = await apiRequest('/api/driver/push/subscribe', {
      method: 'POST',
      body: { subscription: subscription.toJSON() },
    })
    if (!saved || saved.ok === false) throw new Error('Could not save subscription')
    return 'on'
  } catch (e) {
    console.error('Navigation alerts unavailable:', e)
    return 'error'
  }
}

let mapsTab = null

export const openMapsTab = (url) => {
  mapsTab = window.open(url, 'vistaride-nav')
}

export const redirectMapsTab = (url) => {
  if (mapsTab && !mapsTab.closed) mapsTab.location.href = url
}