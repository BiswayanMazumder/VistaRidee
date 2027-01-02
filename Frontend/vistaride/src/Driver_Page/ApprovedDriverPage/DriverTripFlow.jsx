import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { apiRequest } from '../../Components/StateTransfer'
import TripChat from '../../reusable_Components/TripChat'
import CashBadge from '../../reusable_Components/CashBadge'
import { enableNavAlerts, openMapsTab, redirectMapsTab } from './navAlerts'
import { useDriverLocationSender } from '../../reusable_Components/liveLocation'

const api = async (path, options) => {
  const res = await apiRequest(path, options)
  if (!res || res.ok === false) throw new Error((res && res.error) || 'Something went wrong. Please try again.')
  return res
}

const money = (v) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(v) || 0)

const fmtDist = (m) =>
  m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`

const initial = (name) => String(name || 'R').trim().slice(0, 1).toUpperCase()

const instruction = (steps) => {
  if (!steps || !steps.length) return ''
  const next = steps[1] || steps[0]
  const m = next.maneuver || {}
  const road = next.name ? ` onto ${next.name}` : ''
  let what
  if (m.type === 'arrive') what = 'Arrive'
  else if (!m.modifier || m.modifier === 'straight') what = `Continue straight${road}`
  else what = `Turn ${m.modifier}${road}`
  return `${what} in ${fmtDist(steps[0].distance)}`
}
const mapsWebUrl = (dest, origin) =>
  `https://www.google.com/maps/dir/?api=1${origin ? `&origin=${origin.lat},${origin.lng}` : ''}&destination=${dest.lat},${dest.lng}&travelmode=driving&dir_action=navigate`

const startNavigation = (dest, driverPos) => {
  const ua = navigator.userAgent || ''
  const isAndroid = /Android/i.test(ua)
  const isMobile = /Android|iPhone|iPad/i.test(ua)
  // On phones Google uses real GPS. On desktop, pass the app's position as the start.
  const webUrl = mapsWebUrl(dest, isMobile ? null : driverPos)

  if (isAndroid) {
    window.location.href = `google.navigation:q=${dest.lat},${dest.lng}&mode=d`
    setTimeout(() => {
      if (!document.hidden) window.open(webUrl, '_blank', 'noopener,noreferrer')
    }, 1500)
    return
  }

  if (isMobile) window.open(webUrl, '_blank', 'noopener,noreferrer')
  else openMapsTab(webUrl)
}
const pin = (kind) =>
  L.divIcon({
    className: 'dtf-pin-wrap',
    html: `<span class="dtf-pin ${kind}"></span>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  })

/* ---------- hooks ---------- */
const getMarkSpot = (lastFix) =>
  new Promise((resolve) => {
    const fallback = lastFix || {} // if empty, server uses its last known position
    if (!navigator.geolocation) return resolve(fallback)
    const read = (enableHighAccuracy, maximumAge, onFail) =>
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
        onFail,
        { enableHighAccuracy, maximumAge, timeout: 8000 }
      )
    read(true, 5000, () => read(false, 60000, () => resolve(fallback)))
  })
const useGps = (enabled) => {
  const [pos, setPos] = useState(null)
  useEffect(() => {
    if (!enabled || !navigator.geolocation) return undefined
    const id = navigator.geolocation.watchPosition(
      (p) => setPos({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => {},
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
    )
    return () => navigator.geolocation.clearWatch(id)
  }, [enabled])
  return pos
}

const useRoute = (from, to, refreshMs) => {
  const [route, setRoute] = useState(null)
  const fromRef = useRef(from)
  fromRef.current = from
  const hasFrom = !!from
  const toLat = to ? to.lat : null
  const toLng = to ? to.lng : null

  useEffect(() => {
    setRoute(null)
    if (toLat === null || !hasFrom) return undefined
    let dead = false
    const run = async () => {
      const f = fromRef.current
      if (!f) return
      try {
        const res = await fetch(
          `https://router.project-osrm.org/route/v1/driving/${f.lng},${f.lat};${toLng},${toLat}?overview=full&geometries=geojson&steps=true`
        )
        const j = await res.json()
        const r = j.routes && j.routes[0]
        if (!r || dead) return
        setRoute({
          coords: r.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
          distance: r.distance,
          duration: r.duration,
          steps: r.legs && r.legs[0] ? r.legs[0].steps : [],
        })
      } catch (e) {
        /* keep the last route */
      }
    }
    run()
    const id = refreshMs ? setInterval(run, refreshMs) : null
    return () => {
      dead = true
      if (id) clearInterval(id)
    }
  }, [toLat, toLng, hasFrom, refreshMs])

  return route
}

/* ---------- map ---------- */
const TripMap = ({ driver, pickup, drop, route, fit, fitKey, arrived, dropped, interactive = true }) => {
  const box = useRef(null)
  const map = useRef(null)
  const group = useRef(null)
  const latestFit = useRef(fit)
  latestFit.current = fit

  useEffect(() => {
    const m = L.map(box.current, {
      zoomControl: interactive,
      dragging: interactive,
      scrollWheelZoom: interactive,
      doubleClickZoom: interactive,
      touchZoom: interactive,
      boxZoom: interactive,
      keyboard: interactive,
    }).setView([pickup.lat, pickup.lng], 14)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(m)
    group.current = L.layerGroup().addTo(m)
    map.current = m
    setTimeout(() => m.invalidateSize(), 0)
    return () => {
      m.remove()
      map.current = null
      group.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const g = group.current
    if (!g) return
    g.clearLayers()
    if (route && route.coords.length) L.polyline(route.coords, { color: '#2563eb', weight: 6, opacity: 0.9 }).addTo(g)
    L.marker([pickup.lat, pickup.lng], { icon: pin('pickup') }).addTo(g)
    L.marker([drop.lat, drop.lng], { icon: pin('drop') }).addTo(g)
    if (driver) L.marker([driver.lat, driver.lng], { icon: pin('car') }).addTo(g)
    const mark = (p, color, label) => {
      if (!p) return
      L.circleMarker([p.lat, p.lng], { radius: 8, color: '#fff', weight: 3, fillColor: color, fillOpacity: 1 })
        .bindTooltip(label, { permanent: true, direction: 'top' })
        .addTo(g)
    }
    mark(arrived, '#f59e0b', 'Arrived here')
    mark(dropped, '#dc2626', 'Dropped here')
  }, [driver, route, pickup.lat, pickup.lng, drop.lat, drop.lng,
    arrived?.lat, arrived?.lng, dropped?.lat, dropped?.lng])

  useEffect(() => {
    const m = map.current
    const pts = latestFit.current
    if (!m || !pts || !pts.length) return
    const wide = window.innerWidth > 900
    m.fitBounds(L.latLngBounds(pts), {
      paddingTopLeft: [interactive && wide ? 460 : 30, 40],
      paddingBottomRight: [40, interactive && !wide ? 340 : 40],
      maxZoom: 16,
    })
  }, [fitKey, interactive])

  return <div ref={box} className="dtf-map" />
}

/* ---------- swipe to complete ---------- */
const SwipeButton = ({ label, onDone, disabled }) => {
  const [v, setV] = useState(0)
  const release = () => {
    if (v >= 95 && !disabled) {
      if (navigator.vibrate) navigator.vibrate(40)
      onDone()
    }
    setV(0)
  }
  return (
    <div className={`dtf-swipe ${disabled ? 'disabled' : ''}`}>
      <div className="dtf-swipe-fill" style={{ width: `calc((100% - 56px) * ${v / 100} + 56px)` }} />
      <span className="dtf-swipe-label" style={{ opacity: Math.max(0, 1 - v / 60) }}>{label}</span>
      <input
        type="range" min="0" max="100" value={v} disabled={disabled} aria-label={label}
        onChange={(e) => setV(Number(e.target.value))}
        onPointerUp={release} onPointerCancel={() => setV(0)} onKeyUp={release}
      />
    </div>
  )
}

/* ---------- incoming request popup ---------- */
const OfferCard = ({ offer, left, busy, acceptancePct, onAccept, onReject, isQueuedOffer = false }) => {
  const pickup = useMemo(() => ({ lat: offer.pickup_lat, lng: offer.pickup_lng }), [offer.pickup_lat, offer.pickup_lng])
  const drop = useMemo(() => ({ lat: offer.drop_lat, lng: offer.drop_lng }), [offer.drop_lat, offer.drop_lng])
  const route = useRoute(pickup, drop, 0)
  const ttl = offer.ttl_sec || 15
  const C = 2 * Math.PI * 19

  return (
    <div className={`dtf-backdrop ${isQueuedOffer ? 'dtf-backdrop-queued' : ''}`} role="dialog" aria-modal="true" aria-label={isQueuedOffer ? 'Next trip request' : 'Incoming ride request'}>
      <div className="dtf-offer">
        <div className="dtf-offer-head">
          <span className="dtf-live" />
          <h2>{isQueuedOffer ? 'Next trip near dropoff' : 'Incoming ride request'}</h2>
          {offer.ride_name && <span className="dtf-type">{offer.ride_name}</span>}
          <div className="dtf-ring" aria-label={`${left} seconds left`}>
            <svg viewBox="0 0 44 44">
              <circle cx="22" cy="22" r="19" fill="none" stroke="#e5e7eb" strokeWidth="3" />
              <circle
                cx="22" cy="22" r="19" fill="none" stroke="#16a34a" strokeWidth="3" strokeLinecap="round"
                strokeDasharray={C} strokeDashoffset={C * (1 - Math.min(1, left / ttl))}
              />
            </svg>
            <span>{left}s</span>
          </div>
        </div>

        <div className="dtf-offer-body">
          <div className="dtf-rider-row">
            <div className="dtf-avatar">{initial(offer.rider_name)}</div>
            <div className="dtf-rider-info">
              <strong>
                {offer.rider_name} • {offer.rider_rating !== null ? offer.rider_rating.toFixed(2) : 'New'} ★
              </strong>
              <span>{offer.rider_trips} trips</span>
            </div>
            <div className="dtf-payout">
              <strong>{money(offer.payout)}</strong>
              <span>Est. payout{offer.surge > 0 ? ` (incl. ${money(offer.surge)} surge)` : ''}</span>
            </div>
          </div>

          <div className="dtf-offer-map">
            <TripMap pickup={pickup} drop={drop} route={route} interactive={false}
              fit={[[pickup.lat, pickup.lng], [drop.lat, drop.lng]]} fitKey={offer.id} />
            <div className="dtf-offer-caption">
              {offer.pickup_km} km away ({offer.pickup_eta_min} min pickup) • {offer.trip_km} km trip ({offer.trip_min} min total)
            </div>
          </div>

          <ul className="dtf-stops">
            <li><i className="dot green" /><span><b>Pickup:</b> {offer.pickup}</span></li>
            <li><i className="dot black" /><span><b>Dropoff:</b> {offer.drop}</span></li>
          </ul>
          {offer.note && <p className="dtf-note">Note: {offer.note}</p>}

          <div className="dtf-offer-actions">
            <button type="button" className="dtf-reject" disabled={busy} onClick={onReject}>✕ Reject</button>
            <button type="button" className="dtf-accept" disabled={busy} onClick={onAccept}>
              ✓ {busy ? 'Accepting…' : `Accept Ride (${left}s)`}
            </button>
          </div>
          <p className="dtf-offer-foot">
            Declining won't affect your online status
            {acceptancePct !== null && acceptancePct !== undefined ? ` • ${acceptancePct}% Acceptance Rate` : ''}
          </p>
        </div>
      </div>
    </div>
  )
}

/* ---------- winter effects ---------- */
const WinterFx = () => (
  <div className="dtf-winter" aria-hidden="true">
    {Array.from({ length: 22 }, (_, i) => (
      <i
        key={i}
        style={{
          left: `${(i * 37) % 100}%`,
          fontSize: 10 + (i % 4) * 3,
          animationDuration: `${9 + (i % 5) * 2}s`,
          animationDelay: `-${(i * 1.7) % 15}s`,
        }}
      />
    ))}
  </div>
)

/* ---------- active trip screen ---------- */
const ActiveTrip = ({ trip, queuedTrip, busy, onArrived, onStart, onComplete, onCancel, onCancelQueued }) => {
  const gps = useGps(true)
  const [otp, setOtp] = useState('')
  const [otpError, setOtpError] = useState('')
  const stage = trip.status
  const [alerts, setAlerts] = useState('off')

  useEffect(() => {
    if (!window.Notification) return
    if (Notification.permission === 'granted') enableNavAlerts().then(setAlerts)
    else if (Notification.permission === 'denied') setAlerts('blocked')
  }, [])

  useEffect(() => {
    setOtp('')
    setOtpError('')
  }, [stage])

  const driver = useMemo(() => {
    if (gps) return gps
    return trip.driver_lat != null && trip.driver_lng != null ? { lat: trip.driver_lat, lng: trip.driver_lng } : null
  }, [gps, trip.driver_lat, trip.driver_lng])

  const waiting = trip.waiting
  const [waitSec, setWaitSec] = useState(0)

  useEffect(() => {
    if (!waiting) return undefined
    setWaitSec(waiting.seconds)
    if (stage !== 'arrived') return undefined
    const t = setInterval(() => setWaitSec((s) => s + 1), 1000)
    return () => clearInterval(t)
  }, [waiting, stage])

  const freeLeft = waiting ? Math.max(waiting.free_seconds - waitSec, 0) : 0
  const liveFee = waiting
    ? Math.max(Math.floor((waitSec - waiting.free_seconds) / 60), 0) * waiting.rate_per_min
    : 0

  const toDrop = stage === 'in_progress'
  const target = toDrop ? trip.drop : trip.pickup
  const route = useRoute(stage === 'arrived' ? null : driver, target, 20000)

  const mins = route ? Math.max(1, Math.round(route.duration / 60)) : null
  const eta = route
    ? new Date(Date.now() + route.duration * 1000).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })
    : ''
  const turn = route ? instruction(route.steps) : ''
  // Before pickup (accepted/arrived) -> navigate to pickup.
  // After pickup (in_progress) -> navigate to drop.
  const navTarget = stage === 'in_progress' ? trip.drop : trip.pickup
  const navLabel = stage === 'in_progress' ? 'Navigate to dropoff' : 'Navigate to pickup'
  const openNavigation = () => {
    enableNavAlerts()
    startNavigation(navTarget, driver)
  }

  const [changed, setChanged] = useState(null)
  const lastStops = useRef(null)

  useEffect(() => {
    if (!changed) return undefined
    const original = document.title
    document.title = '⚠ Route changed'
    return () => {
      document.title = original
    }
  }, [changed])
  const pickupKey = `${trip.pickup.lat},${trip.pickup.lng}`
  const dropKey = `${trip.drop.lat},${trip.drop.lng}`

  useEffect(() => {
    const last = lastStops.current
    lastStops.current = { code: trip.trip_code, pickupKey, dropKey }
    if (!last || last.code !== trip.trip_code) return
    const field = last.pickupKey !== pickupKey ? 'pickup' : last.dropKey !== dropKey ? 'drop' : null
    if (!field) return
    setChanged(field)
    if (navigator.vibrate) navigator.vibrate([300, 100, 300])
    if (stage !== 'arrived' && field === (stage === 'in_progress' ? 'drop' : 'pickup')) {
      redirectMapsTab(mapsWebUrl(trip[field], driver))
    }
  }, [trip.trip_code, pickupKey, dropKey])

  const changedIsCurrentLeg = changed === (stage === 'in_progress' ? 'drop' : 'pickup')
  const [copied, setCopied] = useState(false)
  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(navTarget.address)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch (e) {
      setCopied(false)
    }
  }
  let banner = ''
  let headline = ''
  if (stage === 'accepted') {
    banner = turn || 'Head to the pickup point'
    headline = route ? `${mins} min (${fmtDist(route.distance)} to pickup)` : 'Finding the route to pickup…'
  } else if (stage === 'arrived') {
    banner = "You've arrived. Ask the rider for their 4-digit PIN"
    headline = 'Waiting for the rider'
  } else {
    banner = turn || 'Drive to the dropoff'
    headline = route ? `${mins} min (${fmtDist(route.distance)} remaining)` : 'Finding the route to dropoff…'
  }

  const fit = driver
    ? [[driver.lat, driver.lng], [target.lat, target.lng]]
    : [[trip.pickup.lat, trip.pickup.lng], [trip.drop.lat, trip.drop.lng]]

  const submitOtp = async () => {
    if (otp.length !== 4) {
      setOtpError('Enter the 4-digit PIN.')
      return
    }
    setOtpError((await onStart(otp)) || '')
  }

  return (
    <div className="dtf-trip">
      <TripMap driver={driver} pickup={trip.pickup} drop={trip.drop} route={route} fit={fit}
        arrived={trip.arrived_point}
        fitKey={`${trip.trip_code}:${stage}:${driver ? 1 : 0}:${pickupKey}:${dropKey}`} />

      {changed && (
        <div className="dtf-sheet-back">
          <div className="dtf-sheet" role="alertdialog" aria-modal="true" aria-labelledby="dtf-change-title">
            <div className="dtf-sheet-icon">!</div>
            <h2 id="dtf-change-title">Rider changed the {changed}</h2>
            <p>{trip[changed].address}</p>
            {changedIsCurrentLeg && stage !== 'arrived' ? (
              <>
                <button
                  type="button"
                  className="dtf-primary"
                  autoFocus
                  onClick={() => {
                    setChanged(null)
                    openNavigation()
                  }}
                >
                  Update Google Maps
                </button>
                <button type="button" className="dtf-sheet-danger" onClick={() => setChanged(null)}>
                  Not now
                </button>
              </>
            ) : (
              <button type="button" className="dtf-primary" autoFocus onClick={() => setChanged(null)}>
                Got it
              </button>
            )}
          </div>
        </div>
      )}

      <WinterFx />

      <CashBadge key={trip.trip_code} trip={trip} waitingLive={liveFee} />

      <section className="dtf-panel">
        <div className="dtf-banner">{banner}</div>

        <div className="dtf-panel-body">
          <h2 className="dtf-headline">{headline}</h2>
          {eta && stage !== 'arrived' && <p className="dtf-eta">Arriving at {eta}</p>}

          <div className={`dtf-alert ${alerts}`} role="status">
            <span className="dtf-alert-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0" />
                {alerts === 'blocked' && <path d="M3 3l18 18" />}
              </svg>
              {alerts === 'on' && (
                <i className="dtf-alert-tick">
                  <svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7" /></svg>
                </i>
              )}
            </span>
            <div className="dtf-alert-text">
              <strong>
                {alerts === 'on' ? 'Alerts are on' : alerts === 'blocked' ? 'Alerts are blocked' : 'Alerts are off'}
              </strong>
              <span>
                {alerts === 'on'
                  ? "We'll notify you if your rider changes a stop."
                  : alerts === 'blocked'
                    ? 'Allow notifications from the icon beside the address bar.'
                    : 'Turn on to hear about route changes.'}
              </span>
            </div>
            {alerts !== 'on' && (
              <button type="button" onClick={() => enableNavAlerts().then(setAlerts)}>
                {alerts === 'blocked' ? 'Check again' : 'Turn on'}
              </button>
            )}
          </div>



          {stage === 'arrived' && waiting && (
            <div className="dtf-cash" role="timer">
              <span>{freeLeft > 0 ? 'Free waiting left' : 'Waiting charge'}</span>
              <strong>
                {freeLeft > 0
                  ? `${Math.floor(freeLeft / 60)}:${String(freeLeft % 60).padStart(2, '0')}`
                  : money(liveFee)}
              </strong>
            </div>
          )}

          <div className="dtf-rider-row">
            <div className="dtf-avatar">{initial(trip.rider_name)}</div>
            <div className="dtf-rider-info">
              <strong>{trip.rider_name}</strong>
              <span>
                {trip.rider_rating !== null ? `${trip.rider_rating.toFixed(2)} ★` : 'New rider'}, {trip.rider_trips} trips
              </span>
            </div>
            <div className="dtf-payout">
              <strong>{money(trip.payout)}</strong>
              <span>{trip.ride_name || 'Ride'}{trip.surge > 0 ? `, ${money(trip.surge)} surge` : ''}</span>
            </div>
          </div>

          <TripChat key={trip.trip_code} tripCode={trip.trip_code} role="driver" peerName={trip.rider_name} />

          <ul className="dtf-stops dtf-route">
            <li className={toDrop ? 'done' : 'now'}>
              <i className="dot green" />
              <span>
                <small>{toDrop ? 'Picked up' : 'Pickup'}</small>
                <b>{trip.pickup.address}</b>
              </span>
            </li>
            <li className={toDrop ? 'now' : ''}>
              <i className="dot black" />
              <span>
                <small>Dropoff</small>
                <b>{trip.drop.address}</b>
                {trip.note && <em>{trip.note}</em>}
              </span>
            </li>
          </ul>

          {queuedTrip && (
            <div className="dtf-queued-card" role="region" aria-label="Up next trip">
              <div className="dtf-queued-head">
                <span className="dtf-queued-badge">UP NEXT</span>
                <strong>{money(queuedTrip.payout)}</strong>
              </div>
              <div className="dtf-queued-rider">
                <span>{queuedTrip.rider_name}</span>
                {queuedTrip.rider_rating != null && <span>• {queuedTrip.rider_rating.toFixed(1)} ★</span>}
              </div>
              <p className="dtf-queued-addr">Pickup: {queuedTrip.pickup.address}</p>
              <button type="button" className="dtf-queued-cancel" disabled={busy} onClick={() => onCancelQueued(queuedTrip.trip_code)}>
                Cancel next trip
              </button>
            </div>
          )}
        </div>

        <div className="dtf-panel-foot">
          <div className="dtf-actions">
            {stage !== 'arrived' && (
              <button type="button" className="dtf-tile go" onClick={openNavigation} aria-label={navLabel}>
                <svg viewBox="0 0 24 24"><path d="M3 11l18-8-8 18-2-8-8-2z" /></svg>
                Navigate
              </button>
            )}
            <button type="button" className="dtf-tile" onClick={copyAddress}>
              <svg viewBox="0 0 24 24"><path d={copied ? 'M5 13l4 4L19 7' : 'M9 9h11v11H9zM5 15H4V4h11v1'} /></svg>
              {copied ? 'Copied' : 'Copy address'}
            </button>
            {stage !== 'in_progress' && (
              <button type="button" className="dtf-tile stop" disabled={busy} onClick={onCancel}>
                <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg>
                Cancel trip
              </button>
            )}
          </div>

          {stage === 'accepted' && (
            <SwipeButton label={busy ? 'Updating…' : 'Slide when you arrive'} disabled={busy} onDone={() => onArrived(gps)} />
          )}

          {stage === 'arrived' && (
            <>
              <label className="dtf-otp-label" htmlFor="dtf-otp">Ask the rider for their PIN</label>
              <input
                id="dtf-otp"
                className="dtf-otp"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={4}
                placeholder="• • • •"
                value={otp}
                onChange={(e) => {
                  setOtp(e.target.value.replace(/\D/g, '').slice(0, 4))
                  setOtpError('')
                }}
                onKeyDown={(e) => e.key === 'Enter' && submitOtp()}
              />
              {otpError && <p className="dtf-otp-error" role="alert">{otpError}</p>}
              <button type="button" className="dtf-primary" disabled={busy || otp.length !== 4} onClick={submitOtp}>
                {busy ? 'Verifying…' : 'Start trip'}
              </button>
            </>
          )}

          {stage === 'in_progress' && (
            <SwipeButton label="Slide to complete trip" disabled={busy} onDone={() => onComplete(gps)} />
          )}
        </div>
      </section>
    </div>
  )
}

/* ---------- main component ---------- */
const DriverTripFlow = ({ online, acceptancePct, onChange, onNotice }) => {
  useDriverLocationSender(false)
  const [offer, setOffer] = useState(null)
  const [left, setLeft] = useState(0)
  const [trip, setTrip] = useState(null)
  const [queuedTrip, setQueuedTrip] = useState(null)
  const [summary, setSummary] = useState(null)
  const [busy, setBusy] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)

  const tripCode = trip ? trip.trip_code : null
  useEffect(() => {
    setConfirmCancel(false)
  }, [tripCode])

  const cb = useRef({ onChange, onNotice })
  cb.current = { onChange, onNotice }
  const tripRef = useRef(null)
  const offerId = useRef(null)
  const expiresAt = useRef(0)
  const inflight = useRef(false)
  const alive = useRef(true)

  const setStatusEvent = (status) =>
    window.dispatchEvent(new CustomEvent('driver:status', { detail: { status } }))

  const tick = useCallback(async () => {
    if (inflight.current) return
    inflight.current = true
    try {
      const t = await api('/api/driver/trip/active')
      if (!alive.current) return
      const next = t.trip || null
      if (tripRef.current && !next) {
        cb.current.onNotice('This trip was cancelled.')
        cb.current.onChange()
      }
      tripRef.current = next
      setTrip(next)
      let q = null
      if (next && next.status === 'in_progress') {
        const qRes = await api('/api/driver/trip/queue')
        if (!alive.current) return
        q = qRes.queued || null
      }
      setQueuedTrip(q)
      if (next && (next.status !== 'in_progress' || q)) {
        setOffer(null)
        return
      }
      const o = await api('/api/driver/offers')
      if (!alive.current) return
      const first = (o.offers || [])[0] || null
      if (!first) {
        setOffer(null)
        return
      }
      if (offerId.current !== first.id) {
        offerId.current = first.id
        expiresAt.current = Date.now() + first.expires_in_sec * 1000
      } else if (Date.now() >= expiresAt.current) {
        setOffer(null)
        return
      }
      setOffer(first)
    } catch (e) {
      /* transient network errors are ignored; next tick retries */
    } finally {
      inflight.current = false
    }
  }, [])

  useEffect(() => {
    if (!online) {
      setOffer(null)
      setTrip(null)
      setQueuedTrip(null)
      tripRef.current = null
      offerId.current = null
      return undefined
    }
    alive.current = true
    tick()
    const id = setInterval(tick, 3000)
    return () => {
      alive.current = false
      clearInterval(id)
    }
  }, [online, tick])

  useEffect(() => {
    const sw = navigator.serviceWorker
    if (!online || !sw) return undefined
    const onMessage = (e) => e.data && e.data.type === 'trip-changed' && tick()
    sw.addEventListener('message', onMessage)
    return () => sw.removeEventListener('message', onMessage)
  }, [online, tick])

  const offerKey = offer ? offer.id : null
  useEffect(() => {
    if (offerKey === null) return undefined
    const calc = () => Math.max(0, Math.ceil((expiresAt.current - Date.now()) / 1000))
    setLeft(calc())
    const id = setInterval(() => {
      const s = calc()
      setLeft(s)
      if (s === 0) setOffer(null)
    }, 250)
    return () => clearInterval(id)
  }, [offerKey])

  const accept = async () => {
    if (!offer || busy) return
    enableNavAlerts()
    setBusy(true)
    try {
      const res = await api(`/api/driver/offers/${offer.id}/accept`, { method: 'POST', body: {} })
      setOffer(null)
      setStatusEvent('on_trip')
      if (res.queued) {
        const qRes = await api('/api/driver/trip/queue')
        setQueuedTrip(qRes.queued || null)
        cb.current.onNotice('Next trip added to your queue.')
      } else {
        const t = await api('/api/driver/trip/active')
        tripRef.current = t.trip || null
        setTrip(t.trip || null)
      }
      cb.current.onChange()
    } catch (e) {
      cb.current.onNotice(e.message || 'Could not accept this ride.')
      setOffer(null)
    } finally {
      setBusy(false)
    }
  }

  const cancelQueued = async (code) => {
    if (!code || busy) return
    setBusy(true)
    try {
      await api(`/api/driver/trip/${code}/cancel`, { method: 'POST', body: {} })
      setQueuedTrip(null)
      cb.current.onNotice('Queued trip cancelled.')
      cb.current.onChange()
    } catch (e) {
      cb.current.onNotice(e.message || 'Could not cancel queued trip.')
    } finally {
      setBusy(false)
    }
  }

  const reject = async () => {
    if (!offer || busy) return
    setBusy(true)
    try {
      await api(`/api/driver/offers/${offer.id}/reject`, { method: 'POST', body: {} })
    } catch (e) {
      /* offer may have already expired */
    } finally {
      setOffer(null)
      setBusy(false)
    }
  }

  const tripAction = async (action, body) => {
    const r = await api(`/api/driver/trip/${trip.trip_code}/${action}`, { method: 'POST', body: body || {} })
    return r
  }

  const arrived = async (lastFix) => {
    if (!trip || busy) return
    setBusy(true)
    try {
      const r = await tripAction('arrived', await getMarkSpot(lastFix))
      tripRef.current = r.trip
      setTrip(r.trip)
    } catch (e) {
      cb.current.onNotice(e.message)
    } finally {
      setBusy(false)
    }
  }

  const startTrip = async (otp) => {
    if (!trip || busy) return ''
    setBusy(true)
    try {
      const r = await tripAction('start', { otp })
      tripRef.current = r.trip
      setTrip(r.trip)
      return ''
    } catch (e) {
      return e.message || 'Could not verify the PIN.'
    } finally {
      setBusy(false)
    }
  }

  const complete = async (lastFix) => {
    if (!trip || busy) return
    setBusy(true)
    try {
      const r = await tripAction('complete', await getMarkSpot(lastFix))
      const nextRes = await api('/api/driver/trip/active')
      const nextTrip = nextRes.trip || null
      tripRef.current = nextTrip
      setTrip(nextTrip)
      setQueuedTrip(null)
      setSummary({ ...r.summary, pickupPoint: trip.pickup, dropPoint: trip.drop })
      setStatusEvent(nextTrip ? 'on_trip' : 'online')
      cb.current.onChange()
    } catch (e) {
      cb.current.onNotice(e.message)
    } finally {
      setBusy(false)
    }
  }

  const cancelTrip = async () => {
    if (!trip || busy) return
    setBusy(true)
    try {
      await tripAction('cancel')
      tripRef.current = null
      setTrip(null)
      setStatusEvent('online')
      cb.current.onNotice('Trip cancelled.')
      cb.current.onChange()
    } catch (e) {
      cb.current.onNotice(e.message)
    } finally {
      setBusy(false)
      setConfirmCancel(false)
    }
  }

  return (
    <>
      {trip && (
        <ActiveTrip trip={trip} queuedTrip={queuedTrip} busy={busy} onArrived={arrived} onStart={startTrip}
          onComplete={complete} onCancel={() => setConfirmCancel(true)} onCancelQueued={cancelQueued} />
      )}

      {trip && confirmCancel && (
        <div className="dtf-sheet-back" onClick={() => !busy && setConfirmCancel(false)}>
          <div
            className="dtf-sheet" role="alertdialog" aria-modal="true" aria-labelledby="dtf-cancel-title"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.key === 'Escape' && !busy && setConfirmCancel(false)}
          >
            <div className="dtf-sheet-icon">!</div>
            <h2 id="dtf-cancel-title">Cancel this trip?</h2>
            <p>{trip.rider_name} is expecting you. Frequent cancellations lower your rating.</p>
            <button type="button" className="dtf-primary" autoFocus disabled={busy} onClick={() => setConfirmCancel(false)}>
              Keep trip
            </button>
            <button type="button" className="dtf-sheet-danger" disabled={busy} onClick={cancelTrip}>
              {busy ? 'Cancelling…' : 'Yes, cancel trip'}
            </button>
          </div>
        </div>
      )}

      {(!trip || (trip.status === 'in_progress' && !queuedTrip)) && offer && left > 0 && (
        <OfferCard offer={offer} left={left} busy={busy} acceptancePct={acceptancePct}
          onAccept={accept} onReject={reject} isQueuedOffer={!!trip} />
      )}

      {summary && (
        <div className="dtf-backdrop" role="dialog" aria-modal="true" aria-label="Trip completed">
          <div className="dtf-offer dtf-summary">
            <div className="dtf-summary-check">✓</div>
            <h2>Trip completed</h2>
            <p className="dtf-summary-amount">{money(summary.fare)}</p>
            <p className="dtf-muted">
              {summary.distance_km} km{summary.tip > 0 ? ` • includes ${money(summary.tip)} tip` : ''}
            </p>
            <p className="dtf-muted">{summary.pickup} → {summary.drop}</p>
            {summary.dropped_point && (
              <>
                <div className="dtf-offer-map">
                  <TripMap
                    pickup={summary.pickupPoint} drop={summary.dropPoint} interactive={false}
                    arrived={summary.arrived_point} dropped={summary.dropped_point}
                    fit={[
                      [summary.dropPoint.lat, summary.dropPoint.lng],
                      [summary.dropped_point.lat, summary.dropped_point.lng],
                    ]}
                    fitKey={summary.trip_code}
                  />
                </div>
                <p className="dtf-muted">Dropped {fmtDist(summary.dropped_point.gap_m)} from the booked drop-off</p>
              </>
            )}
            {summary.waiting_fee > 0 && (
              <p className="dtf-muted">Fare includes {money(summary.waiting_fee)} waiting charge</p>
            )}
            <p className="dtf-note">
              <strong>
                {summary.collect_cash > 0
                  ? `Collect ${money(summary.collect_cash)} in cash`
                  : 'Already paid. Do not collect cash.'}
              </strong>
            </p>
            <button type="button" className="dtf-primary" onClick={() => { setSummary(null); cb.current.onChange() }}>
              Done
            </button>
          </div>
        </div>
      )}
    </>
  )
}

export default DriverTripFlow