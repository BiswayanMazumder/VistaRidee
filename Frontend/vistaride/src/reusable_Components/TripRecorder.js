import { createContext, useContext, useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { apiGet, apiPost, apiRequest, getSession } from '../Components/StateTransfer'
import '../BookingPage/TripPages.css'

const POLL_MS = 5000
const PART_MS = 30000
const REC_KEY = 'vr_recording_trip'
const RecorderContext = createContext(null)

export const useTripRecorder = () => useContext(RecorderContext)

export const RecordingTime = ({ since }) => {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const s = Math.max(Math.floor((now - since) / 1000), 0)
  return <>{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</>
}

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

const TripRecorder = ({ children }) => {
  const code = useLiveTrip()
  const { pathname } = useLocation()
  const [wanted, setWanted] = useState(() => localStorage.getItem(REC_KEY))
  const [status, setStatus] = useState('idle')
  const [note, setNote] = useState('')
  const [startedAt, setStartedAt] = useState(0)
  const active = Boolean(code) && wanted === code

  useEffect(() => {
    if (!active) return undefined
    let cancelled = false
    let stream = null
    let recorder = null

    const start = async () => {
      setStatus('starting')
      setNote('')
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
        setStartedAt(Date.now())
        setStatus('recording')
      } catch (e) {
        console.error('Recording error:', e)
        if (cancelled) return
        localStorage.removeItem(REC_KEY)
        setStatus('blocked')
        setWanted(null)
      }
    }

    start()
    return () => {
      cancelled = true
      if (recorder && recorder.state !== 'inactive') recorder.stop() // sends the last part
      if (stream) stream.getTracks().forEach((t) => t.stop())
      setStatus((s) => (s === 'blocked' ? s : 'idle'))
    }
  }, [code, active])

  const startRecording = () => {
    if (!code) return
    localStorage.setItem(REC_KEY, code)
    setStatus('starting')
    setWanted(code)
  }

  const stopRecording = () => {
    localStorage.removeItem(REC_KEY)
    setWanted(null)
  }

  const recording = status === 'recording'

  return (
    <RecorderContext.Provider value={{ code, status, note, startedAt, startRecording, stopRecording }}>
      {children}
      {code && pathname !== '/go/trip/live' && (
        <button
          type="button"
          className="vr-rec-float"
          onClick={recording ? stopRecording : startRecording}
          disabled={status === 'starting'}
          title="Tell everyone in the vehicle before recording"
        >
          {recording ? (
            <>
              <i className="vr-dot" /> Recording <RecordingTime since={startedAt} /> · Stop
            </>
          ) : status === 'blocked' ? 'Microphone blocked. Tap to retry' : 'Record trip audio'}
        </button>
      )}
    </RecorderContext.Provider>
  )
}

export default TripRecorder