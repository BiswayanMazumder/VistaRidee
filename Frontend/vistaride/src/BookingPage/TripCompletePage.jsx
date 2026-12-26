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
  const [stars, setStars] = useState(0)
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
        map.fitBounds(
          b,
          window.innerWidth > 768
            ? { top: 60, bottom: 60, left: 480, right: 60 }
            : { top: 30, bottom: 40, left: 30, right: 30 }
        )
      })
      .catch((e) => console.error('Route error:', e))

    return () => {
      cancelled = true
      overlays.forEach((o) => o.setMap(null))
    }
  }, [mapReady, trip])

  const toggleCompliment = (c) =>
    setPicked((p) => (p.includes(c) ? p.filter((x) => x !== c) : [...p, c]))

  const tipAmount = customOpen ? Math.min(500, Math.max(0, Number(customTip) || 0)) : tip || 0

  const submit = async () => {
    setError('')
    setSubmitting(true)
    try {
      await apiPost('/api/rides/request/' + code + '/rate', {
        stars,
        comment: note,
        compliments: stars >= 4 ? picked : [],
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
    <div className="vl-page">
      <BookingPageHeader />
      <main className="vl vc">
        <div className="vl-mapwrap">
          <div ref={mapDivRef} className="vl-map" />
        </div>

        <section className="vl-sheet">
          <div className="vl-grab" />
          {!sum ? (
            <>
              <p className="vl-sub">{error || 'Loading your trip…'}</p>
              {!error && <div className="vl-bar vl-loading" />}
              {error && (
                <button className="vl-primary" onClick={() => navigate(BOOKING_PATH, { replace: true })}>
                  Back to home
                </button>
              )}
            </>
          ) : (
            <>
              <header className="vc-hero">
                <div className="vc-check">✓</div>
                <p className="vl-sub">You’ve arrived at {short(trip.drop.address)}</p>
                <h1 className="vc-fare">₹{trip.fare.toFixed(2)}</h1>
                <span className="vc-pill">{trip.payment_method === 'online' ? 'Paid online' : 'Paid in cash'}</span>
                {trip.tip > 0 && <span className="vl-small"> + ₹{trip.tip.toFixed(2)} tip</span>}
              </header>

              <div className="vc-stats">
                <div><b>{trip.distance_km} km</b><span>Distance</span></div>
                <div><b>{minutes} min</b><span>Duration</span></div>
                <div><b>{clock(trip.completed_at)}</b><span>Dropoff</span></div>
              </div>

              <div className="vl-card vc-rate">
                {driver && (
                  <div className="vl-driver">
                    {driver.avatar_url ? (
                      <img className="vl-avatar" src={driver.avatar_url} alt="" />
                    ) : (
                      <div className="vl-avatar">{(driver.name || 'D').charAt(0).toUpperCase()}</div>
                    )}
                    <div className="vl-grow">
                      <b>{driver.name}</b>
                      <span>{[driver.vehicle, driver.plate].filter(Boolean).join(', ')}</span>
                    </div>
                  </div>
                )}

                {submitted ? (
                  <p className="vc-center" role="status"><b>Thanks for your feedback</b></p>
                ) : (
                  <>
                    <p className="vc-center"><b>How was your trip with {first}?</b></p>
                    <div className="vc-stars">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button
                          key={n}
                          className={n <= stars ? 'on' : ''}
                          onClick={() => setStars(n)}
                          aria-label={n + ' star' + (n > 1 ? 's' : '')}
                          aria-pressed={n === stars}
                        >
                          ★
                        </button>
                      ))}
                    </div>
                    <p className="vc-center vl-small">{stars ? LABELS[stars] : 'Tap a star to rate'}</p>

                    {stars >= 4 && (
                      <div className="vc-chips">
                        {COMPLIMENTS.map((c) => (
                          <button key={c} className={picked.includes(c) ? 'on' : ''} onClick={() => toggleCompliment(c)}>
                            {c}
                          </button>
                        ))}
                      </div>
                    )}

                    {stars > 0 && (
                      <>
                        <textarea
                          className="vc-input"
                          maxLength={500}
                          rows={3}
                          placeholder={stars >= 4 ? 'Add a note (optional)' : 'What went wrong? (optional)'}
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                        />
                        <p className="vc-label"><b>Add a tip</b> <span className="vl-small">100% goes to {first}</span></p>
                        <div className="vc-chips">
                          {TIPS.map((t) => (
                            <button
                              key={t}
                              className={!customOpen && tip === t ? 'on' : ''}
                              onClick={() => {
                                setCustomOpen(false)
                                setTip(tip === t ? null : t)
                              }}
                            >
                              ₹{t}
                            </button>
                          ))}
                          <button
                            className={customOpen ? 'on' : ''}
                            onClick={() => {
                              setCustomOpen((o) => !o)
                              setTip(null)
                            }}
                          >
                            Other
                          </button>
                        </div>
                        {customOpen && (
                          <input
                            className="vc-input"
                            type="number"
                            min="0"
                            max="500"
                            placeholder="Tip amount (max ₹500)"
                            value={customTip}
                            onChange={(e) => setCustomTip(e.target.value)}
                          />
                        )}
                      </>
                    )}
                  </>
                )}
              </div>

              <div className="vl-card">
                <div className="vl-stop">{trip.pickup.address}<div className="vl-small">{clock(trip.started_at)}</div></div>
                <div className="vl-stop drop">{trip.drop.address}<div className="vl-small">{clock(trip.completed_at)}</div></div>
                <button className="vc-toggle" onClick={() => setReceipt((r) => !r)} aria-expanded={receipt}>
                  <span>{receipt ? 'Hide receipt' : 'View receipt'}</span>
                  <span>{receipt ? '▲' : '▼'}</span>
                </button>
                {receipt && b && (
                  <div className="vc-receipt">
                    <div><span>Base fare</span><span>₹{b.base.toFixed(2)}</span></div>
                    <div><span>Distance and time</span><span>₹{b.distance_time.toFixed(2)}</span></div>
                    {b.surge > 0 && <div><span>Surge</span><span>₹{b.surge.toFixed(2)}</span></div>}
                    {b.toll > 0 && <div><span>Toll</span><span>₹{b.toll.toFixed(2)}</span></div>}
                    {b.waiting > 0 && <div><span>Waiting charge</span><span>₹{b.waiting.toFixed(2)}</span></div>}
                    <div><span>Booking fee</span><span>₹{b.booking_fee.toFixed(2)}</span></div>
                    <div><span>Taxes and other fees</span><span>₹{b.taxes.toFixed(2)}</span></div>
                    <div><b>Total</b><b>₹{trip.fare.toFixed(2)}</b></div>
                  </div>
                )}
              </div>

              <div className="vc-footer">
                {error && <div className="vt-error" role="alert">{error}</div>}
                {!submitted && (
                  <button className="vl-primary" onClick={submit} disabled={!stars || submitting}>
                    {submitting ? 'Submitting…' : tipAmount > 0 ? `Submit rating and ₹${tipAmount} tip` : 'Submit rating'}
                  </button>
                )}
                <button className="vc-skip" onClick={() => navigate(BOOKING_PATH, { replace: true })}>
                  {submitted ? 'Back to home' : 'Skip for now'}
                </button>
              </div>
            </>
          )}
        </section>
      </main>
    </div>
  )
}

export default TripCompletePage