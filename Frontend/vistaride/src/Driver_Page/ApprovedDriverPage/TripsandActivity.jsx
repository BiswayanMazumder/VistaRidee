import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import Driverpageheader from './driverpageheader'
import DriverTripFlow from './DriverTripFlow'
import './driver_page.css'
import TripRecordings from '../../reusable_Components/TripRecordings'
import { apiRequest } from '../../Components/StateTransfer'
import DriverPaymentBanner from './DriverPaymentBanner'

const call = async (path) => {
  const res = await apiRequest(path)
  if (!res || res.ok === false) throw new Error((res && res.error) || 'Something went wrong. Please try again.')
  return res
}

const OFFER_SELECTOR = '[data-trip-offer], [class*="trip-offer"], [class*="offer-card"], [class*="incoming"]'
const SOUND_URL = 'https://bvwmneprvqi5ertr.public.blob.vercel-storage.com/Amazon%20oncall%20paging%20sound%20-%20%E2%80%9CCrazy%E2%80%9D%20%F0%9F%98%A2.mp3'

const NAV = [
  { key: 'overview', label: 'Overview', path: '/go/home', icon: 'M3 11l9-8 9 8M5 10v10h14V10M10 20v-6h4v6' },
  { key: 'earnings', label: 'Earnings & Statements', path: '/driver/earnings', icon: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3zM9 8h6M9 12h6' },
  { key: 'trips', label: 'Trips & Activity', path: '/driver/trips', icon: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4 4-6 8-6s8 2 8 6' },
  { key: 'vehicles', label: 'Vehicles & Documents', path: '/driver/vehicles', icon: 'M5 16l1.5-6h11L19 16M3 16h18v3H3zM7 19v2M17 19v2' },
  { key: 'banking', label: 'Banking & Payouts', path: '/driver/banking', icon: 'M3 10l9-6 9 6H3zM5 10v8M9 10v8M15 10v8M19 10v8M3 20h18' },
  { key: 'tax', label: 'Tax Information', path: '/driver/tax', icon: 'M19 5L5 19M7 9a2 2 0 100-4 2 2 0 000 4zM17 19a2 2 0 100-4 2 2 0 000 4z' },
  { key: 'inbox', label: 'Inbox & Alerts', path: '/driver/inbox', icon: 'M3 6h18v12H3zM3 7l9 7 9-7' },
  { key: 'help', label: 'Help & Support', path: '/driver/help', icon: 'M12 22a10 10 0 100-20 10 10 0 000 20zM9.5 9.5a2.5 2.5 0 115 0c0 1.5-2.5 2-2.5 4M12 17.5v.5' },
  { key: 'settings', label: 'Account Settings', path: '/driver/settings', icon: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4' },
]

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const fmt = (d, o) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...o })
const day = (d) => fmt(d, { day: '2-digit', month: 'short' })
const time = (d) => fmt(d, { hour: '2-digit', minute: '2-digit', hour12: false })
const inr = (v) => `₹${Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const hm = (s) => `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
const short = (a) => (a || '').split(',')[0]
const cap = (s) => (s === 'in_progress' ? 'In progress' : s.charAt(0).toUpperCase() + s.slice(1))
const pc = (v) => (v === null || v === undefined ? '-' : `${v}%`)

const WEEKS = Array.from({ length: 12 }, (_, i) => {
  const from = new Date()
  from.setDate(from.getDate() - ((from.getDay() + 6) % 7) - i * 7)
  const to = new Date(from)
  to.setDate(to.getDate() + 6)
  return { from: iso(from), to: iso(to), label: `${day(from)} – ${day(to)} ${to.getFullYear()}${i ? '' : ' (Current Week)'}` }
})

const mapUrl = (t) => `https://www.google.com/maps?saddr=${t.pickup.lat},${t.pickup.lng}&daddr=${t.drop.lat},${t.drop.lng}&output=embed`

const Modal = ({ title, onClose, children }) => {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current
    if (!el.open) el.showModal()
  }, [])
  return (
    <dialog ref={ref} className="ta-modal" onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      <div className="ta-modal-box">
        <header><h3>{title}</h3><button onClick={onClose} aria-label="Close">✕</button></header>
        {children}
      </div>
    </dialog>
  )
}

const Rows = ({ data }) => (
  <dl className="ta-rows">
    {data.map(([k, v], i) => <div key={i}><dt>{k}</dt><dd>{v}</dd></div>)}
  </dl>
)

const HeatMap = ({ points }) => {
  const ref = useRef(null)
  const list = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))

  useEffect(() => {
    const valid = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
    if (!ref.current || !valid.length) return undefined
    const map = L.map(ref.current)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map)
    valid.forEach((p) => {
      const label = document.createElement('span')
      label.textContent = short(p.address)
      L.circleMarker([p.lat, p.lng], { radius: 14, stroke: false, fillColor: '#dc2626', fillOpacity: 0.35 }).bindTooltip(label).addTo(map)
    })
    const fit = () => {
      map.invalidateSize()
      map.fitBounds(valid.map((p) => [p.lat, p.lng]), { padding: [30, 30], maxZoom: 15 })
    }
    fit()
    const watcher = new ResizeObserver(fit)
    watcher.observe(ref.current)
    return () => {
      watcher.disconnect()
      map.remove()
    }
  }, [points])

  if (!list.length) return <p>Complete a trip to see your pickup hotspots.</p>
  return (
    <>
      <div ref={ref} className="ta-heat" />
      <p>Each circle is a pickup. Darker areas had more pickups.</p>
    </>
  )
}

const TripsandActivity = () => {
  const navigate = useNavigate()
  const [week, setWeek] = useState(0)
  const [tab, setTab] = useState('all')
  const [query, setQuery] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [filters, setFilters] = useState({ sort: 'newest', min_fare: '', tips: false })
  const [list, setList] = useState(null)
  const [activity, setActivity] = useState(null)
  const [overview, setOverview] = useState(null)
  const [modal, setModal] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [version, setVersion] = useState(0)
  const [toast, setToast] = useState('')
  const audio = useRef(null)

  const { from, to } = WEEKS[week]
  const params = new URLSearchParams({ from, to, status: tab, q, page, sort: filters.sort, min_fare: filters.min_fare, tips: filters.tips ? '1' : '' }).toString()

  useEffect(() => {
    const id = setTimeout(() => { setQ(query.trim()); setPage(1) }, 350)
    return () => clearTimeout(id)
  }, [query])

  useEffect(() => {
    let live = true
    setError('')
    call(`/api/driver/trips?${params}`).then((d) => live && setList(d)).catch((e) => live && setError(e.message))
    return () => { live = false }
  }, [params, version])

  useEffect(() => {
    let live = true
    call(`/api/driver/activity?from=${from}&to=${to}`).then((d) => live && setActivity(d)).catch((e) => live && setError(e.message))
    return () => { live = false }
  }, [from, to, version])

  const loadOverview = useCallback(async (refresh = false) => {
    try {
      setOverview(await call(`/api/go/home${refresh ? '?refresh=1' : ''}`))
    } catch (e) {
      setError(e.message)
    }
  }, [])

  useEffect(() => {
    loadOverview()
    const timer = setInterval(() => loadOverview(), 60000)
    const onVisible = () => document.visibilityState === 'visible' && loadOverview()
    const onStatus = () => loadOverview(true)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('driver:status', onStatus)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('driver:status', onStatus)
    }
  }, [loadOverview])

  const status = overview ? overview.driver.status : 'offline'

  useEffect(() => {
    if (status === 'offline' || !navigator.geolocation) return undefined
    let stopped = false
    const beat = () => {
      navigator.geolocation.getCurrentPosition(
        async ({ coords }) => {
          if (stopped) return
          try {
            await apiRequest('/api/driver/heartbeat', {
              method: 'POST',
              body: {
                lat: coords.latitude,
                lng: coords.longitude,
                heading: Number.isFinite(coords.heading) ? coords.heading : null,
                speed: Number.isFinite(coords.speed) ? coords.speed : null,
              },
            })
          } catch (e) {
            console.warn('Heartbeat skipped:', e.message)
          }
        },
        (err) => console.warn('Heartbeat location error:', err.message),
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
      )
    }
    beat()
    const id = setInterval(beat, 15000)
    return () => {
      stopped = true
      clearInterval(id)
    }
  }, [status])

  useEffect(() => {
    if (status === 'offline') return undefined
    if (!audio.current) {
      audio.current = new Audio(SOUND_URL)
      audio.current.loop = true
      audio.current.preload = 'auto'
    }
    const ring = audio.current
    let ringing = false
    const play = () => ring.play().catch(() => {})
    const stop = () => {
      ringing = false
      ring.pause()
      ring.currentTime = 0
    }
    const check = () => {
      if (!document.querySelector(OFFER_SELECTOR)) {
        if (ringing) stop()
        return
      }
      if (ringing) return
      ringing = true
      play()
    }
    const retry = () => ringing && ring.paused && play()
    check()
    const observer = new MutationObserver(check)
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] })
    document.addEventListener('pointerdown', retry)
    return () => {
      observer.disconnect()
      document.removeEventListener('pointerdown', retry)
      stop()
    }
  }, [status])

  useEffect(() => {
    if (!toast) return undefined
    const t = setTimeout(() => setToast(''), 4000)
    return () => clearTimeout(t)
  }, [toast])

  const tripChanged = () => {
    loadOverview(true)
    setVersion((v) => v + 1)
  }

  const close = useCallback(() => setModal(null), [])

  const openTrip = async (code, type) => {
    try {
      const { trip } = await call(`/api/driver/trips/${encodeURIComponent(code)}`)
      setModal({ type, trip })
    } catch (e) {
      setError(e.message)
    }
  }

  const exportCsv = async () => {
    setBusy(true)
    try {
      const res = await call(`/api/driver/trips/export?${params}`)
      const url = URL.createObjectURL(new Blob([res.csv], { type: 'text/csv;charset=utf-8' }))
      const a = document.createElement('a')
      a.href = url
      a.download = res.filename
      a.click()
      URL.revokeObjectURL(url)
    } catch (e) {
      setError(e.message)
    }
    setBusy(false)
  }

  const a = activity
  const rating = overview?.rating
  const vehicle = overview?.vehicle
  const tasks = overview?.documents.upcoming_tasks
  const cancelled = a ? a.driver_cancelled + a.other_cancelled : 0
  const rate = a && a.completed + a.driver_cancelled ? `${Math.round((a.completed / (a.completed + a.driver_cancelled)) * 100)}%` : '-'
  const avgKm = a?.completed ? (a.distance_km / a.completed).toFixed(1) : '0.0'
  const avgPay = a?.completed ? a.earnings / a.completed : 0
  const perHour = a?.online_seconds ? (a.completed / (a.online_seconds / 3600)).toFixed(1) : '0.0'

  const stats = a ? [
    ['Completed Trips', a.completed, `${rate} completion rate`, [['Completed', a.completed], ['Cancelled by you', a.driver_cancelled], ['Cancelled by rider or system', a.other_cancelled], ['Completion rate', rate]]],
    ['Total Distance', `${a.distance_km} km`, `${avgKm} km avg per trip`, [['Total distance', `${a.distance_km} km`], ['Average per trip', `${avgKm} km`]]],
    ['Time Online & Driving', hm(a.online_seconds), `${hm(a.driving_seconds)} active trip time`, [['Time online', hm(a.online_seconds)], ['Active trip time', hm(a.driving_seconds)], ['Trips per online hour', perHour]]],
    ['Trip Earnings', inr(a.earnings), `Includes ${inr(a.tips)} tips`, [['Trip earnings', inr(a.earnings)], ['Tips included', inr(a.tips)], ['Average per trip', inr(avgPay)]]],
  ] : []

  const trip = modal?.trip

  return (
    <div>
      <Driverpageheader />
      <div className="ejfdnsndsf">
        <aside className="dov-side">
          <nav className="dov-nav" aria-label="Driver navigation">
            {NAV.map((item) => (
              <button key={item.key} type="button" className={`dov-nav-item ${item.key === 'trips' ? 'active' : ''}`} onClick={() => navigate(item.path)}>
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={item.icon} />
                </svg>
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </aside>

        <main className="dov-main ta">
          <div className="ta-head">
            <div>
              <h1>Trips & Activity</h1>
              <p>Track your completed trips, routes, passenger ratings, and driving performance.</p>
            </div>
            <div className="ta-actions">
              <select aria-label="Week" value={week} onChange={(e) => { setWeek(Number(e.target.value)); setPage(1); setList(null); setActivity(null) }}>
                {WEEKS.map((w, i) => <option key={w.from} value={i}>{w.label}</option>)}
              </select>
              <button onClick={() => setModal({ type: 'filter', draft: filters })}>Filter Trips</button>
              <button className="ta-dark" onClick={exportCsv} disabled={busy}>{busy ? 'Exporting…' : 'Export Trip Log (CSV)'}</button>
            </div>
          </div>

          {error && <div className="ta-error" role="alert">{error}</div>}

          <div className="ta-grid">
            <div className="ta-col">
              <div className="ta-stats">
                {a ? stats.map(([label, value, sub, more]) => (
                  <button key={label} className="ta-card" onClick={() => setModal({ type: 'info', title: label, rows: more })}>
                    <span>{label}</span><strong>{value}</strong><small>{sub}</small>
                  </button>
                )) : <div className="ta-card">{error ? 'Summary could not be loaded.' : 'Loading summary…'}</div>}
              </div>

              <section className="ta-card">
                <h2>Trips Log</h2>
                <div className="ta-toolbar">
                  <nav>
                    {[['all', 'All Trips'], ['completed', 'Completed'], ['cancelled', 'Cancelled'], ['active', 'Active']].map(([key, label]) => (
                      <button key={key} className={tab === key ? 'on' : ''} onClick={() => { setTab(key); setPage(1) }}>
                        {label} ({list?.counts[key] ?? '…'})
                      </button>
                    ))}
                  </nav>
                  <input type="search" placeholder="Search trip ID, location, or passenger..." value={query} onChange={(e) => setQuery(e.target.value)} />
                </div>
                <div className="ta-scroll">
                  <table>
                    <thead>
                      <tr>{['Trip ID & Date', 'Passenger', 'Route (Pick-up → Drop-off)', 'Distance / Duration', 'Fare & Tip', 'Status', 'Actions'].map((h) => <th key={h}>{h}</th>)}</tr>
                    </thead>
                    <tbody>
                      {list?.items.map((t) => (
                        <tr key={t.code}>
                          <td>#{t.code}<small>{day(t.at)} • {time(t.at)}</small></td>
                          <td>{t.passenger}{t.stars ? ` • ${t.stars}★` : ''}</td>
                          <td>{short(t.pickup.address)} → {short(t.drop.address)}</td>
                          <td>{t.distance_km} km • {t.duration_min}m</td>
                          <td>
                            {inr(t.payout)}
                            <small>{t.payment_method === 'online' ? 'Paid online' : 'Cash trip'}</small>
                            {t.tip > 0 && <small>incl. {inr(t.tip)} tip</small>}
                          </td>
                          <td><em className={`ta-pill ${t.status}`}>{cap(t.status)}</em></td>
                          <td>
                            <button className="ta-link" onClick={() => openTrip(t.code, 'route')}>View Route</button>
                            <button className="ta-link" onClick={() => openTrip(t.code, 'trip')}>Details</button>
                          </td>
                        </tr>
                      ))}
                      {!list?.items.length && <tr><td colSpan="7">{list ? 'No trips match. Try another week or clear your filters.' : error ? 'Trips could not be loaded.' : 'Loading trips…'}</td></tr>}
                    </tbody>
                  </table>
                </div>
                {list && list.total > 0 && (
                  <footer className="ta-pages">
                    <span>Showing {(list.page - 1) * list.per_page + 1}–{(list.page - 1) * list.per_page + list.items.length} of {list.total} trips</span>
                    <div>
                      <button disabled={list.page <= 1} onClick={() => setPage(list.page - 1)} aria-label="Previous page">‹</button>
                      <span>{list.page} / {list.pages}</span>
                      <button disabled={list.page >= list.pages} onClick={() => setPage(list.page + 1)} aria-label="Next page">›</button>
                    </div>
                  </footer>
                )}
              </section>
            </div>

            <aside className="ta-col">
              <section className="ta-card">
                <h2>Recent Route Map</h2>
                {a?.last_trip ? (
                  <>
                    <iframe title="Last trip route" src={mapUrl(a.last_trip)} loading="lazy" />
                    <small>Last Trip: #{a.last_trip.code} • {a.last_trip.distance_km} km • {a.last_trip.duration_min}m</small>
                    <button className="ta-link" onClick={() => setModal({ type: 'route', trip: a.last_trip })}>Expand route</button>
                  </>
                ) : <p>{a ? 'No completed trip in this week.' : error ? 'Route could not be loaded.' : 'Loading route…'}</p>}
                {a && <button className="ta-link" onClick={() => setModal({ type: 'heat' })}>View full activity heat map</button>}
              </section>

              {rating && (
                <section className="ta-card">
                  <h2>Driver Performance</h2>
                  <Rows data={[['Acceptance Rate', pc(rating.acceptance_pct)], ['Cancellation Rate', pc(rating.cancellation_pct)], ['Driver Rating', rating.value ? `${rating.value.toFixed(2)} ★` : '-'], ['5-Star Feedback', pc(rating.five_star_pct)]]} />
                  <button className="ta-link" onClick={() => setModal({ type: 'info', title: 'How these are measured', rows: [['Acceptance Rate', 'Share of ride offers you accepted'], ['Cancellation Rate', 'Share of accepted rides you cancelled'], ['Driver Rating', `Average of ${rating.rated_trips} rated trips`], ['5-Star Feedback', 'Share of ratings that were 5 stars']] })}>What do these mean?</button>
                </section>
              )}

              {overview && (
                <section className="ta-card">
                  <h2>Active Vehicle</h2>
                  {vehicle ? (
                    <>
                      <p><b>{vehicle.name}</b> {vehicle.approved && <em className="ta-pill completed">Active & Approved</em>}</p>
                      <small>License Plate: {vehicle.plate}</small>
                      <small>Documents status: {tasks} upcoming tasks</small>
                    </>
                  ) : <p>No vehicle added yet.</p>}
                  <button className="ta-link" onClick={() => setModal({ type: 'info', title: 'Vehicle documents', rows: overview.documents.items.map((d) => [d.label, `${cap(d.state)}${d.expires_on ? ` • expires ${day(d.expires_on)}` : ''}`]) })}>Manage vehicle documents</button>
                </section>
              )}

              {a && (
                <section className="ta-card">
                  <h2>Recent Activity Feed</h2>
                  <ul className="ta-feed">
                    {a.feed.slice(0, 5).map((f, i) => (
                      <li key={i}><button onClick={() => openTrip(f.code, 'trip')}><time>{f.at && `${day(f.at)}, ${time(f.at)}`}</time><span>{f.text}</span></button></li>
                    ))}
                  </ul>
                  {!a.feed.length && <p>Your trip updates will appear here.</p>}
                  {a.feed.length > 5 && <button className="ta-link" onClick={() => setModal({ type: 'feed' })}>View all activity</button>}
                </section>
              )}
            </aside>
          </div>

          {modal?.type === 'info' && <Modal title={modal.title} onClose={close}><Rows data={modal.rows} /></Modal>}

          {modal?.type === 'heat' && <Modal title="Activity heat map" onClose={close}><HeatMap points={a?.points || []} /></Modal>}

          {modal?.type === 'feed' && (
            <Modal title="All activity" onClose={close}>
              <Rows data={(a?.feed || []).map((f, i) => [<span key={i}>{f.text}</span>, f.at && `${day(f.at)}, ${time(f.at)}`])} />
            </Modal>
          )}

          {modal?.type === 'route' && (
            <Modal title={`Route #${trip.code}`} onClose={close}>
              <iframe className="ta-big" title="Trip route" src={mapUrl(trip)} />
              <Rows data={[['Pick-up', trip.pickup.address], ['Drop-off', trip.drop.address]]} />
              <small>The map shows a suggested route, not the GPS path driven.</small>
            </Modal>
          )}

          {modal?.type === 'trip' && (
            <Modal title={`Trip #${trip.code}`} onClose={close}>
              <Rows data={[
                ['Status', `${cap(trip.status)}${trip.cancelled_by ? ` by ${trip.cancelled_by}` : ''}`],
                ['Date', `${day(trip.at)}, ${time(trip.at)}`],
                ['Passenger', trip.passenger],
                ['Ride type', trip.ride_name || '-'],
                ['Payment', trip.payment_method === 'online' ? 'Online' : 'Cash'],
                ['Rider fare', inr(trip.fare)],
                ['Pick-up', trip.pickup.address],
                ['Drop-off', trip.drop.address],
                ['Distance / Duration', `${trip.distance_km} km • ${trip.duration_min}m`],
                ...(trip.status === 'completed' ? [['Base fare', inr(trip.base)], ['Distance and time', inr(trip.distance_time)], ['Surge', inr(trip.surge)], ['Toll', inr(trip.toll)], ['Tip', inr(trip.tip)], ['Vistaride commission', `- ${inr(trip.service_fee)}`], ['You earned', inr(trip.payout)]] : []),
                ['Rating', trip.stars ? `${trip.stars} ★` : 'Not rated'],
                ...(trip.comment ? [['Comment', trip.comment]] : []),
                ...(trip.compliments.length ? [['Compliments', trip.compliments.join(', ')]] : []),
                ...(trip.note ? [['Rider note', trip.note]] : []),
              ]} />
              <TripRecordings key={trip.code} code={trip.code} />
              <button className="ta-dark" onClick={() => setModal({ type: 'route', trip })}>View Route</button>
            </Modal>
          )}

          {modal?.type === 'filter' && (
            <Modal title="Filter trips" onClose={close}>
              <label>Sort by
                <select value={modal.draft.sort} onChange={(e) => setModal({ ...modal, draft: { ...modal.draft, sort: e.target.value } })}>
                  <option value="newest">Newest first</option>
                  <option value="oldest">Oldest first</option>
                  <option value="earnings">Highest earnings</option>
                  <option value="distance">Longest distance</option>
                </select>
              </label>
              <label>Minimum earnings (₹)
                <input type="number" min="0" value={modal.draft.min_fare} onChange={(e) => setModal({ ...modal, draft: { ...modal.draft, min_fare: e.target.value } })} />
              </label>
              <label className="ta-check">
                <input type="checkbox" checked={modal.draft.tips} onChange={(e) => setModal({ ...modal, draft: { ...modal.draft, tips: e.target.checked } })} />
                Only trips with tips
              </label>
              <div className="ta-actions">
                <button onClick={() => { setFilters({ sort: 'newest', min_fare: '', tips: false }); setPage(1); close() }}>Clear filters</button>
                <button className="ta-dark" onClick={() => { setFilters(modal.draft); setPage(1); close() }}>Apply filters</button>
              </div>
            </Modal>
          )}
        </main>
      </div>
      {overview && overview.driver.can_go_online && <DriverPaymentBanner />}
      {overview && overview.driver.can_go_online && (
        <DriverTripFlow
          online={status !== 'offline'}
          acceptancePct={overview.rating.acceptance_pct}
          onChange={tripChanged}
          onNotice={setToast}
        />
      )}
      {toast && <div className="dov-toast" role="status">{toast}</div>}
    </div>
  )
}

export default TripsandActivity