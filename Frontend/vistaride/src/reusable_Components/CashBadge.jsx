import React, { useState } from 'react'
import './CashBadge.css'

const inr = (v) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(Number(v) || 0)

/** Floating payment card for the driver's map. waitingLive = waiting fee ticking while at pickup. */
const CashBadge = ({ trip, waitingLive = 0 }) => {
  const [open, setOpen] = useState(false)
  const [given, setGiven] = useState('')

  const online = trip.payment_method === 'online'
  const arrived = trip.status === 'arrived'
  const base = Number(trip.collect_cash) || 0
  // for online rides the server's collect_cash already is the waiting fee
  const due = arrived ? (online ? Math.max(base, waitingLive) : base + waitingLive) : base
  const waiting = arrived ? waitingLive : Number(trip.waiting?.fee) || 0
  const paid = due <= 0

  // round-figure notes a rider is likely to hand over
  const options = [...new Set([Math.ceil(due), ...[100, 500, 2000].map((n) => Math.ceil(due / n) * n)])]
  const change = given === '' ? null : Number(given) - due

  return (
    <div className={`cb ${paid ? 'paid' : ''} ${open ? 'open' : ''}`}>
      {/* key replays the highlight when the amount or payment method changes */}
      <button type="button" className="cb-head" key={`${trip.payment_method}-${due}`}
        onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="cb-icon" aria-hidden="true">{paid ? '✓' : '₹'}</span>
        <span className="cb-text">
          <small>{paid ? 'Paid online' : online ? 'Collect waiting charge' : 'Collect in cash'}</small>
          <strong>{paid ? "Don't collect cash" : inr(due)}</strong>
        </span>
        <span className="cb-chevron" aria-hidden="true" />
      </button>

      {open && (
        <div className="cb-body">
          <dl>
            <div><dt>Your payout</dt><dd>{inr(trip.payout)}</dd></div>
            {waiting > 0 && <div><dt>Waiting charge</dt><dd>{inr(waiting)}</dd></div>}
            <div><dt>Payment</dt><dd>{online ? 'Online' : 'Cash'}</dd></div>
          </dl>

          {!paid && (
            <>
              <p className="cb-label">Rider gave you</p>
              <div className="cb-chips">
                {options.map((n) => (
                  <button type="button" key={n} className={String(n) === given ? 'on' : ''}
                    onClick={() => setGiven(String(n))}>₹{n}</button>
                ))}
              </div>
              <input inputMode="numeric" placeholder="Other amount" aria-label="Cash received"
                value={given} onChange={(e) => setGiven(e.target.value.replace(/\D/g, '').slice(0, 6))} />
              {change !== null && (
                <p className={change < 0 ? 'cb-change short' : 'cb-change'} role="status">
                  <span>{change < 0 ? 'Still to collect' : 'Return to rider'}</span>
                  <strong>{inr(Math.abs(change))}</strong>
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

export default CashBadge