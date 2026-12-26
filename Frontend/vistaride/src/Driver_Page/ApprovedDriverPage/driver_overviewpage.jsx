import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Driverpageheader from './driverpageheader'
import './driver_page.css'
import { apiRequest } from '../../Components/StateTransfer'
import DriverTripFlow from './DriverTripFlow'
import DriverDues from './DriverDues'
import DriverPaymentBanner from './DriverPaymentBanner'

const call = (path, options) => apiRequest(path, options)

/* ================= A. TRIP RINGTONE (NEW) ================= */

// !!! EDIT THIS: CSS selector of the trip-offer popup rendered by DriverTripFlow !!!
// Example: '.dtf-offer'  (find it with right-click > Inspect while an offer is showing)
const OFFER_SELECTOR =
  '[data-trip-offer], [class*="trip-offer"], [class*="offer-card"], [class*="incoming"]'

const SOUND_URL =
  'https://bvwmneprvqi5ertr.public.blob.vercel-storage.com/Amazon%20oncall%20paging%20sound%20-%20%E2%80%9CCrazy%E2%80%9D%20%F0%9F%98%A2.mp3'

let ringAudio = null
let ringUnlocked = false
let ringing = false

const getRingAudio = () => {
  if (!ringAudio && typeof Audio !== 'undefined') {
    ringAudio = new Audio(SOUND_URL)
    ringAudio.loop = true // keeps ringing until stopped
    ringAudio.preload = 'auto'
  }
  return ringAudio
}

// Must be called from a real tap/click so the browser allows sound later
const unlockTripRingtone = () => {
  const a = getRingAudio()
  if (!a || ringUnlocked) return
  a.muted = true
  const p = a.play()
  if (p && p.then) {
    p.then(() => {
      ringUnlocked = true
      if (!ringing) {
        a.pause()
        a.currentTime = 0
      }
      a.muted = false
    }).catch(() => {
      a.muted = false
    })
  }
}

const startTripRingtone = () => {
  if (ringing) return
  const a = getRingAudio()
  if (!a) return
  ringing = true
  a.muted = false
  a.currentTime = 0
  const p = a.play()
  if (p && p.catch) p.catch(() => {})
}

const stopTripRingtone = () => {
  ringing = false
  if (!ringAudio) return
  ringAudio.pause()
  ringAudio.currentTime = 0
}

/* ========================================================== */

const NAV = [
  { key: 'overview', label: 'Overview', icon: 'home', path: '/driver/overview' },
  { key: 'earnings', label: 'Earnings & Statements', icon: 'receipt', path: '/driver/earnings' },
  { key: 'trips', label: 'Trips & Activity', icon: 'user', path: '/driver/trips' },
  { key: 'vehicles', label: 'Vehicles & Documents', icon: 'car', path: '/driver/vehicles' },
  { key: 'banking', label: 'Banking & Payouts', icon: 'bank', path: '/driver/banking' },
  { key: 'tax', label: 'Tax Information', icon: 'percent', path: '/driver/tax' },
  { key: 'inbox', label: 'Inbox & Alerts', icon: 'mail', path: '/driver/inbox' },
  { key: 'help', label: 'Help & Support', icon: 'help', path: '/driver/help' },
  { key: 'settings', label: 'Account Settings', icon: 'settings', path: '/driver/settings' },
]

const ICONS = {
  home: 'M3 11l9-8 9 8M5 10v10h14V10M10 20v-6h4v6',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3zM9 8h6M9 12h6',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4 4-6 8-6s8 2 8 6',
  car: 'M5 16l1.5-6h11L19 16M3 16h18v3H3zM7 19v2M17 19v2',
  bank: 'M3 10l9-6 9 6H3zM5 10v8M9 10v8M15 10v8M19 10v8M3 20h18',
  percent: 'M19 5L5 19M7 9a2 2 0 100-4 2 2 0 000 4zM17 19a2 2 0 100-4 2 2 0 000 4z',
  mail: 'M3 6h18v12H3zM3 7l9 7 9-7',
  help: 'M12 22a10 10 0 100-20 10 10 0 000 20zM9.5 9.5a2.5 2.5 0 115 0c0 1.5-2.5 2-2.5 4M12 17.5v.5',
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
  power: 'M12 3v9M6.3 6.8a8 8 0 1011.4 0',
  warning: 'M12 3l10 18H2L12 3zM12 10v5M12 18v.5',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  chevron: 'M6 9l6 6 6-6',
  star: 'M12 2l3 7 7 .6-5.3 4.7 1.6 7.2L12 17.8 5.7 21.5l1.6-7.2L2 9.6 9 9z',
}

const Icon = ({ name, size = 18 }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill={name === 'star' ? 'currentColor' : 'none'}
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={ICONS[name]} />
  </svg>
)

const inr = (value, digits = 2) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Number(value) || 0)

const parseDay = (s) => {
  const [y, m, d] = String(s).split('-').map(Number)
  return new Date(y, m - 1, d)
}

const fmtDay = (s, opts) => parseDay(s).toLocaleDateString('en-IN', opts)

const fmtDuration = (sec) => {
  const minutes = Math.floor((Number(sec) || 0) / 60)
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

const istDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

const fmtTripTime = (iso) => {
  if (!iso) return '-'
  const d = new Date(iso)
  const time = d
    .toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })
    .toUpperCase()
  const day = istDay(d)
  if (day === istDay(new Date())) return `Today, ${time}`
  if (day === istDay(new Date(Date.now() - 864e5))) return `Yesterday, ${time}`
  return `${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}, ${time}`
}

const niceMax = (v) => {
  if (v <= 0) return 100
  const p = Math.pow(10, Math.floor(Math.log10(v)))
  const n = v / p
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10
  return step * p
}

const greeting = () => {
  const h = new Date().getHours()
  if (h < 12) return 'Good morning'
  if (h < 17) return 'Good afternoon'
  return 'Good evening'
}

const dash = (v, suffix = '') => (v === null || v === undefined ? '—' : `${v}${suffix}`)

const docText = (d) => {
  if (d.state === 'approved') return 'Approved'
  if (d.state === 'pending') return 'In review'
  if (d.state === 'rejected') return 'Rejected'
  if (d.state === 'missing') return 'Not uploaded'
  const when = fmtDay(d.expires_on, { day: 'numeric', month: 'short', year: 'numeric' })
  return d.state === 'expired' ? `Expired ${when}` : `Expires ${when}`
}

const getPosition = () =>
  new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null)
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve(null),
      { timeout: 4000, maximumAge: 60000 }
    )
  })

const emptyBank = {
  holder_name: '',
  bank_name: '',
  account_number: '',
  confirm_account_number: '',
  ifsc: '',
  password: '',
}

const BANKS = [
  'State Bank of India', 'HDFC Bank', 'ICICI Bank', 'Axis Bank', 'Kotak Mahindra Bank',
  'Punjab National Bank', 'Bank of Baroda', 'Canara Bank', 'Union Bank of India',
  'IndusInd Bank', 'Yes Bank', 'IDFC FIRST Bank', 'Bank of India', 'Indian Bank',
  'Central Bank of India', 'UCO Bank', 'Federal Bank',
]

const validateBank = (f, mode) => {
  const e = {}
  if (!/^[A-Za-z][A-Za-z .'-]{2,59}$/.test(f.holder_name.trim())) e.holder_name = 'Enter the name exactly as on your bank account'
  if (f.bank_name.trim().length < 2) e.bank_name = 'Enter your bank name'
  const acc = f.account_number.replace(/\s/g, '')
  if (!/^\d{9,18}$/.test(acc)) e.account_number = 'Account number must be 9 to 18 digits'
  else if (f.confirm_account_number.replace(/\s/g, '') !== acc) e.confirm_account_number = 'Account numbers do not match'
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(f.ifsc.trim().toUpperCase())) e.ifsc = 'Enter a valid IFSC, for example HDFC0001234'
  if (mode === 'edit' && !f.password) e.password = 'Enter your password to change bank details'
  return e
}

const StatusCard = ({ className, driver, vehicle, busy, onToggle }) => {
  const online = driver.status !== 'offline'
  const onTrip = driver.status === 'on_trip'
  const disabled = busy || (!online && !driver.can_go_online)
  return (
    <div className={`dov-card dov-status ${className}`}>
      <h3>Driver Status</h3>
      <div className="dov-status-row">
        <span>{onTrip ? 'On Trip' : online ? 'Online' : 'Offline'}</span>
        <button
          type="button"
          role="switch"
          aria-checked={online}
          aria-label="Toggle online status"
          className={`dov-switch ${online ? 'on' : ''}`}
          disabled={disabled}
          onClick={onToggle}
        >
          <i />
        </button>
      </div>
      <button
        type="button"
        className={`dov-power ${online ? 'off' : 'on'}`}
        disabled={disabled}
        onClick={onToggle}
      >
        <Icon name="power" size={16} />
        {busy ? 'Updating…' : online ? 'Go Offline' : 'Go Online'}
      </button>
      {!driver.can_go_online && <p className="dov-hint">Your application must be approved before you can go online.</p>}
      {vehicle && (
        <div className="dov-status-vehicle">
          <h4>Active Vehicle</h4>
          <p>{vehicle.name}</p>
          <span>
            {vehicle.plate} • {vehicle.approved ? 'Approved' : 'Pending'}
          </span>
        </div>
      )}
    </div>
  )
}

const Skeleton = () => (
  <div className="dov-skeleton" aria-busy="true">
    <div className="dov-skel dov-skel-title" />
    <div className="dov-skel dov-skel-sub" />
    <div className="dov-summary">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="dov-skel dov-skel-card" />
      ))}
    </div>
    <div className="dov-skel dov-skel-wide" />
    <div className="dov-skel dov-skel-wide" />
  </div>
)

const Driver_overviewpage = () => {
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [range, setRange] = useState('this_week')
  const [toggling, setToggling] = useState(false)
  const [cashing, setCashing] = useState(false)
  const [toast, setToast] = useState('')
  const [dismissed, setDismissed] = useState(false)
  const alive = useRef(true)
  // cash out + bank modal
  const [cashModal, setCashModal] = useState(null) // null | 'confirm' | 'bank'
  const [cashError, setCashError] = useState('')
  const [bankMode, setBankMode] = useState('add') // 'add' | 'edit'
  const [bankForm, setBankForm] = useState(emptyBank)
  const [bankErrors, setBankErrors] = useState({})
  const [bankSaving, setBankSaving] = useState(false)
  const continueCash = useRef(false)

  const load = useCallback(async (refresh = false) => {
    try {
      const res = await call(`/api/driver/overview${refresh ? '?refresh=1' : ''}`)
      if (!alive.current) return
      if (!res || res.ok === false) throw new Error((res && res.error) || 'Could not load your overview.')
      setData(res)
      setError('')
    } catch (e) {
      if (alive.current) setError(e.message || 'Could not load your overview.')
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    alive.current = true
    load()
    const timer = setInterval(() => load(), 60000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') load()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive.current = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [load])
  const driverStatus = data ? data.driver.status : 'offline'

  useEffect(() => {
    if (driverStatus === 'offline' || !navigator.geolocation) return undefined

    let stopped = false

    const sendHeartbeat = () => {
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          if (stopped) return
          const { latitude, longitude, heading, speed } = pos.coords
          try {
            await call('/api/driver/heartbeat', {
              method: 'POST',
              body: {
                lat: latitude,
                lng: longitude,
                heading: Number.isFinite(heading) ? heading : null,
                speed: Number.isFinite(speed) ? speed : null,
              },
            })
          } catch (e) {
            console.warn('Heartbeat skipped:', e && e.message ? e.message : e)
          }
        },
        (err) => console.warn('Heartbeat location error:', err.message),
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
      )
    }

    sendHeartbeat()
    const id = setInterval(sendHeartbeat, 15000)

    return () => {
      stopped = true
      clearInterval(id)
    }
  }, [driverStatus])

  /* ================= B. RING WHILE TRIP OFFER IS ON SCREEN (NEW) ================= */
  useEffect(() => {
    // Fallback unlock: first tap anywhere (covers page reload while already online)
    const unlock = () => unlockTripRingtone()
    document.addEventListener('pointerdown', unlock, { once: true })

    if (driverStatus === 'offline') {
      stopTripRingtone()
      return () => document.removeEventListener('pointerdown', unlock)
    }

    // Ring while the offer popup exists in the page, stop when it is gone
    // (accepted, rejected, auto-rejected/timed out all remove it)
    const check = () => {
      if (document.querySelector(OFFER_SELECTOR)) startTripRingtone()
      else stopTripRingtone()
    }

    check()
    const observer = new MutationObserver(check)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden'],
    })

    return () => {
      observer.disconnect()
      document.removeEventListener('pointerdown', unlock)
      stopTripRingtone()
    }
  }, [driverStatus])
  /* =============================================================================== */

  // Sync sidebar when the header toggles online/offline
  useEffect(() => {
    const onStatus = (e) => {
      const status = e && e.detail && e.detail.status
      if (status) {
        setData((prev) =>
          prev && prev.driver.status !== status
            ? { ...prev, driver: { ...prev.driver, status } }
            : prev
        )
      }
      load(true)
    }
    window.addEventListener('driver:status', onStatus)
    return () => window.removeEventListener('driver:status', onStatus)
  }, [load])

  useEffect(() => {
    if (!toast) return undefined
    const t = setTimeout(() => setToast(''), 4000)
    return () => clearTimeout(t)
  }, [toast])

  const alertSignature = useMemo(
    () => (data ? data.alerts.map((a) => `${a.key}:${a.expires_on}`).join('|') : ''),
    [data]
  )

  useEffect(() => {
    if (!alertSignature) {
      setDismissed(false)
      return
    }
    try {
      setDismissed(localStorage.getItem(`dov-dismiss-${alertSignature}`) === '1')
    } catch (e) {
      setDismissed(false)
    }
  }, [alertSignature])

  const dismissAlert = () => {
    setDismissed(true)
    try {
      localStorage.setItem(`dov-dismiss-${alertSignature}`, '1')
    } catch (e) {
      return
    }
  }

  const toggleOnline = async () => {
    unlockTripRingtone() // C. NEW: must stay before any await (counts as the user's tap)
    if (!data || toggling) return
    const goOnline = data.driver.status === 'offline'
    setToggling(true)
    try {
      const pos = goOnline ? await getPosition() : null
      const res = await call('/api/driver/status', {
        method: 'POST',
        body: { online: goOnline, ...(pos || {}) },
      })
      if (!res || res.ok === false) throw new Error((res && res.error) || 'Could not change your status.')
      window.dispatchEvent(new CustomEvent('driver:status', { detail: { status: res.status } }))
      // the driver:status listener already refreshes the data
    } catch (e) {
      setToast(e.message || 'Could not change your status.')
    } finally {
      setToggling(false)
    }
  }

  const bf = (k) => ({
    value: bankForm[k],
    onChange: (e) => setBankForm((f) => ({ ...f, [k]: e.target.value })),
  })

  const openBankModal = (mode, thenCashOut) => {
    const m = data && data.instant_pay.method
    const edit = mode === 'edit' && m
    continueCash.current = thenCashOut
    setBankMode(mode)
    setBankErrors({})
    setBankForm({
      ...emptyBank,
      holder_name: edit ? m.holder_name : data ? data.driver.name : '',
      bank_name: edit ? m.bank_name : '',
      ifsc: edit ? m.ifsc : '',
    })
    setCashModal('bank')
  }

  const closeModal = () => {
    continueCash.current = false
    setBankForm(emptyBank)
    setCashError('')
    setCashModal(null)
  }

  // Cash Out button: no bank yet -> add bank; otherwise -> confirm modal
  const openCashOut = () => {
    if (!data || cashing) return
    const p = data.instant_pay
    if (!p.method) {
      openBankModal('add', true)
      return
    }
    if (p.available < p.min_amount) {
      setToast(`Minimum cash out is ${inr(p.min_amount, 0)}.`)
      return
    }
    setCashError('')
    setCashModal('confirm')
  }

  const saveBank = async () => {
    if (bankSaving) return
    const errs = validateBank(bankForm, bankMode)
    setBankErrors(errs)
    if (Object.keys(errs).length) return
    setBankSaving(true)
    try {
      const res = await call('/api/driver/payout-method', {
        method: 'PUT',
        body: {
          holder_name: bankForm.holder_name.trim(),
          bank_name: bankForm.bank_name.trim(),
          account_number: bankForm.account_number.replace(/\s/g, ''),
          confirm_account_number: bankForm.confirm_account_number.replace(/\s/g, ''),
          ifsc: bankForm.ifsc.trim().toUpperCase(),
          password: bankForm.password,
        },
      })
      if (!res || res.ok === false) throw new Error((res && res.error) || 'Could not save your bank account.')
      const p = data.instant_pay
      const goCash = continueCash.current
      const wasEdit = bankMode === 'edit'
      continueCash.current = false
      setBankForm(emptyBank)
      setCashModal(null)
      await load(true)
      if (goCash && p.available >= p.min_amount) {
        setCashError('')
        setCashModal('confirm')
      } else if (goCash) {
        setToast(`Bank account saved. Minimum cash out is ${inr(p.min_amount, 0)}.`)
      } else {
        setToast(wasEdit ? 'Bank account updated.' : 'Bank account saved.')
      }
    } catch (e) {
      setBankErrors({ form: e.message || 'Could not save your bank account.' })
    } finally {
      setBankSaving(false)
    }
  }

  const cashOut = async () => {
    if (!data || cashing || !data.instant_pay.can_cash_out) return
    setCashing(true)
    setCashError('')
    try {
      const res = await call('/api/driver/payouts/instant', { method: 'POST', body: {} })
      if (!res || res.ok === false) throw new Error((res && res.error) || 'Could not process your cash out.')
      setCashModal(null)
      setToast(`${inr(res.net)} is on its way to ${res.method}.`)
      await load(true)
    } catch (e) {
      setCashError(e.message || 'Could not process your cash out.')
    } finally {
      setCashing(false)
    }
  }

  const days = data ? data.trend[range] : []
  const maxAmount = niceMax(Math.max(0, ...days.map((d) => d.amount)))
  const ticks = [maxAmount, maxAmount / 2, 0]
  const rangeStart = days.length ? fmtDay(days[0].date, { day: 'numeric', month: 'short' }) : ''
  const rangeEnd = days.length ? fmtDay(days[days.length - 1].date, { day: 'numeric', month: 'short' }) : ''

  const first = data && data.alerts.length ? data.alerts[0] : null
  const alertText = first
    ? (first.state === 'expired'
        ? `Your ${first.label} expired on ${fmtDay(first.expires_on, { day: 'numeric', month: 'short', year: 'numeric' })}.`
        : `Your ${first.label} expires in ${first.days_left} ${first.days_left === 1 ? 'day' : 'days'} (${fmtDay(first.expires_on, { day: 'numeric', month: 'short', year: 'numeric' })}).`) +
      (data.alerts.length > 1 ? ` +${data.alerts.length - 1} more` : '')
    : ''

  const questEnd = data && data.quest ? new Date(new Date(data.quest.ends_at).getTime() - 60000) : null

  return (
    <div>
      <Driverpageheader />
      <div className="ejfdnsndsf">
        <aside className="dov-side">
          <nav className="dov-nav" aria-label="Driver navigation">
            {NAV.map((item) => (
              <button
                key={item.key}
                type="button"
                className={`dov-nav-item ${item.key === 'overview' ? 'active' : ''}`}
                onClick={() => navigate(item.path)}
              >
                <Icon name={item.icon} size={20} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
          {data && (
            <StatusCard
              className="dov-side-status"
              driver={data.driver}
              vehicle={data.vehicle}
              busy={toggling}
              onToggle={toggleOnline}
            />
          )}
        </aside>

        <main className="dov-main">
          <div className="dov-crumbs">
            <span>Home</span>
            <span>/</span>
            <strong>Overview</strong>
          </div>

          {loading && !data && <Skeleton />}

          {!loading && !data && (
            <div className="dov-card dov-error">
              <p>{error || 'Could not load your overview.'}</p>
              <button type="button" className="dov-btn" onClick={() => { setLoading(true); load(true) }}>
                Try again
              </button>
            </div>
          )}

          {data && (
            <>
              <h1 className="dov-title">
                {greeting()}, {data.driver.name.split(' ')[0] || 'Driver'}
              </h1>
              <p className="dov-sub">
                Here is your driver summary for this week:{' '}
                {fmtDay(data.week.start, { weekday: 'long', month: 'short', day: 'numeric' })} –{' '}
                {fmtDay(data.week.end, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' })}.
              </p>

              {error && <div className="dov-inline-error">{error}</div>}

              {first && !dismissed && (
                <div className="dov-alert" role="alert">
                  <div className="dov-alert-text">
                    <Icon name="warning" size={20} />
                    <span>
                      <strong>Action Required:</strong> {alertText}
                    </span>
                  </div>
                  <div className="dov-alert-actions">
                    <button type="button" className="dov-btn-outline" onClick={() => navigate('/driver/vehicles')}>
                      Upload Document
                    </button>
                    <button type="button" className="dov-link" onClick={dismissAlert}>
                      Dismiss
                    </button>
                  </div>
                </div>
              )}

              <StatusCard
                className="dov-mobile-status"
                driver={data.driver}
                vehicle={data.vehicle}
                busy={toggling}
                onToggle={toggleOnline}
              />

              <section className="dov-summary">
                <div className="dov-card">
                  <h3>Current Week Earnings</h3>
                  <p className="dov-big">{inr(data.earnings.total)}</p>
                  {data.earnings.change_pct !== null && (
                    <span className={`dov-badge ${data.earnings.change_pct >= 0 ? 'up' : 'down'}`}>
                      {data.earnings.change_pct >= 0 ? '+' : ''}
                      {data.earnings.change_pct}% vs last week
                    </span>
                  )}
                  <div className="dov-card-foot">
                    <span>
                      Estimated payout: {fmtDay(data.week.next_payout, { day: 'numeric', month: 'short' })}
                    </span>
                    <button
                      type="button"
                      className="dov-btn"
                      disabled={cashing}
                      onClick={openCashOut}
                    >
                      {cashing ? 'Processing…' : 'Cash Out'}
                    </button>
                  </div>
                </div>

                <div className="dov-card">
                  <h3>Time Online</h3>
                  <p className="dov-big">{fmtDuration(data.time_online.seconds)}</p>
                  <div
                    className="dov-progress"
                    role="progressbar"
                    aria-valuenow={data.time_online.progress_pct}
                    aria-valuemin="0"
                    aria-valuemax="100"
                  >
                    <div style={{ width: `${data.time_online.progress_pct}%` }} />
                  </div>
                  <p className="dov-muted">
                    {data.earnings.trips} completed trips • {dash(data.time_online.trips_per_hour)} trips / hr
                  </p>
                </div>

                <div className="dov-card">
                  <h3>Driver Rating</h3>
                  <p className="dov-big">
                    {data.rating.value !== null ? data.rating.value.toFixed(2) : '—'}
                    <span className="dov-star">
                      <Icon name="star" size={26} />
                    </span>
                  </p>
                  <p className="dov-muted">
                    {dash(data.rating.acceptance_pct, '%')} Acceptance • {dash(data.rating.cancellation_pct, '%')} Cancellation
                  </p>
                  <p className="dov-muted">
                    {data.rating.rated_trips} rated trips • {dash(data.rating.five_star_pct, '%')} 5-Star Feedback
                  </p>
                </div>

                <div className="dov-card">
                  <h3>Active Vehicle</h3>
                  {data.vehicle ? (
                    <>
                      <p className="dov-vehicle">{data.vehicle.name}</p>
                      <span className={`dov-badge ${data.vehicle.approved ? 'up' : 'warn'}`}>
                        {data.vehicle.approved ? 'Active & Approved' : 'Pending approval'}
                      </span>
                      <p className="dov-muted dov-mt">{data.vehicle.plate}</p>
                      <p className="dov-muted">
                        Documents status: {data.documents.upcoming_tasks} upcoming{' '}
                        {data.documents.upcoming_tasks === 1 ? 'task' : 'tasks'}
                      </p>
                    </>
                  ) : (
                    <p className="dov-muted dov-mt">No vehicle on file yet.</p>
                  )}
                </div>
              </section>

              <section className="dov-grid">
                <div className="dov-col">
                  <div className="dov-card">
                    <div className="dov-card-head">
                      <h3>
                        Earnings Trend ({rangeStart} – {rangeEnd})
                      </h3>
                      <label className="dov-select">
                        <select value={range} onChange={(e) => setRange(e.target.value)} aria-label="Select week">
                          <option value="this_week">This Week</option>
                          <option value="last_week">Last Week</option>
                        </select>
                        <Icon name="chevron" size={16} />
                      </label>
                    </div>
                    <div className="dov-chart">
                      <div className="dov-yaxis">
                        {ticks.map((t, i) => (
                          <span key={i} style={{ top: `${(i / (ticks.length - 1)) * 100}%` }}>
                            {inr(t, 0)}
                          </span>
                        ))}
                      </div>
                      <div className="dov-plot">
                        {ticks.map((t, i) => (
                          <div key={i} className="dov-gridline" style={{ top: `${(i / (ticks.length - 1)) * 100}%` }} />
                        ))}
                        <div className="dov-bars">
                          {days.map((d) => (
                            <div className="dov-bar-col" key={d.date}>
                              <span className="dov-bar-val">
                                {inr(d.amount, 0)}
                                {d.future && <em>(pending)</em>}
                              </span>
                              <div
                                className="dov-bar"
                                style={{ height: `${d.amount > 0 ? Math.max(2, (d.amount / maxAmount) * 100) : 0}%` }}
                              />
                            </div>
                          ))}
                        </div>
                      </div>
                      <div className="dov-xaxis">
                        {days.map((d) => (
                          <span key={d.date}>{d.label}</span>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="dov-card">
                    <h3>Recent Trips</h3>
                    {data.recent_trips.length === 0 ? (
                      <p className="dov-muted dov-mt">No trips yet. Go online to start earning.</p>
                    ) : (
                      <div className="dov-table-wrap">
                      <table className="dov-table">
                        <thead>
                          <tr>
                            <th>Date & Time</th>
                            <th>Trip ID</th>
                            <th>Route & Distance</th>
                            <th>Vehicle</th>
                            <th>Fare</th>
                            <th>Tip</th>
                            <th>You earned</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.recent_trips.map((t) => (
                            <tr key={t.id}>
                              <td data-label="Date & Time">{fmtTripTime(t.at)}</td>
                              <td data-label="Trip ID">#{t.code}</td>
                              <td data-label="Route & Distance" className="dov-route">
                                {t.pickup} to {t.drop} • {t.distance_km} km
                              </td>
                              <td data-label="Vehicle">{t.vehicle || '—'}</td>
                              <td data-label="Fare">
                                {inr(t.fare)} ({t.payment_method === 'online' ? 'Online' : 'Cash'})
                              </td>
                              <td data-label="Tip">{t.tip > 0 ? inr(t.tip) : '--'}</td>
                              <td data-label="You earned" className="dov-strong">
                                {inr(t.total)}
                              </td>
                              <td data-label="Status" className="dov-nowrap">
                                <span className={`dov-chip ${t.status}`}>
                                  {t.status === 'completed' ? 'Completed' : 'Cancelled'}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      </div>
                    )}
                    <button type="button" className="dov-viewall"
                    // onClick={() => navigate('/driver/trips')}
                    >
                      View All {data.earnings.trips} Trips <Icon name="arrow" size={16} />
                    </button>
                  </div>
                </div>

                <div className="dov-col">
                  <DriverDues refreshKey={data.generated_at} onPaid={() => load(true)} />

                  <div className="dov-card">
                    <h3>Instant Pay</h3>
                    <div className="dov-row">
                      <span>Available for cash out:</span>
                      <strong className="dov-amount">{inr(data.instant_pay.available)}</strong>
                    </div>
                    <p className="dov-muted">
                      {data.instant_pay.method
                        ? `Transfer to ${data.instant_pay.method.label}`
                        : 'Add a bank account to cash out'}
                    </p>
                    <button
                      type="button"
                      className="dov-btn dov-btn-block"
                      disabled={cashing}
                      onClick={openCashOut}
                    >
                      {cashing
                        ? 'Processing…'
                        : data.instant_pay.method
                        ? 'Cash Out Now'
                        : 'Add Bank Account'}
                    </button>
                    {data.instant_pay.method && data.instant_pay.available < data.instant_pay.min_amount && (
                      <p className="dov-hint">Minimum cash out is {inr(data.instant_pay.min_amount, 0)}.</p>
                    )}
                    {data.instant_pay.method && (
                      <button type="button" className="dov-link dov-mt" onClick={() => openBankModal('edit', false)}>
                        Change bank account
                      </button>
                    )}
                    <p className="dov-muted dov-mt">
                      {data.instant_pay.last_payout
                        ? `Last payout: ${inr(data.instant_pay.last_payout.amount)} on ${new Date(
                            data.instant_pay.last_payout.at
                          ).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}`
                        : 'No payouts yet'}
                    </p>
                  </div>

                  <div className="dov-card">
                    <h3>Document Status</h3>
                    <ul className="dov-docs">
                      {data.documents.items.map((d) => (
                        <li key={d.key}>
                          <span>{d.label}</span>
                          <strong className={`dov-doc ${d.state}`}>{docText(d)}</strong>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="dov-card">
                    <h3>{data.quest ? data.quest.title : 'Weekly Quest'}</h3>
                    {data.quest ? (
                      <>
                        <div className="dov-row">
                          <span>
                            {data.quest.done} of {data.quest.target} trips
                          </span>
                          <strong>{data.quest.progress_pct}%</strong>
                        </div>
                        <div className="dov-progress">
                          <div style={{ width: `${data.quest.progress_pct}%` }} />
                        </div>
                        <p className="dov-muted dov-mt">
                          {data.quest.awarded
                            ? `Bonus of ${inr(data.quest.bonus, 0)} earned`
                            : data.quest.done >= data.quest.target
                            ? `Target reached — ${inr(data.quest.bonus, 0)} bonus will be credited`
                            : `+${data.quest.target - data.quest.done} trips to unlock ${inr(data.quest.bonus, 0)} bonus`}
                        </p>
                        <p className="dov-muted">
                          Ends{' '}
                          {questEnd.toLocaleString('en-IN', {
                            weekday: 'long',
                            hour: 'numeric',
                            minute: '2-digit',
                            hour12: true,
                            timeZone: 'Asia/Kolkata',
                          })}
                        </p>
                      </>
                    ) : (
                      <p className="dov-muted dov-mt">No active quest right now. Check back soon.</p>
                    )}
                  </div>
                </div>
              </section>
            </>
          )}
        </main>
      </div>
      {/* {data && data.driver.can_go_online && <DriverPaymentBanner />} */}
      {data && data.driver.can_go_online && (
        <DriverTripFlow
          online={data.driver.status !== 'offline'}
          acceptancePct={data.rating.acceptance_pct}
          onChange={() => load(true)}
          onNotice={setToast}
        />
      )}
      {/* ===== CASH OUT CONFIRM MODAL ===== */}
      {cashModal === 'confirm' && data && data.instant_pay.method && (
        <div className="dov-modal-backdrop" onClick={() => !cashing && closeModal()}>
          <div
            className="dov-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="dov-cash-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="dov-modal-head">
              <h3 id="dov-cash-title">Cash out</h3>
              <button type="button" className="dov-modal-x" aria-label="Close" disabled={cashing} onClick={closeModal}>
                ×
              </button>
            </div>

            <p className="dov-modal-amount">{inr(data.instant_pay.available)}</p>
            <p className="dov-muted">Available balance</p>

            <div className="dov-modal-account">
              <span className="dov-bank-ico">
                <Icon name="bank" size={20} />
              </span>
              <div className="dov-modal-account-text">
                <strong>{data.instant_pay.method.bank_name}</strong>
                <span>
                  {data.instant_pay.method.holder_name ? `${data.instant_pay.method.holder_name} • ` : ''}
                  ••{data.instant_pay.method.last4}
                </span>
              </div>
              <button
                type="button"
                className="dov-link"
                disabled={cashing}
                onClick={() => openBankModal('edit', true)}
              >
                Change
              </button>
            </div>

            <div className="dov-modal-rows">
              <div>
                <span>Amount</span>
                <span>{inr(data.instant_pay.available)}</span>
              </div>
              <div>
                <span>Instant transfer fee</span>
                <span>{data.instant_pay.fee > 0 ? `- ${inr(data.instant_pay.fee)}` : 'Free'}</span>
              </div>
              <div className="dov-modal-total">
                <span>You receive</span>
                <span>{inr(data.instant_pay.available - data.instant_pay.fee)}</span>
              </div>
            </div>

            {cashError && <div className="dov-inline-error">{cashError}</div>}

            <button type="button" className="dov-btn dov-btn-block" disabled={cashing} onClick={cashOut}>
              {cashing ? 'Processing…' : `Cash out ${inr(data.instant_pay.available - data.instant_pay.fee)}`}
            </button>
            <p className="dov-hint">The transfer cannot be cancelled once you confirm.</p>
          </div>
        </div>
      )}

      {/* ===== ADD / CHANGE BANK ACCOUNT MODAL ===== */}
      {cashModal === 'bank' && (
        <div className="dov-modal-backdrop" onClick={() => !bankSaving && closeModal()}>
          <div
            className="dov-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="dov-bank-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="dov-modal-head">
              <h3 id="dov-bank-title">{bankMode === 'edit' ? 'Change bank account' : 'Add bank account'}</h3>
              <button type="button" className="dov-modal-x" aria-label="Close" disabled={bankSaving} onClick={closeModal}>
                ×
              </button>
            </div>
            <p className="dov-muted">
              {bankMode === 'edit'
                ? 'Your earnings will be sent to the new account from now on.'
                : 'Add the bank account where you want to receive your earnings.'}
            </p>

            <div className="dov-field">
              <label htmlFor="bk-name">Account holder name</label>
              <input id="bk-name" type="text" autoComplete="off" {...bf('holder_name')} />
              {bankErrors.holder_name && <span className="dov-field-err">{bankErrors.holder_name}</span>}
            </div>

            <div className="dov-field">
              <label htmlFor="bk-bank">Bank name</label>
              <input id="bk-bank" type="text" list="dov-banks" autoComplete="off" {...bf('bank_name')} />
              <datalist id="dov-banks">
                {BANKS.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
              {bankErrors.bank_name && <span className="dov-field-err">{bankErrors.bank_name}</span>}
            </div>

            <div className="dov-field">
              <label htmlFor="bk-acc">Account number</label>
              <input id="bk-acc" type="password" inputMode="numeric" autoComplete="off" {...bf('account_number')} />
              {bankErrors.account_number && <span className="dov-field-err">{bankErrors.account_number}</span>}
            </div>

            <div className="dov-field">
              <label htmlFor="bk-acc2">Confirm account number</label>
              <input id="bk-acc2" type="text" inputMode="numeric" autoComplete="off" {...bf('confirm_account_number')} />
              {bankErrors.confirm_account_number && (
                <span className="dov-field-err">{bankErrors.confirm_account_number}</span>
              )}
            </div>

            <div className="dov-field">
              <label htmlFor="bk-ifsc">IFSC code</label>
              <input
                id="bk-ifsc"
                type="text"
                maxLength={11}
                autoComplete="off"
                style={{ textTransform: 'uppercase' }}
                value={bankForm.ifsc}
                onChange={(e) => setBankForm((f) => ({ ...f, ifsc: e.target.value.toUpperCase() }))}
              />
              {bankErrors.ifsc && <span className="dov-field-err">{bankErrors.ifsc}</span>}
            </div>

            {bankMode === 'edit' && (
              <div className="dov-field">
                <label htmlFor="bk-pw">Your account password</label>
                <input id="bk-pw" type="password" autoComplete="current-password" {...bf('password')} />
                {bankErrors.password && <span className="dov-field-err">{bankErrors.password}</span>}
                <span className="dov-hint">Needed to protect your earnings when changing bank details.</span>
              </div>
            )}

            {bankErrors.form && <div className="dov-inline-error">{bankErrors.form}</div>}

            <div className="dov-modal-actions">
              <button type="button" className="dov-btn-outline" disabled={bankSaving} onClick={closeModal}>
                Cancel
              </button>
              <button type="button" className="dov-btn" disabled={bankSaving} onClick={saveBank}>
                {bankSaving ? 'Saving…' : bankMode === 'edit' ? 'Save changes' : 'Save bank account'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="dov-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  )
}

export default Driver_overviewpage