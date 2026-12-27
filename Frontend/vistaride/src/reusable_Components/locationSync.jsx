import { apiRequest } from "../Components/StateTransfer"


export const MIN_MOVE_M = 30        // smaller moves count as the same location
const KEEP_ALIVE_MS = 60000         // automatic check-in while parked

let state = { last: null, error: '' }
let inFlight = null
const listeners = new Set()

const publish = (patch) => {
  state = { ...state, ...patch }
  listeners.forEach((fn) => fn(state))
}

export const getSync = () => state
export const resetSync = () => publish({ last: null, error: '' })
export const subscribeSync = (fn) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export const distanceMeters = (a, b) => {
  const rad = (d) => (d * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 12742000 * Math.asin(Math.sqrt(h))
}

export const shareLocation = async (coords, { keepAlive = false } = {}) => {
  while (inFlight) await inFlight

  const { latitude: lat, longitude: lng, heading, speed } = coords
  const { last } = state
  const same = last && distanceMeters(last, { lat, lng }) < MIN_MOVE_M
  const due = keepAlive && last && Date.now() - last.at >= KEEP_ALIVE_MS
  if (same && !due) {
    publish({ error: '' })
    return 'unchanged'
  }

  inFlight = (async () => {
    try {
      const res = await apiRequest('/api/driver/heartbeat', {
        method: 'POST',
        body: {
          lat,
          lng,
          heading: Number.isFinite(heading) ? heading : null,
          speed: Number.isFinite(speed) ? speed : null,
        },
      })
      if (!res || res.ok === false) throw new Error((res && res.error) || 'The server did not accept it.')
      publish({ last: { lat, lng, at: Date.now() }, error: '' })
      return 'sent'
    } catch (e) {
      publish({ error: e.message || 'Check your connection and try again.' })
      return 'failed'
    } finally {
      inFlight = null
    }
  })()

  return inFlight
}