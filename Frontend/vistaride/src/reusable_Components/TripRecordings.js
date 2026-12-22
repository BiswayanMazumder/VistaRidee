import React, { useEffect, useRef, useState } from 'react'
import { apiRequest } from '../Components/StateTransfer'

const clock = (s) =>
  Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00'

const Player = ({ code, item, label }) => {
  const ref = useRef(null)
  const [url, setUrl] = useState('')
  const [loading, setLoading] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [now, setNow] = useState(0)
  const [total, setTotal] = useState(0)
  const [error, setError] = useState('')

  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const res = await apiRequest(`/api/driver/trips/${code}/audio/${item.session_id}`)
      if (!res || res.ok === false) throw new Error(res?.error || 'Could not load the recording')
      const bytes = Uint8Array.from(atob(res.data), (c) => c.charCodeAt(0))
      setUrl(URL.createObjectURL(new Blob([bytes], { type: res.mime_type })))
    } catch (e) {
      setError(e.message)
    }
    setLoading(false)
  }

  // Browser recordings often have no stored length. Seeking far ahead makes the browser work it out.
  const readLength = () => {
    const a = ref.current
    if (Number.isFinite(a.duration)) {
      if (!total) {
        setTotal(a.duration)
        a.currentTime = 0
      }
    } else {
      a.currentTime = 1e101
    }
  }

  const toggle = () => {
    const a = ref.current
    if (a.paused) a.play().catch(() => setError('This browser cannot play the recording'))
    else a.pause()
  }

  const seek = (t) => {
    const next = Math.min(Math.max(t, 0), total)
    ref.current.currentTime = next
    setNow(next)
  }

  return (
    <div style={{ marginBottom: 12 }}>
      <b>{label}</b>
      {!url && (
        <div><button type="button" onClick={load} disabled={loading}>{loading ? 'Loading…' : 'Load recording'}</button></div>
      )}
      {url && (
        <>
          <audio
            ref={ref}
            src={url}
            onLoadedMetadata={readLength}
            onDurationChange={readLength}
            onTimeUpdate={() => total && setNow(ref.current.currentTime)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
          />
          <input
            type="range"
            min="0"
            max={total || 0}
            step="0.1"
            value={now}
            onChange={(e) => seek(Number(e.target.value))}
            aria-label="Seek"
            style={{ width: '100%' }}
          />
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" onClick={() => seek(now - 10)}>-10s</button>
            <button type="button" onClick={toggle}>{playing ? 'Pause' : 'Play'}</button>
            <button type="button" onClick={() => seek(now + 10)}>+10s</button>
            <span>{clock(now)} / {clock(total)}</span>
            <select aria-label="Speed" defaultValue="1" onChange={(e) => { ref.current.playbackRate = Number(e.target.value) }}>
              {[0.75, 1, 1.25, 1.5, 2].map((s) => <option key={s} value={s}>{s}x</option>)}
            </select>
          </div>
        </>
      )}
      {error && <div role="alert">{error}</div>}
    </div>
  )
}

const TripRecordings = ({ code }) => {
  const [items, setItems] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    apiRequest(`/api/driver/trips/${code}/audio`)
      .then((res) => {
        if (!res || res.ok === false) throw new Error(res?.error || 'Could not load recordings')
        if (live) setItems(res.recordings)
      })
      .catch((e) => live && setError(e.message))
    return () => { live = false }
  }, [code])

  return (
    <section>
      <h4>Trip recording</h4>
      {error && <p role="alert">{error}</p>}
      {!error && !items && <p>Loading…</p>}
      {items && !items.length && <p>No recording for this trip.</p>}
      {items?.map((item, i) => (
        <Player key={item.session_id} code={code} item={item} label={`Recording ${i + 1} (${item.role}’s phone)`} />
      ))}
    </section>
  )
}

export default TripRecordings