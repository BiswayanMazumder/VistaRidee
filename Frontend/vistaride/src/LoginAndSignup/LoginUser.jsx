import React, { useEffect, useRef, useState } from 'react'
import './LoginUser.css'

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:5000'
const DEFAULT_OTP_LENGTH = 6
const DEVICE_KEY = 'vistaride_device_id'
const SESSION_KEY = 'vistaride_session'

const getDeviceId = () => {
  try {
    let id = localStorage.getItem(DEVICE_KEY)
    if (!id) {
      id = window.crypto && window.crypto.randomUUID
        ? window.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
      localStorage.setItem(DEVICE_KEY, id)
    }
    return id
  } catch {
    return ''
  }
}

const saveSession = (token, user) => {
  try {
    if (token) {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ token, user }))
    }
  } catch {
    return
  }
}

const postJson = async (path, body) => {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, device_id: getDeviceId() }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.ok) {
    const err = new Error(data.error || 'Something went wrong. Please try again.')
    err.status = res.status
    throw err
  }
  return data
}

const readError = (err) =>
  err instanceof TypeError
    ? 'Network error. Please check your connection and try again.'
    : err.message

const LoginUser = () => {
  const [step, setStep] = useState('credentials')
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [otpEmail, setOtpEmail] = useState('')
  const [maskedEmail, setMaskedEmail] = useState('')
  const [challengeToken, setChallengeToken] = useState('')
  const [otpLength, setOtpLength] = useState(DEFAULT_OTP_LENGTH)
  const [digits, setDigits] = useState(Array(DEFAULT_OTP_LENGTH).fill(''))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [resendIn, setResendIn] = useState(0)
  const [user, setUser] = useState(null)
  const inputRefs = useRef([])

  const code = digits.join('')
  const complete = code.length === otpLength

  useEffect(() => {
    document.title = 'Login with Vistaride'
  }, [])

  useEffect(() => {
    if (step === 'otp') {
      inputRefs.current[0]?.focus()
    }
  }, [step])

  useEffect(() => {
    if (resendIn <= 0) return
    const timer = setTimeout(() => setResendIn((s) => s - 1), 1000)
    return () => clearTimeout(timer)
  }, [resendIn])

  const finishLogin = (data) => {
    saveSession(data.session_token, data.user)
    setUser(data.user)
    setPassword('')
    setChallengeToken('')
    setDigits(Array(otpLength).fill(''))
    setStep('done')
  }

  const handleLogin = async (e) => {
    e.preventDefault()
    if (loading) return

    const value = identifier.trim()
    setError('')
    setSuccess('')

    if (!value) {
      setError('Enter your email or username.')
      return
    }
    if (!password) {
      setError('Enter your password.')
      return
    }

    setLoading(true)
    try {
      const data = await postJson('/api/auth/login', { identifier: value, password })
      if (data.otp_required) {
        const length = data.length || DEFAULT_OTP_LENGTH
        setOtpEmail(data.identifier)
        setMaskedEmail(data.masked_email || data.identifier)
        setChallengeToken(data.challenge_token)
        setOtpLength(length)
        setDigits(Array(length).fill(''))
        setResendIn(data.resend_in || 30)
        setStep('otp')
      } else {
        finishLogin(data)
      }
    } catch (err) {
      setError(readError(err))
    } finally {
      setLoading(false)
    }
  }

  const handleResend = async () => {
    if (loading || resendIn > 0) return
    setError('')
    setSuccess('')
    setLoading(true)
    try {
      const data = await postJson('/api/auth/login/resend-otp', {
        identifier: otpEmail,
        challenge_token: challengeToken,
      })
      setDigits(Array(data.length || otpLength).fill(''))
      setResendIn(data.resend_in || 30)
      setSuccess('A new code has been sent.')
      inputRefs.current[0]?.focus()
    } catch (err) {
      if (err.status === 401) {
        setStep('credentials')
        setChallengeToken('')
      }
      setError(readError(err))
    } finally {
      setLoading(false)
    }
  }

  const handleVerify = async () => {
    if (loading || !complete) return
    setError('')
    setSuccess('')
    setLoading(true)
    try {
      const data = await postJson('/api/auth/login/verify-otp', {
        identifier: otpEmail,
        code,
        challenge_token: challengeToken,
        password,
      })
      finishLogin(data)
    } catch (err) {
      if (err.status === 401 || err.status === 429) {
        setStep('credentials')
        setChallengeToken('')
        setDigits(Array(otpLength).fill(''))
      }
      setError(readError(err))
    } finally {
      setLoading(false)
    }
  }

  const handleBack = () => {
    if (loading) return
    setStep('credentials')
    setChallengeToken('')
    setDigits(Array(otpLength).fill(''))
    setError('')
    setSuccess('')
  }

  const handleDigitChange = (index, value) => {
    const digit = value.replace(/\D/g, '').slice(-1)
    setError('')
    setSuccess('')
    setDigits((prev) => {
      const next = [...prev]
      next[index] = digit
      return next
    })
    if (digit && index < otpLength - 1) {
      inputRefs.current[index + 1]?.focus()
    }
  }

  const handleKeyDown = (index, e) => {
    if (e.key === 'Backspace' && !digits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus()
    } else if (e.key === 'ArrowLeft' && index > 0) {
      inputRefs.current[index - 1]?.focus()
    } else if (e.key === 'ArrowRight' && index < otpLength - 1) {
      inputRefs.current[index + 1]?.focus()
    } else if (e.key === 'Enter') {
      handleVerify()
    }
  }

  const handlePaste = (e) => {
    e.preventDefault()
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, otpLength)
    if (!pasted) return
    setError('')
    setSuccess('')
    setDigits(Array.from({ length: otpLength }, (_, i) => pasted[i] || ''))
    inputRefs.current[Math.min(pasted.length, otpLength - 1)]?.focus()
  }

  return (
    <div className='dvvhjnvkdfm'>
      {loading && <div className="toploader" role="progressbar" aria-label="Please wait" />}
      <div className="signupheader">
        <div className="headertxtsignup">
          Vistaride
        </div>
      </div>
      <div className="logindetails">
        <div className="vfdfevv">
          {step === 'credentials' && (
            <div className="accountcard">
              <div className="otpheading">Welcome back</div>
              <div className="accountsub">Sign in to continue to Vistaride</div>
              <form className="accountform" onSubmit={handleLogin} noValidate>
                <label className="accountlabel" htmlFor="login-identifier">Email or username</label>
                <input
                  id="login-identifier"
                  type="text"
                  className="accountinput"
                  placeholder="abc@gmail.com"
                  value={identifier}
                  onChange={(e) => {
                    setIdentifier(e.target.value)
                    setError('')
                  }}
                  disabled={loading}
                  autoComplete="username"
                  autoFocus
                />
                <label className="accountlabel" htmlFor="login-password">Password</label>
                <div className="passwordwrap">
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    className="accountinput passwordinput"
                    placeholder="Enter your password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value)
                      setError('')
                    }}
                    disabled={loading}
                    autoComplete="current-password"
                  />
                  <button
                    type="button"
                    className="togglepw"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
                {error && <div className="loginerror">{error}</div>}
                <button type="submit" className="confirmlogin" disabled={loading}>
                  {loading ? <span className="btnspinner" aria-hidden="true" /> : 'Continue'}
                </button>
              </form>
            </div>
          )}

          {step === 'otp' && (
            <div className="otpcard">
              <div className="otpheading">
                Enter the {otpLength}-digit code sent to you at:
                <br />
                {maskedEmail}
              </div>
              <div className="loginnotice">
                For your security, we need to verify it's really you before signing in.
              </div>
              <div className="otpboxes">
                {digits.map((digit, i) => (
                  <input
                    key={i}
                    ref={(el) => (inputRefs.current[i] = el)}
                    className="otpbox"
                    type="text"
                    inputMode="numeric"
                    autoComplete={i === 0 ? 'one-time-code' : 'off'}
                    value={digit}
                    onChange={(e) => handleDigitChange(i, e.target.value)}
                    onKeyDown={(e) => handleKeyDown(i, e)}
                    onPaste={handlePaste}
                    aria-label={`Digit ${i + 1}`}
                  />
                ))}
              </div>
              <div className="otptip">
                Tip: Make sure to check your inbox and spam folders
              </div>
              {error && <div className="loginerror">{error}</div>}
              {success && <div className="loginsuccess">{success}</div>}
              <button
                type="button"
                className="otpresend"
                onClick={handleResend}
                disabled={loading || resendIn > 0}
              >
                {resendIn > 0 ? `Resend in ${resendIn}s` : 'Resend'}
              </button>
              <div className="otpactions">
                <button
                  type="button"
                  className="otpback"
                  onClick={handleBack}
                  disabled={loading}
                  aria-label="Back"
                >
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M19 12H5M12 19l-7-7 7-7" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="otpnext"
                  onClick={handleVerify}
                  disabled={loading || !complete}
                >
                  Next
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 12h14M12 5l7 7-7 7" />
                  </svg>
                </button>
              </div>
            </div>
          )}

          {step === 'done' && (
            <div className="accountcard">
              <div className="otpheading">Welcome back{user ? `, ${user.username}` : ''}!</div>
              <div className="accountsub">You are now signed in{user ? ` as ${user.email}` : ''}.</div>
              <div className="loginsuccess">Login successful.</div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default LoginUser