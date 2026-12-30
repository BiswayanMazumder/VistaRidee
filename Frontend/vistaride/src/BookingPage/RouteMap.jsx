import React, { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { apiGet } from '../Components/StateTransfer'

const RouteMap = ({ trip }) => {
  const el = useRef(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let alive = true
    const a = [trip.pickup.lat, trip.pickup.lng]
    const b = [trip.drop.lat, trip.drop.lng]
    const map = L.map(el.current, { scrollWheelZoom: false })
    setReady(false)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap contributors' }).once('load', () => alive && setReady(true)).addTo(map)
    const pin = (text, cls) => L.divIcon({ className: `th-pin ${cls}`, html: text, iconSize: [24, 24] })
    L.marker(a, { icon: pin('A', 'a') }).addTo(map)
    L.marker(b, { icon: pin('B', 'b') }).addTo(map)
    map.fitBounds([a, b], { padding: [36, 36] })
    apiGet(`/api/rides/history/${trip.code}/route`)
      .then((d) => {
        if (!alive) return
        const line = L.polyline(d.points, { color: '#222', weight: 4 }).addTo(map)
        map.fitBounds(line.getBounds(), { padding: [36, 36] })
      })
      .catch(() => {})
    return () => {
      alive = false
      map.remove()
    }
  }, [trip.code])
  return (
    <div className="th-map">
      <div ref={el} className="th-map-canvas" />
      {!ready && <div className="th-sk th-map-cover" />}
      <div className="th-map-stats">{trip.distance_km} km | {trip.duration_min} mins</div>
    </div>
  )
}

export default RouteMap