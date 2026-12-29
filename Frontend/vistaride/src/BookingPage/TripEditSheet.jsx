import React, { useEffect, useRef, useState } from 'react'
import { apiPost } from '../Components/StateTransfer'
import { loadMaps } from './BookingPage'
import './TripPages.css'
const money = (n) => '₹' + Number(n).toFixed(2)

const metres = (a, b) => {
  const rad = (d) => (d * Math.PI) / 180
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2
  return 12742000 * Math.asin(Math.sqrt(h))
}

const TripEditSheet = ({ field, code, trip, onClose, onDone }) => {
  const isDrop = field === 'drop'
  const current = trip[field]
  const origin = isDrop ? trip.edit.original_drop : trip.edit.original_pickup
  const maxKm = isDrop ? trip.edit.drop_max_km : trip.edit.pickup_max_km

  const [place, setPlace] = useState({ lat: current.lat, lng: current.lng, address: current.address })
  const [query, setQuery] = useState('')
  const [items, setItems] = useState([])
  const [searching, setSearching] = useState(false)
  const [moving, setMoving] = useState(false)
  const [quote, setQuote] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const mapDivRef = useRef(null)
  const mapRef = useRef(null)
  const tokenRef = useRef(null)

  const outside = metres(origin, place) > maxKm * 1000
  const unchanged = metres(current, place) < 10

  const reverse = async (point) => {
    try {
      const { Geocoder } = await window.google.maps.importLibrary('geocoding')
      const res = await new Geocoder().geocode({ location: point })
      setPlace({ ...point, address: res.results[0].formatted_address })
    } catch (e) {
      setError('Could not read that address. Move the pin and try again.')
    }
    setMoving(false)
  }

  useEffect(() => {
    let alive = true
    let dragged = false
    loadMaps().then(async () => {
      const { Map, Circle } = await window.google.maps.importLibrary('maps')
      if (!alive || !mapDivRef.current) return
      const map = new Map(mapDivRef.current, {
        center: { lat: current.lat, lng: current.lng },
        zoom: 15,
        disableDefaultUI: true,
        zoomControl: true,
        gestureHandling: 'greedy',
      })
      new Circle({
        map,
        center: origin,
        radius: maxKm * 1000,
        strokeColor: '#276ef1',
        strokeWeight: 1.5,
        fillColor: '#276ef1',
        fillOpacity: 0.07,
        clickable: false,
      })
      map.addListener('dragstart', () => {
        dragged = true
        setMoving(true)
        setError('')
      })
      map.addListener('idle', () => {
        if (!dragged) return
        dragged = false
        const c = map.getCenter()
        reverse({ lat: c.lat(), lng: c.lng() })
      })
      mapRef.current = map
    })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    const input = query.trim()
    if (input.length < 3) {
      setItems([])
      setSearching(false)
      return undefined
    }
    let alive = true
    setSearching(true)
    const timer = setTimeout(async () => {
      try {
        await loadMaps()
        const g = window.google.maps
        const places = g.places
        if (!tokenRef.current) tokenRef.current = new places.AutocompleteSessionToken()
        const center = new g.LatLng(origin.lat, origin.lng)
        new places.AutocompleteService().getPlacePredictions(
          {
            input,
            sessionToken: tokenRef.current,
            componentRestrictions: { country: 'in' },
            location: center,
            origin: center,
            radius: maxKm * 1000,
          },
          (predictions, status) => {
            if (!alive) return
            const ok = status === places.PlacesServiceStatus.OK
            setItems(ok && predictions ? predictions : [])
            setSearching(false)
            if (ok) setError('')
            else if (status === places.PlacesServiceStatus.ZERO_RESULTS) setError('No places found. Try another name.')
            else setError('Search is unavailable. Move the pin on the map instead.')
          }
        )
      } catch (e) {
        if (!alive) return
        setSearching(false)
        setError('Search is unavailable. Move the pin on the map instead.')
      }
    }, 300)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [query])

  const goTo = (point) => {
    mapRef.current?.panTo(point)
    mapRef.current?.setZoom(16)
  }

  const pick = (prediction) => {
    setItems([])
    setQuery('')
    setError('')
    setMoving(true)
    const places = window.google.maps.places
    new places.PlacesService(document.createElement('div')).getDetails(
      {
        placeId: prediction.place_id,
        fields: ['geometry', 'formatted_address', 'name'],
        sessionToken: tokenRef.current,
      },
      (result, status) => {
        tokenRef.current = null
        setMoving(false)
        if (status !== places.PlacesServiceStatus.OK || !result?.geometry) {
          setError('Could not load that place.')
          return
        }
        const point = { lat: result.geometry.location.lat(), lng: result.geometry.location.lng() }
        const name = result.name || ''
        const address = result.formatted_address || prediction.description
        setPlace({ ...point, address: address.startsWith(name) ? address : `${name}, ${address}` })
        goTo(point)
      }
    )
  }

  const useMyLocation = () => {
    setMoving(true)
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const point = { lat: coords.latitude, lng: coords.longitude }
        goTo(point)
        reverse(point)
      },
      () => {
        setMoving(false)
        setError('Location access is off.')
      },
      { enableHighAccuracy: true, timeout: 8000 }
    )
  }

  const review = async () => {
    setBusy(true)
    setError('')
    try {
      const r = await apiPost(`/api/rides/request/${code}/edit/preview`, { field, ...place })
      setQuote(r)
    } catch (e) {
      setError(e?.message || 'Could not get the new fare')
    }
    setBusy(false)
  }

  const confirm = async () => {
    setBusy(true)
    setError('')
    try {
      await apiPost(`/api/rides/request/${code}/edit/confirm`, { token: quote.token })
      onDone(isDrop ? 'Drop location updated.' : 'Pickup location updated.')
    } catch (e) {
      setError(e?.message || 'Could not update your ride')
      setQuote(null)
      setBusy(false)
    }
  }

  return (
    <div className="te-bg" onClick={() => !busy && onClose()}>
      <div className="te-sheet" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <header className="te-head">
          <div>
            <h2>{isDrop ? 'Change drop' : 'Change pickup'}</h2>
            <span>Within {maxKm} km of your original {field}</span>
          </div>
          <button className="te-x" onClick={onClose} disabled={busy} aria-label="Close">✕</button>
        </header>

        <div className="te-body" hidden={!!quote}>
          <div className="te-search">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search a place or address"
              aria-label="Search location"
            />
            {(searching || items.length > 0) && (
              <ul className="te-list">
                {searching && <li className="te-muted">Searching…</li>}
                {!searching && items.map((p) => (
                  <li key={p.place_id}>
                    <button onClick={() => pick(p)}>
                      <b>{p.structured_formatting?.main_text || p.description}</b>
                      <span>{p.structured_formatting?.secondary_text}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="te-mapbox">
            <div ref={mapDivRef} className="te-map" />
            <div className={moving ? 'te-pin up' : 'te-pin'} />
            {!isDrop && <button className="te-me" onClick={useMyLocation}>Use my location</button>}
          </div>
          <p className="te-address">{moving ? 'Finding address…' : place.address}</p>
          {outside && <p className="te-error">That is outside the {maxKm} km circle.</p>}
        </div>

        {quote && (
          <div className="te-body">
            <p className="te-address">{place.address}</p>
            <div className="te-fare">
              <div><span>Current fare</span><b>{money(quote.old_fare)}</b></div>
              <div><span>New fare</span><b className="te-big">{money(quote.new_fare)}</b></div>
              <div className={quote.diff > 0 ? 'te-diff up' : 'te-diff'}>
                {quote.diff === 0 ? 'No change in fare' : `${money(Math.abs(quote.diff))} ${quote.diff > 0 ? 'more' : 'less'}`}
              </div>
            </div>
            {quote.payment_method === 'online' && quote.diff !== 0 && (
              <p className="te-muted">
                {quote.diff > 0
                  ? 'Pay the extra amount in cash to your driver.'
                  : 'The difference will be adjusted against any cash due, and the rest refunded.'}
              </p>
            )}
          </div>
        )}

        {error && <p className="te-error" role="alert">{error}</p>}

        <footer className="te-foot">
          {quote ? (
            <>
              <button className="te-light" onClick={() => setQuote(null)} disabled={busy}>Back</button>
              <button className="te-dark" onClick={confirm} disabled={busy}>
                {busy ? 'Updating…' : 'Confirm change'}
              </button>
            </>
          ) : (
            <button className="te-dark" onClick={review} disabled={busy || moving || outside || unchanged}>
              {busy ? 'Checking fare…' : 'Review new fare'}
            </button>
          )}
        </footer>
      </div>
    </div>
  )
}

export default TripEditSheet