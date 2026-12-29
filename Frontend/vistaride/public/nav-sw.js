self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {}
  event.waitUntil(
    (async () => {
      const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      tabs.forEach((tab) => tab.postMessage({ type: 'trip-changed' }))
      await self.registration.showNotification(data.title || 'Trip updated', {
        body: data.body,
        data: { url: data.url },
        tag: 'trip-location',
        renotify: true,
        requireInteraction: true,
        vibrate: [300, 100, 300, 100, 300],
      })
    })()
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = event.notification.data && event.notification.data.url
  event.waitUntil(
    (async () => {
      if (url) return self.clients.openWindow(url)
      const [client] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      return client ? client.focus() : self.clients.openWindow('/')
    })()
  )
})