import React, { useEffect, useRef, useState } from 'react'
import { apiGet, apiPost } from '../Components/StateTransfer'
import './HelpModal.css'

const REASONS = [
  'The driver took a longer or inefficient route',
  'Incorrect toll or surcharge was applied',
  'The driver didn’t end the trip when I got out',
  'Added stops or detour not in the app',
  'Other fare issue',
]

const ICONS = [
  [/more than|higher/i, 'M4 18l6-6 4 4 6-8M15 8h5v5'],
  [/twice|double/i, 'M9 9h11v11H9zM5 15H4V4h11v1'],
  [/cash/i, 'M3 6h18v12H3zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'],
  [/cancel/i, 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM6 6l12 12'],
  [/wait/i, 'M6 3h12M6 21h12M8 3c0 5 8 7 8 9s-8 4-8 9M16 3c0 5-8 7-8 9s8 4 8 9'],
]
const OTHER_ICON = 'M4 4h16v13H9l-5 4zM10 9a2 2 0 1 1 2 2v1M12 14.5v.1'

const RowIcon = ({ label }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={ICONS.find(([re]) => re.test(label))?.[1] || OTHER_ICON} />
  </svg>
)

const day = (v) => new Date(v).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })

const HelpModal = ({ tripCode, trip, topic, title, onClose, onRaised }) => {
  const ref = useRef(null)
  const endRef = useRef(null)
  const [options, setOptions] = useState([])
  const [issue, setIssue] = useState(null)
  const [text, setText] = useState('')
  const [chat, setChat] = useState([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [ticket, setTicket] = useState(null)
  const [refund, setRefund] = useState(null)

  useEffect(() => {
    if (!ref.current.open) ref.current.showModal()
    apiGet('/api/rides/help/options')
      .then((r) => setOptions(r.options[topic] || []))
      .catch((e) => setErr(e.message))
  }, [topic])

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }) }, [chat, busy, err, ticket, refund])

  const reasons = topic !== 'billing' || !issue ? []
    : issue.id === 'waiting' ? ['Check my waiting charge']
    : /more than|higher/i.test(issue.label) ? REASONS : []

  const send = async (value = text) => {
    const msg = value.trim()
    if (!msg || busy) return
    const messages = [...chat, { role: 'user', text: msg }]
    setChat(messages)
    setText('')
    setBusy(true)
    setErr('')
    try {
      const r = await apiPost(`/api/rides/history/${tripCode}/help/assist`, { topic, issue: issue.id, messages })
      setChat([...messages, { role: 'model', text: r.reply }])
      if (r.ticket_id) {
        setTicket(r)
        onRaised?.(`Ticket ${r.ticket_id} raised.`)
      } else if (r.action === 'refunded') {
        setRefund(r.refund ? { ...r.refund, email: r.email } : null)
        onRaised?.('Waiting charge refunded.')
      }
    } catch (e) {
      setChat(chat)
      setText(msg)
      setErr(e.message)
    }
    setBusy(false)
  }

  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    }
  }

  const back = () => { setIssue(null); setChat([]); setText(''); setErr(''); setRefund(null) }

  return (
    <dialog ref={ref} className="hm" onClose={onClose} aria-labelledby="hm-title">
      <header>
        {issue && !ticket && <button className="hm-icon" onClick={back} disabled={busy} aria-label="Back">←</button>}
        <div>
          <h3 id="hm-title">{issue ? issue.label : title}</h3>
          <small>Trip #{tripCode}{trip && ` · ${day(trip.at)}`}</small>
        </div>
        <button className="hm-icon" onClick={() => ref.current.close()} aria-label="Close">✕</button>
      </header>

      {!issue ? (
        <div className="hm-body">
          <p>What happened?</p>
          {options.map((o) => (
            <button key={o.id} className="hm-row" onClick={() => setIssue(o)}><RowIcon label={o.label} /><b>{o.label}</b><span>›</span></button>
          ))}
          {err && <p className="hm-error" role="alert">{err}</p>}
        </div>
      ) : (
        <>
          <div className="hm-body hm-chat" aria-live="polite">
            <p className="model">Tell me what happened and I’ll help.</p>
            {!chat.length && reasons.map((r) => (
              <button key={r} className="hm-secondary" onClick={() => send(r)}>{r}</button>
            ))}
            {chat.map((m, i) => <p key={i} className={m.role} style={{ whiteSpace: 'pre-wrap' }}>{m.text}</p>)}
            {busy && (
              <p className="model hm-typing" role="status" aria-label="Assistant is typing">
                <i /><i /><i />
              </p>
            )}
            {ticket && (
              <p className="model" role="status">
                <b>{ticket.action === 'agent' ? 'Sent to a support agent' : 'Ticket raised'}: {ticket.ticket_id}</b>
                {ticket.email && ` Updates go to ${ticket.email}.`}
              </p>
            )}
            {refund && (
              <section className="hm-refund" role="status">
                <h4>{refund.coins} Vista Coins added</h4>
                <p>{refund.reason}</p>
                {refund.sections.map((s) => (
                  <div key={s.title}>
                    <h5>{s.title}</h5>
                    <dl>
                      {s.rows.map(([label, value]) => (
                        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
                      ))}
                    </dl>
                  </div>
                ))}
                <h5>How to use your coins</h5>
                <p>{refund.usage}</p>
                {refund.email && <small>These details are being emailed to {refund.email}.</small>}
              </section>
            )}
            {err && <p className="hm-error" role="alert">{err}</p>}
            <span ref={endRef} />
          </div>
          <footer>
            {ticket || refund ? (
              <div>
                <button className="hm-primary" onClick={() => ref.current.close()}>Done</button>
              </div>
            ) : (
              <>
                <textarea rows="2" maxLength="1000" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown} placeholder="Describe the problem" aria-label="Your message" />
                <div>
                  <button className="hm-primary" onClick={() => send()} disabled={busy || !text.trim()}>Send</button>
                </div>
              </>
            )}
          </footer>
        </>
      )}
    </dialog>
  )
}

export default HelpModal