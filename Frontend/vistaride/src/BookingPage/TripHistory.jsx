import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import './TripHistory.css'
import { CardSkeletons, DetailSkeleton, MapSkeleton } from './Skeletons'
import { apiGet, apiPost } from '../Components/StateTransfer'

const RouteMap = lazy(() => import('./RouteMap'))
const BOOKING_PATH = '/go/ride'
const TYPES = ['all', 'rides', 'rentals', 'parcel']
const TOPICS = [['lost_item', 'I lost an item'], ['safety', 'Report a safety concern'], ['billing', 'Fare or billing issue'], ['support', 'Contact customer support']]

const rupees = (v) => `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
const fmt = (v, o) => (v ? new Date(v).toLocaleString('en-US', { timeZone: 'Asia/Kolkata', ...o }) : '')
const time = (v) => fmt(v, { hour: '2-digit', minute: '2-digit' })
const short = (a) => a.split(',')[0]
const cap = (s) => s[0].toUpperCase() + s.slice(1)

const Detail = ({ trip }) => {
  const navigate = useNavigate()
  const [topic, setTopic] = useState(null)
  const [message, setMessage] = useState('')
  const [note, setNote] = useState('')
  const d = trip.driver

  const download = async () => {
    try {
      const r = await apiGet(`/api/rides/history/${trip.code}/receipt`)
      const link = document.createElement('a')
      link.href = `data:application/pdf;base64,${r.pdf}`
      link.download = r.filename
      link.click()
    } catch (e) {
      setNote(e.message)
    }
  }

  const send = async () => {
    try {
      const r = await apiPost(`/api/rides/history/${trip.code}/help`, { topic, message })
      setNote(`Sent. Your ticket number is ${r.ticket_id}.`)
      setTopic(null)
      setMessage('')
    } catch (e) {
      setNote(e.message)
    }
  }

  const share = async () => {
    const text = `Vistaride trip ${trip.code}: ${trip.pickup.address} to ${trip.drop.address}, ${rupees(trip.total)}`
    try {
      if (navigator.share) await navigator.share({ text })
      else {
        await navigator.clipboard.writeText(text)
        setNote('Trip details copied.')
      }
    } catch {
      setNote('')
    }
  }

  const compare = () => {
    const q = new URLSearchParams({
      action: 'setPickup',
      'pickup[latitude]': trip.pickup.lat,
      'pickup[longitude]': trip.pickup.lng,
      'dropoff[latitude]': trip.drop.lat,
      'dropoff[longitude]': trip.drop.lng,
    })
    window.open(`https://m.uber.com/ul/?${q}`, '_blank', 'noopener')
  }

  const book = (extra) => navigate(BOOKING_PATH, { state: { pickup: trip.drop, drop: trip.pickup, ...extra } })

  return (
    <section className="th-detail">
      <div className="th-title">
        <div>
          <h2>Trip to {short(trip.drop.address)}</h2>
          <p>{fmt(trip.at, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' })}, {time(trip.started_at || trip.at)}{trip.completed_at && ` – ${time(trip.completed_at)}`}, Trip ID: #{trip.code}</p>
        </div>
        <div className="th-total">
          <div><span className={`th-badge ${trip.status}`}>{cap(trip.status)}</span><strong>{rupees(trip.total)}</strong></div>
          <p>{trip.payment_method === 'online' ? 'Paid online' : 'Cash'}</p>
        </div>
      </div>
      <div className="th-columns">
        <div>
          <Suspense fallback={<MapSkeleton />}>
            <RouteMap trip={trip} />
          </Suspense>
          {[['A', 'Pickup', trip.pickup, trip.started_at], ['B', 'Dropoff', trip.drop, trip.completed_at]].map(([k, label, p, at]) => (
            <div className="th-stop" key={k}>
              <span className={`th-pin ${k.toLowerCase()}`}>{k}</span>
              <div><small>{label}</small><b>{p.address}</b></div>
              <time>{time(at)}</time>
            </div>
          ))}
          {d && (
            <div className="th-driver">
              {d.avatar_url ? <img src={d.avatar_url} alt="" loading="lazy" decoding="async" /> : <span className="th-avatar">{d.name[0]}</span>}
              <div>
                <b>{d.name}</b>
                <small>★ {d.rating ?? 'New'} ({d.trips} trips)</small>
                <small>{d.vehicle} {d.plate}</small>
              </div>
            </div>
          )}
        </div>
        <div>
          <div className="th-fare">
            {trip.breakdown.map((x) => <div key={x.label}><span>{x.label}</span><span>{rupees(x.amount)}</span></div>)}
            <div className="th-sum"><span>Total</span><span>{rupees(trip.total)}</span></div>
            <button onClick={download}>Download Receipt (PDF)</button>
          </div>
          <h3>Need Help with this Trip?</h3>
          <div className="th-grid">
            {TOPICS.map(([id, label]) => <button key={id} aria-pressed={topic === id} onClick={() => { setTopic(id); setNote('') }}>{label}</button>)}
          </div>
          {topic && (
            <div className="th-help">
              <textarea rows="3" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Tell us what happened" />
              <button onClick={send}>Send message</button>
            </div>
          )}
          <p role="status">{note}</p>
          <h3>Other Options</h3>
          <div className="th-grid">
            {/* <button onClick={compare}><b>Compare with Uber</b><small>Check alternative fares and options</small></button> */}
            <button onClick={() => book()}><b>Book return trip</b><small>Ride again</small></button>
            <button onClick={() => book({ schedule: true })}>Schedule future ride</button>
            <button onClick={share}>Share trip details</button>
          </div>
        </div>
      </div>
    </section>
  )
}

const TripHistory = ({ onSelect }) => {
  const [filters, setFilters] = useState({ type: 'all', days: '30', status: 'completed', q: '' })
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [list, setList] = useState({ items: [], total: 0, has_more: false })
  const [selected, setSelected] = useState(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState('')

  const update = useCallback((patch) => {
    setPage(1)
    setFilters((f) => (Object.keys(patch).every((k) => f[k] === patch[k]) ? f : { ...f, ...patch }))
  }, [])

  const listRef = useRef(null)
  const endRef = useRef(null)
  const firstLoad = loading && page === 1

  useEffect(() => {
    if (!list.has_more || loading || failed || !endRef.current) return undefined
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        observer.disconnect()
        setLoading(true)
        setPage((p) => p + 1)
      },
      { root: listRef.current, rootMargin: '200px' }
    )
    observer.observe(endRef.current)
    return () => observer.disconnect()
  }, [list.has_more, loading, failed])

  useEffect(() => {
    const id = setTimeout(() => update({ q: search }), 350)
    return () => clearTimeout(id)
  }, [search, update])

  useEffect(() => {
    let alive = true
    setLoading(true)
    setFailed('')
    apiGet(`/api/rides/history?${new URLSearchParams({ ...filters, page })}`)
      .then((d) => {
        if (!alive) return
        setList((old) => ({ ...d, items: page === 1 ? d.items : [...old.items, ...d.items] }))
        if (page === 1) setSelected(d.items[0] || null)
      })
      .catch((e) => alive && setFailed(e.message))
      .finally(() => alive && setLoading(false))
    return () => { alive = false }
  }, [filters, page])

  return (
    <main className="th">
      <div className="th-bar">
        <h1><span>Activity ›</span> Trip History</h1>
        <input aria-label="Search trips" placeholder="Search trips by location or date..." value={search} onChange={(e) => setSearch(e.target.value)} />
        {TYPES.map((t) => <button key={t} className={`th-chip ${filters.type === t ? 'on' : ''}`} onClick={() => update({ type: t })}>{cap(t)}</button>)}
        <select aria-label="Period" value={filters.days} onChange={(e) => update({ days: e.target.value })}>
          <option value="30">Past 30 days</option>
          <option value="90">Past 90 days</option>
          <option value="365">Past year</option>
          <option value="0">All time</option>
        </select>
        <select aria-label="Status" value={filters.status} onChange={(e) => update({ status: e.target.value })}>
          <option value="completed">Completed</option>
          <option value="cancelled">Cancelled</option>
          <option value="all">Any status</option>
        </select>
      </div>
      <div className="th-body">
        <aside ref={listRef} aria-busy={loading}>
          <header><h2>Your Activity</h2>{firstLoad ? <span className="th-sk th-sk-count" /> : <span>({list.total} trips)</span>}</header>
          {!loading && !failed && !list.items.length && <p>No trips match these filters. Try a longer period.</p>}
          {!firstLoad && list.items.map((t) => (
            <button key={t.code} className={`th-card ${selected?.code === t.code ? 'on' : ''}`} onClick={(e) => { setSelected(t); onSelect?.(e) }}>
              <span className="th-row"><b>{fmt(t.at, { weekday: 'short', month: 'short', day: 'numeric' })}, {time(t.at)}</b><b>{rupees(t.total)}</b></span>
              <small>{t.ride_name}, {cap(t.status)}</small>
              <span>{short(t.pickup.address)} → {short(t.drop.address)}</span>
              {selected?.code === t.code && t.driver && <small>{t.driver.name}, {t.driver.vehicle} {t.driver.plate}</small>}
            </button>
          ))}
          {loading && <CardSkeletons count={firstLoad ? 5 : 2} />}
          {failed && (
            <div role="alert">
              <p>{failed}</p>
              <button onClick={() => setFilters((f) => ({ ...f }))}>Try again</button>
            </div>
          )}
          <div ref={endRef} />
        </aside>
        {firstLoad ? <DetailSkeleton /> : selected && list.items.length > 0 && <Detail key={selected.code} trip={selected} />}
      </div>
    </main>
  )
}

export default TripHistory