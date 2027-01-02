import React, { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import './TripPages.css'
import BookingPageHeader from './BookingPageHeader'
import { apiGet, apiPost } from '../Components/StateTransfer'
import { getOverlayClasses, loadMaps } from './BookingPage'
import TripChat from '../reusable_Components/TripChat'
import { createMover } from './vehicleMotion'
import TripEditSheet from './TripEditSheet'
import { useLiveDriver } from '../reusable_Components/liveLocation'
import { RecordingTime, useTripRecorder } from '../reusable_Components/TripRecorder'
import TripRecordings from '../reusable_Components/TripRecordings'

const BOOKING_PATH = '/go/home'
const POLL_MS = 4000
const ROUTE_REFRESH_MS = 8000
 
const short = (a) => (a || '').split(',')[0].trim()

const TripLivePage = () => {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [paying, setPaying] = useState(false)
  const [code, setCode] = useState(params.get('code') || '')
  const [data, setData] = useState(null)
  const [notice, setNotice] = useState('')
  const [ended, setEnded] = useState(null)
  const [showCancel, setShowCancel] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [showSafety, setShowSafety] = useState(false)
  const [editing, setEditing] = useState(null)
  const recorder = useTripRecorder()
  const recording = recorder.status === 'recording'
  const canRecord = recorder.code === code

  const [mapReady, setMapReady] = useState(false)

  const mapDivRef = useRef(null)
  const mapRef = useRef(null)
  const driverMarkerRef = useRef(null)
  const driverMoverRef = useRef(null)
  const pickupMarkerRef = useRef(null)
  const dropMarkerRef = useRef(null)
  const prevDropMarkerRef = useRef(null)
  const prevDropLineRef = useRef(null)
  const arrivedMarkerRef = useRef(null)
  const liveLineRef = useRef(null)
  const tripLineRef = useRef(null)
  const lastRouteRef = useRef({ key: '', at: 0 })
  const fittedRef = useRef('')
  const focusRef = useRef([])

  const fitMap = (points) => {
    const map = mapRef.current
    if (!map || !points || !points.length) return
    if (points.length === 1) {
      map.panTo(points[0])
      map.setZoom(16)
      return
    }
    const b = new window.google.maps.LatLngBounds()
    points.forEach((p) => b.extend(p))
    map.fitBounds(
      b,
      window.innerWidth > 768
        ? { top: 80, bottom: 80, left: 480, right: 80 }
        : { top: 40, bottom: 50, left: 40, right: 40 }
    )
  }
  const prevStatusRef = useRef(null)

  useEffect(() => {
    document.title = 'Your ride | Vistaride'
  }, [])

  // back from Stripe after prepaying
  const prepaySession = params.get('prepay_session')
  const prepayCancelled = params.get('prepay') === 'cancelled'
  useEffect(() => {
    if (!prepaySession && !prepayCancelled) return
    setParams({ code: params.get('code') }, { replace: true })
    if (prepayCancelled) {
      setNotice('Payment not completed. You can still pay cash.')
      return
    }
    apiPost('/api/payments/prepay/confirm', { session_id: prepaySession })
      .then((r) => {
        if (r.status === 'paid') setNotice('Payment received. No need to pay the fare in cash.')
        else if (r.status === 'refunded') setNotice('Your payment could not be applied and is being refunded.')
        else setNotice('Payment was not completed.')
      })
      .catch((e) => setNotice((e && e.message) || 'Could not check your payment yet.'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prepaySession, prepayCancelled])

  // browser "back" from Stripe restores the page with the button still busy
  useEffect(() => {
    const reset = () => setPaying(false)
    window.addEventListener('pageshow', reset)
    return () => window.removeEventListener('pageshow', reset)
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
              : {
                  title: 'Ride cancelled',
                  text: d.paid_online
                    ? 'This ride was cancelled. Your online payment is being refunded.'
                    : 'This ride was cancelled.',
                }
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
  const live = useLiveDriver(code, ['accepted', 'arrived', 'in_progress'].includes(status))
  const dLat = driver ? (live ? live.lat : driver.lat) : null
  const dLng = driver ? (live ? live.lng : driver.lng) : null
  const currentDrop = status === 'accepted' && driver && driver.current_drop ? driver.current_drop : null
  const cdLat = currentDrop ? currentDrop.lat : null
  const cdLng = currentDrop ? currentDrop.lng : null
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
  const cashExtra = (trip && trip.cash_extra) || 0
  const arrivedPoint = trip && trip.arrived_point
  const aLat = arrivedPoint ? arrivedPoint.lat : null
  const aLng = arrivedPoint ? arrivedPoint.lng : null

  useEffect(() => {
    if (!mapReady) return
    if (aLat == null) {
      arrivedMarkerRef.current?.setMap(null)
      arrivedMarkerRef.current = null
      return
    }
    const position = { lat: aLat, lng: aLng }
    if (arrivedMarkerRef.current) {
      arrivedMarkerRef.current.setPosition(position)
      return
    }
    const g = window.google.maps
    arrivedMarkerRef.current = new g.Marker({
      position,
      map: mapRef.current,
      title: 'Driver marked arrival here',
      icon: { path: g.SymbolPath.CIRCLE, scale: 7, fillColor: '#f59e0b', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 },
    })
  }, [mapReady, aLat, aLng])

  useEffect(() => {
    if (!mapReady || !trip) return
    pickupMarkerRef.current?.setPosition({ lat: trip.pickup.lat, lng: trip.pickup.lng })
    dropMarkerRef.current?.setPosition({ lat: trip.drop.lat, lng: trip.drop.lng })
    tripLineRef.current?.setMap(null)
    tripLineRef.current = null
    lastRouteRef.current = { key: '', at: 0 }
    fittedRef.current = ''
  }, [mapReady, tripKey])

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
        const { DriverOverlay } = getOverlayClasses()
        const overlay = new DriverOverlay(pos, driver.type, 0)
        overlay.setMap(map)
        driverMarkerRef.current = overlay
        driverMoverRef.current = createMover(pos, 0, (p, h) => overlay.update(p, h))
      } else {
        driverMoverRef.current.moveTo(pos)
      }
    } else if (driverMarkerRef.current) {
      driverMoverRef.current.stop()
      driverMarkerRef.current.setMap(null)
      driverMarkerRef.current = null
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

    if (cdLat != null && cdLng != null) {
      const cdPos = { lat: cdLat, lng: cdLng }
      if (!prevDropMarkerRef.current) {
        prevDropMarkerRef.current = new g.Marker({
          position: cdPos,
          map,
          title: 'Completing a trip nearby',
          icon: {
            path: g.SymbolPath.CIRCLE,
            scale: 7,
            fillColor: '#111111',
            fillOpacity: 1,
            strokeColor: '#ffffff',
            strokeWeight: 2.5,
          },
        })
      } else {
        prevDropMarkerRef.current.setPosition(cdPos)
      }
    } else if (prevDropMarkerRef.current) {
      prevDropMarkerRef.current.setMap(null)
      prevDropMarkerRef.current = null
    }

    const routeKey = `${status}:${cdLat != null ? 1 : 0}`
    const now = Date.now()
    const last = lastRouteRef.current
    if (last.key === routeKey && now - last.at < ROUTE_REFRESH_MS) return
    lastRouteRef.current = { key: routeKey, at: now }

    const draw = async () => {
      try {
        const from = dLat != null ? { lat: dLat, lng: dLng } : pickup
        let focus = []
        if (status === 'in_progress') {
          focus = await getPath(from, drop)
          setLine(liveLineRef, focus, '#000000', false)
          setLine(prevDropLineRef, [], '', false)
          setLine(tripLineRef, [], '', false)
        } else if (status === 'accepted' && cdLat != null && cdLng != null) {
          const cdPos = { lat: cdLat, lng: cdLng }
          const [leg1, leg2] = await Promise.all([getPath(from, cdPos), getPath(cdPos, pickup)])
          setLine(prevDropLineRef, leg1, '#6b7280', false)
          setLine(liveLineRef, leg2, '#276ef1', false)
          focus = [...leg1, ...leg2]
        } else if (status === 'accepted') {
          setLine(prevDropLineRef, [], '', false)
          focus = await getPath(from, pickup)
          setLine(liveLineRef, focus, '#276ef1', false)
        } else {
          setLine(prevDropLineRef, [], '', false)
          setLine(liveLineRef, [], '', false)
          focus = [pickup]
        }
        if (status !== 'in_progress' && !tripLineRef.current) {
          setLine(tripLineRef, await getPath(pickup, drop), '#276ef1', true)
        }
        focusRef.current = focus
        if (fittedRef.current !== routeKey && focus.length) {
          fitMap(focus)
          fittedRef.current = routeKey
        }
      } catch (e) {
        console.error('Route error:', e)
      }
    }
    draw()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, tripKey, status, dLat, dLng, cdLat, cdLng])

  useEffect(() => {
    return () => {
      driverMoverRef.current?.stop()
      ;[driverMarkerRef, pickupMarkerRef, dropMarkerRef, prevDropMarkerRef, prevDropLineRef, liveLineRef, tripLineRef, arrivedMarkerRef].forEach((r) => {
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
          : r.refunded
            ? 'Your online payment is being refunded.'
            : 'You have not been charged.',
      })
    } catch (e) {
      setShowCancel(false)
      setNotice((e && e.message) || 'Could not cancel the ride')
    } finally {
      setCancelling(false)
    }
  }

  const payNow = async () => {
    setPaying(true)
    try {
      const r = await apiPost('/api/rides/request/' + code + '/prepay', {
        return_path: window.location.pathname,
      })
      if (r.url) {
        window.location.assign(r.url)
        return
      }
      setNotice(r.status === 'paid' ? 'This ride is already paid.' : 'Your earlier payment is being refunded.')
    } catch (e) {
      setNotice((e && e.message) || 'Could not start the payment')
    }
    setPaying(false)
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



  const cancelInfo = data && data.cancel
  const searching = status === 'searching'
  const earlyStage = status === 'accepted' || status === 'arrived'
  const step = ['accepted', 'arrived', 'in_progress'].indexOf(status)

  let headline = 'Loading your ride…'
  let sub = ''
  let badge = ''
  if (searching) {
    headline = 'Finding you a new driver'
    sub = 'Hang tight, this usually takes less than a minute.'
    badge = 'Searching'
  } else if (status === 'accepted' && currentDrop) {
    headline = driver && driver.eta_min != null ? 'Arriving in ' + driver.eta_min + ' min' : 'Driver finishing a nearby trip'
    sub = 'Completing a drop-off nearby before heading to you'
    badge = 'Completing nearby trip'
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
    <div className="vl-page">
      <BookingPageHeader />
      <main className="vl">
        <div className="vl-mapwrap">
          <div ref={mapDivRef} className="vl-map" />
          {data && !ended && (
            <button className="vl-recenter" onClick={() => fitMap(focusRef.current)}>
              Recenter
            </button>
          )}
          {recording && !ended && (
            <button className="vr-rec-pill" onClick={() => setShowSafety(true)}>
              <i className="vr-dot" /> Recording <RecordingTime since={recorder.startedAt} />
            </button>
          )}
        </div>

        <section className="vl-sheet">
          <div className="vl-grab" />
          {ended ? (
            <>
              <h1 className="vl-title">{ended.title}</h1>
              <p className="vl-sub">{ended.text}</p>
              <button className="vl-primary" onClick={() => navigate(BOOKING_PATH, { replace: true })}>
                Book another ride
              </button>
            </>
          ) : !data ? (
            <div className="vl-bar vl-loading" aria-label="Loading your ride" />
          ) : (
            <>
              <header className="vl-head">
                <div>
                  <h1 className="vl-title">{headline}</h1>
                  <p className="vl-sub">{sub}</p>
                </div>
                {status === 'accepted' && driver && driver.eta_min != null && (
                  <div className="vl-eta">
                    <b>{driver.eta_min}</b>
                    <span>min</span>
                  </div>
                )}
              </header>

              {searching ? (
                <div className="vl-bar vl-loading" />
              ) : (
                <div className="vl-steps" aria-label={badge}>
                  {['Driver coming', 'At pickup', 'On trip'].map((label, i) => (
                    <div key={label} className={i <= step ? 'vl-step on' : 'vl-step'}>{label}</div>
                  ))}
                </div>
              )}

              {notice && <div className="vl-notice" role="status">{notice}</div>}

              {status === 'arrived' && arrivedPoint && (
                <p className="vl-sub">Driver marked arrival {arrivedPoint.gap_m} m from your pickup point (orange dot).</p>
              )}

              {currentDrop && (
                <div className="vl-queued-banner" role="status">
                  <div className="vl-qb-track">
                    <div className="vl-qb-item active">
                      <span className="vl-qb-dot" />
                      <div className="vl-qb-text">
                        <b>Dropping off current rider</b>
                        <span>{short(currentDrop.address)}{currentDrop.eta_min != null ? ` · ~${currentDrop.eta_min} min` : ''}</span>
                      </div>
                    </div>
                    <div className="vl-qb-item">
                      <span className="vl-qb-dot next" />
                      <div className="vl-qb-text">
                        <b>Heading to your pickup</b>
                        <span>{short(trip && trip.pickup.address)}</span>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {status === 'arrived' && waiting && (
                <div className={freeLeft > 0 ? 'vl-wait' : 'vl-wait paid'} role="timer">
                  <b>
                    {freeLeft > 0
                      ? `Free waiting: ${Math.floor(freeLeft / 60)}:${String(freeLeft % 60).padStart(2, '0')} left`
                      : `Waiting charge: ₹${liveFee.toFixed(2)}`}
                  </b>
                  <span>
                    After {waiting.free_seconds / 60} minutes, waiting costs ₹{waiting.rate_per_min} per minute.
                    {trip.payment_method === 'online' && ' Pay this charge in cash to your driver at drop-off.'}
                  </span>
                </div>
              )}

              {earlyStage && (
                <div className="vl-pin">
                  <div>
                    <b>Your ride PIN</b>
                    <span>Share it only after checking the number plate</span>
                  </div>
                  <div className="vl-digits">
                    {(data.otp || '----').split('').map((d, i) => <i key={i}>{d}</i>)}
                  </div>
                </div>
              )}

              {driver && !searching && (
                <div className="vl-card">
                  <div className="vl-driver">
                    {driver.avatar_url ? (
                      <img className="vl-avatar" src={driver.avatar_url} alt="" />
                    ) : (
                      <div className="vl-avatar">{(driver.name || 'D').charAt(0).toUpperCase()}</div>
                    )}
                    <div className="vl-grow">
                      <b>{driver.name}</b>
                      <span>
                        {driver.rating != null && `★ ${driver.rating.toFixed(2)}`}
                        {driver.trips > 0 && ` (${driver.trips}+ trips)`}
                      </span>
                    </div>
                    {driver.image && (
                      <img src={driver.image} alt="" style={{ width: 72, height: 48, objectFit: 'contain' }} />
                    )}
                    <div className="vl-car">
                      <b>{driver.plate}</b>
                      <span>{driver.vehicle}</span>
                    </div>
                  </div>
                  <TripChat key={code} tripCode={code} role="rider" peerName={driver.name} phone={driver.phone} />
                  {driver.phone && (
                    <div className="vl-contact">
                      <a href={'tel:' + driver.phone}>Call</a>
                    </div>
                  )}
                </div>
              )}

              <div className="vl-actions">
                <button onClick={shareTrip} disabled={!driver}>Share trip</button>
                <button onClick={() => setShowSafety(true)} aria-haspopup="dialog">
                  <span>{recording && <i className="vr-dot" />} Safety</span>
                </button>
                <a className="vl-sos" href="tel:112">SOS 112</a>
              </div>



              {trip && (
                <div className="vl-card">
                  {['pickup', 'drop'].map((key) => (
                    <div key={key} className={key === 'drop' ? 'vl-stop drop' : 'vl-stop'}>
                      <button
                        className="vl-change"
                        disabled={!trip.edit?.[`${key}_allowed`]}
                        onClick={() => setEditing(key)}
                      >
                        <span>{trip[key].address}</span>
                        {trip.edit?.[`${key}_allowed`] && <em>Change</em>}
                      </button>
                    </div>
                  ))}
                  <div className="vl-fare">
                    {trip.payment_method === 'online'
                      ? <span className="vl-paid">✓ Paid online</span>
                      : trip.payable > 0
                        ? <span>Pay cash to driver</span>
                        : <span className="vl-paid">✓ Paid with Vista Coins</span>}
                    <b>₹{(trip.payment_method === 'online' ? trip.fare - billedWait : trip.payable).toFixed(2)}</b>
                  </div>
                  {trip.coins_used > 0 && <span className="vl-small">Vista Coins used: ₹{trip.coins_used.toFixed(2)}</span>}
                  {trip.payment_method === 'cash' && trip.payable - billedWait >= 30 && (
                    <div className="vl-prepay">
                      <div>
                        <b>Skip the cash</b>
                        <span>{billedWait > 0 ? 'Waiting charge stays cash' : 'Pay the fare online now'}</span>
                      </div>
                      <button onClick={payNow} disabled={paying}>
                        {paying ? 'Opening…' : `Pay ₹${(trip.payable - billedWait).toFixed(2)}`}
                      </button>
                    </div>
                  )}
                  {billedWait > 0 && (
                    <span className="vl-small">
                      {trip.payment_method === 'online'
                        ? `Pay ₹${billedWait.toFixed(2)} waiting charge in cash at drop-off`
                        : `Includes ₹${billedWait.toFixed(2)} waiting charge`}
                    </span>
                  )}
                </div>
              )}

              {(earlyStage || searching) && (
                <button className="vl-cancel" onClick={() => setShowCancel(true)}>Cancel ride</button>
              )}
            </>
          )}
        </section>
      </main>

      {editing && !ended && trip?.edit?.[`${editing}_allowed`] && (
        <TripEditSheet
          field={editing}
          code={code}
          trip={trip}
          onClose={() => setEditing(null)}
          onDone={(message) => {
            setEditing(null)
            setNotice(message)
          }}
        />
      )}

      {showSafety && !ended && (
        <div className="vt-modal-bg" onClick={() => setShowSafety(false)}>
          <div className="vt-modal vr-safety-modal" role="dialog" aria-modal="true" aria-label="Safety" onClick={(e) => e.stopPropagation()}>
            <h2>Safety</h2>

            <div className={recording ? 'vr-rec-box on' : 'vr-rec-box'}>
              <b>
                {recording ? (
                  <>
                    <i className="vr-dot" /> Recording <RecordingTime since={recorder.startedAt} />
                  </>
                ) : 'Record trip audio'}
              </b>
              <span>
                {!canRecord
                  ? 'Available once your trip starts.'
                  : recorder.status === 'blocked'
                    ? 'Microphone access is blocked. Allow it in your browser settings, then try again.'
                    : recording
                      ? 'Keep Vistaride open and your screen on.'
                      : 'Tell everyone in the vehicle before you start.'}
              </span>
              {recording && recorder.note && <span>{recorder.note}</span>}
              <button
                className={recording ? 'vt-btn-light vt-danger' : 'vt-btn-black'}
                onClick={recording ? recorder.stopRecording : recorder.startRecording}
                disabled={!canRecord || recorder.status === 'starting'}
              >
                {recording ? 'Stop recording' : recorder.status === 'starting' ? 'Starting…' : 'Start recording'}
              </button>
            </div>

            {canRecord && <TripRecordings code={code} base="/api/trips" />}

            <ul className="vl-safety">
              <li>Check the number plate and driver photo before you get in.</li>
              <li>Only share your PIN once you have verified the driver.</li>
              <li>Share your trip so someone you trust knows where you are.</li>
              <li>In an emergency, tap SOS to call 112.</li>
            </ul>
            <button className="vt-btn-light" onClick={() => setShowSafety(false)}>Close</button>
          </div>
        </div>
      )}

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
            {trip && trip.payment_method === 'online' && <p>Your online payment will be refunded.</p>}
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