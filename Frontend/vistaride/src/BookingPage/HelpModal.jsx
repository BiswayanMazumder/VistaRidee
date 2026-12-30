import React, { useEffect, useRef, useState } from 'react'
import { apiGet, apiPost } from '../Components/StateTransfer'
import './HelpModal.css'

const HelpModal = ({ tripCode, topic, title, onClose, onRaised }) => {
  const ref = useRef(null)
  const endRef = useRef(null)
  const [options, setOptions] = useState([])
  const [issue, setIssue] = useState(null)
  const [text, setText] = useState('')
  const [chat, setChat] = useState([])
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [ticket, setTicket] = useState(null)

  useEffect(() => {
    if (!ref.current.open) ref.current.showModal()
    apiGet('/api/rides/help/options')
      .then((r) => setOptions(r.options[topic] || []))
      .catch((e) => setErr(e.message))
  }, [topic])

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }) }, [chat, busy, err])

  const typed = text.trim()
  const said = [...chat.filter((m) => m.role === 'user').map((m) => m.text), typed].filter(Boolean).join('\n')

  const ask = async () => {
    if (busy) return
    const messages = [...chat, { role: 'user', text: typed || `I need help with: ${issue.label}` }]
    setChat(messages)
    setText('')
    setBusy('ask')
    setErr('')
    try {
      const r = await apiPost(`/api/rides/history/${tripCode}/help/assist`, { topic, issue: issue.id, messages })
      setChat([...messages, { role: 'model', text: r.reply }])
    } catch (e) {
      setChat(chat)
      setText(typed)
      setErr(e.message)
    }
    setBusy('')
  }

  const raise = async () => {
    setBusy('raise')
    setErr('')
    try {
      const r = await apiPost(`/api/rides/history/${tripCode}/help`, { topic, issue: issue.id, message: said, messages: chat })
      setTicket(r)
      onRaised?.(`Ticket ${r.ticket_id} raised.`)
    } catch (e) {
      setErr(e.message)
    }
    setBusy('')
  }

  const back = () => { setIssue(null); setChat([]); setText(''); setErr('') }

  return (
    <dialog ref={ref} className="hm" onClose={onClose} aria-labelledby="hm-title">
      <header>
        {issue && !ticket && <button className="hm-icon" onClick={back} disabled={!!busy} aria-label="Back">←</button>}
        <div>
          <h3 id="hm-title">{issue ? issue.label : title}</h3>
          <small>Trip #{tripCode}</small>
        </div>
        <button className="hm-icon" onClick={() => ref.current.close()} aria-label="Close">✕</button>
      </header>

      {ticket ? (
        <div className="hm-done" role="status">
          <span>✓</span>
          <h4>Ticket raised</h4>
          <strong>{ticket.ticket_id}</strong>
          {ticket.email && <p>We’re emailing the details to {ticket.email}.</p>}
          <button className="hm-primary" onClick={() => ref.current.close()}>Done</button>
        </div>
      ) : !issue ? (
        <div className="hm-body">
          <p>What happened?</p>
          {options.map((o) => (
            <button key={o.id} className="hm-row" onClick={() => setIssue(o)}>{o.label}<span>›</span></button>
          ))}
          {err && <p className="hm-error" role="alert">{err}</p>}
        </div>
      ) : (
        <>
          <div className="hm-body hm-chat" aria-live="polite">
            <p className="model">Tell me what happened, or press “Ask assistant” to get started.</p>
            {chat.map((m, i) => <p key={i} className={m.role}>{m.text}</p>)}
            {busy === 'ask' && <p className="model">Typing…</p>}
            {err && <p className="hm-error" role="alert">{err}</p>}
            <span ref={endRef} />
          </div>
          <footer>
            <textarea rows="2" maxLength="1000" value={text} onChange={(e) => setText(e.target.value)} placeholder="Describe the problem" aria-label="Your message" />
            <div>
              <button className="hm-secondary" onClick={ask} disabled={!!busy}>{chat.length ? 'Send' : 'Ask assistant'}</button>
              <button className="hm-primary" onClick={raise} disabled={!!busy || said.length < 5}>{busy === 'raise' ? 'Raising…' : 'Raise ticket'}</button>
            </div>
            {said.length < 5 && <small>Type at least 5 characters to raise a ticket.</small>}
          </footer>
        </>
      )}
    </dialog>
  )
}

export default HelpModal