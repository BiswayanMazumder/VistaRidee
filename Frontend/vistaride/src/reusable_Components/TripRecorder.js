import { useEffect, useState } from 'react'
import { apiGet, apiPost, apiRequest, getSession } from '../Components/StateTransfer'

const POLL_MS = 5000
const PART_MS = 30000
const CONSENT_KEY = 'vr_audio_consent'

const toBase64 = (blob) =>
  new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result.split(',')[1])
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })

const upload = async (code, body, report) => {
  for (let i = 0; i < 6; i += 1) {
    try {
      await apiPost('/api/trips/' + code + '/audio', body)
      report('Saved part ' + (body.seq + 1))
      return
    } catch (e) {
      report('Upload failed: ' + e.message)
      console.error('Audio upload error:', e)
      await new Promise((r) => setTimeout(r, 2000 * 2 ** i))
    }
  }
}

const newSessionId = () =>
  Array.from(window.crypto.getRandomValues(new Uint8Array(8)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('')

// Returns the trip code while a trip is in progress, else null
const useLiveTrip = () => {
  const [code, setCode] = useState(null)
  useEffect(() => {
    let stopped = false
    let timer = null
    let role = null
    let roleFor = ''
    const tick = async () => {
      try {
        const session = getSession()
        if (!session) {
          setCode(null)
        } else {
          const key = JSON.stringify(session)
          if (key !== roleFor) {
            role = (await apiRequest('/api/auth/profile')).user_type
            roleFor = key
          }
          const trip =
            role === 'driver'
              ? (await apiGet('/api/driver/trip/active')).trip
              : await apiGet('/api/rides/active')
          if (!stopped) setCode(trip && trip.status === 'in_progress' ? trip.trip_code : null)
        }
      } catch (e) {
        // network blip: keep the current state so recording continues
      }
      if (!stopped) timer = setTimeout(tick, POLL_MS)
    }
    tick()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [])
  return code
}

const TripRecorder = () => {
  const code = useLiveTrip()
  const [consent, setConsent] = useState(() => localStorage.getItem(CONSENT_KEY) === 'yes')
  const [status, setStatus] = useState('idle')
  const [note, setNote] = useState('')

  useEffect(() => {
    if (!code || !consent) return undefined
    let cancelled = false
    let stream = null
    let recorder = null

    const start = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        const mime = ['audio/webm', 'audio/mp4'].find((m) => window.MediaRecorder.isTypeSupported(m))
        recorder = new window.MediaRecorder(stream, {
          ...(mime ? { mimeType: mime } : {}),
          audioBitsPerSecond: 24000,
        })
        const sessionId = newSessionId()
        let seq = 0
        recorder.ondataavailable = async (e) => {
          if (!e.data.size) return
          const part = seq
          seq += 1
          upload(code, {
            session_id: sessionId,
            seq: part,
            mime_type: recorder.mimeType,
            data: await toBase64(e.data),
          }, setNote)
        }
        recorder.start(PART_MS)
        setStatus('recording')
      } catch (e) {
        console.error('Recording error:', e)
        setStatus('blocked')
      }
    }

    start()
    return () => {
      cancelled = true
      if (recorder && recorder.state !== 'inactive') recorder.stop() // sends the last part
      if (stream) stream.getTracks().forEach((t) => t.stop())
      setStatus('idle')
    }
  }, [code, consent])

  if (!code) return null

  const allow = () => {
    localStorage.setItem(CONSENT_KEY, 'yes')
    setConsent(true)
  }

  return (
    <div
      role="status"
      style={{
        position: 'fixed', top: 12, left: '50%', transform: 'translateX(-50%)',
        zIndex: 9999, background: '#000', color: '#fff', padding: '10px 16px',
        borderRadius: 8, fontSize: 14, width: 'max-content', maxWidth: '90vw',
      }}
    >
      {!consent && (
        <>
          Record trip audio for safety? Tell everyone in the vehicle.{' '}
          <button onClick={allow} style={{ marginLeft: 8 }}>Allow recording</button>
        </>
      )}
      {consent && status === 'recording' && '🔴 Recording trip audio. Keep this screen open.'}
      {consent && status === 'blocked' && 'Recording is off. Allow microphone access and reload.'}
      {consent && status === 'idle' && 'Starting recording…'}
    </div>
  )
}

export default TripRecorder