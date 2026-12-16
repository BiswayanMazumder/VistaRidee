import React, { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import './TripPages.css'
import BookingPageHeader from './BookingPageHeader'
import { apiGet, apiPost } from '../Components/StateTransfer'
import { loadMaps } from './BookingPage'

const BOOKING_PATH = '/go/home'
const LABELS = ['', 'Poor', 'Fair', 'Good', 'Great', 'Excellent']
const COMPLIMENTS = ['Clean car', 'Safe driving', 'Polite conversation', 'Great route', 'On-time arrival', 'Helpful driver']
const TIPS = [10, 20, 30]
const short = (a) => (a || '').split(',')[0].trim()
const clock = (iso) =>
  iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }) : '--'

const TripCompletePage = () => {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [code, setCode] = useState(params.get('code') || '')
  const [sum, setSum] = useState(null)
  const [error, setError] = useState('')
  const [stars, setStars] = useState(5)
  const [picked, setPicked] = useState([])
  const [note, setNote] = useState('')
  const [tip, setTip] = useState(null)
  const [customOpen, setCustomOpen] = useState(false)
  const [customTip, setCustomTip] = useState('')
  const [receipt, setReceipt] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [mapReady, setMapReady] = useState(false)
  const mapDivRef = useRef(null)
  const mapRef = useRef(null)

  useEffect(() => {
    document.title = 'Trip completed | Vistaride'
  }, [])

  useEffect(() => {
    if (code) {
      apiGet('/api/rides/request/' + code + '/summary')
        .then((d) => {
          setSum(d)
          if (d.trip.rated) setSubmitted(true)
        })
        .catch((e) => setError((e && e.message) || 'Could not load your trip'))
      return
    }
    apiGet('/api/rides/active')
      .then((d) => {
        if (d.trip_code && d.status === 'completed') setCode(d.trip_code)
        else navigate(BOOKING_PATH, { replace: true })
      })
      .catch(() => navigate(BOOKING_PATH, { replace: true }))
  }, [code, navigate])

  useEffect(() => {
    let cancelled = false
    loadMaps()
      .then(async () => {
        if (cancelled || !mapDivRef.current || mapRef.current) return
        const { Map } = await window.google.maps.importLibrary('maps')
        if (cancelled || !mapDivRef.current) return
        mapRef.current = new Map(mapDivRef.current, {
          center: { lat: 20.2961, lng: 85.8245 },
          zoom: 13,
          disableDefaultUI: true,
          zoomControl: true,
        })
        setMapReady(true)
      })
      .catch((e) => console.error('Maps load error:', e))
    return () => {
      cancelled = true
    }
  }, [])

  const trip = sum && sum.trip
  useEffect(() => {
    if (!mapReady || !trip) return undefined
    const g = window.google.maps
    const map = mapRef.current
    const from = { lat: trip.pickup.lat, lng: trip.pickup.lng }
    const to = { lat: trip.drop.lat, lng: trip.drop.lng }
    const overlays = []
    let cancelled = false

    overlays.push(
      new g.Marker({
        position: from,
        map,
        icon: { path: g.SymbolPath.CIRCLE, scale: 7, fillColor: '#05944f', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 },
      }),
      new g.Marker({
        position: to,
        map,
        icon: { path: 'M -6 -6 L 6 -6 L 6 6 L -6 6 z', scale: 1, fillColor: '#000', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 },
      })
    )

    new g.DirectionsService()
      .route({ origin: from, destination: to, travelMode: g.TravelMode.DRIVING })
      .then((res) => {
        if (cancelled || !res.routes.length) return
        const path = res.routes[0].overview_path
        overlays.push(new g.Polyline({ path, map, strokeColor: '#5e6c7b', strokeOpacity: 1, strokeWeight: 5 }))
        const b = new g.LatLngBounds()
        path.forEach((p) => b.extend(p))
        map.fitBounds(b, { top: 70, bottom: 120, left: 40, right: 40 })
      })
      .catch((e) => console.error('Route error:', e))

    return () => {
      cancelled = true
      overlays.forEach((o) => o.setMap(null))
    }
  }, [mapReady, trip])

  const toggleCompliment = (c) =>
    setPicked((p) => (p.includes(c) ? p.filter((x) => x !== c) : [...p, c]))

  const tipAmount = customOpen ? Math.max(0, Number(customTip) || 0) : tip || 0

  const submit = async () => {
    setError('')
    setSubmitting(true)
    try {
      await apiPost('/api/rides/request/' + code + '/rate', {
        stars,
        comment: note,
        compliments: picked,
        tip: tipAmount,
      })
      setSubmitted(true)
    } catch (e) {
      setError((e && e.message) || 'Could not submit your rating')
    } finally {
      setSubmitting(false)
    }
  }

  const driver = sum && sum.driver
  const minutes = trip && trip.started_at && trip.completed_at
    ? Math.max(1, Math.round((new Date(trip.completed_at) - new Date(trip.started_at)) / 60000))
    : trip
    ? Math.round(trip.duration_min)
    : 0
  const first = driver && driver.name ? driver.name.split(' ')[0] : 'your driver'
  const b = trip && trip.breakdown

  const avatar = driver && (
    driver.avatar_url ? (
      <img className="vt-avatar" src={driver.avatar_url} alt="" />
    ) : (
      <div className="vt-avatar vt-avatar-letter">{(driver.name || 'D').charAt(0).toUpperCase()}</div>
    )
  )

  return (
    <div>
      <BookingPageHeader />
      <div className="vt-layout vt-layout-complete">
        <div className="vt-card vt-summary">
          {!sum ? (
            <div className="vt-loading">{error || 'Loading your trip…'}</div>
          ) : (
            <>
              <div className="vt-done-head">
                <div className="vt-check">✓</div>
                <div>
                  <h1 className="vt-h1">Trip completed</h1>
                  <p className="vt-sub">Hope you had a safe ride! Thank you for traveling with Vistaride.</p>
                </div>
              </div>
              <hr className="vt-hr" />
              <div className="vt-fare">₹{trip.fare.toFixed(2)}</div>
              <span className="vt-badge">Paid via Cash</span>
              {trip.tip > 0 && <p className="vt-muted">+ ₹{trip.tip.toFixed(2)} tip</p>}
              <button className="vt-link" onClick={() => setReceipt((r) => !r)}>
                View full receipt breakdown
              </button>
              {receipt && (
                <div className="vt-receipt">
                  <div><span>Base fare</span><span>₹{b.base.toFixed(2)}</span></div>
                  <div><span>Distance &amp; time</span><span>₹{b.distance_time.toFixed(2)}</span></div>
                  {b.surge > 0 && <div><span>Surge</span><span>₹{b.surge.toFixed(2)}</span></div>}
                  {b.toll > 0 && <div><span>Toll</span><span>₹{b.toll.toFixed(2)}</span></div>}
                  <div><span>Booking fee</span><span>₹{b.booking_fee.toFixed(2)}</span></div>
                  <div><span>Taxes &amp; other fees</span><span>₹{b.taxes.toFixed(2)}</span></div>
                  <div className="vt-receipt-total"><span>Total</span><span>₹{trip.fare.toFixed(2)}</span></div>
                </div>
              )}
              {driver && (
                <div className="vt-box vt-driver vt-driver-mini">
                  {avatar}
                  <div>
                    <div className="vt-driver-name">
                      {driver.name}
                      {driver.rating != null && <> • {driver.rating.toFixed(2)} <span className="vt-star">★</span></>}
                    </div>
                    <div className="vt-driver-car">{[driver.vehicle, driver.plate].filter(Boolean).join(' • ')}</div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="vt-card vt-rate">
          {sum && (submitted ? (
            <div className="vt-thanks">
              <h2 className="vt-h2">Thanks for your feedback!</h2>
              <p className="vt-sub">Your rating helps keep Vistaride safe and reliable for everyone.</p>
              <button className="vt-btn-black" onClick={() => navigate(BOOKING_PATH, { replace: true })}>
                Back to Home
              </button>
            </div>
          ) : (
            <>
              <h2 className="vt-h2">How was your trip with {first}?</h2>
              <div className="vt-stars" onMouseLeave={() => {}}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    className={'vt-starbtn' + (n <= stars ? ' on' : '')}
                    onClick={() => setStars(n)}
                    aria-label={n + ' star' + (n > 1 ? 's' : '')}
                  >
                    ★
                  </button>
                ))}
              </div>
              <div className="vt-muted vt-stars-label">{LABELS[stars]}</div>

              <h3 className="vt-h3">Select compliments for {first}</h3>
              <div className="vt-chips-row">
                {COMPLIMENTS.map((c) => (
                  <button
                    key={c}
                    className={'vt-pill' + (picked.includes(c) ? ' on' : '')}
                    onClick={() => toggleCompliment(c)}
                  >
                    {picked.includes(c) && '✓ '}
                    {c}
                  </button>
                ))}
              </div>

              <h3 className="vt-h3">Add a note for {first} (optional)</h3>
              <textarea
                className="vt-textarea"
                maxLength={500}
                placeholder="Smooth ride, very polite driver and clean car! Thank you!"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />

              <h3 className="vt-h3">Add a tip for {first} (100% goes to driver)</h3>
              <div className="vt-chips-row">
                {TIPS.map((t) => (
                  <button
                    key={t}
                    className={'vt-tip' + (!customOpen && tip === t ? ' on' : '')}
                    onClick={() => {
                      setCustomOpen(false)
                      setTip(tip === t ? null : t)
                    }}
                  >
                    ₹{t}
                  </button>
                ))}
                <button
                  className={'vt-tip' + (customOpen ? ' on' : '')}
                  onClick={() => {
                    setCustomOpen((o) => !o)
                    setTip(null)
                  }}
                >
                  Custom Tip
                </button>
              </div>
              {customOpen && (
                <input
                  className="vt-custom-tip"
                  type="number"
                  min="0"
                  max="500"
                  placeholder="Enter amount (max ₹500)"
                  value={customTip}
                  onChange={(e) => setCustomTip(e.target.value)}
                />
              )}

              {error && <div className="vt-error">{error}</div>}
              <div className="vt-actions">
                <button className="vt-btn-black" onClick={submit} disabled={submitting}>
                  {submitting ? 'Submitting…' : 'Submit Rating & Tip'}
                </button>
                <button className="vt-btn-light" onClick={() => navigate(BOOKING_PATH, { replace: true })}>
                  Done / Back to Home
                </button>
              </div>
            </>
          ))}
        </div>

        <div className="vt-map-wrap">
          <div ref={mapDivRef} className="vt-map" />
          {trip && (
            <div className="vt-map-summary">
              <b>Trip Completed • {trip.distance_km} km • {minutes} min</b>
              <div className="vt-muted">
                Pickup: {clock(trip.started_at)} | Dropoff: {clock(trip.completed_at)}
              </div>
              <div className="vt-muted">{short(trip.pickup.address)} → {short(trip.drop.address)}</div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default TripCompletePage