import React, { useEffect, useState } from 'react'
import { MIN_MOVE_M, distanceMeters, getSync, subscribeSync, shareLocation } from './locationSync'

const OPTIONS = { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
const MAPS_KEY = 'AIzaSyApzKC2nq9OCuaVQV2Jbm9cJoOHPy9kzvM'

let geocoderPromise = null

const getGeocoder = () => {
  if (!geocoderPromise) {
    geocoderPromise = new Promise((resolve, reject) => {
      const ready = () =>
        window.google.maps
          .importLibrary('geocoding')
          .then(({ Geocoder }) => resolve(new Geocoder()), reject)

      if (window.google?.maps?.importLibrary) {
        ready()
        return
      }
      window.dovMapsReady = ready
      const script = document.createElement('script')
      script.src = `https://maps.googleapis.com/maps/api/js?key=${MAPS_KEY}&loading=async&callback=dovMapsReady`
      script.async = true
      script.onerror = () => {
        script.remove()
        geocoderPromise = null
        reject(new Error('Google Maps did not load'))
      }
      document.head.appendChild(script)
    })
  }
  return geocoderPromise
}

const clock = (t) =>
  new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', second: '2-digit' })

const geoMessage = (err) =>
  err.code === 1
    ? 'Location is blocked. Allow location for this site in your browser settings, then reload.'
    : 'We can’t find your location. Turn on GPS or move to an open area.'

const DriverLocationCard = ({ online }) => {
  const [coords, setCoords] = useState(null)
  const [geoError, setGeoError] = useState(
    navigator.geolocation ? '' : 'This browser does not support location.'
  )
  const [sync, setSync] = useState(getSync)
  const [busy, setBusy] = useState(false)
  const [repeat, setRepeat] = useState(false)
  const [address, setAddress] = useState('')

  useEffect(() => {
    if (!coords) return undefined
    let stale = false
    getGeocoder()
      .then((geocoder) =>
        geocoder.geocode({ location: { lat: coords.latitude, lng: coords.longitude } })
      )
      .then(({ results }) => {
        if (!stale) setAddress(results[0]?.formatted_address || 'No address found here')
      })
      .catch((e) => {
        console.warn('Address lookup failed:', e.message)
        if (!stale) setAddress('Address unavailable')
      })
    return () => {
      stale = true
    }
  }, [coords])

  useEffect(() => {
    setSync(getSync())
    return subscribeSync(setSync)
  }, [])

  useEffect(() => {
    if (!navigator.geolocation) return undefined
    const id = navigator.geolocation.watchPosition(
      ({ coords: c }) => {
        setGeoError('')
        setCoords((prev) => {
          if (!prev) return c
          const moved = distanceMeters(
            { lat: prev.latitude, lng: prev.longitude },
            { lat: c.latitude, lng: c.longitude }
          )
          // ignore GPS jitter so the map doesn't keep reloading
          if (moved < MIN_MOVE_M && c.accuracy > prev.accuracy / 2) return prev
          setRepeat(false)
          return c
        })
      },
      (err) => setGeoError(geoMessage(err)),
      OPTIONS
    )
    return () => navigator.geolocation.clearWatch(id)
  }, [])

  const send = () => {
    setBusy(true)
    setRepeat(false)
    navigator.geolocation.getCurrentPosition(
      async (p) => {
        setCoords(p.coords)
        const result = await shareLocation(p.coords)
        setRepeat(result === 'unchanged')
        setBusy(false)
      },
      (err) => {
        setGeoError(geoMessage(err))
        setBusy(false)
      },
      OPTIONS
    )
  }

  const moved =
    coords && sync.last
      ? distanceMeters(sync.last, { lat: coords.latitude, lng: coords.longitude })
      : 0

  let banner
  if (geoError) banner = ['error', geoError]
  else if (!online) banner = ['idle', 'You’re offline. Go online to send your location.']
  else if (busy) banner = ['idle', 'Sending your location…']
  else if (sync.error) banner = ['error', `Location not updated. ${sync.error}`]
  else if (!sync.last) banner = ['warn', 'Your location has not been sent yet.']
  else if (moved >= MIN_MOVE_M)
    banner = ['warn', `You’ve moved about ${Math.round(moved)} m since the last update.`]
  else if (repeat)
    banner = ['ok', `You’re in the same spot, so nothing new was sent. Last updated at ${clock(sync.last.at)}.`]
  else banner = ['ok', `Location updated at ${clock(sync.last.at)}.`]

  const mapSrc =
    coords && MAPS_KEY
      ? `https://www.google.com/maps/embed/v1/place?key=${MAPS_KEY}&q=${coords.latitude},${coords.longitude}&zoom=16`
      : ''

  return (
    <section className="dov-card dov-loc" aria-labelledby="dov-loc-title">
      <div className="dov-loc-map">
        {mapSrc ? (
          <iframe
            title="Map of your current location"
            src={mapSrc}
            loading="lazy"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
          />
        ) : (
          <p>{!MAPS_KEY || geoError ? 'Map unavailable' : 'Finding your location…'}</p>
        )}
      </div>
      <div className="dov-loc-side">
        <h3 id="dov-loc-title">Your location</h3>
        {coords && <strong>{address || 'Finding address…'}</strong>}
        {coords && (
          <p className="dov-muted">
            {coords.latitude.toFixed(5)}, {coords.longitude.toFixed(5)}
            <br />
            Accurate to about {Math.round(coords.accuracy)} m
          </p>
        )}
        <div className={`dov-loc-banner ${banner[0]}`} role="status">
          {banner[1]}
        </div>
        <button type="button" className="dov-loc-send" disabled={!online || !coords || busy} onClick={send}>
          {busy ? 'Sending…' : 'Send my location'}
        </button>
      </div>
    </section>
  )
}

export default DriverLocationCard