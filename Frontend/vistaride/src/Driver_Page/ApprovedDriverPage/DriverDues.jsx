import React, { useEffect, useRef, useState } from 'react'
import { apiRequest } from '../../Components/StateTransfer'

const call = async (path, options) => {
  const res = await apiRequest(path, options)
  if (!res || res.ok === false) throw new Error((res && res.error) || 'Something went wrong. Please try again.')
  return res
}

const DriverDues = ({ refreshKey, onPaid }) => {
  const [info, setInfo] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const confirmed = useRef(false)

  useEffect(() => {
    let live = true
    const sessionId = new URLSearchParams(window.location.search).get('dues_session')
    const run = async () => {
      if (sessionId && !confirmed.current) {
        confirmed.current = true
        window.history.replaceState(window.history.state, '', window.location.pathname)
        await call('/api/driver/dues/confirm', { method: 'POST', body: { session_id: sessionId } })
        if (onPaid) onPaid()
      }
      const d = await call('/api/driver/dues')
      if (live) {
        setInfo(d)
        setError('')
      }
    }
    run().catch((e) => live && setError(e.message))
    return () => {
      live = false
    }
  }, [refreshKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const pay = async () => {
    setBusy(true)
    setError('')
    try {
      const d = await call('/api/driver/dues/checkout', {
        method: 'POST',
        body: { return_path: window.location.pathname },
      })
      window.location.assign(d.url)
    } catch (e) {
      setError(e.message)
      setBusy(false)
    }
  }

  const due = info ? info.due : 0
  if (!due && !error) return null

  return (
    <div className="dov-card dov-dues" role="status">
      <h3>Commission due</h3>
      {due > 0 && (
        <>
          <p className="dov-dues-amount">₹{due.toFixed(2)}</p>
          <p>
            Vistaride’s share of your cash trips.
            {due > info.limit && ` Pay it to go online again (limit ₹${info.limit}).`}
          </p>
          <button type="button" className="dov-btn dov-btn-block" disabled={busy} onClick={pay}>
            {busy ? 'Opening payment…' : 'Pay now'}
          </button>
        </>
      )}
      {error && <p className="dov-dues-error">{error}</p>}
    </div>
  )
}

export default DriverDues