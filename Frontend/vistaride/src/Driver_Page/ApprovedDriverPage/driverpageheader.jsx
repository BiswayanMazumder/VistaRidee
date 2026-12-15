import React, { useEffect, useState } from 'react'
import './driver_page.css'
import { apiRequest, getSession } from '../../Components/StateTransfer'

const Driverpageheader = () => {
    const [isOnline, setIsOnline] = useState(false)
    const [searchQuery, setSearchQuery] = useState('')
    const [menuOpen, setMenuOpen] = useState(false)

    const avatarSvg = `data:image/svg+xml;utf8,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
      <rect width="64" height="64" fill="#3a4556"/>
      <circle cx="32" cy="24" r="12" fill="#e2b49a"/>
      <path d="M20 22c0-8 5-13 12-13s12 5 12 13c-3-4-7-5-12-5s-9 1-12 5z" fill="#1f242d"/>
      <path d="M12 60c2-13 10-19 20-19s18 6 20 19H12z" fill="#1e293b"/>
    </svg>`
    )}`
    const [profile, setProfile] = useState(null)
const [profileLoading, setProfileLoading] = useState(true)
    useEffect(() => {
    if (!getSession()) {
        setProfile(null)
        setProfileLoading(false)
        return undefined
    }

    const controller = new AbortController()

    apiRequest('/api/auth/profile', { signal: controller.signal })
        .then((data) => {
            console.log('Profile data:', data)

            // Prevent null or invalid API responses from breaking the UI
            setProfile(data && typeof data === 'object' ? data : null)
        })
        .catch((e) => {
            if (e?.name === 'AbortError') return

            console.error('Profile fetch error:', e)
            setProfile(null)
        })
        .finally(() => {
            if (!controller.signal.aborted) {
                setProfileLoading(false)
            }
        })

    return () => controller.abort()
}, [])
    return (
        <header className="driver-header">
            <div className="driver-header-left">
                <div className="driver-brand">
                    <span className="driver-logo">Uber</span>
                    <span className="driver-badge">Driver</span>
                </div>

                <div className="driver-search-box">
                    <svg
                        className="driver-search-icon"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    >
                        <circle cx="11" cy="11" r="8" />
                        <line x1="21" y1="21" x2="16.65" y2="16.65" />
                    </svg>
                    <input
                        type="text"
                        className="driver-search-input"
                        placeholder="Search trips, earnings, documents..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                    />
                </div>
            </div>

            <div className="driver-header-right">
                <div className={`driver-status-pill ${isOnline ? 'online' : 'offline'}`}>
                    <span className="driver-status-dot" />
                    <span>{isOnline ? 'Online / Active' : 'Offline'}</span>
                </div>

                <button
                    type="button"
                    className={`driver-toggle-btn ${isOnline ? 'go-offline' : 'go-online'}`}
                    onClick={() => setIsOnline(!isOnline)}
                >
                    <svg
                        className="driver-power-icon"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    >
                        <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
                        <line x1="12" y1="2" x2="12" y2="12" />
                    </svg>
                    <span>{isOnline ? 'Go Offline' : 'Go Online'}</span>
                </button>

                <button type="button" className="driver-icon-btn" aria-label="Notifications">
                    <svg
                        className="driver-bell-icon"
                        viewBox="0 0 24 24"
                        fill="currentColor"
                    >
                        <path d="M12 2a7 7 0 0 0-7 7v4.29l-1.71 1.7A1 1 0 0 0 4 17h16a1 1 0 0 0 .71-1.71L19 13.29V9a7 7 0 0 0-7-7zm0 20a3 3 0 0 0 2.83-2H9.17A3 3 0 0 0 12 22z" />
                    </svg>
                    <span className="driver-notification-badge">2</span>
                </button>

                <button type="button" className="driver-icon-btn" aria-label="Help">
                    <svg
                        className="driver-help-icon"
                        viewBox="0 0 24 24"
                        fill="currentColor"
                    >
                        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 17h-2v-2h2v2zm2.07-7.75-.9.92C13.45 12.9 13 13.5 13 15h-2v-.5c0-1.1.45-2.1 1.17-2.83l1.24-1.26c.37-.36.59-.86.59-1.41 0-1.1-.9-2-2-2s-2 .9-2 2H8c0-2.21 1.79-4 4-4s4 1.79 4 4c0 .88-.36 1.68-.93 2.25z" />
                    </svg>
                </button>

                <div className="driver-profile-wrapper">
                    <button
                        type="button"
                        className="driver-profile-btn"
                        onClick={() => setMenuOpen(!menuOpen)}
                    >
                        <img
                            src={avatarSvg}
                            alt={profile?.name || 'Driver'}
                            className="driver-avatar"
                        />
                        <div className="driver-profile-info">
                            <span className="driver-profile-name">
    {profileLoading
        ? 'Loading...'
        : profile?.name || profile?.full_name || 'Driver'}
</span>
                            <span className="driver-profile-rating">4.96 ★</span>
                        </div>
                        <svg
                            className={`driver-chevron-icon ${menuOpen ? 'open' : ''}`}
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        >
                            <polyline points="6 9 12 15 18 9" />
                        </svg>
                    </button>

                    {menuOpen && (
                        <div className="driver-profile-dropdown">
                            <button type="button" className="driver-dropdown-item">Profile</button>
                            <button type="button" className="driver-dropdown-item">Vehicle Details</button>
                            <button type="button" className="driver-dropdown-item">Account Settings</button>
                            <div className="driver-dropdown-divider" />
                            <button type="button" className="driver-dropdown-item logout">Sign Out</button>
                        </div>
                    )}
                </div>
            </div>
        </header>
    )
}

export default Driverpageheader