import React, { useCallback, useEffect, useRef, useState } from 'react'
import { apiGet, apiPost } from '../Components/StateTransfer'
import './TripHistory.css'
import HelpModal from './HelpModal'

const TOPICS = [['lost_item', 'I lost an item'], ['billing', 'Fare or billing issue'], ['safety', 'Safety concern'], ['support', 'Something else']]
const STEPS = ['Received', 'In progress', 'Resolved']

const FAQ = [
  ['How do I report a lost item?', 'Select the trip, choose “I lost an item”, then raise a ticket.'],
  ['Why is my fare different?', 'Waiting time, route or pickup changes, tolls and taxes can change it. The fare breakdown on the trip shows each part.'],
  ['How do I get a receipt?', 'Select the trip and press Download Receipt (PDF).'],
  ['I feel unsafe', 'Call 112 first. Then choose “Report a safety concern” on the trip.'],
]
const STATUS = { open: 'Open', pending: 'Replied', resolved: 'Resolved' }
const WHO = { rider: 'You', ai: 'Assistant', agent: 'Support agent' }
const when = (v) => new Date(v).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

const HelpCenter = () => {
  const ref = useRef(null)
  const endRef = useRef(null)
  const [trip, setTrip] = useState(null)
  const [topic, setTopic] = useState(null)
  const [tickets, setTickets] = useState(null)
  const [id, setId] = useState(null)
  const [data, setData] = useState(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const loadList = useCallback(() => {
    apiGet('/api/support/tickets').then((r) => setTickets(r.tickets)).catch((e) => setErr(e.message))
    apiGet('/api/rides/history?status=all&days=0&page=1').then((r) => setTrip(r.items[0] || null)).catch((e) => setErr(e.message))
  }, [])

  const loadThread = useCallback((tid) => {
    apiGet(`/api/support/tickets/${tid}`).then(setData).catch((e) => setErr(e.message))
  }, [])

  useEffect(() => {
    if (!id) return undefined
    loadThread(id)
    const timer = setInterval(() => ref.current?.open && loadThread(id), 6000)
    return () => clearInterval(timer)
  }, [id, loadThread])

  const count = data?.messages.length
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }) }, [count])

  const open = () => { setErr(''); loadList(); ref.current.showModal() }
  const back = () => { setId(null); setData(null); setText(''); setErr(''); loadList() }

  const send = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    setErr('')
    try {
      const r = await apiPost(`/api/support/tickets/${id}/messages`, { message: text.trim() })
      setData((d) => ({ ...d, ticket: { ...d.ticket, status: 'open' }, messages: r.messages }))
      setText('')
    } catch (e) {
      setErr(e.message)
    }
    setBusy(false)
  }

  const resolve = async () => {
    try {
      await apiPost(`/api/support/tickets/${id}/resolve`, {})
      loadThread(id)
    } catch (e) {
      setErr(e.message)
    }
  }

  const t = data?.ticket
  const step = !t ? 0 : t.status === 'resolved' ? 3 : data.messages.length ? 2 : 1
  return (
    <>
      <button className="hc-fab" onClick={open}>Help</button>
      <dialog ref={ref} className="hc" aria-label="Help">
        <header>
          {id && <button onClick={back} aria-label="Back">←</button>}
          <h2>{id ? (t?.number || 'Ticket') : 'Help'}</h2>
          <button onClick={() => ref.current.close()} aria-label="Close">✕</button>
        </header>

        {!id && (
          <section>
            {trip && (
              <>
                <h3>Get help with your last trip</h3>
                <small>{trip.drop.address.split(',')[0]}, {when(trip.at)}, ₹{trip.total}</small>
                {TOPICS.map(([key, label]) => (
                  <button key={key} className="hc-row" onClick={() => setTopic([key, label])}>{label}<span>›</span></button>
                ))}
                <small>For an older trip, pick it in your trip history.</small>
              </>
            )}
            <h3>Your tickets</h3>
            {!tickets && <p>Loading tickets…</p>}
            {tickets?.length === 0 && <p>No tickets yet.</p>}
            {tickets?.map((x) => (
              <button key={x.id} className="hc-ticket" onClick={() => { setErr(''); setId(x.id) }}>
                <b>{x.subject}</b>
                <span className={`hc-status ${x.status}`}>{STATUS[x.status]}</span>
                <small>{x.number}, {when(x.at)}</small>
              </button>
            ))}
            <h3>Common questions</h3>
            {FAQ.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}
            <a className="hc-sos" href="tel:112">Call emergency services (112)</a>
          </section>
        )}

        {t && (
          <>
            <div className="hc-info">
              <b>{t.subject}</b>
              {t.trip_code && <small>Trip #{t.trip_code}</small>}
              <ol className="hc-steps">
                {STEPS.map((s, i) => <li key={s} className={i < step ? 'done' : ''}>{s}</li>)}
              </ol>
              {t.status !== 'resolved' && <button onClick={resolve}>Mark as resolved</button>}
            </div>
            <section className="hc-chat" aria-live="polite">
              <div className="rider"><p>{t.message.split('\n\n--- Chat')[0]}</p><small>You, {when(t.at)}</small></div>
              {data.messages.map((m) => (
                <div key={m.id} className={m.role}><p>{m.text}</p><small>{WHO[m.role]}, {when(m.at)}</small></div>
              ))}
              {busy && <small>Sending…</small>}
              <span ref={endRef} />
            </section>
            <footer>
              <input value={text} maxLength="1000" onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && send()} aria-label="Message"
                placeholder={t.status === 'resolved' ? 'Reply to reopen this ticket' : 'Write a message'} />
              <button onClick={send} disabled={busy || !text.trim()}>Send</button>
            </footer>
          </>
        )}
        {err && <p role="alert">{err}</p>}
      </dialog>
      {topic && trip && (
        <HelpModal key={topic[0]} tripCode={trip.code} topic={topic[0]} title={topic[1]}
          onClose={() => { setTopic(null); loadList() }} onRaised={loadList} />
      )}
    </>
  )
}

export default HelpCenter