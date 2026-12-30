import React, { useEffect, useRef, useState } from 'react'
import './BookingPage.css'
import { apiRequest, clearSession, getSession, SESSION_EXPIRED_EVENT } from '../Components/StateTransfer'
import { useNavigate } from 'react-router-dom'

const BookingPageHeader = () => {
  const [activeTab, setActiveTab] = useState('ride')
  const [profile, setProfile] = useState(() => {
    const stored = getSession()?.user || {}
    return { name: stored.username || '', email: stored.email || '', image: '' }
  })
  const [imageFailed, setImageFailed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef(null)

  useEffect(() => {
    if (!getSession()) return undefined
    const controller = new AbortController()
    apiRequest('/api/auth/profile', { signal: controller.signal })
      .then((data) => {
        setProfile((prev) => ({
          name: data.name || prev.name,
          email: data.email || prev.email,
          image: data.image || '',
          user_type: data.user_type||'',
        }))
        setImageFailed(false)
        // console.log('profile response:', data.user_type)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const onExpired = () => {
      window.location.href = '/'
    }
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired)
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired)
  }, [])

  useEffect(() => {
    const onClick = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', onClick)
    return () => document.removeEventListener('mousedown', onClick)
  }, [])

  const initial = (profile.name || profile.email || '?').trim().charAt(0).toUpperCase()
  const showImage = Boolean(profile.image) && !imageFailed
  const navigate=useNavigate();
  const logout = () => {
    clearSession()
    navigate('/')
  }

  return (
    <div className="BookingPageHeaderdesign">
      <div className="vistalogoandbtns">
        <span className="vistalogo" onClick={()=>{
          navigate('/go/home')
        }}>Vistaride</span>
        <nav className="vistanav">
          <button
            type="button"
            className={`vistanavbtn ${activeTab === 'ride' ? 'active' : ''}`}
            onClick={() => setActiveTab('ride')}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M15.832 3c1.72 0 3.25 1.09 3.79 2.73l1.25 3.74h2.62v2.008h-1.375c.246.67.375 1.408.375 2.142v6.88h-3.5V19h-14v1.5h-3.5v-6.88c0-.734.132-1.468.378-2.139H.492V9.47h2.62l1.25-3.74A3.992 3.992 0 0 1 8.152 3h7.68Zm3.646 7.914A3.994 3.994 0 0 1 16.742 12h-9.51c-1.009 0-1.987-.39-2.724-1.076a4.11 4.11 0 0 0-.908 1.77l.643.334c.281.14.62.262 1 .345.505.11.968.127 1.25.127v2c-.36 0-.977-.022-1.672-.173a6.378 6.378 0 0 1-1.329-.445v2.128h17.01v-2.133a6.373 6.373 0 0 1-1.337.45 8 8 0 0 1-1.673.173v-2c.281 0 .744-.019 1.248-.128.38-.082.72-.204 1-.344l.654-.34a4.11 4.11 0 0 0-.916-1.774ZM8.162 5c-.87 0-1.63.55-1.9 1.37l-.873 2.612.43.431c.374.373.89.587 1.414.587h9.51c.531 0 1.038-.212 1.412-.587l.445-.445-.867-2.598a2.01 2.01 0 0 0-1.9-1.37h-7.67Z" fill="currentColor"></path></svg>
            <span>Ride</span>
          </button>
          <button
            type="button"
            className={`vistanavbtn ${activeTab === 'rentals' ? 'active' : ''}`}
            onClick={() => setActiveTab('rentals')}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path fill-rule="evenodd" clip-rule="evenodd" d="m20.28 4.552-6.05-3.03c-1.4-.7-3.07-.7-4.47 0l-6.05 3.03a3.98 3.98 0 0 0-2.21 3.58v7.74c0 1.52.85 2.9 2.21 3.58l6.05 3.03c.7.35 1.47.52 2.24.52.77 0 1.54-.17 2.24-.52l6.05-3.03a3.98 3.98 0 0 0 2.21-3.58v-7.74c0-1.52-.85-2.9-2.21-3.58h-.01Zm-9.63-1.23c.42-.21.88-.32 1.34-.32.46 0 .92.11 1.34.32l5.92 2.96-2.51 1.26-7.26-3.63 1.17-.59Zm0 5.92-5.92-2.96 2.51-1.26 7.26 3.63-1.17.59c-.84.42-1.84.42-2.68 0Zm-6.05 8.42a2 2 0 0 1-1.11-1.79v-7.74c0-.08.02-.15.03-.22l6.23 3.12c.39.2.81.33 1.24.42v9.36c-.11-.04-.23-.07-.34-.12l-6.05-3.03Zm15.89-1.79c0 .76-.42 1.45-1.11 1.79l-6.05 3.03c-.11.05-.23.08-.34.12v-9.36c.43-.09.84-.22 1.24-.42l6.23-3.12c0 .07.03.14.03.22v7.74Z" fill="currentColor"></path></svg>
            <span>Rentals</span>
          </button>
          <button
            type="button"
            className={`vistanavbtn ${activeTab === 'parcel' ? 'active' : ''}`}
            onClick={() => setActiveTab('parcel')}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M17.5 0a6.5 6.5 0 1 1-1.464 12.832l.541 1.668H19v2h-1.32c.216.571.33 1.18.33 1.8v4.2H18V24h-2.5v-1.5h-12V24H1v-4.83h.01v-.87c0-.62.112-1.229.326-1.8H0v-2h2.443l.837-2.58A3.504 3.504 0 0 1 6.61 9.5h5.123A6.5 6.5 0 0 1 17.5 0Zm-1.953 16.683a2.966 2.966 0 0 1-2.047.817h-8c-.7 0-1.365-.245-1.897-.684l-.148-.133A3.12 3.12 0 0 0 3 18.31v2.2h13v-2.2c0-.583-.157-1.143-.453-1.627ZM6.6 11.5c-.66 0-1.23.42-1.43 1.04l-.744 2.292.37.371.077.07c.182.15.4.227.627.227h8a.967.967 0 0 0 .693-.287l.01-.01.37-.372-.743-2.291a1.504 1.504 0 0 0-1.31-1.035l-.13-.005H6.6Zm10.9-9.318a4.318 4.318 0 1 0 0 8.637 4.318 4.318 0 0 0 0-8.637Zm.895 4.385 1.561.828-.842 1.59-2.04-1.08-.48-.253V4h1.801v2.567Z" fill="currentColor"></path></svg>
            <span>Parcel</span>
          </button>
        </nav>
      </div>

      <div className="vistaheaderright" ref={menuRef} onClick={()=>{
        navigate('/go/activity')
      }}>
        <button type="button" className="vistaactivitybtn">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="5" y="3" width="14" height="18" rx="2" />
            <path d="M9 8h6M9 12h6M9 16h3" />
          </svg>
          <span>Activity</span>
        </button>

        <button
          type="button"
          className="vistaprofilebtn"
          onClick={() => setMenuOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
        >
          <span className="vistaavatar">
            {showImage ? (
              <img
                src={profile.image}
                alt={profile.name || 'Profile'}
                referrerPolicy="no-referrer"
                onError={() => setImageFailed(true)}
              />
            ) : (
              <span className="vistaavatarletter">{initial}</span>
            )}
          </span>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>

        {menuOpen && (
          <div className="vistamenu" role="menu">
            <div className="vistamenuhead">
              <span className="vistamenuname">{profile.name || 'Your account'}</span>
              {profile.email && <span className="vistamenuemail">{profile.email}</span>}
            </div>
            <button type="button" className="vistamenuitem" onClick={logout} role="menuitem">
              Log out
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

export default BookingPageHeader