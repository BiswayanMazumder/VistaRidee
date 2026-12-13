import React, { useEffect, useRef, useState } from 'react'
import './Signup.css';
import { API_BASE_URL } from '../Components/StateTransfer';

const API_BASE = API_BASE_URL
const DEFAULT_OTP_LENGTH = 6

const postJson = async (path, body) => {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Something went wrong. Please try again.')
  }
  return data
}

const readError = (err) =>
  err instanceof TypeError
    ? 'Network error. Please check your connection and try again.'
    : err.message

const SignupUser = () => {
  const [step, setStep] = useState('email')
  const [identifier, setIdentifier] = useState('')
  const [otpLength, setOtpLength] = useState(DEFAULT_OTP_LENGTH)
  const [digits, setDigits] = useState(Array(DEFAULT_OTP_LENGTH).fill(''))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [resendIn, setResendIn] = useState(0)
  const [signupToken, setSignupToken] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [createdUser, setCreatedUser] = useState(null)
    const [userType, setUserType] = useState('rider')
  const inputRefs = useRef([])

  const code = digits.join('')
  const complete = code.length === otpLength

  useEffect(() => {
    document.title = 'Sign up with Vistaride'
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

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (loading) return

    const value = identifier.trim()
    setError('')
    setSuccess('')

    if (!value) {
      setError('Enter your email address.')
      return
    }

    setLoading(true)
    try {
      const data = await postJson('/api/auth/send-otp', { identifier: value })
      const length = data.length || DEFAULT_OTP_LENGTH
      setIdentifier(data.identifier)
      setOtpLength(length)
      setDigits(Array(length).fill(''))
      setResendIn(data.resend_in || 30)
      setStep('otp')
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
      const data = await postJson('/api/auth/send-otp', { identifier })
      setDigits(Array(data.length || otpLength).fill(''))
      setResendIn(data.resend_in || 30)
      setSuccess('A new code has been sent.')
      inputRefs.current[0]?.focus()
    } catch (err) {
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
      const data = await postJson('/api/auth/verify-otp', { identifier, code })
      setSignupToken(data.signup_token)
      setDigits(Array(otpLength).fill(''))
      setStep('account')
    } catch (err) {
      setError(readError(err))
    } finally {
      setLoading(false)
    }
  }

  const handleCreateAccount = async (e) => {
    e.preventDefault()
    if (loading) return

    const name = username.trim().toLowerCase()
    setError('')

    if (!/^[a-z0-9_.]{3,20}$/.test(name)) {
      setError('Username must be 3-20 characters: letters, numbers, dot or underscore.')
      return
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.')
      return
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }

    setLoading(true)
    try {
      const data = await postJson('/api/auth/complete-signup', {
        identifier,
        signup_token: signupToken,
        username: name,
        password,
        user_type: userType,
      })
      setCreatedUser(data.user)
      setPassword('')
      setConfirmPassword('')
      setSignupToken('')
      setStep('done')
    } catch (err) {
      setError(readError(err))
    } finally {
      setLoading(false)
    }
  }

  const handleBack = () => {
    if (loading) return
    setStep('email')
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
          {step === 'email' && (
            <div className="loginheadertxt">
              What's your phone number or
              <br />email?
              <form className="loginform" onSubmit={handleSubmit} noValidate>
                <input
                  type="text"
                  className='emailinputlogin'
                  placeholder='abc@gmail.com'
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  disabled={loading}
                  autoComplete='email'
                />
                <button type="submit" className='confirmlogin' disabled={loading}>
                  {loading ? <span className="btnspinner" aria-hidden="true" /> : 'Continue'}
                </button>
              </form>
              {error && <div className="loginerror">{error}</div>}
            </div>
          )}

          {step === 'otp' && (
            <div className="otpcard">
              <div className="otpheading">
                Enter the {otpLength}-digit code sent to you at:
                <br />
                {identifier}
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

          {step === 'account' && (
            <div className="accountcard">
              <div className="otpheading">Create your account</div>
              <div className="accountsub">{identifier}</div>
              <form className="accountform" onSubmit={handleCreateAccount} noValidate>
                <label className="accountlabel" htmlFor="signup-username">Username</label>
                <input
                  id="signup-username"
                  type="text"
                  className="accountinput"
                  placeholder="your_username"
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value)
                    setError('')
                  }}
                  disabled={loading}
                  autoComplete="username"
                  autoFocus
                />
                <label className="accountlabel" htmlFor="signup-password">Password</label>
                <div className="passwordwrap">
                  <input
                    id="signup-password"
                    type={showPassword ? 'text' : 'password'}
                    className="accountinput passwordinput"
                    placeholder="At least 8 characters"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value)
                      setError('')
                    }}
                    disabled={loading}
                    autoComplete="new-password"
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
                <label className="accountlabel" htmlFor="signup-confirm">Confirm password</label>
                <input
                  id="signup-confirm"
                  type={showPassword ? 'text' : 'password'}
                  className="accountinput"
                  placeholder="Re-enter your password"
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value)
                    setError('')
                  }}
                  disabled={loading}
                  autoComplete="new-password"
                />
                                <label className="accountlabel" htmlFor="signup-usertype">Register as</label>
                <select
                  id="signup-usertype"
                  className="accountinput accountselect"
                  value={userType}
                  onChange={(e) => {
                    setUserType(e.target.value)
                    setError('')
                  }}
                  disabled={loading}
                >
                  <option value="rider">Rider</option>
                  <option value="driver">Driver</option>
                </select>
                {error && <div className="loginerror">{error}</div>}
                <button type="submit" className="confirmlogin" disabled={loading}>
                  {loading ? <span className="btnspinner" aria-hidden="true" /> : 'Create account'}
                </button>
              </form>
            </div>
          )}

          {step === 'done' && (
            <div className="accountcard">
              <div className="otpheading">You're all set{createdUser ? `, ${createdUser.username}` : ''}!</div>
              <div className="accountsub">
                Your {createdUser?.user_type || userType} account has been created for {identifier}.
              </div>
              <div className="loginsuccess">Your email has been verified.</div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default SignupUser