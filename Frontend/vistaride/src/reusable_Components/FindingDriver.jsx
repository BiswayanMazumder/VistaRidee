import React, { useEffect, useRef, useState } from 'react'
import './FindingDriver.css'

const FindingDriver = ({ ride, pickup, drop, payMethod, paying, tripCode, onCancel }) => {
  const startRef = useRef(Date.now())
  const [seconds, setSeconds] = useState(0)
  const [showDetails, setShowDetails] = useState(false)
  const [confirming, setConfirming] = useState(false)

  // keeps the timer correct after a page refresh
  useEffect(() => {
    if (!tripCode) return
    try {
      const key = 'vr-search-' + tripCode
      const saved = Number(sessionStorage.getItem(key))
      if (saved) startRef.current = saved
      else sessionStorage.setItem(key, String(startRef.current))
    } catch (e) {}
  }, [tripCode])

  useEffect(() => {
    const id = setInterval(() => setSeconds(Math.floor((Date.now() - startRef.current) / 1000)), 1000)
    return () => clearInterval(id)
  }, [])

  let title = 'Contacting nearby drivers'
  if (paying) title = 'Opening secure payment'
  else if (!tripCode) title = 'Confirming your request'
  else if (seconds >= 60) title = 'This is taking longer than usual'
  else if (seconds >= 20) title = 'Waiting for a driver to accept'

  const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  const nearby = ride && ride.driversNearby

  return (
    <div className="fd">
      <div className="fd-head">
        <h2 aria-live="polite">{title}</h2>
        <span className="fd-time">{time}</span>
      </div>
      <div className="fd-bar"><span /></div>

      <div className="fd-radar">
        <i /><i /><i />
        <div className="fd-car">
          {ride && ride.image ? <img src={ride.image} alt="" /> : ride && ride.icon}
        </div>
      </div>

      {nearby > 0 && (
        <p className="fd-nearby">{nearby} {nearby === 1 ? 'driver' : 'drivers'} nearby</p>
      )}

      <button type="button" className="fd-toggle" aria-expanded={showDetails} onClick={() => setShowDetails((v) => !v)}>
        <span>{ride ? ride.name : 'Your ride'}{ride && ride.fare != null && ', ₹' + ride.fare.toFixed(2)}</span>
        <span>{showDetails ? 'Hide' : 'Details'}</span>
      </button>
      {showDetails && (
        <dl className="fd-details">
          <dt>Pickup</dt><dd>{pickup && pickup.address}</dd>
          <dt>Dropoff</dt><dd>{drop && drop.address}</dd>
          <dt>Payment</dt><dd>{payMethod === 'cash' ? 'Cash' : 'Online'}</dd>
        </dl>
      )}

      {confirming ? (
        <div className="fd-confirm" role="alertdialog" aria-label="Cancel this ride?">
          <strong>Cancel this ride?</strong>
          <div>
            <button type="button" onClick={() => setConfirming(false)}>Keep searching</button>
            <button type="button" className="fd-danger" onClick={onCancel}>Yes, cancel</button>
          </div>
        </div>
      ) : (
        <button type="button" className="fd-cancel" disabled={!tripCode} onClick={() => setConfirming(true)}>
          Cancel ride
        </button>
      )}
    </div>
  )
}

export default FindingDriver