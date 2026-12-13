export const API_BASE_URL = 'https://vistaridee.onrender.com'
const SESSION_KEY = 'vistaride_session'
const DEVICE_KEY = 'vistaride_device_id'

export const getDeviceId = () => {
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

export const saveSession = ({ token, user, expiresAt }) => {
  if (!token) return false
  try {
    const expiry = expiresAt ? new Date(expiresAt).getTime() : null
    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        token,
        user: user || null,
        savedAt: Date.now(),
        expiresAt: Number.isFinite(expiry) ? expiry : null,
      })
    )
    return true
  } catch {
    return false
  }
}

export const clearSession = () => {
  try {
    localStorage.removeItem(SESSION_KEY)
  } catch {
    return
  }
}

export const getSession = () => {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const session = JSON.parse(raw)
    if (!session || !session.token) {
      clearSession()
      return null
    }
    if (session.expiresAt && Date.now() >= session.expiresAt) {
      clearSession()
      return null
    }
    return session
  } catch {
    clearSession()
    return null
  }
}

export const getToken = () => getSession()?.token || null

export const getAuthHeaders = () => {
  const token = getToken()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

export const SESSION_EXPIRED_EVENT = 'vistaride:session-expired'

export const apiRequest = async (
  endpoint,
  { method = 'GET', body, headers = {}, auth = true, signal } = {}
) => {
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData
  const hasBody = body !== undefined && body !== null

  let res
  try {
    res = await fetch(`${API_BASE_URL}${endpoint}`, {
      method,
      signal,
      headers: {
        ...(hasBody && !isForm ? { 'Content-Type': 'application/json' } : {}),
        ...(auth ? getAuthHeaders() : {}),
        ...headers,
      },
      body: hasBody ? (isForm ? body : JSON.stringify(body)) : undefined,
    })
  } catch (e) {
    if (e && e.name === 'AbortError') throw e
    const err = new Error('Network error. Please check your connection.')
    err.status = 0
    throw err
  }

  let data = null
  try {
    data = await res.json()
  } catch {
    data = null
  }

  if (res.status === 401 && auth) {
    clearSession()
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
  }

  if (!res.ok || (data && data.ok === false)) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`)
    err.status = res.status
    err.data = data
    throw err
  }

  return data
}

export const apiGet = (endpoint, options) => apiRequest(endpoint, { ...options, method: 'GET' })

export const apiPost = (endpoint, body, options) =>
  apiRequest(endpoint, { ...options, method: 'POST', body })