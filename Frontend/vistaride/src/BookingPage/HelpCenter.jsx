import React, { useCallback, useEffect, useRef, useState } from 'react'
import { apiGet, apiPost } from '../Components/StateTransfer'
import './TripHistory.css'
import HelpModal from './HelpModal'
// import './HelpCenter.css'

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

const FAQ_ICONS = ['?', '%', '≡', '!']

const PATHS = {
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4 4',
  back: 'M19 12H5M11 6l-6 6 6 6',
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12l5 5 9-10',
  send: 'M21 3L10 14M21 3l-7 18-4-7-7-4z',
}

const Icon = ({ name }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
)

const HelpCenter = () => {
  const ref = useRef(null)
  const endRef = useRef(null)
  const idRef = useRef(null)
  const [trip, setTrip] = useState(null)
  const [topic, setTopic] = useState(null)
  const [tickets, setTickets] = useState(null)
  const [id, setId] = useState(null)
  const [data, setData] = useState(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [browse, setBrowse] = useState(false)

  const loadList = useCallback(() => {
    apiGet('/api/support/tickets').then((r) => setTickets(r.tickets)).catch((e) => setErr(e.message))
    apiGet('/api/rides/history?status=completed&days=0&page=1').then((r) => setTrip(r.items[0] || null)).catch((e) => setErr(e.message))
  }, [])

  const loadThread = useCallback((tid) => {
    apiGet(`/api/support/tickets/${tid}`)
      .then((d) => { if (idRef.current === tid) setData(d) })
      .catch((e) => setErr(e.message))
  }, [])

  useEffect(() => {
    idRef.current = id
    if (!id) return undefined
    loadThread(id)
    const timer = setInterval(() => ref.current?.open && loadThread(id), 6000)
    return () => clearInterval(timer)
  }, [id, loadThread])

  const count = data?.messages.length
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }) }, [count])

  const open = () => { setErr(''); loadList(); ref.current.showModal() }
  const back = () => { setId(null); setData(null); setText(''); setErr(''); setBrowse(false); loadList() }

  const send = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    setErr('')
    try {
      const r = await apiPost(`/api/support/tickets/${id}/messages`, { message: text.trim() })
      setData((d) => d && ({ ...d, ticket: { ...d.ticket, status: 'open' }, messages: r.messages }))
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
  const now = !t ? 0 : t.status === 'resolved' ? 3 : data.messages.length ? 1 : 0
  const match = (s) => s.toLowerCase().includes(q.trim().toLowerCase())
  const shown = tickets?.filter((x) => match(`${x.subject} ${x.number}`))
  return (
    <>
      <button className="hc-fab" onClick={open}>Help</button>
      <dialog ref={ref} className="hc" aria-label="Help">
        <header>
          {(id || browse) && <button onClick={back} aria-label="Back"><Icon name="back" /></button>}
          <h2>{id ? (t?.number || 'Ticket') : browse ? 'Help topics' : 'Help'}</h2>
          <button onClick={() => ref.current.close()} aria-label="Close"><Icon name="close" /></button>
        </header>

        {!id && !browse && (
          <>
            <section>
              <label className="hc-search">
                <Icon name="search" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search help or tickets..." aria-label="Search help or tickets" />
              </label>
              <div className="hc-head"><h3>Your tickets</h3><small>Active &amp; recent</small></div>
              {!tickets && <p>Loading tickets…</p>}
              {tickets?.length === 0 && <p>No tickets yet.</p>}
              {tickets?.length > 0 && shown.length === 0 && <p>No matching tickets.</p>}
              {shown?.map((x) => (
                <button key={x.id} className="hc-ticket" onClick={() => { setErr(''); setId(x.id) }}>
                  <span>
                    <b>{x.subject}</b>
                    <small>{x.number} · {when(x.at)}</small>
                  </span>
                  <em className={`hc-status ${x.status}`}>{STATUS[x.status]}</em>
                </button>
              ))}
              <h3>Common questions</h3>
              {FAQ.map(([question, answer], i) => match(`${question} ${answer}`) && (
                <details key={question}>
                  <summary><i>{FAQ_ICONS[i]}</i>{question}</summary>
                  <p>{answer}</p>
                  {question === 'I feel unsafe' && <a href="tel:112">Call 112</a>}
                </details>
              ))}
            </section>
            <nav className="hc-actions">
              <button onClick={() => setBrowse(true)}>Browse all help topics</button>
              <button className="dark" disabled={!trip} onClick={() => setTopic(['support', 'Something else'])}>Contact support team</button>
            </nav>
          </>
        )}

        {!id && browse && (
          <section>
            {!trip && <p>You have no trips to get help with yet.</p>}
            {trip && (
              <>
                <h3>Get help with your last trip</h3>
                <small>{trip.drop.address.split(',')[0]} · {when(trip.at)} · ₹{trip.total}</small>
                {TOPICS.map(([key, label]) => (
                  <button key={key} className="hc-row" onClick={() => setTopic([key, label])}>{label}</button>
                ))}
                <p>For an older trip, pick it in your trip history.</p>
              </>
            )}
          </section>
        )}

        {t && (
          <>
            <div className="hc-info">
              <b>{t.subject}</b>
              <small>{t.trip_code && `Trip #${t.trip_code} · `}Raised {when(t.at)}</small>
              <ol className="hc-steps">
                {STEPS.map((s, i) => (
                  <li key={s} className={i < now || now === 3 ? 'done' : i === now ? 'current' : ''}>
                    <i>{(i < now || now === 3) && <Icon name="check" />}</i>{s}
                  </li>
                ))}
              </ol>
              {t.status !== 'resolved' && <button onClick={resolve}><Icon name="check" />Mark as resolved</button>}
            </div>
            <section className="hc-chat" aria-live="polite">
              <div className="rider"><p>{t.message.split('\n\n--- Chat')[0]}</p><small>You · {when(t.at)}</small></div>
              {data.messages.map((m) => (
                <div key={m.id} className={m.role}><p>{m.text}</p><small>{WHO[m.role]} · {when(m.at)}</small></div>
              ))}
              {busy && <small>Sending…</small>}
              <span ref={endRef} />
            </section>
            <footer>
              <input value={text} maxLength="1000" onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && send()} aria-label="Message"
                placeholder={t.status === 'resolved' ? 'Reply to reopen this ticket' : 'Write a message...'} />
              <button onClick={send} disabled={busy || !text.trim()}><Icon name="send" />Send</button>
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