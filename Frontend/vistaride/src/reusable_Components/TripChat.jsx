import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './TripChat.css'
import { apiPost } from '../Components/StateTransfer'

const QUICK = {
  rider: ["I'm at the pickup point", 'Coming in 2 minutes', 'Where are you?', 'Please call me'],
  driver: ["I'm on my way", "I've arrived", 'Stuck in traffic, 5 minutes', 'Where exactly are you?'],
}

/* ---------- encryption (ECDH P-256 + HKDF + AES-GCM) ---------- */
const enc = new TextEncoder()
const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

const idb = (mode, run) =>
  new Promise((resolve, reject) => {
    const open = indexedDB.open('vistaride-chat', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('keys')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const tx = open.result.transaction('keys', mode)
      const req = run(tx.objectStore('keys'))
      tx.oncomplete = () => {
        open.result.close()
        resolve(req.result)
      }
      tx.onerror = () => reject(tx.error)
    }
  })

const keyCache = new Map()
const loadKeys = (id) => {
  if (!keyCache.has(id)) {
    keyCache.set(id, (async () => {
      const saved = await idb('readonly', (s) => s.get(id))
      if (saved) return saved
      // private key is non-extractable: scripts can use it but never read it
      const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
      const keys = { privateKey: pair.privateKey, publicKey: toB64(await crypto.subtle.exportKey('raw', pair.publicKey)) }
      await idb('readwrite', (s) => s.put(keys, id))
      return keys
    })())
  }
  return keyCache.get(id)
}

const sharedKey = async (privateKey, otherPublic, tripCode) => {
  const pub = await crypto.subtle.importKey('raw', fromB64(otherPublic), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, privateKey, 256)
  const base = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(tripCode), info: enc.encode('vistaride-chat-v1') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  )
}

const safetyCode = async (a, b) => {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode([a, b].sort().join('|'))))
  return [0, 2, 4, 6].map((i) => String((hash[i] << 8) | hash[i + 1]).padStart(5, '0')).join(' ')
}

const time = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
const keyOf = (m) => `${m.role}:${m.client_id}`

/* ---------- component ---------- */
const TripChat = ({ tripCode, role, peerName = '', phone }) => {
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState([])
  const [conn, setConn] = useState('connecting')
  const [peerReady, setPeerReady] = useState(false)
  const [online, setOnline] = useState(false)
  const [typing, setTyping] = useState(false)
  const [draft, setDraft] = useState('')
  const [warning, setWarning] = useState('')
  const [code, setCode] = useState('')

  const ws = useRef(null)
  const me = useRef(null)
  const peerKey = useRef(null)
  const outbox = useRef(new Map()) // client_id -> text, until the server confirms
  const listRef = useRef(null)
  const inputRef = useRef(null)
  const typingTimer = useRef(null)
  const lastTyping = useRef(0)
  const reconnect = useRef(() => {})

  const first = (peerName || (role === 'rider' ? 'Driver' : 'Rider')).split(' ')[0]

  const socketSend = (payload) => {
    if (ws.current && ws.current.readyState === 1) ws.current.send(JSON.stringify(payload))
  }

  const flush = useCallback(async () => {
    if (!me.current || !peerKey.current || !ws.current || ws.current.readyState !== 1) return
    const key = await sharedKey(me.current.privateKey, peerKey.current, tripCode)
    for (const [client_id, text] of outbox.current) {
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const additionalData = enc.encode(`${tripCode}|${role}|${client_id}`)
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, enc.encode(text))
      socketSend({
        type: 'msg', client_id, iv: toB64(iv), ct: toB64(ct),
        sender_key: me.current.publicKey, recipient_key: peerKey.current,
      })
    }
  }, [tripCode, role])

  const decrypt = useCallback(async (m) => {
    const mine = m.role === role
    try {
      if ((mine ? m.sender_key : m.recipient_key) !== me.current.publicKey) throw new Error('other device')
      const key = await sharedKey(me.current.privateKey, mine ? m.recipient_key : m.sender_key, tripCode)
      const additionalData = enc.encode(`${tripCode}|${m.role}|${m.client_id}`)
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(m.iv), additionalData }, key, fromB64(m.ct))
      return { ...m, text: new TextDecoder().decode(plain) }
    } catch (e) {
      return { ...m, text: null }
    }
  }, [tripCode, role])

  const merge = useCallback(async (incoming) => {
    const done = await Promise.all(incoming.map(decrypt))
    done.forEach((m) => m.role === role && outbox.current.delete(m.client_id))
    setMessages((old) => {
      const map = new Map(old.map((m) => [keyOf(m), m]))
      done.forEach((m) => map.set(keyOf(m), { ...m, read: m.read || !!map.get(keyOf(m))?.read }))
      return [...map.values()].sort((a, b) => (a.id || Infinity) - (b.id || Infinity))
    })
  }, [decrypt, role])

  const setPeer = useCallback((key) => {
    peerKey.current = key
    setPeerReady(!!key)
    if (key && me.current) safetyCode(me.current.publicKey, key).then(setCode)
  }, [])

  // connect, and reconnect with backoff
  useEffect(() => {
    if (!window.crypto?.subtle) {
      setWarning('Secure chat needs HTTPS (or localhost).')
      return undefined
    }
    let dead = false
    let retry = null
    let sync = null
    let attempt = 0

    const later = () => {
      if (dead) return
      setConn('offline')
      retry = setTimeout(connect, Math.min(1000 * 2 ** attempt++, 15000))
    }

    const connect = async () => {
      try {
        me.current = await loadKeys(`${tripCode}:${role}`)
        const r = await apiPost(`/api/chat/${tripCode}/join`, { public_key: me.current.publicKey })
        if (dead) return
        if (!r.ticket) throw new Error(r.error || 'join failed')
        setPeer(r.peer_key)
        setOnline(r.peer_online)
        await merge(r.messages)
        if (dead) return
        const socket = new WebSocket(r.ws_url)
        ws.current = socket
        socket.onopen = () => socket.send(JSON.stringify({ type: 'auth', ticket: r.ticket }))
        socket.onclose = () => {
          clearInterval(sync)
          later()
        }
        socket.onmessage = async (event) => {
          const d = JSON.parse(event.data)
          if (d.type === 'ready') {
            attempt = 0
            setConn('online')
            setWarning('')
            sync = setInterval(() => socketSend({ type: 'sync' }), 20000)
            flush()
          } else if (d.type === 'msg') {
            if (d.message.role !== role) setTyping(false)
            merge([d.message])
          } else if (d.type === 'history') {
            setPeer(d.peer_key)
            await merge(d.messages)
            flush()
          } else if (d.type === 'key') {
            setPeer(d.public_key)
            flush()
          } else if (d.type === 'presence') {
            setOnline(d.online)
          } else if (d.type === 'typing') {
            setTyping(true)
            clearTimeout(typingTimer.current)
            typingTimer.current = setTimeout(() => setTyping(false), 2500)
          } else if (d.type === 'read') {
            setMessages((old) => old.map((m) => (m.role === role && m.id <= d.up_to ? { ...m, read: true } : m)))
          } else if (d.type === 'error') {
            if (d.code === 'stale_key') socket.close() // rejoin, then resend
            else if (d.code === 'closed') setWarning('This ride has ended, so chat is closed.')
            else if (d.code === 'slow_down') setTimeout(flush, 10000)
          }
        }
      } catch (e) {
        later()
      }
    }

    reconnect.current = () => {
      clearTimeout(retry)
      connect()
    }
    connect()
    return () => {
      dead = true
      clearTimeout(retry)
      clearInterval(sync)
      clearTimeout(typingTimer.current)
      if (ws.current) ws.current.close()
    }
  }, [tripCode, role, merge, flush, setPeer])

  const unread = messages.filter((m) => m.role !== role && !m.read).length
  const lastIncoming = [...messages].reverse().find((m) => m.role !== role)

  useEffect(() => {
    if (!open || !unread || !lastIncoming || conn !== 'online') return
    socketSend({ type: 'read', up_to: lastIncoming.id })
    setMessages((old) => old.map((m) => (m.role !== role ? { ...m, read: true } : m)))
  }, [open, unread, lastIncoming, conn, role])

  useEffect(() => {
    if (open && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [open, messages.length, typing])

  useEffect(() => {
    if (!open) return undefined
    inputRef.current?.focus()
    const esc = (e) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [open])

  const send = (value) => {
    const text = value.trim()
    if (!text || !window.crypto?.subtle) return
    const client_id = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    outbox.current.set(client_id, text)
    setMessages((old) => [...old, { role, client_id, text, pending: true, created_at: new Date().toISOString() }])
    setDraft('')
    flush()
  }

  const onType = (e) => {
    setDraft(e.target.value)
    if (Date.now() - lastTyping.current > 1500) {
      lastTyping.current = Date.now()
      socketSend({ type: 'typing' })
    }
  }

  const status = conn !== 'online' ? 'Reconnecting…' : typing ? 'typing…' : online ? 'Online' : 'Offline'
  const preview = lastIncoming?.text

  return (
    <>
      <button type="button" className={unread ? 'tc-open unread' : 'tc-open'} onClick={() => setOpen(true)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>
        <span>{unread && preview ? preview : `Message ${first}`}</span>
        {unread > 0 && <b aria-label={`${unread} unread`}>{unread}</b>}
      </button>

      {open && createPortal(
        <div className="tc-window" role="dialog" aria-label={`Chat with ${first}`}>
          <header className="tc-head">
            <button type="button" onClick={() => setOpen(false)} aria-label="Close chat">✕</button>
            <div className="tc-avatar">{first.charAt(0).toUpperCase()}</div>
            <div className="tc-who">
              <strong>{peerName || first}</strong>
              <span className={online && conn === 'online' ? 'on' : ''}>{status}</span>
            </div>
            {phone && <a href={`tel:${phone}`}>Call</a>}
          </header>

          <div className="tc-list" ref={listRef} aria-live="polite">
            <details className="tc-lock">
              <summary>Messages are end-to-end encrypted</summary>
              {code
                ? <p>Safety code <b>{code}</b>. It should match on both phones.</p>
                : <p>The safety code appears once {first} connects.</p>}
            </details>
            {messages.length === 0 && <p className="tc-empty">Say hello or pick a quick reply below.</p>}
            {messages.map((m) => (
              <div key={keyOf(m)} className={m.role === role ? 'tc-msg mine' : 'tc-msg'}>
                <p className={m.text === null ? 'locked' : ''}>
                  {m.text === null ? "This message can't be read on this device." : m.text}
                </p>
                <small>
                  {time(m.created_at)}
                  {m.role === role && (
                    <span className={m.read ? 'read' : ''}>{m.pending ? ' Sending…' : m.read ? ' ✓✓ Read' : ' ✓ Sent'}</span>
                  )}
                </small>
              </div>
            ))}
            {typing && <div className="tc-dots" aria-label={`${first} is typing`}><i /><i /><i /></div>}
          </div>

          {(warning || !peerReady) && (
            <div className="tc-note" role="status">
              {warning || `${first} hasn't connected yet. Messages send when they do.`}
              {conn === 'offline' && !warning && <button type="button" onClick={() => reconnect.current()}>Retry</button>}
            </div>
          )}

          <div className="tc-quick">
            {QUICK[role].map((q) => <button type="button" key={q} onClick={() => send(q)}>{q}</button>)}
          </div>

          <div className="tc-compose">
            <textarea
              ref={inputRef} rows={1} maxLength={1000} value={draft} placeholder="Type a message"
              aria-label="Message" onChange={onType}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  send(draft)
                }
              }}
            />
            <button type="button" onClick={() => send(draft)} disabled={!draft.trim()} aria-label="Send">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" /></svg>
            </button>
          </div>
        </div>,
        document.body
      )}
    </>
  )
}

export default TripChat