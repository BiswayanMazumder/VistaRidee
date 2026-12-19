import React, { useCallback, useEffect, useRef, useState } from 'react'
import './driver_page.css'
import { apiRequest, getSession } from '../../Components/StateTransfer'

const BRAND = 'Vistaride'
const POLL_MS = 60000

const AVATAR_FALLBACK = `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
      <rect width="64" height="64" fill="#3a4556"/>
      <circle cx="32" cy="24" r="12" fill="#e2b49a"/>
      <path d="M20 22c0-8 5-13 12-13s12 5 12 13c-3-4-7-5-12-5s-9 1-12 5z" fill="#1f242d"/>
      <path d="M12 60c2-13 10-19 20-19s18 6 20 19H12z" fill="#1e293b"/>
    </svg>`
)}`

// "Marcus Taylor" -> "Marcus T."
const shortName = (full) => {
    const parts = String(full || '').trim().split(/\s+/).filter(Boolean)
    if (!parts.length) return 'Driver'
    if (parts.length === 1) return parts[0]
    return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`
}

const timeAgo = (iso) => {
    const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000))
    if (mins < 1) return 'Just now'
    if (mins < 60) return `${mins}m ago`
    const hrs = Math.round(mins / 60)
    if (hrs < 24) return `${hrs}h ago`
    return `${Math.round(hrs / 24)}d ago`
}
const jsonBody = (method, data) => ({
    method,
    body: data || {},
})

const getPosition = () =>
    new Promise((resolve) => {
        if (!navigator.geolocation) return resolve(null)
        navigator.geolocation.getCurrentPosition(
            (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
            () => resolve(null),
            { timeout: 3000, maximumAge: 60000 }
        )
    })

const Driverpageheader = ({ onSignOut, onSearch }) => {
    const [header, setHeader] = useState(null)
    const [loading, setLoading] = useState(true)
    const [toggling, setToggling] = useState(false)
    const [error, setError] = useState('')
    const [searchQuery, setSearchQuery] = useState('')
    const [menuOpen, setMenuOpen] = useState(false)
    const [notifOpen, setNotifOpen] = useState(false)
    const [notifs, setNotifs] = useState([])
    const [notifsLoading, setNotifsLoading] = useState(false)
    const wrapperRef = useRef(null)

    const status = header?.status || 'offline'
    const isOnTrip = status === 'on_trip'
    const isOnline = status === 'online' || isOnTrip

    const loadHeader = useCallback(async (signal) => {
        try {
            const data = await apiRequest('/api/driver/header', { signal })
            if (data && data.ok) setHeader(data)
        } catch (e) {
            if (e?.name === 'AbortError') return
            console.error('Header fetch error:', e)
        } finally {
            if (!signal?.aborted) setLoading(false)
        }
    }, [])

    useEffect(() => {
        if (!getSession()) {
            setLoading(false)
            return undefined
        }
        const controller = new AbortController()
        loadHeader(controller.signal)
        const timer = setInterval(() => loadHeader(controller.signal), POLL_MS)
        return () => {
            controller.abort()
            clearInterval(timer)
        }
    }, [loadHeader])

    // Close dropdowns on outside click
    useEffect(() => {
        const onClick = (e) => {
            if (wrapperRef.current && !wrapperRef.current.contains(e.target)) {
                setMenuOpen(false)
                setNotifOpen(false)
            }
        }
        document.addEventListener('mousedown', onClick)
        return () => document.removeEventListener('mousedown', onClick)
    }, [])

    // Sync header when the sidebar toggles online/offline
    useEffect(() => {
        const onStatus = (e) => {
            const s = e && e.detail && e.detail.status
            if (s) setHeader((h) => (h ? { ...h, status: s } : h))
        }
        window.addEventListener('driver:status', onStatus)
        return () => window.removeEventListener('driver:status', onStatus)
    }, [])

    useEffect(() => {
        if (!error) return undefined
        const t = setTimeout(() => setError(''), 5000)
        return () => clearTimeout(t)
    }, [error])

    const toggleOnline = async () => {
        if (toggling || !header || isOnTrip) return
        const goOnline = !isOnline
        setToggling(true)
        setError('')
        try {
            const pos = goOnline ? await getPosition() : null
            const data = await apiRequest(
                '/api/driver/status',
                jsonBody('POST', { online: goOnline, ...(pos || {}) })
            )
            setHeader((h) => ({ ...h, status: data.status }))
            window.dispatchEvent(new CustomEvent('driver:status', { detail: { status: data.status } }))
        } catch (e) {
            setError(e?.message || 'Could not update your status.')
        } finally {
            setToggling(false)
        }
    }

    const toggleNotifs = async () => {
        const next = !notifOpen
        setNotifOpen(next)
        setMenuOpen(false)
        if (!next) return
        setNotifsLoading(true)
        try {
            const data = await apiRequest('/api/driver/notifications?limit=20')
            setNotifs(data?.notifications || [])
        } catch (e) {
            console.error('Notifications fetch error:', e)
        } finally {
            setNotifsLoading(false)
        }
    }

    const markAllRead = async () => {
        try {
            await apiRequest('/api/driver/notifications/read', jsonBody('POST', {}))
            setNotifs((list) => list.map((n) => ({ ...n, read: true })))
            setHeader((h) => ({ ...h, unread_notifications: 0 }))
        } catch (e) {
            setError(e?.message || 'Could not update notifications.')
        }
    }

    const signOut = async () => {
        setMenuOpen(false)
        try {
            await apiRequest('/api/auth/logout', jsonBody('POST', {}))
            sessionStorage.clear();
            localStorage.clear();
        } catch (e) {
            console.error('Logout error:', e)
        }
        // Clear your stored session here with whatever StateTransfer exposes, then redirect.
        if (onSignOut) onSignOut()
        else window.location.assign('/')
    }

    const onSearchChange = (e) => {
        setSearchQuery(e.target.value)
        if (onSearch) onSearch(e.target.value)
    }

    const unread = header?.unread_notifications || 0
    const rating = header?.rating
    const statusLabel = isOnTrip ? 'On Trip' : isOnline ? 'Online / Active' : 'Offline'
    const pillClass = isOnTrip ? 'trip' : isOnline ? 'online' : 'offline'

    return (
        <header className="driver-header">
            <div className="driver-header-left">
                <div className="driver-brand">
                    <span className="driver-logo">{BRAND}</span>
                    <span className="driver-badge">Driver</span>
                </div>

                <div className="driver-search-box">
                    <svg className="driver-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="11" cy="11" r="8" />
                        <line x1="21" y1="21" x2="16.65" y2="16.65" />
                    </svg>
                    <input
                        type="text"
                        className="driver-search-input"
                        placeholder="Search trips, earnings, documents..."
                        value={searchQuery}
                        onChange={onSearchChange}
                    />
                </div>
            </div>

            <div className="driver-header-right" ref={wrapperRef}>
                <div className={`driver-status-pill ${pillClass}`}>
                    <span className="driver-status-dot" />
                    <span>{statusLabel}</span>
                </div>

                <button
                    type="button"
                    className={`driver-toggle-btn ${isOnline ? 'go-offline' : 'go-online'}`}
                    onClick={toggleOnline}
                    disabled={toggling || loading || isOnTrip || (!isOnline && header && !header.can_go_online)}
                    title={!isOnline && header && !header.can_go_online ? 'Your application is not approved yet' : undefined}
                >
                    <svg className="driver-power-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                        strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
                        <line x1="12" y1="2" x2="12" y2="12" />
                    </svg>
                    <span>{toggling ? 'Updating...' : isOnline ? 'Go Offline' : 'Go Online'}</span>
                </button>

                <div className="driver-notif-wrapper">
                    <button type="button" className="driver-icon-btn" aria-label="Notifications" onClick={toggleNotifs}>
                        <svg className="driver-bell-icon" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12 2a7 7 0 0 0-7 7v4.29l-1.71 1.7A1 1 0 0 0 4 17h16a1 1 0 0 0 .71-1.71L19 13.29V9a7 7 0 0 0-7-7zm0 20a3 3 0 0 0 2.83-2H9.17A3 3 0 0 0 12 22z" />
                        </svg>
                        {unread > 0 && (
                            <span className="driver-notification-badge">{unread > 9 ? '9+' : unread}</span>
                        )}
                    </button>

                    {notifOpen && (
                        <div className="driver-notif-panel">
                            <div className="driver-notif-head">
                                <span>Notifications</span>
                                {unread > 0 && (
                                    <button type="button" className="driver-notif-link" onClick={markAllRead}>
                                        Mark all read
                                    </button>
                                )}
                            </div>
                            <div className="driver-notif-list">
                                {notifsLoading && <div className="driver-notif-empty">Loading...</div>}
                                {!notifsLoading && notifs.length === 0 && (
                                    <div className="driver-notif-empty">You're all caught up.</div>
                                )}
                                {notifs.map((n) => (
                                    <div key={n.id} className={`driver-notif-item ${n.read ? '' : 'unread'}`}>
                                        <div className="driver-notif-title">{n.title}</div>
                                        {n.body && <div className="driver-notif-body">{n.body}</div>}
                                        <div className="driver-notif-time">{timeAgo(n.created_at)}</div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>

                <button type="button" className="driver-icon-btn" aria-label="Help">
                    <svg className="driver-help-icon" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 17h-2v-2h2v2zm2.07-7.75-.9.92C13.45 12.9 13 13.5 13 15h-2v-.5c0-1.1.45-2.1 1.17-2.83l1.24-1.26c.37-.36.59-.86.59-1.41 0-1.1-.9-2-2-2s-2 .9-2 2H8c0-2.21 1.79-4 4-4s4 1.79 4 4c0 .88-.36 1.68-.93 2.25z" />
                    </svg>
                </button>

                <div className="driver-profile-wrapper">
                    <button
                        type="button"
                        className="driver-profile-btn"
                        onClick={() => { setMenuOpen(!menuOpen); setNotifOpen(false) }}
                    >
                        <img
                            src={header?.avatar_url || AVATAR_FALLBACK}
                            alt={header?.name || 'Driver'}
                            className="driver-avatar"
                            onError={(e) => { e.currentTarget.src = AVATAR_FALLBACK }}
                        />
                        <div className="driver-profile-info">
                            <span className="driver-profile-name">
                                {loading ? 'Loading...' : shortName(header?.name)}
                            </span>
                            <span className="driver-profile-rating">
                                {rating != null ? `${rating.toFixed(2)} ★` : 'New driver'}
                            </span>
                        </div>
                        <svg className={`driver-chevron-icon ${menuOpen ? 'open' : ''}`} viewBox="0 0 24 24"
                            fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="6 9 12 15 18 9" />
                        </svg>
                    </button>

                    {menuOpen && (
                        <div className="driver-profile-dropdown">
                            <button type="button" className="driver-dropdown-item">Profile</button>
                            <button type="button" className="driver-dropdown-item">Vehicle Details</button>
                            <button type="button" className="driver-dropdown-item">Account Settings</button>
                            <div className="driver-dropdown-divider" />
                            <button type="button" className="driver-dropdown-item logout" onClick={signOut}>
                                Sign Out
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {error && <div className="driver-header-error" role="alert">{error}</div>}
        </header>
    )
}

export default Driverpageheader