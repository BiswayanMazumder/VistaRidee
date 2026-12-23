import React, { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import './TripPages.css'
import BookingPageHeader from './BookingPageHeader'
import { apiGet, apiPost } from '../Components/StateTransfer'
import { loadMaps } from './BookingPage'

const BOOKING_PATH = '/go/home'
const POLL_MS = 3000
const ROUTE_REFRESH_MS = 15000
const CAR_ICON = 'https://d1a3f4spazzrp4.cloudfront.net/car-types/mapIconsStandard/car_general_hatch_2d.png'
const short = (a) => (a || '').split(',')[0].trim()

const TripLivePage = () => {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [code, setCode] = useState(params.get('code') || '')
  const [data, setData] = useState(null)
  const [notice, setNotice] = useState('')
  const [ended, setEnded] = useState(null)
  const [showCancel, setShowCancel] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [showSafety, setShowSafety] = useState(false)
  const [msg, setMsg] = useState('')
  const [mapReady, setMapReady] = useState(false)

  const mapDivRef = useRef(null)
  const mapRef = useRef(null)
  const driverMarkerRef = useRef(null)
  const pickupMarkerRef = useRef(null)
  const dropMarkerRef = useRef(null)
  const liveLineRef = useRef(null)
  const tripLineRef = useRef(null)
  const lastRouteRef = useRef({ key: '', at: 0 })
  const fittedRef = useRef('')
  const prevStatusRef = useRef(null)

  useEffect(() => {
    document.title = 'Your ride | Vistaride'
  }, [])

  // no ?code= in the URL: find the rider's live trip
  useEffect(() => {
    if (code) return
    apiGet('/api/rides/active')
      .then((d) => {
        if (d.trip_code && d.status !== 'completed') setCode(d.trip_code)
        else navigate(BOOKING_PATH, { replace: true })
      })
      .catch(() => navigate(BOOKING_PATH, { replace: true }))
  }, [code, navigate])

  // poll trip status
  useEffect(() => {
    if (!code || ended) return undefined
    let cancelled = false
    let timer = null

    const tick = async () => {
      let stop = false
      try {
        const d = await apiGet('/api/rides/request/' + code + '/status')
        if (cancelled) return
        if (d.status === 'completed') {
          stop = true
          navigate('/go/trip/complete?code=' + code, { replace: true })
        } else if (d.status === 'cancelled') {
          stop = true
          setEnded(
            d.reason === 'no_drivers'
              ? { title: 'No drivers available', text: 'We could not find a driver nearby. Please try again.' }
              : { title: 'Ride cancelled', text: 'This ride was cancelled.' }
          )
        } else {
          const prev = prevStatusRef.current
          if (d.status === 'searching' && prev && prev !== 'searching') {
            setNotice('Your driver cancelled the ride. We are finding you another driver…')
          } else if ((d.status === 'accepted' || d.status === 'arrived') && prev === 'searching') {
            setNotice('A new driver has accepted your ride.')
          }
          prevStatusRef.current = d.status
          setData(d)
        }
      } catch (e) {
        console.error('Trip status error:', e)
      }
      if (!cancelled && !stop) timer = setTimeout(tick, POLL_MS)
    }

    tick()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [code, ended, navigate])

  // hide the "new driver" notice after a few seconds
  useEffect(() => {
    if (!notice || !data || data.status === 'searching') return undefined
    const t = setTimeout(() => setNotice(''), 6000)
    return () => clearTimeout(t)
  }, [notice, data])

  // map
  useEffect(() => {
    let cancelled = false
    loadMaps()
      .then(async () => {
        if (cancelled || !mapDivRef.current || mapRef.current) return
        const { Map } = await window.google.maps.importLibrary('maps')
        if (cancelled || !mapDivRef.current) return
        mapRef.current = new Map(mapDivRef.current, {
          center: { lat: 20.2961, lng: 85.8245 },
          zoom: 14,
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

  const trip = data && data.trip
  const driver = data && data.driver
  const status = data && data.status
  const dLat = driver ? driver.lat : null
  const dLng = driver ? driver.lng : null
  const tripKey = trip ? [trip.pickup.lat, trip.pickup.lng, trip.drop.lat, trip.drop.lng].join(',') : ''
  const waiting = trip && trip.waiting
  const [waitSec, setWaitSec] = useState(0)

  useEffect(() => {
    if (!waiting) return undefined
    setWaitSec(waiting.seconds)
    if (status !== 'arrived') return undefined
    const t = setInterval(() => setWaitSec((s) => s + 1), 1000)
    return () => clearInterval(t)
  }, [waiting, status])

  const freeLeft = waiting ? Math.max(waiting.free_seconds - waitSec, 0) : 0
  const liveFee = waiting
    ? Math.max(Math.floor((waitSec - waiting.free_seconds) / 60), 0) * waiting.rate_per_min
    : 0
  const billedWait = status === 'in_progress' && waiting ? waiting.fee : 0

  useEffect(() => {
    if (!mapReady || !trip) return
    const g = window.google.maps
    const map = mapRef.current
    const pickup = { lat: trip.pickup.lat, lng: trip.pickup.lng }
    const drop = { lat: trip.drop.lat, lng: trip.drop.lng }

    if (!pickupMarkerRef.current) {
      pickupMarkerRef.current = new g.Marker({
        position: pickup,
        map,
        icon: { path: g.SymbolPath.CIRCLE, scale: 7, fillColor: '#05944f', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 },
      })
      dropMarkerRef.current = new g.Marker({
        position: drop,
        map,
        icon: { path: 'M -6 -6 L 6 -6 L 6 6 L -6 6 z', scale: 1, fillColor: '#000', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 },
      })
    }

    if (dLat != null && dLng != null) {
      const pos = { lat: dLat, lng: dLng }
      if (!driverMarkerRef.current) {
        driverMarkerRef.current = new g.Marker({
          position: pos,
          map,
          zIndex: 50,
          icon: { url: CAR_ICON, scaledSize: new g.Size(40, 40), anchor: new g.Point(20, 20) },
        })
      } else {
        driverMarkerRef.current.setPosition(pos)
      }
    }

    const setLine = (ref, path, color, dotted) => {
      if (!path || !path.length) {
        if (ref.current) {
          ref.current.setMap(null)
          ref.current = null
        }
        return
      }
      if (ref.current) {
        ref.current.setPath(path)
        return
      }
      ref.current = new g.Polyline({
        path,
        map,
        strokeColor: color,
        strokeOpacity: dotted ? 0 : 1,
        strokeWeight: 4,
        icons: dotted
          ? [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, scale: 3 }, offset: '0', repeat: '12px' }]
          : undefined,
      })
    }

    const getPath = async (from, to) => {
      const res = await new g.DirectionsService().route({
        origin: from,
        destination: to,
        travelMode: g.TravelMode.DRIVING,
      })
      return res.routes && res.routes.length ? res.routes[0].overview_path : []
    }

    const now = Date.now()
    const last = lastRouteRef.current
    if (last.key === status && now - last.at < ROUTE_REFRESH_MS) return
    lastRouteRef.current = { key: status, at: now }

    const draw = async () => {
      try {
        const from = dLat != null ? { lat: dLat, lng: dLng } : pickup
        let focus = []
        if (status === 'in_progress') {
          focus = await getPath(from, drop)
          setLine(liveLineRef, focus, '#000000', false)
          setLine(tripLineRef, [], '', false)
        } else if (status === 'accepted') {
          focus = await getPath(from, pickup)
          setLine(liveLineRef, focus, '#276ef1', false)
        } else {
          setLine(liveLineRef, [], '', false)
          focus = [pickup]
        }
        if (status !== 'in_progress' && !tripLineRef.current) {
          setLine(tripLineRef, await getPath(pickup, drop), '#276ef1', true)
        }
        if (fittedRef.current !== status && focus.length) {
          const b = new g.LatLngBounds()
          focus.forEach((p) => b.extend(p))
          map.fitBounds(b, { top: 70, bottom: 50, left: 40, right: 40 })
          fittedRef.current = status
        }
      } catch (e) {
        console.error('Route error:', e)
      }
    }
    draw()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, tripKey, status, dLat, dLng])

  useEffect(() => {
    return () => {
      ;[driverMarkerRef, pickupMarkerRef, dropMarkerRef, liveLineRef, tripLineRef].forEach((r) => {
        if (r.current) r.current.setMap(null)
      })
    }
  }, [])

  const confirmCancel = async () => {
    setCancelling(true)
    try {
      const r = await apiPost('/api/rides/request/' + code + '/cancel', {})
      setShowCancel(false)
      setEnded({
        title: 'Ride cancelled',
        text: r.fee > 0
          ? 'A cancellation fee of ₹' + Number(r.fee).toFixed(2) + ' applies because your driver was already on the way.'
          : 'You have not been charged.',
      })
    } catch (e) {
      setShowCancel(false)
      setNotice((e && e.message) || 'Could not cancel the ride')
    } finally {
      setCancelling(false)
    }
  }

  const shareTrip = async () => {
    if (!driver) return
    const text =
      'I am on a Vistaride trip. Driver: ' + driver.name + ', ' + driver.vehicle + ' (' + driver.plate + '). Trip ID: ' + code
    try {
      if (navigator.share) await navigator.share({ title: 'My Vistaride trip', text })
      else {
        await navigator.clipboard.writeText(text)
        setNotice('Trip details copied. Paste them to a friend.')
      }
    } catch (e) { }
  }

  const sendMessage = () => {
    if (!driver || !driver.phone || !msg.trim()) return
    window.location.href = 'sms:' + driver.phone + '?body=' + encodeURIComponent(msg.trim())
    setMsg('')
  }

  const cancelInfo = data && data.cancel
  const searching = status === 'searching'
  const earlyStage = status === 'accepted' || status === 'arrived'

  let headline = 'Loading your ride…'
  let sub = ''
  let badge = ''
  if (searching) {
    headline = 'Finding you a new driver'
    sub = 'Hang tight, this usually takes less than a minute.'
    badge = 'Searching'
  } else if (status === 'accepted') {
    headline = driver && driver.eta_min != null ? 'Driver arriving in ' + driver.eta_min + ' min' : 'Driver is on the way'
    sub = (driver && driver.distance_km != null ? driver.distance_km + ' km away • ' : '') + 'Arriving soon at ' + short(trip && trip.pickup.address)
    badge = 'Driver En Route'
  } else if (status === 'arrived') {
    headline = 'Your driver has arrived'
    sub = 'Meet ' + (driver ? driver.name : 'your driver') + ' at ' + short(trip && trip.pickup.address)
    badge = 'Driver Arrived'
  } else if (status === 'in_progress') {
    headline = 'On your way to ' + short(trip && trip.drop.address)
    sub = 'Sit back and enjoy your ride.'
    badge = 'Trip in progress'
  }

  return (
    <div>
      <BookingPageHeader />
      <div className="vt-layout vt-layout-live">
        <div className="vt-card vt-live">
          {ended ? (
            <div className="vt-ended">
              <h1>{ended.title}</h1>
              <p>{ended.text}</p>
              <button className="vt-btn-black" onClick={() => navigate(BOOKING_PATH, { replace: true })}>
                Book another ride
              </button>
            </div>
          ) : !data ? (
            <div className="vt-loading">Loading your ride…</div>
          ) : (
            <>
              <div className="vt-col">
                <h1 className="vt-h1">{headline}</h1>
                <p className="vt-sub">{sub}</p>
                <span className="vt-badge">{badge}</span>

                {notice && <div className="vt-notice" role="status">{notice}</div>}

                {earlyStage && (
                  <div className="vt-box">
                    <div className="vt-box-title">OTP / PIN to start trip</div>
                    <div className="vt-otp">{(data.otp || '----').split('').join(' ')}</div>
                    <p className="vt-muted">
                      Share this OTP with {driver ? driver.name.split(' ')[0] : 'your driver'} once he arrives to verify and start your trip.
                    </p>
                  </div>
                )}

                {status === 'arrived' && waiting && (
                  <div className="vt-box" role="timer">
                    <div className="vt-box-title">
                      {freeLeft > 0
                        ? `Free waiting: ${Math.floor(freeLeft / 60)}:${String(freeLeft % 60).padStart(2, '0')} left`
                        : `Waiting charge: ₹${liveFee.toFixed(2)}`}
                    </div>
                    <p className="vt-muted">
                      After {waiting.free_seconds / 60} minutes, waiting costs ₹{waiting.rate_per_min} per minute.
                      {trip.payment_method === 'online' && ' Pay this charge in cash to your driver at drop-off.'}
                    </p>
                  </div>
                )}

                {searching && (
                  <div className="vt-box vt-searching">
                    <div className="vt-spinner" />
                    <span>Searching for nearby drivers…</span>
                  </div>
                )}

                {driver && !searching && (
                  <div className="vt-box">
                    <div className="vt-driver">
                      {driver.avatar_url ? (
                        <img className="vt-avatar" src={driver.avatar_url} alt="" />
                      ) : (
                        <div className="vt-avatar vt-avatar-letter">{(driver.name || 'D').charAt(0).toUpperCase()}</div>
                      )}
                      <div>
                        <div className="vt-driver-name">
                          {driver.name}
                          {driver.rating != null && <> • {driver.rating.toFixed(2)} <span className="vt-star">★</span></>}
                          {driver.trips > 0 && <span className="vt-muted"> ({driver.trips}+ trips)</span>}
                        </div>
                        <div className="vt-driver-car">
                          {[driver.vehicle, driver.plate].filter(Boolean).join(' • ')}
                        </div>
                      </div>
                    </div>
                    <div className="vt-contact">
                      <a
                        className={'vt-btn-black vt-call' + (driver.phone ? '' : ' vt-disabled')}
                        href={driver.phone ? 'tel:' + driver.phone : undefined}
                      >
                        📞 Call Driver
                      </a>
                      <input
                        className="vt-msg"
                        placeholder={'Message ' + driver.name.split(' ')[0] + '…'}
                        value={msg}
                        onChange={(e) => setMsg(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && sendMessage()}
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="vt-col vt-col-side">
                <a className="vt-sos" href="tel:112">
                  <div className="vt-sos-title">🚨 SOS • Emergency Assistance</div>
                  <div className="vt-sos-sub">(Police &amp; Contacts)</div>
                </a>
                <button className="vt-action" onClick={shareTrip} disabled={!driver}>
                  Share Live Trip
                </button>
                <button className="vt-action" onClick={() => setShowSafety((s) => !s)}>
                  <b>Safety Toolkit</b>
                  <span className="vt-muted">PIN verification, 24/7 support</span>
                </button>
                {showSafety && (
                  <ul className="vt-safety">
                    <li>Check the number plate and driver photo before you get in.</li>
                    <li>Only share your PIN once you have verified the driver.</li>
                    <li>Use “Share Live Trip” so someone you trust knows where you are.</li>
                    <li>In an emergency, tap SOS to call 112.</li>
                  </ul>
                )}
                {(earlyStage || searching) && (
                  <button className="vt-cancel-link" onClick={() => setShowCancel(true)}>
                    Cancel Ride
                  </button>
                )}

                {trip && (
                  <div className="vt-box vt-route">
                    <div className="vt-stop">
                      <span className="vt-dot vt-dot-green" />
                      <div>
                        <div className="vt-stop-name">{short(trip.pickup.address)}</div>
                        <div className="vt-stop-addr">{trip.pickup.address}</div>
                      </div>
                    </div>
                    <div className="vt-stop">
                      <span className="vt-dot vt-dot-black" />
                      <div>
                        <div className="vt-stop-name">Destination</div>
                        <div className="vt-stop-addr">{trip.drop.address}</div>
                      </div>
                    </div>
                    <div className="vt-pay">
                      {trip.payment_method === 'online'
                        ? `💳 ₹${(trip.fare - billedWait).toFixed(2)} • Paid online`
                        : `💵 ₹${trip.fare.toFixed(2)} • Pay cash to driver`}
                      {billedWait > 0 && (
                        <div className="vt-muted">
                          {trip.payment_method === 'online'
                            ? `Pay ₹${billedWait.toFixed(2)} waiting charge in cash at drop-off`
                            : `Includes ₹${billedWait.toFixed(2)} waiting charge`}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="vt-map-wrap">
          <div ref={mapDivRef} className="vt-map" />
          {status === 'accepted' && driver && driver.eta_min != null && (
            <div className="vt-map-chip">
              ETA {driver.eta_min} min{driver.distance_km != null ? ' • ' + driver.distance_km + ' km' : ''}
            </div>
          )}
        </div>
      </div>

      {showCancel && (
        <div className="vt-modal-bg" onClick={() => !cancelling && setShowCancel(false)}>
          <div className="vt-modal" onClick={(e) => e.stopPropagation()}>
            <h2>Cancel this ride?</h2>
            {cancelInfo && cancelInfo.fee > 0 ? (
              <p>
                Your driver is already {status === 'arrived' ? 'at the pickup point' : 'on the way'}. You will be charged a
                cancellation fee of <b>₹{Number(cancelInfo.fee).toFixed(2)}</b>.
              </p>
            ) : cancelInfo && cancelInfo.free_seconds_left > 0 ? (
              <p>
                Free cancellation for the next <b>{Math.ceil(cancelInfo.free_seconds_left / 60)} min</b>. After that a
                cancellation fee applies.
              </p>
            ) : (
              <p>You will not be charged.</p>
            )}
            <button className="vt-btn-black" onClick={() => setShowCancel(false)} disabled={cancelling}>
              Keep my ride
            </button>
            <button className="vt-btn-light vt-danger" onClick={confirmCancel} disabled={cancelling}>
              {cancelling ? 'Cancelling…' : 'Cancel ride'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default TripLivePage