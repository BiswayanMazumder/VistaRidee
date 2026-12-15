import React, { useEffect, useRef, useState } from 'react'
import Driver_OBD_Header from './Driver_OBD_Header'
import { API_BASE_URL, apiGet, apiRequest } from '../Components/StateTransfer'
import './Driverobdpage.css'
import Driver_overviewpage from './ApprovedDriverPage/driver_overviewpage'

const API_BASE =API_BASE_URL
const LOCKED = ['under_review', 'approved', 'active']

const STEPS = ['Account & Vehicle', 'Document Upload', 'Background Check', 'Activation']

const INDIAN_CITIES = [
  'Ahmedabad', 'Bengaluru', 'Bhopal', 'Chandigarh', 'Chennai', 'Coimbatore', 'Delhi NCR',
  'Hyderabad', 'Indore', 'Jaipur', 'Kochi', 'Kolkata', 'Lucknow', 'Mumbai', 'Nagpur',
  'Pune', 'Surat', 'Visakhapatnam'
]

const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat',
  'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh',
  'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab',
  'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh',
  'Uttarakhand', 'West Bengal', 'Andaman and Nicobar Islands', 'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir', 'Ladakh',
  'Lakshadweep', 'Puducherry'
]

const DOCS = [
  { key: 'license', title: 'Driving Licence', desc: 'Front of valid Indian driving licence', icon: 'id' },
  { key: 'insurance', title: 'Vehicle Insurance', desc: 'Valid policy showing your name and vehicle number', icon: 'shield' },
  { key: 'rc', title: 'Registration Certificate (RC)', desc: 'Current RC of your vehicle', icon: 'doc' },
  { key: 'puc', title: 'PUC Certificate', desc: 'Valid Pollution Under Control certificate', icon: 'cert' }
]

const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'application/pdf']
const MAX_FILE_SIZE = 5 * 1024 * 1024

const ICONS = {
  upload: (<><path d="M12 16V4" /><path d="m8 8 4-4 4 4" /><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></>),
  check: <path d="m5 12 5 5 9-10" />,
  arrow: (<><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>),
  back: (<><path d="M19 12H5" /><path d="m11 6-6 6 6 6" /></>),
  lock: (<><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>),
  eye: (<><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>),
  eyeoff: (<><path d="M3 3l18 18" /><path d="M10.6 5.1A9.7 9.7 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 3.9" /><path d="M6.6 6.6A17 17 0 0 0 2 12s4 7 10 7a9.8 9.8 0 0 0 4.4-1" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></>),
  id: (<><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="11" r="2" /><path d="M6 16c.5-1.5 1.7-2 3-2s2.5.5 3 2" /><path d="M14 10h4" /><path d="M14 14h4" /></>),
  shield: (<><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z" /><path d="m9 12 2 2 4-4" /></>),
  doc: (<><path d="M7 3h7l5 5v13H7z" /><path d="M14 3v5h5" /><path d="M10 13h6" /><path d="M10 17h6" /></>),
  cert: (<><rect x="4" y="4" width="16" height="16" rx="2" /><path d="m8 9 1.5 1.5L12 8" /><path d="M14 9h2" /><path d="m8 15 1.5 1.5L12 14" /><path d="M14 15h2" /></>),
  play: <path d="M8 5v14l11-7z" fill="currentColor" stroke="none" />,
  clock: (<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>)
}

const Icon = ({ name, size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {ICONS[name]}
  </svg>
)

const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
]

const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]
]

const verhoeff = (num) => {
  let c = 0
  const digits = num.split('').reverse().map(Number)
  digits.forEach((digit, i) => {
    c = VERHOEFF_D[c][VERHOEFF_P[i % 8][digit]]
  })
  return c === 0
}

const pad = (n) => String(n).padStart(2, '0')
const toISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const yearsAgo = (n) => {
  const d = new Date()
  d.setFullYear(d.getFullYear() - n)
  return d
}
const normalizeName = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase()
const formatSize = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`)
const formatAadhaar = (digits) => digits.replace(/(\d{4})(?=\d)/g, '$1 ')
const formatDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '')

const request = async (method, url, body) => {
  try {
    const data = await apiRequest(url, { method, body })
    return { ok: true, status: 200, data: data || {} }
  } catch (err) {
    return { ok: false, status: err.status || 0, data: err.data || { error: err.message } }
  }
}

const ACCOUNT_INITIAL = {
  fullName: '',
  email: '',
  phone: '',
  city: '',
  referral: '',
  vehicleType: '',
  vehicleModel: '',
  plate: '',
  terms: false
}

const BACKGROUND_INITIAL = {
  aadhaar: '',
  dob: '',
  licenseNumber: '',
  issuingState: '',
  consentCheck: false,
  consentRights: false,
  consentElectronic: false,
  signature: ''
}

const validateAccount = (v) => {
  const e = {}
  const name = v.fullName.trim().replace(/\s+/g, ' ')
  if (!name) e.fullName = 'Full name is required'
  else if (name.length < 3) e.fullName = 'Enter at least 3 characters'
  else if (name.length > 60) e.fullName = 'Name can have at most 60 characters'
  else if (!/^[A-Za-z][A-Za-z .'-]*$/.test(name)) e.fullName = 'Use only letters, spaces, dots, hyphens and apostrophes'
  else if (name.split(' ').length < 2) e.fullName = 'Enter your first and last name'

  if (!v.email.trim()) e.email = 'Email address is required'
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email.trim())) e.email = 'Enter a valid email address'

  if (!v.phone) e.phone = 'Mobile number is required'
  else if (!/^[6-9]\d{9}$/.test(v.phone)) e.phone = 'Enter a valid 10-digit mobile number starting with 6, 7, 8 or 9'

  if (!v.city) e.city = 'Select the city you will drive in'

  if (v.referral && !/^[A-Z0-9]{4,12}$/.test(v.referral)) e.referral = 'Referral code must be 4 to 12 letters or numbers'

  if (!v.vehicleType) e.vehicleType = 'Choose how you want to earn'

  const model = v.vehicleModel.trim()
  if (!model) e.vehicleModel = 'Vehicle make and model is required'
  else if (model.length < 3) e.vehicleModel = 'Enter at least 3 characters'
  else if (model.length > 40) e.vehicleModel = 'Use at most 40 characters'
  else if (!/^[A-Za-z0-9][A-Za-z0-9 .\-/()]*$/.test(model)) e.vehicleModel = 'Remove special characters'

  const plate = v.plate.replace(/[\s-]/g, '')
  if (!plate) e.plate = 'Vehicle number is required'
  else if (!/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/.test(plate) && !/^\d{2}BH\d{4}[A-Z]{1,2}$/.test(plate)) e.plate = 'Enter a valid number, for example KA01AB1234'

  if (!v.terms) e.terms = 'You must accept the terms to continue'
  return e
}

const validateBackground = (v, fullName, aadhaarSaved) => {
  const e = {}
  if (!v.aadhaar) {
    if (!aadhaarSaved) e.aadhaar = 'Aadhaar number is required'
  } else if (!/^\d{12}$/.test(v.aadhaar)) e.aadhaar = 'Aadhaar number must be 12 digits'
  else if (!/^[2-9]/.test(v.aadhaar)) e.aadhaar = 'Aadhaar number cannot start with 0 or 1'
  else if (!verhoeff(v.aadhaar)) e.aadhaar = 'This Aadhaar number is not valid'

  if (!v.dob) e.dob = 'Date of birth is required'
  else {
    const dob = new Date(`${v.dob}T00:00:00`)
    if (Number.isNaN(dob.getTime())) e.dob = 'Enter a valid date'
    else if (dob > yearsAgo(18)) e.dob = 'You must be at least 18 years old'
    else if (dob < yearsAgo(70)) e.dob = 'Drivers must be 70 years old or younger'
  }

  const dl = v.licenseNumber.replace(/[\s-]/g, '')
  if (!dl) e.licenseNumber = 'Driving licence number is required'
  else if (!/^[A-Z]{2}\d{2}(19|20)\d{2}\d{7}$/.test(dl)) e.licenseNumber = 'Enter a valid licence number, for example KA0120110012345'

  if (!v.issuingState) e.issuingState = 'Select the issuing state'
  if (!v.consentCheck) e.consentCheck = 'Authorisation is required to continue'
  if (!v.consentRights) e.consentRights = 'Please confirm you have read the disclosure'
  if (!v.consentElectronic) e.consentElectronic = 'Electronic consent is required'

  if (!v.signature.trim()) e.signature = 'Type your full legal name to sign'
  else if (normalizeName(v.signature) !== normalizeName(fullName)) e.signature = 'Signature must match the name entered in Step 1'
  return e
}

const validateFile = (file) => {
  if (!file) return 'This document is required'
  if (!ALLOWED_TYPES.includes(file.type)) return 'Only JPG, PNG or PDF files are allowed'
  if (file.size === 0) return 'This file is empty'
  if (file.size > MAX_FILE_SIZE) return 'File must be 5 MB or smaller'
  return ''
}

const useForm = (initial, validate) => {
  const [values, setValues] = useState(initial)
  const [touched, setTouched] = useState({})
  const [serverErrors, setServerErrors] = useState({})
  const [version, setVersion] = useState(0)
  const errors = validate(values)
  return {
    values,
    errors,
    version,
    valid: Object.keys(errors).length === 0,
    set: (name, value, touch) => {
      setValues((prev) => ({ ...prev, [name]: value }))
      setServerErrors((prev) => {
        if (!prev[name]) return prev
        const next = { ...prev }
        delete next[name]
        return next
      })
      if (touch) setTouched((prev) => ({ ...prev, [name]: true }))
      setVersion((v) => v + 1)
    },
    reset: (vals) => {
      setValues({ ...initial, ...vals })
      setTouched({})
      setServerErrors({})
    },
    blur: (name) => setTouched((prev) => ({ ...prev, [name]: true })),
    err: (name) => serverErrors[name] || (touched[name] ? errors[name] : undefined),
    setServerErrors: (e) => setServerErrors(e || {}),
    touchAll: () => setTouched(Object.keys(initial).reduce((acc, key) => ({ ...acc, [key]: true }), {}))
  }
}

const focusFirstError = () => {
  setTimeout(() => {
    const el = document.querySelector('[aria-invalid="true"]')
    if (el) el.focus()
  }, 0)
}

const Stepper = ({ current }) => (
  <ol className="dob-stepper">
    {STEPS.map((label, i) => {
      const status = i < current ? 'done' : i === current ? 'active' : 'todo'
      return (
        <li key={label} className={`dob-step dob-step-${status}`} aria-current={i === current ? 'step' : undefined}>
          <span className="dob-step-dot">{status === 'done' ? <Icon name="check" size={12} /> : i + 1}</span>
          <span className="dob-step-label">
            Step {i + 1}{i === current ? ` of ${STEPS.length}` : ''} · {label}
          </span>
          {i < STEPS.length - 1 && (
            <span className="dob-step-arrow"><Icon name="arrow" size={14} /></span>
          )}
        </li>
      )
    })}
  </ol>
)

const Field = ({ id, label, error, hint, optional, children }) => (
  <div className="dob-field">
    <label className="dob-label" htmlFor={id}>
      {label}
      {optional && <span className="dob-optional"> (Optional)</span>}
    </label>
    {children}
    {error ? (
      <div className="dob-error" id={`${id}-error`} role="alert">{error}</div>
    ) : hint ? (
      <div className="dob-hint">{hint}</div>
    ) : null}
  </div>
)

const Check = ({ id, checked, onChange, error, children }) => (
  <div className="dob-check-wrap">
    <label className="dob-check" htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        aria-invalid={error ? 'true' : undefined}
      />
      <span>{children}</span>
    </label>
    {error && <div className="dob-error" role="alert">{error}</div>}
  </div>
)

const Banner = ({ message }) => (message ? <div className="dob-error" role="alert">{message}</div> : null)

const VehicleTypePicker = ({ types, state, selected, error, onSelect, onRetry }) => {
  if (state === 'loading') {
    return (
      <div className="dob-types-grid" aria-busy="true">
        {[0, 1, 2].map((n) => <div key={n} className="dob-type-skeleton" />)}
      </div>
    )
  }
  if (state === 'error') {
    return (
      <div className="dob-types-error" role="alert">
        <span>We could not load vehicle types.</span>
        <button type="button" className="dob-btn dob-btn-secondary dob-btn-small" onClick={onRetry}>Try again</button>
      </div>
    )
  }
  const sections = types.reduce((acc, t) => {
    const name = t.section || 'Vehicles'
    if (!acc[name]) acc[name] = []
    acc[name].push(t)
    return acc
  }, {})
  return (
    <div
      className="dob-types"
      role="radiogroup"
      aria-label="Choose how you want to earn"
      aria-invalid={error ? 'true' : undefined}
      tabIndex={-1}
    >
      {Object.keys(sections).map((section) => (
        <div key={section} className="dob-types-section">
          <div className="dob-types-title">{section}</div>
          <div className="dob-types-grid">
            {sections[section].map((t) => {
              const active = selected === t.id
              return (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`dob-type ${active ? 'dob-type-active' : ''}`}
                  onClick={() => onSelect(t.id)}
                >
                  {active && <span className="dob-type-check"><Icon name="check" size={12} /></span>}
                  {t.tag && <span className="dob-type-tag">{t.tag}</span>}
                  <img
                    src={t.image}
                    alt=""
                    loading="lazy"
                    onError={(e) => { e.currentTarget.style.visibility = 'hidden' }}
                  />
                  <span className="dob-type-name">{t.name}</span>
                  <span className="dob-type-desc">
                    {t.is_parcel ? 'Parcel delivery' : `${t.seats} ${t.seats === 1 ? 'seat' : 'seats'}`} · {t.desc}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}

const AccountStep = ({ form, types, typesState, onRetry, onNext, busy, formError }) => {
  const { values, set, blur, err } = form

  const handleSubmit = (e) => {
    e.preventDefault()
    form.touchAll()
    if (!form.valid) {
      focusFirstError()
      return
    }
    onNext()
  }

  const inputClass = (name) => `dob-input ${err(name) ? 'dob-input-error' : ''}`

  return (
    <div className="dob-layout">
      <form className="dob-card" onSubmit={handleSubmit} noValidate>
        <h1 className="dob-title">Drive with Vistaride — Let's set up your driver account</h1>
        <p className="dob-subtitle">Create your driver profile and select your vehicle type to get started.</p>

        <Banner message={formError} />

        <Field id="fullName" label="Full Name" error={err('fullName')}>
          <input
            id="fullName"
            className={inputClass('fullName')}
            type="text"
            autoComplete="name"
            maxLength={60}
            placeholder="As per your driving licence"
            value={values.fullName}
            onChange={(e) => set('fullName', e.target.value)}
            onBlur={() => blur('fullName')}
            aria-invalid={err('fullName') ? 'true' : undefined}
            aria-describedby={err('fullName') ? 'fullName-error' : undefined}
          />
        </Field>

        <div className="dob-row">
          <Field id="email" label="Email Address" error={err('email')}>
            <input
              id="email"
              className={inputClass('email')}
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={values.email}
              onChange={(e) => set('email', e.target.value)}
              onBlur={() => blur('email')}
              aria-invalid={err('email') ? 'true' : undefined}
              aria-describedby={err('email') ? 'email-error' : undefined}
            />
          </Field>
          <Field id="phone" label="Mobile Number" error={err('phone')}>
            <div className={`dob-prefixed ${err('phone') ? 'dob-input-error' : ''}`}>
              <span>+91</span>
              <input
                id="phone"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                maxLength={10}
                placeholder="98765 43210"
                value={values.phone}
                onChange={(e) => set('phone', e.target.value.replace(/\D/g, '').slice(0, 10))}
                onBlur={() => blur('phone')}
                aria-invalid={err('phone') ? 'true' : undefined}
                aria-describedby={err('phone') ? 'phone-error' : undefined}
              />
            </div>
          </Field>
        </div>

        <div className="dob-row">
          <Field id="city" label="City you'll drive in" error={err('city')}>
            <select
              id="city"
              className={inputClass('city')}
              value={values.city}
              onChange={(e) => set('city', e.target.value, true)}
              onBlur={() => blur('city')}
              aria-invalid={err('city') ? 'true' : undefined}
              aria-describedby={err('city') ? 'city-error' : undefined}
            >
              <option value="">Select city</option>
              {INDIAN_CITIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
          <Field id="referral" label="Referral Code" optional error={err('referral')}>
            <input
              id="referral"
              className={inputClass('referral')}
              type="text"
              maxLength={12}
              autoCapitalize="characters"
              placeholder="Enter code if any"
              value={values.referral}
              onChange={(e) => set('referral', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
              onBlur={() => blur('referral')}
              aria-invalid={err('referral') ? 'true' : undefined}
              aria-describedby={err('referral') ? 'referral-error' : undefined}
            />
          </Field>
        </div>

        <div className="dob-field">
          <div className="dob-label">Choose how you want to earn</div>
          <VehicleTypePicker
            types={types}
            state={typesState}
            selected={values.vehicleType}
            error={err('vehicleType')}
            onSelect={(id) => set('vehicleType', id, true)}
            onRetry={onRetry}
          />
          {err('vehicleType') && <div className="dob-error" role="alert">{err('vehicleType')}</div>}
        </div>

        <div className="dob-row">
          <Field id="vehicleModel" label="Vehicle Make & Model" error={err('vehicleModel')}>
            <input
              id="vehicleModel"
              className={inputClass('vehicleModel')}
              type="text"
              maxLength={40}
              placeholder="2021 Maruti Suzuki Swift"
              value={values.vehicleModel}
              onChange={(e) => set('vehicleModel', e.target.value)}
              onBlur={() => blur('vehicleModel')}
              aria-invalid={err('vehicleModel') ? 'true' : undefined}
              aria-describedby={err('vehicleModel') ? 'vehicleModel-error' : undefined}
            />
          </Field>
          <Field id="plate" label="Vehicle Number" error={err('plate')}>
            <input
              id="plate"
              className={inputClass('plate')}
              type="text"
              maxLength={13}
              autoCapitalize="characters"
              placeholder="KA01AB1234"
              value={values.plate}
              onChange={(e) => set('plate', e.target.value.toUpperCase().replace(/[^A-Z0-9 -]/g, ''))}
              onBlur={() => blur('plate')}
              aria-invalid={err('plate') ? 'true' : undefined}
              aria-describedby={err('plate') ? 'plate-error' : undefined}
            />
          </Field>
        </div>

        <Check
          id="terms"
          checked={values.terms}
          onChange={(c) => set('terms', c, true)}
          error={err('terms')}
        >
          I agree to the Vistaride <a href="#terms" onClick={(e) => e.preventDefault()}>Terms of Service</a> and{' '}
          <a href="#privacy" onClick={(e) => e.preventDefault()}>privacy policy</a>, and authorise SMS verification.
        </Check>

        <button type="submit" className="dob-btn dob-btn-primary dob-btn-block" disabled={busy}>
          {busy ? 'Saving…' : 'Continue to Document Upload'} <Icon name="arrow" size={18} />
        </button>
      </form>

      <aside className="dob-side">
        <h2 className="dob-side-title">Onboarding Checklist</h2>
        <div className="dob-side-block">
          <div className="dob-side-heading">Step 1 of 4: Profile &amp; Vehicle</div>
          <p>Complete this step to unlock document uploads.</p>
        </div>
        <div className="dob-side-block">
          <div className="dob-side-heading">Quick helper tips</div>
          <ul>
            <li>Requires a valid Indian driving licence</li>
            <li>Vehicle must be registered in India with a valid RC</li>
            <li>You must be 18 years or older</li>
          </ul>
        </div>
        <div className="dob-side-block">
          <div className="dob-side-heading">Need help?</div>
          <a href="#support" onClick={(e) => e.preventDefault()}>Chat with Onboarding Support</a>
        </div>
      </aside>
    </div>
  )
}

const DocumentsStep = ({ docs, errors, uploading, onPick, onRemove, onBack, onNext, busy, formError }) => {
  const inputs = useRef({})
  const [dragKey, setDragKey] = useState('')

  const handleDrop = (key, e) => {
    e.preventDefault()
    setDragKey('')
    const file = e.dataTransfer.files && e.dataTransfer.files[0]
    if (file) onPick(key, file)
  }

  return (
    <div className="dob-layout">
      <section className="dob-card">
        <h1 className="dob-title">Upload Required Documents</h1>
        <p className="dob-subtitle">
          Upload your documents so we can verify your account and vehicle. Clear photos or scans of original documents only.
        </p>

        <Banner message={formError} />

        <div className="dob-docs">
          {DOCS.map((doc) => {
            const file = docs[doc.key]
            const error = errors[doc.key]
            const isRejected = file && file.status === 'rejected'
            const isBusy = !!uploading[doc.key]
            return (
              <div key={doc.key} className={`dob-doc ${error || isRejected ? 'dob-doc-error' : ''}`}>
                <div className="dob-doc-head">
                  <span className="dob-doc-icon"><Icon name={doc.icon} size={28} /></span>
                  <div>
                    <div className="dob-doc-title">{doc.title}</div>
                    <div className="dob-doc-desc">{doc.desc}</div>
                  </div>
                </div>

                <div
                  className={`dob-drop ${dragKey === doc.key ? 'dob-drop-active' : ''} ${file ? 'dob-drop-done' : ''}`}
                  onDragOver={(e) => { e.preventDefault(); setDragKey(doc.key) }}
                  onDragLeave={() => setDragKey('')}
                  onDrop={(e) => handleDrop(doc.key, e)}
                >
                  {isBusy ? (
                    <>
                      <Icon name="upload" size={22} />
                      <span>Uploading…</span>
                    </>
                  ) : file ? (
                    <>
                      <Icon name="check" size={22} />
                      <span className="dob-file-name">{file.name}</span>
                      <span className="dob-file-size">{formatSize(file.size)}</span>
                      <span className={`dob-badge ${isRejected ? '' : 'dob-badge-ok'}`}>
                        {file.status === 'verified' ? 'Verified' : isRejected ? 'Rejected' : 'Uploaded'}
                      </span>
                    </>
                  ) : (
                    <>
                      <Icon name="upload" size={22} />
                      <span>Drag and drop or upload file · JPG, PNG, PDF · max 5 MB</span>
                      <span className="dob-badge">Pending Upload</span>
                    </>
                  )}
                </div>

                <input
                  ref={(el) => { inputs.current[doc.key] = el }}
                  type="file"
                  className="dob-file-input"
                  accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
                  aria-label={`Upload ${doc.title}`}
                  onChange={(e) => {
                    const picked = e.target.files && e.target.files[0]
                    if (picked) onPick(doc.key, picked)
                    e.target.value = ''
                  }}
                />

                {isRejected && file.reviewNote && <div className="dob-error" role="alert">{file.reviewNote}</div>}
                {error && <div className="dob-error" role="alert">{error}</div>}

                <div className="dob-doc-actions">
                  <button
                    type="button"
                    className="dob-btn dob-btn-secondary dob-btn-block"
                    disabled={isBusy}
                    onClick={() => inputs.current[doc.key] && inputs.current[doc.key].click()}
                  >
                    {file ? 'Replace' : 'Upload'}
                  </button>
                  {file && (
                    <button type="button" className="dob-btn dob-btn-ghost" disabled={isBusy} onClick={() => onRemove(doc.key)}>
                      Remove
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>

        <div className="dob-actions">
          <button type="button" className="dob-btn dob-btn-secondary" onClick={onBack} disabled={busy}>
            <Icon name="back" size={18} /> Back
          </button>
          <button type="button" className="dob-btn dob-btn-primary" onClick={onNext} disabled={busy}>
            {busy ? 'Saving…' : 'Continue to Background Check'} <Icon name="arrow" size={18} />
          </button>
        </div>
      </section>

      <aside className="dob-side">
        <h2 className="dob-side-title">Document Guidelines</h2>
        <div className="dob-side-block">
          <ul>
            <li>Take photos in good lighting (no glare)</li>
            <li>Ensure all 4 corners are visible</li>
            <li>Text must be clear and legible</li>
            <li>Document must be currently valid</li>
          </ul>
        </div>
        <div className="dob-side-block">
          <div className="dob-side-heading">Need help?</div>
          <a href="#support" onClick={(e) => e.preventDefault()}>Chat with Support</a>
        </div>
      </aside>
    </div>
  )
}

const BackgroundStep = ({ form, fullName, aadhaarInfo, onBack, onSubmit, busy, formError }) => {
  const { values, set, blur, err } = form
  const [showAadhaar, setShowAadhaar] = useState(false)

  const handleSubmit = (e) => {
    e.preventDefault()
    form.touchAll()
    if (!form.valid) {
      focusFirstError()
      return
    }
    onSubmit()
  }

  const inputClass = (name) => `dob-input ${err(name) ? 'dob-input-error' : ''}`
  const signed = values.signature.trim() && normalizeName(values.signature) === normalizeName(fullName)
  const today = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
  const aadhaarHint = aadhaarInfo.saved
    ? `Aadhaar ending ${aadhaarInfo.last4} is saved securely. Leave blank to keep it, or enter a new number to replace it.`
    : 'Your Aadhaar number is encrypted and used only for identity verification.'

  return (
    <div className="dob-layout dob-layout-single">
      <form className="dob-card" onSubmit={handleSubmit} noValidate>
        <h1 className="dob-title">Background Check Authorisation</h1>
        <p className="dob-subtitle">
          Vistaride requires a standard third-party background check (identity, address and criminal record verification) for all drivers.
        </p>

        <Banner message={formError} />

        <Field
          id="aadhaar"
          label="Aadhaar Number"
          error={err('aadhaar')}
          hint={aadhaarHint}
        >
          <div className={`dob-prefixed dob-prefixed-end ${err('aadhaar') ? 'dob-input-error' : ''}`}>
            <input
              id="aadhaar"
              type={showAadhaar ? 'text' : 'password'}
              inputMode="numeric"
              autoComplete="off"
              maxLength={14}
              placeholder={aadhaarInfo.saved ? `XXXX XXXX ${aadhaarInfo.last4}` : 'XXXX XXXX XXXX'}
              value={showAadhaar ? formatAadhaar(values.aadhaar) : values.aadhaar}
              onChange={(e) => set('aadhaar', e.target.value.replace(/\D/g, '').slice(0, 12))}
              onBlur={() => blur('aadhaar')}
              aria-invalid={err('aadhaar') ? 'true' : undefined}
              aria-describedby={err('aadhaar') ? 'aadhaar-error' : undefined}
            />
            <button type="button" className="dob-toggle" onClick={() => setShowAadhaar((s) => !s)}>
              <Icon name={showAadhaar ? 'eye' : 'eyeoff'} size={18} /> {showAadhaar ? 'Hide' : 'Show'}
            </button>
          </div>
        </Field>

        <Field id="dob" label="Date of Birth" error={err('dob')}>
          <input
            id="dob"
            className={inputClass('dob')}
            type="date"
            min={toISO(yearsAgo(70))}
            max={toISO(yearsAgo(18))}
            value={values.dob}
            onChange={(e) => set('dob', e.target.value)}
            onBlur={() => blur('dob')}
            aria-invalid={err('dob') ? 'true' : undefined}
            aria-describedby={err('dob') ? 'dob-error' : undefined}
          />
        </Field>

        <div className="dob-row">
          <Field id="licenseNumber" label="Driving Licence Number" error={err('licenseNumber')}>
            <input
              id="licenseNumber"
              className={inputClass('licenseNumber')}
              type="text"
              maxLength={20}
              autoCapitalize="characters"
              placeholder="KA01 20110012345"
              value={values.licenseNumber}
              onChange={(e) => set('licenseNumber', e.target.value.toUpperCase().replace(/[^A-Z0-9 -]/g, ''))}
              onBlur={() => blur('licenseNumber')}
              aria-invalid={err('licenseNumber') ? 'true' : undefined}
              aria-describedby={err('licenseNumber') ? 'licenseNumber-error' : undefined}
            />
          </Field>
          <Field id="issuingState" label="Issuing State" error={err('issuingState')}>
            <select
              id="issuingState"
              className={inputClass('issuingState')}
              value={values.issuingState}
              onChange={(e) => set('issuingState', e.target.value, true)}
              onBlur={() => blur('issuingState')}
              aria-invalid={err('issuingState') ? 'true' : undefined}
              aria-describedby={err('issuingState') ? 'issuingState-error' : undefined}
            >
              <option value="">Select state</option>
              {INDIAN_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </Field>
        </div>

        <Check id="consentCheck" checked={values.consentCheck} onChange={(c) => set('consentCheck', c, true)} error={err('consentCheck')}>
          I authorise Vistaride and its verification partner to conduct identity, address, criminal record and driving licence verification.
        </Check>
        <Check id="consentRights" checked={values.consentRights} onChange={(c) => set('consentRights', c, true)} error={err('consentRights')}>
          I have read and understood the background verification disclosure and how my personal data is processed under the Digital Personal Data Protection Act, 2023.
        </Check>
        <Check id="consentElectronic" checked={values.consentElectronic} onChange={(c) => set('consentElectronic', c, true)} error={err('consentElectronic')}>
          I consent to receiving verification notices and results electronically.
        </Check>

        <Field
          id="signature"
          label="Digital Signature"
          error={err('signature')}
          hint="Type your full legal name to authorise screening."
        >
          <input
            id="signature"
            className={inputClass('signature')}
            type="text"
            autoComplete="off"
            maxLength={60}
            placeholder={fullName || 'Full legal name'}
            value={values.signature}
            onChange={(e) => set('signature', e.target.value)}
            onBlur={() => blur('signature')}
            aria-invalid={err('signature') ? 'true' : undefined}
            aria-describedby={err('signature') ? 'signature-error' : undefined}
          />
        </Field>
        {signed && <div className="dob-signed">{values.signature.trim()} · Signed electronically on {today}</div>}

        <div className="dob-actions">
          <button type="button" className="dob-btn dob-btn-secondary" onClick={onBack} disabled={busy}>
            <Icon name="back" size={18} /> Back
          </button>
          <button type="submit" className="dob-btn dob-btn-primary" disabled={busy}>
            <Icon name="lock" size={18} /> {busy ? 'Submitting…' : 'Submit Authorisation'}
          </button>
        </div>

        <div className="dob-secure"><Icon name="lock" size={14} /> Secure encrypted connection. Your data is protected.</div>
      </form>
    </div>
  )
}

const ActivationStep = ({ data, fullName, onReopen, onSave }) => {
  const status = data.status
  const rejected = status === 'rejected'
  const [watched, setWatched] = useState(!!(data.activation && data.activation.trainingWatched))
  const [downloaded, setDownloaded] = useState(!!(data.activation && data.activation.appDownloaded))

  const toggleWatched = (value) => {
    setWatched(value)
    if (!rejected) onSave({ trainingWatched: value })
  }

  const toggleDownloaded = (value) => {
    setDownloaded(value)
    if (!rejected) onSave({ appDownloaded: value })
  }

  const titles = {
    under_review: 'Application Status: Reviewing Info',
    approved: 'Application Approved',
    active: "You're Active on Vistaride",
    rejected: 'Application Needs Your Attention'
  }

  const pills = {
    under_review: 'Documents & Background Check Under Review',
    approved: 'Approved',
    active: 'Active',
    rejected: 'Not Approved'
  }

  const firstName = fullName ? fullName.trim().split(' ')[0] : ''
  const greeting = firstName ? `Thanks, ${firstName}. ` : ''
  const submitted = data.submittedAt ? ` Submitted on ${formatDate(data.submittedAt)}.` : ''

  const subtitles = {
    under_review: `${greeting}We are currently verifying your documents and completing your background check. This typically takes 1–2 business days.${submitted}`,
    approved: `${greeting}Your documents and background check have been cleared. We are finishing your driver activation.${submitted}`,
    active: `${greeting}Your driver account is active. Download the Driver app and go online to start earning.${submitted}`,
    rejected: `${greeting}We could not approve your application as submitted. Review the note below, update your details and resubmit.${submitted}`
  }

  let timeline
  if (rejected) {
    timeline = [
      { label: 'Step 1: Account & vehicle details', status: 'done', note: 'Completed' },
      { label: 'Step 2: Required documents uploaded', status: 'done', note: 'Completed' },
      { label: 'Step 3: Background check screening', status: 'todo', note: 'Needs your attention' },
      { label: 'Step 4: Driver activation', status: 'todo', note: 'Available after approval' }
    ]
  } else if (status === 'approved' || status === 'active') {
    timeline = [
      { label: 'Step 1: Account & vehicle details verified', status: 'done', note: 'Completed' },
      { label: 'Step 2: Required documents verified', status: 'done', note: 'Completed' },
      { label: 'Step 3: Background check screening', status: 'done', note: 'Cleared' },
      status === 'active'
        ? { label: 'Step 4: Driver activation', status: 'done', note: 'Active' }
        : { label: 'Step 4: Driver activation', status: 'pending', note: 'Final activation in progress' }
    ]
  } else {
    timeline = [
      { label: 'Step 1: Account & vehicle details verified', status: 'done', note: 'Completed' },
      { label: 'Step 2: Required documents uploaded', status: 'done', note: 'Completed' },
      { label: 'Step 3: Background check screening (In review)', status: 'pending', note: 'Estimated completion: 24–48 hours' },
      { label: 'Step 4: Driver activation', status: 'todo', note: 'Upcoming upon approval' }
    ]
  }

  const rejectedDocs = DOCS.filter((d) => data.documents && data.documents[d.key] && data.documents[d.key].status === 'rejected')

  return (
    <div className="dob-layout">
      <section className="dob-card">
        <h1 className="dob-title">{titles[status] || titles.under_review}</h1>
        <p className="dob-subtitle">{subtitles[status] || subtitles.under_review}</p>

        <div className="dob-status">
          <span className="dob-pill">{pills[status] || pills.under_review}</span>
          <ul className="dob-timeline">
            {timeline.map((t) => (
              <li key={t.label} className={`dob-timeline-item dob-timeline-${t.status}`}>
                <span className="dob-timeline-dot">
                  {t.status === 'done' && <Icon name="check" size={12} />}
                  {t.status === 'pending' && <Icon name="clock" size={12} />}
                </span>
                <div>
                  <div className="dob-timeline-label">{t.label}</div>
                  <div className="dob-timeline-note">{t.note}</div>
                </div>
              </li>
            ))}
          </ul>
        </div>

        {rejected && (
          <>
            <h2 className="dob-section-title">Reviewer Note</h2>
            <div className="dob-error" role="alert">{data.reviewNote || 'Your application was not approved. Please review your details and resubmit.'}</div>
            {rejectedDocs.length > 0 && (
              <ul className="dob-checklist">
                {rejectedDocs.map((d) => (
                  <li key={d.key}>
                    {d.title}: {data.documents[d.key].reviewNote || 'Please upload a clearer or valid copy'}
                  </li>
                ))}
              </ul>
            )}
            <div className="dob-actions">
              <button type="button" className="dob-btn dob-btn-primary" onClick={onReopen}>
                Update and Resubmit <Icon name="arrow" size={18} />
              </button>
            </div>
          </>
        )}

        {!rejected && status !== 'under_review' && data.reviewNote && (
          <>
            <h2 className="dob-section-title">Reviewer Note</h2>
            <p className="dob-subtitle">{data.reviewNote}</p>
          </>
        )}

        {!rejected && (
          <>
            <h2 className="dob-section-title">Get Ready to Drive — Driver Training</h2>
            <p className="dob-subtitle">
              Watch this short video tutorial to learn how the Vistaride Driver app works, how to accept trips, navigate safely, and understand your earnings.
            </p>

            <button type="button" className="dob-video" onClick={() => toggleWatched(true)} aria-label="Play Vistaride Driver 101">
              <span className="dob-video-title">Vistaride Driver 101</span>
              <span className="dob-video-play"><Icon name="play" size={26} /></span>
              <span className="dob-video-time">3:45</span>
            </button>
            <div className="dob-video-caption">
              <strong>Vistaride Driver 101: App Basics, Safety &amp; Earnings</strong>
              <span className="dob-badge">Optional but recommended · 4 min watch</span>
            </div>

            <h2 className="dob-section-title">Next Steps Checklist</h2>
            <ul className="dob-checklist">
              <li><input type="checkbox" checked readOnly aria-label="Complete profile setup" /> Complete profile setup</li>
              <li>
                <input id="chkWatch" type="checkbox" checked={watched} onChange={(e) => toggleWatched(e.target.checked)} />
                <label htmlFor="chkWatch">Watch Vistaride Driver 101 video</label>
              </li>
              <li>
                <input id="chkApp" type="checkbox" checked={downloaded} onChange={(e) => toggleDownloaded(e.target.checked)} />
                <label htmlFor="chkApp">Download the Vistaride Driver app</label>
              </li>
              <li><input type="checkbox" checked={status === 'active'} disabled readOnly aria-label="Go online once activated" /> Go online once activated</li>
            </ul>
          </>
        )}
      </section>

      <aside className="dob-side">
        <h2 className="dob-side-title">What to Expect Next</h2>
        <ul className="dob-expect">
          <li><strong>Document Verification</strong><span>12–24 hours</span></li>
          <li><strong>Background Check</strong><span>24–48 hours</span></li>
          <li><strong>Account Activation</strong><span>As soon as screening clears, we will notify you by SMS and email.</span></li>
          <li>
            <strong>Mobile App</strong>
            <span>Download the Driver App</span>
            <div className="dob-stores">
              <a className="dob-store" href="https://apps.apple.com" target="_blank" rel="noreferrer" onClick={() => toggleDownloaded(true)}>App Store</a>
              <a className="dob-store" href="https://play.google.com" target="_blank" rel="noreferrer" onClick={() => toggleDownloaded(true)}>Google Play</a>
            </div>
          </li>
        </ul>
        <div className="dob-side-block">
          <div className="dob-side-heading">Helpful</div>
          <button type="button" className="dob-btn dob-btn-secondary dob-btn-block">Browse Driver Help Centre</button>
        </div>
      </aside>
    </div>
  )
}

const Driver_OBD_Page = () => {
  const [step, setStep] = useState(0)
  const [rideTypes, setRideTypes] = useState([])
  const [typesState, setTypesState] = useState('loading')
  const [reloadKey, setReloadKey] = useState(0)
  const [loadState, setLoadState] = useState('loading')
  const [loadError, setLoadError] = useState('')
  const [statusKey, setStatusKey] = useState(0)
  const [server, setServer] = useState(null)
  const [docs, setDocs] = useState({})
  const [docErrors, setDocErrors] = useState({})
  const [uploading, setUploading] = useState({})
  const [aadhaarInfo, setAadhaarInfo] = useState({ saved: false, last4: '' })
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const [saveState, setSaveState] = useState('')

  const account = useForm(ACCOUNT_INITIAL, validateAccount)
  const fullName = account.values.fullName
  const background = useForm(BACKGROUND_INITIAL, (v) => validateBackground(v, fullName, aadhaarInfo.saved))

  const locked = !!server && LOCKED.includes(server.status)

  useEffect(() => {
    let cancelled = false
    setTypesState('loading')
    apiGet('/api/rides/types')
      .then((d) => {
        if (cancelled) return
        if (d && d.types && d.types.length) {
          setRideTypes(d.types)
          setTypesState('ready')
        } else {
          setTypesState('error')
        }
      })
      .catch(() => {
        if (!cancelled) setTypesState('error')
      })
    return () => {
      cancelled = true
    }
  }, [reloadKey])
  const [approved,setapproved]=useState(false);
  useEffect(() => {
    let cancelled = false
    setLoadState((s) => (s === 'ready' ? 'ready' : 'loading'))
    apiGet('/api/driver/onboarding/status')
      .then((data) => ({ ok: true, status: 200, data }))
      .catch((err) => ({ ok: false, status: err.status || 0, data: err.data || { error: err.message } }))
      .then((r) => {
        
      if (cancelled) return
      if (!r.ok || !r.data || !r.data.ok) {
        setLoadError((r.data && r.data.error) || 'We could not load your application. Please try again.')
        setLoadState('error')
        return
      }
      const d = r.data
      console.log(r.data.status);
      setapproved(r.data.status);
      setServer(d)
      setDocs(d.documents || {})
      setDocErrors({})
      account.reset({
        fullName: d.account.fullName,
        email: d.account.email,
        phone: d.account.phone,
        city: d.account.city,
        referral: d.account.referral,
        vehicleType: d.account.vehicleType,
        vehicleModel: d.account.vehicleModel,
        plate: d.account.plate,
        terms: d.account.terms
      })
      background.reset({
        dob: d.background.dob,
        licenseNumber: d.background.licenseNumber,
        issuingState: d.background.issuingState,
        consentCheck: d.background.consentCheck,
        consentRights: d.background.consentRights,
        consentElectronic: d.background.consentElectronic,
        signature: d.background.signature
      })
      setAadhaarInfo({ saved: !!d.background.aadhaarSaved, last4: d.background.aadhaarLast4 || '' })
      setFormError('')
      setStep(d.current_step)
      setLoadState('ready')
    })
    return () => {
      cancelled = true
    }
  }, [statusKey])

  useEffect(() => {
    window.scrollTo({ top: 0 })
  }, [step])

  const saveDraft = async (draftStep, data) => {
    setSaveState('saving')
    const r = await request('PATCH', '/api/driver/onboarding/draft', { step: draftStep, data })
    setSaveState(r.ok ? 'saved' : '')
  }

  useEffect(() => {
    if (loadState !== 'ready' || locked || step !== 0 || !account.version) return undefined
    const t = setTimeout(() => saveDraft(0, account.values), 800)
    return () => clearTimeout(t)
  }, [account.version])

  useEffect(() => {
    if (loadState !== 'ready' || locked || step !== 2 || !background.version) return undefined
    const t = setTimeout(() => saveDraft(2, background.values), 800)
    return () => clearTimeout(t)
  }, [background.version])

  useEffect(() => {
    setSaveState('')
    setFormError('')
  }, [step])

  const reloadStatus = () => setStatusKey((k) => k + 1)

  const submitAccount = async () => {
    setBusy(true)
    setFormError('')
    const r = await request('PUT', '/api/driver/onboarding/account', account.values)
    setBusy(false)
    if (r.ok && r.data.ok) {
      setStep(1)
      return
    }
    if (r.status === 422 && r.data.fields) {
      account.setServerErrors(r.data.fields)
      focusFirstError()
      return
    }
    if (r.status === 409) {
      reloadStatus()
      return
    }
    setFormError(r.data.error || 'Something went wrong. Please try again.')
  }

  const pickFile = async (key, file) => {
    const error = validateFile(file)
    if (error) {
      setDocErrors((prev) => ({ ...prev, [key]: error }))
      return
    }
    setDocErrors((prev) => ({ ...prev, [key]: '' }))
    setUploading((prev) => ({ ...prev, [key]: true }))
    const fd = new FormData()
    fd.append('file', file)
    const r = await request('POST', `/api/driver/onboarding/documents/${key}`, fd, true)
    setUploading((prev) => ({ ...prev, [key]: false }))
    if (r.ok && r.data.ok) {
      setDocs((prev) => ({ ...prev, [key]: r.data.document }))
      return
    }
    if (r.status === 409) {
      reloadStatus()
      return
    }
    setDocErrors((prev) => ({ ...prev, [key]: r.data.error || 'Upload failed. Please try again.' }))
  }

  const removeFile = async (key) => {
    setUploading((prev) => ({ ...prev, [key]: true }))
    const r = await request('DELETE', `/api/driver/onboarding/documents/${key}`)
    setUploading((prev) => ({ ...prev, [key]: false }))
    if (r.ok && r.data.ok) {
      setDocs((prev) => {
        const next = { ...prev }
        delete next[key]
        return next
      })
      setDocErrors((prev) => ({ ...prev, [key]: '' }))
      return
    }
    if (r.status === 409) {
      reloadStatus()
      return
    }
    setDocErrors((prev) => ({ ...prev, [key]: r.data.error || 'Could not remove this file. Please try again.' }))
  }

  const submitDocuments = async () => {
    const next = {}
    DOCS.forEach((d) => {
      const doc = docs[d.key]
      if (!doc) next[d.key] = `Upload your ${d.title} to continue`
      else if (doc.status === 'rejected') next[d.key] = 'Replace this rejected document'
      else next[d.key] = ''
    })
    setDocErrors(next)
    if (Object.values(next).some(Boolean)) return
    setBusy(true)
    setFormError('')
    const r = await request('POST', '/api/driver/onboarding/complete-documents', {})
    setBusy(false)
    if (r.ok && r.data.ok) {
      setStep(2)
      return
    }
    if (r.status === 422 && r.data.fields) {
      setDocErrors(r.data.fields)
      return
    }
    if (r.status === 409) {
      reloadStatus()
      return
    }
    setFormError(r.data.error || 'Something went wrong. Please try again.')
  }

  const submitBackground = async () => {
    setBusy(true)
    setFormError('')
    const r = await request('PUT', '/api/driver/onboarding/background', background.values)
    setBusy(false)
    if (r.ok && r.data.ok) {
      reloadStatus()
      return
    }
    if (r.status === 422 && r.data.fields) {
      background.setServerErrors(r.data.fields)
      focusFirstError()
      return
    }
    if (r.status === 409) {
      reloadStatus()
      return
    }
    setFormError(r.data.error || 'Something went wrong. Please try again.')
  }

  const saveActivation = (fields) => {
    request('PATCH', '/api/driver/onboarding/activation', fields)
  }

  const reopen = () => {
    setFormError('')
    setStep(0)
  }

  return (
    approved=='approved'?<Driver_overviewpage/>:(<div className="egvkgfhjcdbf">
      <Driver_OBD_Header />
      <main className="dob-main">
        {loadState === 'loading' && (
          <div className="dob-layout dob-layout-single">
            <section className="dob-card" aria-busy="true">
              <h1 className="dob-title">Loading your application…</h1>
              <p className="dob-subtitle">Please wait while we fetch your latest status.</p>
            </section>
          </div>
        )}

        {loadState === 'error' && (
          <div className="dob-layout dob-layout-single">
            <section className="dob-card">
              <h1 className="dob-title">We could not load your application</h1>
              <Banner message={loadError} />
              <div className="dob-actions">
                <button type="button" className="dob-btn dob-btn-primary" onClick={reloadStatus}>Try again</button>
              </div>
            </section>
          </div>
        )}

        {loadState === 'ready' && server && (
          <>
            <Stepper current={step} />
            {(step === 0 || step === 2) && saveState && (
              <div className="dob-hint" role="status">{saveState === '' ? '' : ''}</div>
            )}
            {step === 0 && (
              <AccountStep
                form={account}
                types={rideTypes}
                typesState={typesState}
                onRetry={() => setReloadKey((k) => k + 1)}
                onNext={submitAccount}
                busy={busy}
                formError={formError}
              />
            )}
            {step === 1 && (
              <DocumentsStep
                docs={docs}
                errors={docErrors}
                uploading={uploading}
                onPick={pickFile}
                onRemove={removeFile}
                onBack={() => setStep(0)}
                onNext={submitDocuments}
                busy={busy}
                formError={formError}
              />
            )}
            {step === 2 && (
              <BackgroundStep
                form={background}
                fullName={fullName}
                aadhaarInfo={aadhaarInfo}
                onBack={() => setStep(1)}
                onSubmit={submitBackground}
                busy={busy}
                formError={formError}
              />
            )}
            {step === 3 && (
              <ActivationStep
                key={`${server.status}-${server.updatedAt}`}
                data={{ ...server, documents: docs }}
                fullName={fullName}
                onReopen={reopen}
                onSave={saveActivation}
              />
            )}
          </>
        )}
      </main>
    </div>)
  )
}

export default Driver_OBD_Page