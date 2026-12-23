import React, { useEffect, useRef, useState } from 'react'
import { apiRequest } from '../../Components/StateTransfer'

// Tells the driver whether to collect cash, during the trip and after it ends.
const DriverPaymentBanner = () => {
  const [trip, setTrip] = useState(null)
  const last = useRef(null)

  useEffect(() => {
    let live = true
    let timer = null

    const tick = async () => {
      try {
        const res = await apiRequest('/api/driver/trip/active')
        if (!live) return
        if (res.trip) {
          last.current = res.trip.trip_code
          setTrip({ ...res.trip, done: false })
        } else if (last.current) {
          const found = await apiRequest(`/api/driver/trips/${encodeURIComponent(last.current)}`)
          if (!live) return
          last.current = null
          const t = found.trip
          // keep the reminder after completion, clear it if the trip was cancelled
          setTrip(
            t && t.status === 'completed'
              ? { payment_method: t.payment_method, collect_cash: t.payment_method === 'cash' ? t.fare : 0, done: true }
              : null
          )
        }
      } catch (e) {
        console.warn('Payment status skipped:', e.message)
      }
      if (live) timer = setTimeout(tick, 4000)
    }

    tick()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [])

  if (!trip) return null
  const cash = trip.payment_method === 'cash'

  return (
    <div className={`dov-paybanner ${cash ? 'cash' : 'online'}`} role="status">
      <strong>
        {cash
          ? `${trip.done ? 'Trip done. ' : ''}Collect ₹${Number(trip.collect_cash).toFixed(2)} in cash`
          : 'Paid online. Don’t collect cash.'}
      </strong>
      {trip.done && (
        <button type="button" onClick={() => setTrip(null)}>
          Got it
        </button>
      )}
    </div>
  )
}

export default DriverPaymentBanner