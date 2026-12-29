import { useEffect, useState } from 'react'
import { apiPost } from '../Components/StateTransfer'

const connect = (ticketPath, onMessage) => {
  let ws = null
  let timer = null
  let stopped = false
  let tries = 0

  const retry = () => {
    if (!stopped) timer = setTimeout(open, Math.min(1000 * 2 ** tries++, 10000))
  }

  const open = async () => {
    try {
      const { ticket, ws_url } = await apiPost(ticketPath, {})
      if (stopped) return
      if (!ticket || !ws_url) {
        retry()
        return
      }
      ws = new WebSocket(ws_url)
      ws.onopen = () => {
        tries = 0
        ws.send(JSON.stringify({ ticket }))
      }
      ws.onmessage = (e) => {
        try {
          if (onMessage) onMessage(JSON.parse(e.data))
        } catch (err) { /* ignore bad frames */ }
      }
      ws.onerror = () => ws && ws.close()
      ws.onclose = retry
    } catch (err) {
      retry()
    }
  }

  open()

  return {
    send: (data) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return false
      ws.send(JSON.stringify(data))
      return true
    },
    close: () => {
      stopped = true
      clearTimeout(timer)
      if (ws) ws.close()
    },
  }
}

export const useDriverLocationSender = (enabled) => {
  useEffect(() => {
    if (!enabled || !navigator.geolocation) return undefined
    const conn = connect('/api/live/driver/ticket')
    let latest = null
    let sentKey = ''
    let sentAt = 0

    const watch = navigator.geolocation.watchPosition(
      ({ coords }) => {
        latest = { lat: coords.latitude, lng: coords.longitude, heading: coords.heading, speed: coords.speed }
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
    )

    const timer = setInterval(() => {
      if (!latest) return
      const key = `${latest.lat},${latest.lng}`
      if (key === sentKey && Date.now() - sentAt < 5000) return
      if (conn.send(latest)) {
        sentKey = key
        sentAt = Date.now()
      }
    }, 1000)

    return () => {
      navigator.geolocation.clearWatch(watch)
      clearInterval(timer)
      conn.close()
    }
  }, [enabled])
}

export const useLiveDriver = (tripCode, active) => {
  const [loc, setLoc] = useState(null)
  useEffect(() => {
    setLoc(null)
    if (!tripCode || !active) return undefined
    const conn = connect(`/api/live/rider/${tripCode}/ticket`, (m) => {
      if (m.type === 'loc') setLoc(m)
    })
    return conn.close
  }, [tripCode, active])
  return loc
}