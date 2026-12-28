const RAD = Math.PI / 180
const MIN_MOVE_M = 8
const ROAD_MIN_M = 40
const TELEPORT_M = 1500

export const AUTO_ICON =
  'data:image/svg+xml;charset=UTF-8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">' +
      '<rect x="21" y="3" width="6" height="9" rx="3" fill="#111"/>' +
      '<rect x="9" y="30" width="6" height="11" rx="3" fill="#111"/>' +
      '<rect x="33" y="30" width="6" height="11" rx="3" fill="#111"/>' +
      '<path d="M18 8Q24 4 30 8L36 22V41Q36 44 33 44H15Q12 44 12 41V22Z" fill="#1f8f4a"/>' +
      '<path d="M18 14Q24 11 30 14L32 20H16Z" fill="#cfe8ff"/>' +
      '<rect x="14" y="22" width="20" height="19" rx="4" fill="#ffd21f"/>' +
      '</svg>'
  )

const meters = (a, b) => {
  const y = (b.lat - a.lat) * 111320
  const x = (b.lng - a.lng) * 111320 * Math.cos(a.lat * RAD)
  return Math.hypot(x, y)
}

const bearing = (a, b) => {
  const dLng = (b.lng - a.lng) * RAD
  const y = Math.sin(dLng) * Math.cos(b.lat * RAD)
  const x =
    Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) -
    Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos(dLng)
  return (Math.atan2(y, x) / RAD + 360) % 360
}

const roadPath = async (from, to) => {
  const straight = meters(from, to)
  if (straight < ROAD_MIN_M) return [to]
  try {
    const g = window.google.maps
    const res = await new g.DirectionsService().route({
      origin: from,
      destination: to,
      travelMode: g.TravelMode.DRIVING,
    })
    const route = res.routes[0]
    // a long detour usually means GPS noise on a one-way road
    if (route.legs[0].distance.value > straight * 2.5 + 100) return [to]
    return route.overview_path.map((p) => p.toJSON())
  } catch (e) {
    return [to]
  }
}

export const createMover = (start, startHeading, onFrame) => {
  let pos = start
  let tail = start
  let target = start
  let heading = startHeading
  let queue = []
  let speed = 0
  let frame = null
  let last = 0
  let changedAt = Date.now()
  let chain = Promise.resolve()
  let generation = 0
  let stopped = false

  const tick = (now) => {
    let step = speed * Math.max(now - last, 0)
    last = now
    while (queue.length && step > 0) {
      const next = queue[0]
      const d = meters(pos, next)
      if (d > 1) heading += ((((bearing(pos, next) - heading) % 360) + 540) % 360) - 180
      if (d <= step) {
        pos = next
        step -= d
        queue.shift()
      } else {
        const t = step / d
        pos = { lat: pos.lat + (next.lat - pos.lat) * t, lng: pos.lng + (next.lng - pos.lng) * t }
        step = 0
      }
    }
    onFrame(pos, heading)
    frame = queue.length ? requestAnimationFrame(tick) : null
  }

  const follow = (points, duration) => {
    queue.push(...points)
    let total = 0
    let from = pos
    queue.forEach((p) => {
      total += meters(from, p)
      from = p
    })
    speed = total / duration
    if (!frame) {
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }
  }

  return {
    moveTo(next) {
      const moved = meters(target, next)
      if (moved < MIN_MOVE_M) return
      const now = Date.now()
      const duration = Math.min(Math.max(now - changedAt, 3000), 20000)
      changedAt = now
      target = next
      if (moved > TELEPORT_M) {
        generation += 1
        cancelAnimationFrame(frame)
        frame = null
        queue = []
        pos = next
        tail = next
        onFrame(pos, heading)
        return
      }
      const mine = generation
      chain = chain.then(async () => {
        const points = await roadPath(tail, next)
        if (stopped || mine !== generation) return
        tail = points[points.length - 1]
        follow(points, duration)
      })
    },
    stop() {
      stopped = true
      cancelAnimationFrame(frame)
    },
  }
}