import React, { useEffect, useRef, useState, useCallback } from 'react'
import './BookingPage.css'
import BookingPageHeader from './BookingPageHeader'
import { API_BASE_URL, apiGet, apiPost, apiRequest, getSession } from '../Components/StateTransfer'
import { useNavigate } from 'react-router-dom'
import Driver_OBD_Page from '../Driver_Page/Driver_OBD_Page'
import PaymentSelect from '../reusable_Components/PaymentSelect'
import FindingDriver from '../reusable_Components/FindingDriver'

const API_KEY = process.env.REACT_APP_GOOGLE_MAPS_API_KEY

const RIDE_TYPES = [
  { id: 'go', name: 'Vistaride Go', seats: 4, desc: 'Affordable compact AC rides', icon: '🚗' },
  { id: 'bike', name: 'Bike Saver', seats: 1, desc: 'Save more when not in rush', icon: '🏍️' },
  { id: 'auto', name: 'Auto', seats: 3, desc: 'Quick auto rides', icon: '🛺', tag: 'Faster' },
  { id: 'premier', name: 'Premier', seats: 4, desc: 'Comfortable sedans, top-quality drivers', icon: '🚘' },
]

const BIAS_RADIUS = 30000
const API_BASE = API_BASE_URL
const DRIVER_POLL_MS = 5000
const AVAIL_POLL_MS = 3000
const TRIP_POLL_MS = 2500
const CDN = 'https://d1a3f4spazzrp4.cloudfront.net/car-types/'
const SNAPSHOT_KEY = 'vr-booking'

const DRIVER_ICONS = {
  hatch: CDN + 'mapIconsStandard/car_general_hatch_2d.png',
  sedan: CDN + 'map70px/product/map-uberx.png',
  suv: CDN + 'mapIconsStandard/car_general_suv_2d.png',
  go: CDN + 'mapIconsStandard/car_go_2d.png',
  moto: CDN + 'mapIconsStandard/car_moto_2d.png',
}

const RIDE_ICON_MAP = {
  go: 'hatch',
  premier: 'sedan',
  xl: 'suv',
  go_priority: 'go',
  auto: 'go',
  non_ac_saver: 'hatch',
  parcel_mini_3w: 'go',
  bike: 'moto',
  parcel_bike: 'moto',
  parcel_scooter: 'moto',
}

const iconKeyFor = (type) => RIDE_ICON_MAP[type] || 'hatch'

const bearing = (a, b) => {
  const rad = Math.PI / 180
  const dLng = (b.lng - a.lng) * rad
  const y = Math.sin(dLng) * Math.cos(b.lat * rad)
  const x =
    Math.cos(a.lat * rad) * Math.sin(b.lat * rad) -
    Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos(dLng)
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360
}

const hasMoved = (a, b) => Math.abs(a.lat - b.lat) > 0.000005 || Math.abs(a.lng - b.lng) > 0.000005

const hashHeading = (id) => {
  let h = 0
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) % 360
  return h
}

const approxMeters = (a, b) => {
  const dLat = (a.lat - b.lat) * 111320
  const dLng = (a.lng - b.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180)
  return Math.sqrt(dLat * dLat + dLng * dLng)
}

const getWinterCopy = (temp, code) => {
  if (code === 45 || code === 48) {
    return { text: 'Foggy roads ahead · Safe, steady rides ready', emoji: '🌫️' }
  }
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    return { text: 'Winter showers · Stay dry with doorstep pickups', emoji: '☔' }
  }
  if (temp <= 10) {
    return { text: 'Chilly out there · Bundle up in a warm cab', emoji: '🧣' }
  }
  if (temp <= 17) {
    return { text: 'Stay warm, travel cozy on chilly days', emoji: '☕' }
  }
  if (temp <= 23) {
    return { text: 'Cool winter breeze · Smooth rides ahead', emoji: '🌤️' }
  }
  if (temp <= 29) {
    return { text: 'Pleasant winter day · Cruise comfortably', emoji: '☀️' }
  }
  return { text: 'Warm afternoon · Cool AC rides ready', emoji: '❄️' }
}

let mapsPromise = null
let overlayClasses = null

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

const getOverlayClasses = () => {
  if (overlayClasses) return overlayClasses
  const g = window.google.maps

  class DriverOverlay extends g.OverlayView {
    constructor(position, type, heading) {
      super()
      this.position = new g.LatLng(position.lat, position.lng)
      this.type = type
      this.heading = heading
      this.div = null
      this.img = null
    }

    onAdd() {
      const key = iconKeyFor(this.type)
      const size = key === 'moto' ? 30 : 42
      this.div = document.createElement('div')
      this.div.className = 'vr-driver'
      this.div.style.width = size + 'px'
      this.div.style.height = size + 'px'
      this.div.style.marginLeft = -size / 2 + 'px'
      this.div.style.marginTop = -size / 2 + 'px'
      this.img = document.createElement('img')
      this.img.src = DRIVER_ICONS[key]
      this.img.alt = ''
      this.img.draggable = false
      this.img.style.transform = 'rotate(' + this.heading + 'deg)'
      this.div.appendChild(this.img)
      this.getPanes().markerLayer.appendChild(this.div)
    }

    draw() {
      const projection = this.getProjection()
      if (!projection || !this.div) return
      const point = projection.fromLatLngToDivPixel(this.position)
      if (!point) return
      this.div.style.left = point.x + 'px'
      this.div.style.top = point.y + 'px'
    }

    onRemove() {
      if (this.div && this.div.parentNode) this.div.parentNode.removeChild(this.div)
      this.div = null
      this.img = null
    }

    update(position, heading) {
      this.position = new g.LatLng(position.lat, position.lng)
      this.heading = heading
      if (this.img) this.img.style.transform = 'rotate(' + heading + 'deg)'
      this.draw()
    }
  }

  class PickupOverlay extends g.OverlayView {
    constructor(position, text) {
      super()
      this.position = new g.LatLng(position.lat, position.lng)
      this.text = text
      this.div = null
      this.label = null
    }

    onAdd() {
      this.div = document.createElement('div')
      this.div.className = 'vr-pickup'
      const dot = document.createElement('span')
      dot.className = 'vr-pickup-dot'
      const card = document.createElement('div')
      card.className = 'vr-pickup-card'
      this.label = document.createElement('span')
      this.label.textContent = this.text
      const chev = document.createElement('b')
      chev.textContent = '›'
      card.appendChild(this.label)
      card.appendChild(chev)
      this.div.appendChild(dot)
      this.div.appendChild(card)
      this.getPanes().floatPane.appendChild(this.div)
    }

    draw() {
      const projection = this.getProjection()
      if (!projection || !this.div) return
      const point = projection.fromLatLngToDivPixel(this.position)
      if (!point) return
      this.div.style.left = point.x + 'px'
      this.div.style.top = point.y + 'px'
    }

    onRemove() {
      if (this.div && this.div.parentNode) this.div.parentNode.removeChild(this.div)
      this.div = null
      this.label = null
    }

    update(position, text) {
      this.position = new g.LatLng(position.lat, position.lng)
      this.text = text
      if (this.label) this.label.textContent = text
      this.draw()
    }
  }

  overlayClasses = { DriverOverlay, PickupOverlay }
  return overlayClasses
}

const formatTime = (date) =>
  date.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })

const SnowflakeIcon = ({ size = 14, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M12 2v20M2 12h20M4.93 4.93l14.14 14.14M19.07 4.93L4.93 19.07" />
    <path d="M12 5l-2-2m2 2l2-2M12 19l-2 2m2-2l2 2M5 12l-2-2m2 2l-2 2M19 12l2-2m-2 2l2 2" />
  </svg>
)

const SnowDriftCap = ({ variant = 'panel' }) => (
  <svg
    className={variant === 'button' ? 'vr-snow-cap vr-snow-cap-btn' : 'vr-snow-cap vr-snow-cap-panel'}
    viewBox="0 0 360 22"
    preserveAspectRatio="none"
    aria-hidden="true"
  >
    <path
      d="M0,14 C32,20 64,6 104,13 C142,19 178,4 222,12 C264,19 310,6 360,13 L360,0 L0,0 Z"
      fill="url(#vrSnowGrad)"
    />
    <defs>
      <linearGradient id="vrSnowGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#ffffff" />
        <stop offset="65%" stopColor="#f0f8ff" />
        <stop offset="100%" stopColor="#dbeeff" stopOpacity="0.95" />
      </linearGradient>
    </defs>
  </svg>
)

const WinterSnowfall = ({ active, burstSignal }) => {
  const canvasRef = useRef(null)
  const windRef = useRef(0)
  const targetWindRef = useRef(0)
  const burstsRef = useRef([])

  useEffect(() => {
    if (!burstSignal || !active) return
    const { x, y } = burstSignal
    for (let i = 0; i < 14; i += 1) {
      const angle = (Math.PI * 2 * i) / 14 + Math.random() * 0.4
      const speed = 1.2 + Math.random() * 2.4
      burstsRef.current.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.8,
        r: 1.5 + Math.random() * 2.2,
        alpha: 0.95,
      })
    }
  }, [burstSignal, active])

  useEffect(() => {
    if (!active) return undefined
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined
    const canvas = canvasRef.current
    if (!canvas) return undefined
    const ctx = canvas.getContext('2d')
    let rafId = null
    let width = (canvas.width = window.innerWidth)
    let height = (canvas.height = window.innerHeight)

    const count = Math.min(55, Math.max(26, Math.floor(width / 28)))
    const flakes = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: 1.2 + Math.random() * 2.4,
      vy: 0.45 + Math.random() * 0.85,
      sway: Math.random() * Math.PI * 2,
      swaySpeed: 0.008 + Math.random() * 0.015,
      alpha: 0.35 + Math.random() * 0.5,
    }))

    const onResize = () => {
      width = canvas.width = window.innerWidth
      height = canvas.height = window.innerHeight
    }

    const onMouseMove = (e) => {
      const norm = (e.clientX / Math.max(width, 1)) - 0.5
      targetWindRef.current = norm * 1.4
    }

    window.addEventListener('resize', onResize)
    window.addEventListener('mousemove', onMouseMove, { passive: true })

    const render = () => {
      ctx.clearRect(0, 0, width, height)
      windRef.current += (targetWindRef.current - windRef.current) * 0.04

      for (let i = 0; i < flakes.length; i += 1) {
        const f = flakes[i]
        f.sway += f.swaySpeed
        f.x += Math.sin(f.sway) * 0.45 + windRef.current
        f.y += f.vy

        if (f.y > height + 6) {
          f.y = -6
          f.x = Math.random() * width
        }
        if (f.x > width + 6) f.x = -6
        if (f.x < -6) f.x = width + 6

        ctx.beginPath()
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2)
        ctx.fillStyle = `rgba(186, 224, 255, ${f.alpha})`
        ctx.fill()
      }

      const bursts = burstsRef.current
      for (let i = bursts.length - 1; i >= 0; i -= 1) {
        const b = bursts[i]
        b.x += b.vx
        b.y += b.vy
        b.vy += 0.06
        b.alpha -= 0.028
        if (b.alpha <= 0) {
          bursts.splice(i, 1)
          continue
        }
        ctx.beginPath()
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2)
        ctx.fillStyle = `rgba(224, 242, 254, ${b.alpha})`
        ctx.fill()
      }

      rafId = requestAnimationFrame(render)
    }

    rafId = requestAnimationFrame(render)

    return () => {
      cancelAnimationFrame(rafId)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('mousemove', onMouseMove)
    }
  }, [active])

  if (!active) return null
  return <canvas ref={canvasRef} className="vr-snow-canvas" aria-hidden="true" />
}

const PlaceInput = ({ value, onChange, onSelect, placeholder, iconClass, bias }) => {
  const [suggestions, setSuggestions] = useState([])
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

const Chips = () => <div className="vr-chips" />

const BookingPage = () => {
  const mapDivRef = useRef(null)
  const mapRef = useRef(null)
  const polylineRef = useRef(null)
  const markersRef = useRef([])
  const userMarkerRef = useRef(null)
  const userCircleRef = useRef(null)
  const firstFixRef = useRef(true)
  const pendingBoundsRef = useRef(null)
  const driverOverlaysRef = useRef(new Map())
  const driverPosRef = useRef(new Map())
  const pickupLabelRef = useRef(null)
  const centerRef = useRef(null)
  const zoomTimerRef = useRef(null)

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
  const [profile, setProfile] = useState(null)
  const [rideTypes, setRideTypes] = useState([])
  const [noCars, setNoCars] = useState(false)
  const [tripCode, setTripCode] = useState(null)
  const [matched, setMatched] = useState(null)
  const [requestError, setRequestError] = useState('')
  const [payMethod, setPayMethod] = useState('cash')
  const [payNote, setPayNote] = useState('')
  const confirmedRef = useRef(false)
  const pathRef = useRef(null)
  const [paying, setPaying] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const selectedIdRef = useRef(null)
  const requestedRef = useRef(false)

  const [winterMode, setWinterMode] = useState(true)
  const [snowBurst, setSnowBurst] = useState(null)
  const [weather, setWeather] = useState({ temp: null, code: null, city: '' })

  const triggerSnowBurst = (e) => {
    if (!winterMode) return
    const rect = e.currentTarget.getBoundingClientRect()
    setSnowBurst({
      x: e.clientX || rect.left + rect.width / 2,
      y: e.clientY || rect.top + rect.height / 2,
      id: Date.now(),
    })
  }

  const hasRides = rides.length > 0
  const center = pickup ? { lat: pickup.lat, lng: pickup.lng } : userLoc
  const centerKey = center ? center.lat.toFixed(3) + ':' + center.lng.toFixed(3) : ''
  const weatherKey = center ? center.lat.toFixed(2) + ':' + center.lng.toFixed(2) : ''

  useEffect(() => {
    centerRef.current = center
  })
  useEffect(() => {
    selectedIdRef.current = selectedId
    requestedRef.current = requested
  })

  useEffect(() => {
    if (profile !== 'rider' || !weatherKey) return undefined
    const c = centerRef.current
    if (!c) return undefined
    const controller = new AbortController()
    let cancelled = false

    fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${c.lat}&longitude=${c.lng}¤t=temperature_2m,weather_code`,
      { signal: controller.signal }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data || !data.current) return
        setWeather((prev) => ({
          ...prev,
          temp: data.current.temperature_2m,
          code: data.current.weather_code,
        }))
      })
      .catch(() => {})

    if (mapReady && window.google && window.google.maps && window.google.maps.Geocoder) {
      const geocoder = new window.google.maps.Geocoder()
      geocoder
        .geocode({ location: c })
        .then(({ results }) => {
          if (cancelled || !results || !results.length) return
          const comps = results[0].address_components || []
          const cityComp =
            comps.find((x) => x.types.includes('locality')) ||
            comps.find((x) => x.types.includes('sublocality_level_1')) ||
            comps.find((x) => x.types.includes('administrative_area_level_2'))
          if (cityComp && cityComp.long_name) {
            setWeather((prev) => ({ ...prev, city: cityComp.long_name }))
          }
        })
        .catch(() => {})
    }

    return () => {
      cancelled = true
      controller.abort()
    }
  }, [profile, weatherKey, mapReady])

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

  const navigate = useNavigate()

  const restoreBooking = useCallback(() => {
    try {
      const s = JSON.parse(sessionStorage.getItem(SNAPSHOT_KEY))
      if (!s) return
      firstFixRef.current = false
      pathRef.current = s.path
      setPickup(s.pickup)
      setDrop(s.drop)
      setPickupText(s.pickupText)
      setDropText(s.dropText)
      setRoute(s.route)
      setRides(s.rides.map((r) => ({ ...r, arrival: r.arrival ? new Date(r.arrival) : null })))
      setSelectedId(s.selectedId)
      setPayMethod(s.payMethod)
    } catch (e) {
      console.warn('Could not restore booking:', e)
    }
  }, [])

  useEffect(() => {
    if (profile !== 'rider') return undefined
    let cancelled = false
    apiGet('/api/rides/active')
      .then((d) => {
        if (cancelled || !d.trip_code) return
        if (d.status === 'completed') {
          navigate('/go/trip/complete?code=' + d.trip_code, { replace: true })
        } else if (['accepted', 'arrived', 'in_progress'].includes(d.status)) {
          navigate('/go/trip/live?code=' + d.trip_code, { replace: true })
        } else if (d.status === 'requested') {
          restoreBooking()
          setTripCode(d.trip_code)
          setRequested(true)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [profile, navigate, restoreBooking])

  useEffect(() => {
    document.title = 'Request a ride with Vistaride'
  }, [])

  useEffect(() => {
    if (profile !== 'rider' || confirmedRef.current) return
    const params = new URLSearchParams(window.location.search)
    const sessionId = params.get('session_id')
    const pay = params.get('pay')
    if (!pay) return
    confirmedRef.current = true
    navigate(window.location.pathname, { replace: true })
    restoreBooking()
    if (pay === 'cancelled') {
      setPayNote('Payment cancelled. No ride was booked.')
      return
    }
    requestedRef.current = true
    setRequested(true)

    const stopSearching = (message) => {
      requestedRef.current = false
      setRequested(false)
      setPayNote(message)
    }
    apiPost('/api/payments/confirm', { session_id: sessionId })
      .then((d) => {
        if (d.status === 'refunded' || d.status === 'cancelled') {
          stopSearching('The ride could not be booked. Your payment is being refunded.')
          return
        }
        setTripCode(d.trip_code)
      })
      .catch((e) => stopSearching(e.message || 'Could not confirm the payment. If money was deducted, it will be refunded.'))
  }, [profile, navigate, restoreBooking])

  useEffect(() => {
    const onShow = (e) => {
      if (e.persisted) window.location.reload()
    }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [])

  useEffect(() => {
    let cancelled = false
    apiGet('/api/rides/types')
      .then((d) => {
        if (!cancelled && d.types && d.types.length) setRideTypes(d.types)
      })
      .catch((e) => console.error('Ride types load error:', e))
    return () => {
      cancelled = true
    }
  }, [])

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
        mapRef.current.addListener('zoom_changed', () => {
          const el = mapDivRef.current
          if (!el) return
          el.classList.add('vr-zooming')
          clearTimeout(zoomTimerRef.current)
          zoomTimerRef.current = setTimeout(() => {
            if (mapDivRef.current) mapDivRef.current.classList.remove('vr-zooming')
          }, 600)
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
    if (!mapReady || !navigator.geolocation) return undefined
    const g = window.google.maps

    const reverseGeocode = async (loc) => {
      try {
        const geocoder = new g.Geocoder()
        const { results } = await geocoder.geocode({ location: loc })
        if (results && results.length) {
          const parts = results[0].formatted_address.split(',')
          return parts.slice(0, 2).join(',').trim()
        }
      } catch (e) {}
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
      () => {},
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 }
    )

    return () => navigator.geolocation.clearWatch(watchId)
  }, [mapReady])

  const clearDrivers = useCallback(() => {
    driverOverlaysRef.current.forEach((o) => o.setMap(null))
    driverOverlaysRef.current.clear()
    driverPosRef.current.clear()
  }, [])

  const applyDrivers = useCallback((list) => {
    if (!mapRef.current || !window.google) return
    const { DriverOverlay } = getOverlayClasses()
    const overlays = driverOverlaysRef.current
    const last = driverPosRef.current
    const seen = new Set()

    list.forEach((d) => {
      seen.add(d.id)
      const pos = { lat: d.lat, lng: d.lng }
      const prev = last.get(d.id)
      let heading = prev ? prev.heading : hashHeading(d.id)
      if (prev && hasMoved(prev, pos)) heading = bearing(prev, pos)
      last.set(d.id, { lat: pos.lat, lng: pos.lng, heading })
      const existing = overlays.get(d.id)
      if (existing) {
        existing.update(pos, heading)
      } else {
        const overlay = new DriverOverlay(pos, d.type, heading)
        overlay.setMap(mapRef.current)
        overlays.set(d.id, overlay)
      }
    })

    overlays.forEach((overlay, id) => {
      if (!seen.has(id)) {
        overlay.setMap(null)
        overlays.delete(id)
        last.delete(id)
      }
    })
  }, [])

  const driverType = hasRides ? selectedId : ''
  const applyAvailability = useCallback((data) => {
    const live = data.rides || []
    const byId = new Map(live.map((r) => [r.id, r]))
    const now = new Date()

    setRides((prev) =>
      prev.map((ride) => {
        const q = byId.get(ride.id)
        if (!q) return ride
        const available = q.available && q.pickup_eta_min != null
        return {
          ...ride,
          available,
          pickupEta: q.pickup_eta_min,
          nearestKm: q.nearest_driver_km,
          driversNearby: q.drivers_nearby || 0,
          fastest: data.fastest_id === ride.id,
          arrival: available ? new Date(now.getTime() + q.pickup_eta_min * 60000) : null,
        }
      })
    )

    if (requestedRef.current) return
    const sel = byId.get(selectedIdRef.current)
    if (!(sel && sel.available)) {
      const next = live.find((r) => r.available)
      setSelectedId(next ? next.id : null)
    }
  }, [])

  const availUrl = pickup
    ? '/api/rides/availability?lat=' + pickup.lat + '&lng=' + pickup.lng +
      '&traffic_ratio=' + (route ? route.trafficRatio : 1)
    : ''

  useEffect(() => {
    if (profile !== 'rider' || !hasRides || !availUrl) return undefined
    let cancelled = false
    let timer = null

    const tick = async () => {
      try {
        const data = await apiGet(availUrl)
        if (!cancelled) applyAvailability(data)
      } catch (e) {
        console.error('Availability error:', e)
      }
      if (!cancelled) timer = setTimeout(tick, AVAIL_POLL_MS)
    }

    tick()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [profile, hasRides, availUrl, applyAvailability])

  const handleRequest = async () => {
    if (!selected || !selected.available || !route || requestedRef.current) return
    setNoCars(false)
    setRequestError('')
    setPayNote('')
    requestedRef.current = true
    setRequested(true)
    try {
      const booking = {
        quote_id: route.quoteId,
        ride_id: selected.id,
        pickup: { lat: pickup.lat, lng: pickup.lng, address: pickup.address },
        drop: { lat: drop.lat, lng: drop.lng, address: drop.address },
      }
      try {
        sessionStorage.setItem(SNAPSHOT_KEY, JSON.stringify({
          pickup, drop, pickupText, dropText, route, rides, payMethod,
          selectedId: selected.id,
          path: pathRef.current,
        }))
      } catch (e) {
        console.warn('Could not save booking:', e)
      }
      if (payMethod === 'online') {
        setPaying(true)
        const pay = await apiPost('/api/payments/checkout', { ...booking, return_path: window.location.pathname })
        window.location.assign(pay.url)
        return
      }
      const data = await apiPost('/api/rides/request', booking)
      setTripCode(data.trip_code)
    } catch (e) {
      requestedRef.current = false
      setRequested(false)
      setPaying(false)
      setRequestError(e && e.message ? e.message : 'Could not request a ride')
    }
  }

  const handleCancel = async () => {
    const code = tripCode
    requestedRef.current = false
    setRequested(false)
    setMatched(null)
    setTripCode(null)
    setRequestError('')
    if (!code) return
    try {
      const res = await apiPost('/api/rides/request/' + code + '/cancel', {})
      setPayNote(res.refunded ? 'Ride cancelled. Your payment is being refunded.' : '')
    } catch (e) {
      console.error('Cancel error:', e)
    }
  }

  useEffect(() => {
    if (!tripCode || matched) return undefined
    let cancelled = false
    let timer = null

    const tick = async () => {
      try {
        const data = await apiGet('/api/rides/request/' + tripCode + '/status')
        if (cancelled) return
        if (data.status === 'accepted' || data.status === 'arrived') {
          navigate('/go/trip/live?code=' + tripCode)
          return
        }
        if (data.status === 'cancelled') {
          requestedRef.current = false
          setRequested(false)
          setTripCode(null)
          if (data.reason === 'no_drivers') setNoCars(true)
          setPayNote(data.paid_online ? 'Your payment is being refunded.' : '')
          return
        }
      } catch (e) {
        console.error('Trip status error:', e)
      }
      if (!cancelled) timer = setTimeout(tick, TRIP_POLL_MS)
    }

    tick()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [tripCode, matched, navigate])

  useEffect(() => {
    if (profile !== 'rider' || !mapReady || !centerKey || (hasRides && !driverType)) {
      clearDrivers()
      return undefined
    }
    let cancelled = false
    let timer = null

    const tick = async () => {
      const c = centerRef.current
      if (c) {
        try {
          const url =
            '/api/drivers/nearby?lat=' + c.lat + '&lng=' + c.lng +
            (driverType ? '&type=' + encodeURIComponent(driverType) : '')
          const data = await apiGet(url)
          if (!cancelled) applyDrivers(data.drivers || [])
        } catch (e) {
          console.error('Nearby drivers error:', e)
        }
      }
      if (!cancelled) timer = setTimeout(tick, DRIVER_POLL_MS)
    }

    tick()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [profile, mapReady, hasRides, driverType, centerKey, applyDrivers, clearDrivers])

  useEffect(() => {
    if (!mapReady || !window.google) return
    if (!pickup || hasRides) {
      if (pickupLabelRef.current) {
        pickupLabelRef.current.setMap(null)
        pickupLabelRef.current = null
      }
      return
    }
    const { PickupOverlay } = getOverlayClasses()
    const pos = { lat: pickup.lat, lng: pickup.lng }
    const text = 'From ' + pickup.label
    if (pickupLabelRef.current) {
      pickupLabelRef.current.update(pos, text)
    } else {
      pickupLabelRef.current = new PickupOverlay(pos, text)
      pickupLabelRef.current.setMap(mapRef.current)
    }
  }, [mapReady, pickup, hasRides])

  useEffect(() => {
    if (!userMarkerRef.current) return
    const sameSpot = pickup && userLoc && !hasRides && approxMeters(pickup, userLoc) < 40
    userMarkerRef.current.setVisible(!sameSpot)
  }, [pickup, userLoc, hasRides])

  useEffect(() => {
    return () => {
      clearTimeout(zoomTimerRef.current)
      clearDrivers()
      if (pickupLabelRef.current) {
        pickupLabelRef.current.setMap(null)
        pickupLabelRef.current = null
      }
    }
  }, [clearDrivers])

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
    if (requestedRef.current) return
    setRides([])
    setRoute(null)
    setRequested(false)
    setNoCars(false)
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

  const handleSearch = async (e) => {
    if (e) triggerSnowBurst(e)
    if (requestedRef.current) return
    setError('')
    setPayNote('')
    setRequested(false)
    setNoCars(false)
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
      const list = catalog
        .map((ride) => {
          const q = quote.rides.find((x) => x.id === ride.id)
          if (!q) return null
          const available = q.available !== false && q.pickup_eta_min != null
          return {
            ...ride,
            tag: null,
            fare: q.fare,
            available,
            pickupEta: q.pickup_eta_min,
            nearestKm: q.nearest_driver_km,
            driversNearby: q.drivers_nearby || 0,
            fastest: quote.fastest_id === ride.id,
            surgeMultiplier: q.surge_multiplier,
            breakdown: q.breakdown,
            arrival: available ? new Date(now.getTime() + q.pickup_eta_min * 60000) : null,
          }
        })
        .filter(Boolean)
      if (!list.length) throw new Error('No prices returned')

      pathRef.current = r.overview_path.map((p) => p.toJSON())
      drawRoute(pathRef.current, pickup, drop)
      setRoute({
        distanceKm: quote.route.distance_km,
        durationMin: Math.round(quote.route.traffic_duration_min),
        trafficRatio: trafficSeconds / freeSeconds,
        surge: quote.surge.multiplier,
        reasons: quote.surge.reasons || [],
        quoteId: quote.quote_id,
        validUntil: quote.valid_until,
      })
      setRides(list)
      const firstAvailable = list.find((x) => x.available)
      setSelectedId(firstAvailable ? firstAvailable.id : null)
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
    if (!mapRef.current || !window.google) return undefined
    const t = setTimeout(() => {
      window.google.maps.event.trigger(mapRef.current, 'resize')
      if (pendingBoundsRef.current) {
        mapRef.current.fitBounds(pendingBoundsRef.current, { top: 70, bottom: 50, left: 40, right: 40 })
        pendingBoundsRef.current = null
      }
    }, 80)
    return () => clearTimeout(t)
  }, [route, mapReady])

  useEffect(() => {
    if (!mapReady || !route || !pickup || !drop || !pathRef.current || polylineRef.current) return
    drawRoute(pathRef.current, pickup, drop)
  }, [mapReady, route])

  useEffect(() => {
    if (!requested || !mapReady || !pickup) return undefined
    const g = window.google.maps
    const spot = { lat: pickup.lat, lng: pickup.lng }
    let circle = null
    let interval = null

    const start = setTimeout(() => {
      mapRef.current.panTo(spot)
      mapRef.current.setZoom(15)
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      circle = new g.Circle({ map: mapRef.current, center: spot, strokeColor: '#276ef1', strokeWeight: 2, fillColor: '#276ef1', clickable: false })
      let step = 0
      interval = setInterval(() => {
        step = (step + 1) % 50
        const p = step / 50
        circle.setRadius(60 + p * 540)
        circle.setOptions({ fillOpacity: 0.18 * (1 - p), strokeOpacity: 0.7 * (1 - p) })
      }, 50)
    }, 200)

    return () => {
      clearTimeout(start)
      clearInterval(interval)
      if (circle) circle.setMap(null)
      if (pathRef.current && polylineRef.current) {
        const bounds = new g.LatLngBounds()
        pathRef.current.forEach((p) => bounds.extend(p))
        mapRef.current.fitBounds(bounds, 50)
      }
    }
  }, [requested, mapReady, pickup])

  const selected = rides.find((r) => r.id === selectedId)
  const visibleRides = showAll ? rides : rides.filter((r) => r.available)
  const hiddenCount = rides.filter((r) => !r.available).length

  const winterCopy = weather.temp != null ? getWinterCopy(weather.temp, weather.code) : null
  const bannerLabel = winterCopy
    ? `${weather.city ? weather.city + ' · ' : 'Vistaride Winter · '}${winterCopy.text} · ${Math.round(weather.temp)}°C ${winterCopy.emoji}`
    : 'Vistaride Winter Season · Stay warm, travel cozy'

  if (profile === null) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', backgroundColor: '#ffffff' }}>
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

        <div style={{ position: 'relative', height: '3px', width: '100%', overflow: 'hidden', backgroundColor: '#eeeeee' }}>
          <div
            className="uber-anim"
            style={{
              position: 'absolute',
              top: 0,
              height: '100%',
              backgroundColor: '#000000',
              animation: 'uberSlide 1.4s cubic-bezier(0.65, 0, 0.35, 1) infinite',
            }}
          />
        </div>

        <div
          role="status"
          aria-live="polite"
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '28px',
            padding: '24px',
          }}
        >
          <div
            className="uber-anim"
            style={{
              width: '40px',
              height: '40px',
              backgroundColor: '#000000',
              animation: 'uberMorph 1.6s cubic-bezier(0.65, 0, 0.35, 1) infinite',
            }}
          />

          <p
            className="uber-anim"
            style={{
              margin: 0,
              fontSize: '15px',
              fontWeight: 500,
              letterSpacing: '0.02em',
              color: '#000000',
              animation: 'uberFade 1.6s ease-in-out infinite',
            }}
          >
            Getting things ready...
          </p>
        </div>
      </div>
    )
  }

  return profile === 'rider' ? (
    <>
      <div className={'vr-page' + (winterMode ? ' vr-winter-active' : '')}>
        <WinterSnowfall active={winterMode} burstSignal={snowBurst} />
        <BookingPageHeader />
        {!hasRides && (payNote || requested) && (
          <div className="vr-paynote" role="status">
            <span>{payNote || 'Finding your driver...'}</span>
            {requested && !hasRides && tripCode && <button onClick={handleCancel}>Cancel ride</button>}
          </div>
        )}
        <div className={hasRides ? 'vr-layout vr-layout-three' : 'vr-layout vr-layout-two'}>
          <div className={'vr-panel' + (requested ? ' vr-locked' : '') + (winterMode ? ' vr-panel-winter' : '')}>
            {winterMode && (
              <>
                <SnowDriftCap variant="panel" />
                <button
                  type="button"
                  className="vr-panel-flake"
                  onClick={triggerSnowBurst}
                  aria-label="Winter sparkle"
                >
                  <SnowflakeIcon size={16} />
                </button>
              </>
            )}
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
            <button
              className={'vr-search' + (winterMode ? ' vr-search-winter' : '')}
              onClick={handleSearch}
              disabled={loading}
            >
              {winterMode && (
                <>
                  <SnowDriftCap variant="button" />
                  <SnowflakeIcon size={12} className="vr-btn-flake vr-btn-flake-left" />
                  <SnowflakeIcon size={10} className="vr-btn-flake vr-btn-flake-right" />
                </>
              )}
              <span>{loading ? 'Searching...' : 'Search'}</span>
            </button>
          </div>

          {hasRides && (
            <div className={'vr-rides' + (requested ? ' vr-searching' : '')}>
              <div className="vr-handle" />
              {requested && (
                <FindingDriver
                  ride={selected}
                  pickup={pickup}
                  drop={drop}
                  payMethod={payMethod}
                  paying={paying}
                  tripCode={tripCode}
                  onCancel={handleCancel}
                />
              )}
              <h1 className="vr-rides-title">Choose a ride</h1>
              {route && (
                <p className="vr-rides-sub">
                  {route.durationMin} min trip, {route.distanceKm} km
                  {route.surge > 1 && <span className="vr-surge"> (fares are higher due to demand)</span>}
                </p>
              )}
              {noCars && (
                <div className="vr-nocars" role="alert">
                  No cars available right now.
                  {rides.some((r) => r.available) ? ' Choose another ride type to continue.' : ' Please try again in a moment.'}
                </div>
              )}
              {requestError && (
                <div className="vr-nocars" role="alert">{requestError}</div>
              )}
              {payNote && <div className="vr-nocars" role="alert">{payNote}</div>}
              <div className="vr-rides-list">
                {visibleRides.length === 0 && (
                  <p className="vr-empty">No drivers nearby right now. We’re still checking.</p>
                )}
                {visibleRides.map((ride, i) => {
                  const showSection = ride.section && (i === 0 || visibleRides[i - 1].section !== ride.section)
                  return (
                    <React.Fragment key={ride.id}>
                      {showSection && <h3 className="vr-section">{ride.section}</h3>}
                      <div
                        className={
                          'vr-ride' +
                          (ride.id === selectedId ? ' vr-ride-active' : '') +
                          (ride.available ? '' : ' vr-ride-disabled') +
                          (requested && ride.id !== selectedId ? ' vr-ride-locked' : '')
                        }
                        aria-disabled={!ride.available}
                        onClick={() => {
                          if (!ride.available || requested) return
                          setSelectedId(ride.id)
                          setRequested(false)
                          setNoCars(false)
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
                          <div className="vr-ride-price-m">{ride.available ? '₹' + ride.fare.toFixed(2) : 'Unavailable'}</div>
                          {ride.available ? (
                            <div className="vr-ride-time">
                              {formatTime(ride.arrival)} · {ride.pickupEta} min
                            </div>
                          ) : (
                            <div className="vr-ride-time vr-unavail">No drivers nearby</div>
                          )}
                          {ride.available && ride.fastest ? (
                            <span className="vr-tag">⚡ Faster</span>
                          ) : (
                            <div className="vr-ride-desc">{ride.desc}</div>
                          )}
                        </div>
                        <div className="vr-ride-price">{ride.available ? '₹' + ride.fare.toFixed(2) : '—'}</div>
                      </div>
                    </React.Fragment>
                  )
                })}
                {hiddenCount > 0 && (
                  <button type="button" className="vr-more" onClick={() => setShowAll((v) => !v)}>
                    {showAll ? 'Hide unavailable rides' : `Show unavailable rides (${hiddenCount})`}
                  </button>
                )}
              </div>
              {matched && (
                <div className="vr-matched">
                  <strong>{matched.name || 'Your driver'}</strong>
                  {matched.rating != null && ' · ★ ' + matched.rating.toFixed(1)}
                  <div>
                    {[matched.vehicle, matched.plate].filter(Boolean).join(' · ')}
                    {matched.eta_min != null && ' · arrives in ' + matched.eta_min + ' min'}
                  </div>
                </div>
              )}
              <div className="vr-requestbar">
                <PaymentSelect value={payMethod} onChange={setPayMethod} disabled={requested} />
                <button
                  className="vr-request"
                  disabled={!selected || !selected.available || requested}
                  onClick={handleRequest}
                >
                  {!selected || !selected.available
                    ? 'No rides available'
                    : matched
                    ? 'Driver on the way'
                    : requested
                    ? paying ? 'Opening payment...' : 'Finding your driver...'
                    : `Request ${selected.name}`}
                </button>
                {requested && (
                  <button
                    className="vr-cancel"
                    onClick={handleCancel}
                    disabled={!tripCode}
                  >
                    {matched ? 'Cancel ride' : 'Cancel'}
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="vr-map-wrap">
            <div ref={mapDivRef} className={'vr-map' + (winterMode ? ' vr-map-winter' : '')} />
            <button
              type="button"
              className={'vr-winter-banner' + (winterMode ? ' vr-winter-banner-on' : '')}
              onClick={(e) => {
                triggerSnowBurst(e)
                // setWinterMode((v) => !v)
              }}
              title={winterMode ? 'Click to pause winter effects' : 'Click to enable winter effects'}
              aria-pressed={winterMode}
            >
              <SnowflakeIcon size={14} className="vr-banner-flake" />
              <span className="vr-banner-text">{bannerLabel}</span>
            </button>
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
    </>
  ) : (
    <Driver_OBD_Page />
  )
}

export { loadMaps }
export default BookingPage