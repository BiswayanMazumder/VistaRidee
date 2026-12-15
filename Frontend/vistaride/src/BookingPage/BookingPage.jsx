import React, { useEffect, useRef, useState, useCallback } from 'react'
import './BookingPage.css'
import BookingPageHeader from './BookingPageHeader'
import { API_BASE_URL, apiGet, apiPost, apiRequest, getSession } from '../Components/StateTransfer'
import { useNavigate } from 'react-router-dom'
import Driver_OBD_Page from '../Driver_Page/Driver_OBD_Page'

const API_KEY = process.env.REACT_APP_GOOGLE_MAPS_API_KEY

const RIDE_TYPES = [
  { id: 'go', name: 'Vistaride Go', seats: 4, desc: 'Affordable compact AC rides', icon: '🚗' },
  { id: 'bike', name: 'Bike Saver', seats: 1, desc: 'Save more when not in rush', icon: '🏍️' },
  { id: 'auto', name: 'Auto', seats: 3, desc: 'Quick auto rides', icon: '🛺', tag: 'Faster' },
  { id: 'premier', name: 'Premier', seats: 4, desc: 'Comfortable sedans, top-quality drivers', icon: '🚘' },
]

const BIAS_RADIUS = 30000
const API_BASE = API_BASE_URL

let mapsPromise = null

const installBootstrap = () => {
  const c = 'google'
  const root = window[c] || (window[c] = {})
  const maps = root.maps || (root.maps = {})
  if (maps.importLibrary) return
  const libs = new Set()
  let loader = null
  const load = () => {
    if (loader) return loader
    loader = new Promise((resolve, reject) => {
      const params = new URLSearchParams()
      params.set('libraries', [...libs].join(','))
      params.set('key', API_KEY)
      params.set('v', 'weekly')
      params.set('callback', 'google.maps.__ib__')
      const script = document.createElement('script')
      script.src = 'https://maps.googleapis.com/maps/api/js?' + params.toString()
      script.onerror = () => {
        loader = null
        reject(new Error('Google Maps script could not load'))
      }
      maps.__ib__ = resolve
      document.head.appendChild(script)
    })
    return loader
  }
  maps.importLibrary = (name, ...rest) => {
    libs.add(name)
    return load().then(() => maps.importLibrary(name, ...rest))
  }
}

const loadMaps = () => {
  if (mapsPromise) return mapsPromise
  if (!API_KEY) return Promise.reject(new Error('Missing API key'))
  mapsPromise = (async () => {
    installBootstrap()
    const g = window.google.maps
    await Promise.all([
      g.importLibrary('maps'),
      g.importLibrary('places'),
      g.importLibrary('routes'),
      g.importLibrary('marker'),
      g.importLibrary('geocoding'),
    ])
    return window.google
  })().catch((e) => {
    mapsPromise = null
    throw e
  })
  return mapsPromise
}



const formatTime = (date) =>
  date.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })

const PlaceInput = ({ value, onChange, onSelect, placeholder, iconClass, bias }) => {
  const [suggestions, setSuggestions] = useState([])
  const [rideTypes, setRideTypes] = useState([])
  const [open, setOpen] = useState(false)
  const tokenRef = useRef(null)
  const serviceRef = useRef(null)
  const timerRef = useRef(null)
  const wrapRef = useRef(null)
  const biasRef = useRef(bias)

  useEffect(() => {
    biasRef.current = bias
  }, [bias])

  useEffect(() => {
    const handler = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const fetchSuggestions = useCallback(async (text) => {
    if (!text || text.trim().length < 2) {
      setSuggestions([])
      return
    }
    try {
      await loadMaps()
      const places = window.google.maps.places
      if (!serviceRef.current) serviceRef.current = new places.AutocompleteService()
      if (!tokenRef.current) tokenRef.current = new places.AutocompleteSessionToken()
      const request = {
        input: text,
        sessionToken: tokenRef.current,
        componentRestrictions: { country: 'in' },
      }
      const b = biasRef.current
      if (b) {
        const center = new window.google.maps.LatLng(b.lat, b.lng)
        request.location = center
        request.origin = center
        request.radius = BIAS_RADIUS
      }
      serviceRef.current.getPlacePredictions(request, (predictions, status) => {
        if (status === places.PlacesServiceStatus.OK && predictions) {
          setSuggestions(predictions)
          setOpen(true)
        } else {
          setSuggestions([])
        }
      })
    } catch (e) {
      setSuggestions([])
    }
  }, [])

  const handleChange = (e) => {
    const text = e.target.value
    onChange(text)
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => fetchSuggestions(text), 250)
  }

  const handlePick = (s) => {
    setOpen(false)
    setSuggestions([])
    onChange(s.description)
    const places = window.google.maps.places
    const service = new places.PlacesService(document.createElement('div'))
    service.getDetails(
      {
        placeId: s.place_id,
        fields: ['geometry', 'formatted_address', 'name'],
        sessionToken: tokenRef.current,
      },
      (place, status) => {
        tokenRef.current = null
        if (status === places.PlacesServiceStatus.OK && place && place.geometry) {
          onSelect({
            label: s.structured_formatting ? s.structured_formatting.main_text : s.description,
            address: place.formatted_address || s.description,
            lat: place.geometry.location.lat(),
            lng: place.geometry.location.lng(),
          })
        } else {
          onSelect(null)
        }
      }
    )
  }

  return (
    <div className="vr-field-wrap" ref={wrapRef}>
      <div className="vr-field">
        <span className={iconClass} />
        <input
          type="text"
          value={value}
          placeholder={placeholder}
          onChange={handleChange}
          onFocus={() => suggestions.length > 0 && setOpen(true)}
        />
      </div>
      {open && suggestions.length > 0 && (
        <ul className="vr-suggestions">
          {suggestions.map((s) => (
            <li key={s.place_id} onMouseDown={(e) => e.preventDefault()} onClick={() => handlePick(s)}>
              <span className="vr-sug-pin">📍</span>
              <div>
                <div className="vr-sug-main">
                  {s.structured_formatting ? s.structured_formatting.main_text : s.description}
                </div>
                {s.structured_formatting && s.structured_formatting.secondary_text && (
                  <div className="vr-sug-sec">{s.structured_formatting.secondary_text}</div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const BackArrow = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M19 12H5" />
    <path d="M11 6l-6 6 6 6" />
  </svg>
)

const Chips = () => (
  <div className="vr-chips">
    {/* <button className="vr-chip" type="button">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="2" strokeLinecap="round">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </svg>
      Pickup now
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 9l6 6 6-6" />
      </svg>
    </button>
    <button className="vr-chip" type="button">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="2" strokeLinecap="round">
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21c0-4 4-6 8-6s8 2 8 6" />
      </svg>
      For me
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 9l6 6 6-6" />
      </svg>
    </button> */}
  </div>
)

const BookingPage = () => {
  const mapDivRef = useRef(null)
  const mapRef = useRef(null)
  const polylineRef = useRef(null)
  const markersRef = useRef([])
  const userMarkerRef = useRef(null)
  const userCircleRef = useRef(null)
  const firstFixRef = useRef(true)
  const pendingBoundsRef = useRef(null)

  const [pickupText, setPickupText] = useState('')
  const [dropText, setDropText] = useState('')
  const [pickup, setPickup] = useState(null)
  const [drop, setDrop] = useState(null)
  const [route, setRoute] = useState(null)
  const [rides, setRides] = useState([])
  const [selectedId, setSelectedId] = useState('go')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [mapError, setMapError] = useState('')
  const [requested, setRequested] = useState(false)
  const [mapReady, setMapReady] = useState(false)
  const [userLoc, setUserLoc] = useState(null)
    const [profile, setProfile] = useState(null) // null = still loading
  useEffect(() => {
    if (!getSession()) {
      setProfile('none')
      return undefined
    }
    const controller = new AbortController()
    apiRequest('/api/auth/profile', { signal: controller.signal })
      .then((data) => setProfile(data.user_type))
      .catch((e) => {
        if (e && e.name === 'AbortError') return
        setProfile('none')
      })
    return () => controller.abort()
  }, [])
  const navigate = useNavigate();
  useEffect(() => {
    document.title = 'Request a ride with Vistaride'
  }, [])
  const [rideTypes, setRideTypes] = useState([])
  useEffect(() => {
    let cancelled = false
    // if (profile !== 'rider') return undefined
    apiGet('/api/rides/types')
      .then((d) => {
        if (!cancelled && d.types && d.types.length) setRideTypes(d.types)
      })
      .catch((e) => console.error('Ride types load error:', e))
    return () => {
      cancelled = true
    }
  },[])
    useEffect(() => {
    if (profile !== 'rider') return undefined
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
          clickableIcons: true,
        })
        setMapReady(true)
      })
      .catch((e) => {
        console.error('Maps load error:', e)
        setMapError('Map failed to load: ' + (e && e.message ? e.message : 'unknown error') + (API_KEY ? ' (key found)' : ' (key is undefined)'))
      })
    return () => {
      cancelled = true
    }
  }, [profile])

  useEffect(() => {
    if (!mapReady || !navigator.geolocation) return
    const g = window.google.maps

    const reverseGeocode = async (loc) => {
      try {
        const geocoder = new g.Geocoder()
        const { results } = await geocoder.geocode({ location: loc })
        if (results && results.length) {
          const parts = results[0].formatted_address.split(',')
          return parts.slice(0, 2).join(',').trim()
        }
      } catch (e) { }
      return 'Current location'
    }

    const watchId = navigator.geolocation.watchPosition(
      async (pos) => {
        const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude }
        const accuracy = Math.min(pos.coords.accuracy || 50, 500)
        setUserLoc(loc)

        if (!userMarkerRef.current) {
          userMarkerRef.current = new g.Marker({
            position: loc,
            map: mapRef.current,
            zIndex: 999,
            icon: {
              path: g.SymbolPath.CIRCLE,
              scale: 8,
              fillColor: '#1a73e8',
              fillOpacity: 1,
              strokeColor: '#ffffff',
              strokeWeight: 3,
            },
          })
          userCircleRef.current = new g.Circle({
            map: mapRef.current,
            center: loc,
            radius: accuracy,
            fillColor: '#1a73e8',
            fillOpacity: 0.15,
            strokeWeight: 0,
            clickable: false,
          })
        } else {
          userMarkerRef.current.setPosition(loc)
          userCircleRef.current.setCenter(loc)
          userCircleRef.current.setRadius(accuracy)
        }

        if (firstFixRef.current) {
          firstFixRef.current = false
          mapRef.current.setCenter(loc)
          mapRef.current.setZoom(15)
          const label = await reverseGeocode(loc)
          setPickup((prev) => prev || { label, address: label, lat: loc.lat, lng: loc.lng })
          setPickupText((prev) => prev || label)
        }
      },
      () => { },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 }
    )

    return () => navigator.geolocation.clearWatch(watchId)
  }, [mapReady])

  const goToMyLocation = () => {
    if (!mapRef.current || !userLoc) return
    mapRef.current.panTo(userLoc)
    mapRef.current.setZoom(16)
  }

  const clearRoute = () => {
    if (polylineRef.current) {
      polylineRef.current.setMap(null)
      polylineRef.current = null
    }
    markersRef.current.forEach((m) => m.setMap(null))
    markersRef.current = []
  }

  const backFromRides = () => {
    setRides([])
    setRoute(null)
    setRequested(false)
    clearRoute()
  }

  const drawRoute = (path, from, to) => {
    clearRoute()
    const g = window.google.maps
    polylineRef.current = new g.Polyline({
      path,
      geodesic: true,
      strokeColor: '#000000',
      strokeOpacity: 1,
      strokeWeight: 4,
      map: mapRef.current,
    })
    const startMarker = new g.Marker({
      position: { lat: from.lat, lng: from.lng },
      map: mapRef.current,
      icon: {
        path: g.SymbolPath.CIRCLE,
        scale: 6,
        fillColor: '#000000',
        fillOpacity: 1,
        strokeColor: '#ffffff',
        strokeWeight: 2,
      },
    })
    const endMarker = new g.Marker({
      position: { lat: to.lat, lng: to.lng },
      map: mapRef.current,
      icon: {
        path: 'M -6 -6 L 6 -6 L 6 6 L -6 6 z',
        scale: 1,
        fillColor: '#000000',
        fillOpacity: 1,
        strokeColor: '#ffffff',
        strokeWeight: 2,
      },
    })
    markersRef.current = [startMarker, endMarker]
    const bounds = new g.LatLngBounds()
    path.forEach((p) => bounds.extend(p))
    pendingBoundsRef.current = bounds
  }

  const handleSearch = async () => {
    setError('')
    setRequested(false)
    if (!pickup || !drop) {
      setError('Select both pickup and dropoff from the suggestions')
      return
    }
    setLoading(true)
    try {
      const g = window.google.maps
      const service = new g.DirectionsService()
      const result = await service.route({
        origin: { lat: pickup.lat, lng: pickup.lng },
        destination: { lat: drop.lat, lng: drop.lng },
        travelMode: g.TravelMode.DRIVING,
        drivingOptions: { departureTime: new Date(), trafficModel: 'bestguess' },
      })
      if (!result.routes || !result.routes.length) throw new Error('No route found')
      const r = result.routes[0]
      const leg = r.legs[0]
      const freeSeconds = leg.duration.value
      const trafficSeconds = leg.duration_in_traffic ? leg.duration_in_traffic.value : freeSeconds

      const quote = await apiPost('/api/pricing/quote', {
        pickup: { lat: pickup.lat, lng: pickup.lng },
        drop: { lat: drop.lat, lng: drop.lng },
        distance_m: leg.distance.value,
        duration_s: freeSeconds,
        traffic_duration_s: trafficSeconds,
      })

      const now = new Date()
      const catalog = rideTypes.length ? rideTypes : RIDE_TYPES
      const list = catalog.map((ride) => {
        const q = quote.rides.find((x) => x.id === ride.id)
        if (!q) return null
        return {
          ...ride,
          fare: q.fare,
          pickupEta: q.pickup_eta_min,
          surgeMultiplier: q.surge_multiplier,
          breakdown: q.breakdown,
          arrival: new Date(now.getTime() + q.pickup_eta_min * 60000),
        }
      }).filter(Boolean)
      if (!list.length) throw new Error('No prices returned')

      drawRoute(r.overview_path, pickup, drop)
      setRoute({
        distanceKm: quote.route.distance_km,
        durationMin: Math.round(quote.route.traffic_duration_min),
        surge: quote.surge.multiplier,
        reasons: quote.surge.reasons || [],
        quoteId: quote.quote_id,
        validUntil: quote.valid_until,
      })
      setRides(list)
      setSelectedId(list[0].id)
    } catch (e) {
      console.error('Route error:', e)
      setError('Could not fetch route: ' + (e && e.message ? e.message : 'unknown error'))
      setRides([])
      setRoute(null)
      clearRoute()
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!mapRef.current || !window.google) return
    const t = setTimeout(() => {
      window.google.maps.event.trigger(mapRef.current, 'resize')
      if (pendingBoundsRef.current) {
        mapRef.current.fitBounds(pendingBoundsRef.current, { top: 70, bottom: 50, left: 40, right: 40 })
        pendingBoundsRef.current = null
      }
    }, 80)
    return () => clearTimeout(t)
  }, [route])

  const selected = rides.find((r) => r.id === selectedId)
  const hasRides = rides.length > 0


if (profile === null) {
  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", backgroundColor: "#ffffff" }}>
      <BookingPageHeader />

      <style>{`
        @keyframes uberSlide {
          0%   { left: -40%; width: 40%; }
          50%  { left: 30%;  width: 60%; }
          100% { left: 100%; width: 40%; }
        }
        @keyframes uberMorph {
          0%   { border-radius: 4px;  transform: rotate(0deg)   scale(1);   }
          50%  { border-radius: 50%;  transform: rotate(180deg) scale(0.7); }
          100% { border-radius: 4px;  transform: rotate(360deg) scale(1);   }
        }
        @keyframes uberFade {
          0%, 100% { opacity: 0.35; }
          50%      { opacity: 1; }
        }
        @media (prefers-reduced-motion: reduce) {
          .uber-anim { animation: none !important; }
        }
      `}</style>

      {/* Thin sliding progress bar */}
      <div style={{ position: "relative", height: "3px", width: "100%", overflow: "hidden", backgroundColor: "#eeeeee" }}>
        <div
          className="uber-anim"
          style={{
            position: "absolute",
            top: 0,
            height: "100%",
            backgroundColor: "#000000",
            animation: "uberSlide 1.4s cubic-bezier(0.65, 0, 0.35, 1) infinite",
          }}
        />
      </div>

      {/* Center loader */}
      <div
        role="status"
        aria-live="polite"
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: "28px",
          padding: "24px",
        }}
      >
        <div
          className="uber-anim"
          style={{
            width: "40px",
            height: "40px",
            backgroundColor: "#000000",
            animation: "uberMorph 1.6s cubic-bezier(0.65, 0, 0.35, 1) infinite",
          }}
        />

        <p
          className="uber-anim"
          style={{
            margin: 0,
            fontSize: "15px",
            fontWeight: 500,
            letterSpacing: "0.02em",
            color: "#000000",
            animation: "uberFade 1.6s ease-in-out infinite",
          }}
        >
          Getting things ready...
        </p>
      </div>
    </div>
  );
}

  return (
      profile === 'rider' ? (<>
      <div>
        <BookingPageHeader />
        <div className={hasRides ? 'vr-layout vr-layout-three' : 'vr-layout vr-layout-two'}>
          <div className="vr-panel">
            <div className="vr-mobile-top">
              <button onClick={() => window.history.back()} aria-label="Back">
                <BackArrow />
              </button>
              <span>Plan your ride</span>
            </div>
            <h2 className="vr-title">Get a ride</h2>
            <Chips />
            <PlaceInput
              value={pickupText}
              onChange={(t) => {
                setPickupText(t)
                setPickup(null)
              }}
              onSelect={setPickup}
              placeholder="Pickup location"
              iconClass="vr-dot"
              bias={userLoc}
            />
            <PlaceInput
              value={dropText}
              onChange={(t) => {
                setDropText(t)
                setDrop(null)
              }}
              onSelect={setDrop}
              placeholder="Dropoff location"
              iconClass="vr-square"
              bias={userLoc}
            />
            {mapError && <div className="vr-error">{mapError}</div>}
            {error && <div className="vr-error">{error}</div>}
            <button className="vr-search" onClick={handleSearch} disabled={loading}>
              {loading ? 'Searching...' : 'Search'}
            </button>
          </div>

          {hasRides && (
            <div className="vr-rides">
              <div className="vr-handle" />
              <h1 className="vr-rides-title">Choose a ride</h1>
              <Chips />
              <div className="vr-rides-sub">
                {route.distanceKm.toFixed(1)} km · {route.durationMin} min
                {route.surge > 1 && (
                  <span className="vr-surge"> · {route.reasons.length ? route.reasons.join(', ') : 'Fares higher than usual'}: Fares higher than usual</span>
                )}
              </div>
              <div className="vr-rides-list">
                {rides.map((ride, i) => {
                  const showSection = ride.section && (i === 0 || rides[i - 1].section !== ride.section)
                  return (
                    <React.Fragment key={ride.id}>
                      {showSection && <h3 className="vr-section">{ride.section}</h3>}
                      <div
                        className={ride.id === selectedId ? 'vr-ride vr-ride-active' : 'vr-ride'}
                        onClick={() => {
                          setSelectedId(ride.id)
                          setRequested(false)
                        }}
                      >
                        <div className="vr-ride-icon">
                          {ride.image ? <img src={ride.image} alt="" loading="lazy" /> : ride.icon}
                        </div>
                        <div className="vr-ride-info">
                          <div className="vr-ride-name">
                            {ride.name}
                            {ride.seats > 0 && <span className="vr-seats"> 👤 {ride.seats}</span>}
                          </div>
                          <div className="vr-ride-price-m">₹{ride.fare.toFixed(2)}</div>
                          <div className="vr-ride-time">
                            {formatTime(ride.arrival)} · {ride.pickupEta} min
                          </div>
                          {ride.tag ? <span className="vr-tag">⚡ {ride.tag}</span> : <div className="vr-ride-desc">{ride.desc}</div>}
                        </div>
                        <div className="vr-ride-price">₹{ride.fare.toFixed(2)}</div>
                      </div>
                    </React.Fragment>
                  )
                })}
              </div>
              <div className="vr-requestbar">
                <div className="vr-pay">
                  <span className="vr-pay-icon">💵</span>
                  <span>Cash</span>
                  <svg className="vr-pay-chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M9 6l6 6-6 6" />
                  </svg>
                </div>
                <button className="vr-request" onClick={() => setRequested(true)}>
                  {requested ? 'Finding your driver...' : `Request ${selected ? selected.name : ''}`}
                </button>
              </div>
            </div>
          )}

          <div className="vr-map-wrap">
            <div ref={mapDivRef} className="vr-map" />
            <button className="vr-map-back" onClick={backFromRides} aria-label="Back">
              <BackArrow />
            </button>
            <button className="vr-locate" onClick={goToMyLocation} aria-label="My location">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="2" strokeLinecap="round">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </>) : <Driver_OBD_Page />
    
  )
}

export default BookingPage