import React, { useState, useEffect } from 'react'
import './LandingPageHeader.css'
import { useNavigate } from 'react-router-dom'

const GlobeIcon = () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <path d="M2 12h20" />
        <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
)

const ChevronIcon = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="6 9 12 15 18 9" />
    </svg>
)

const MenuIcon = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
        <line x1="4" y1="7" x2="20" y2="7" />
        <line x1="4" y1="12" x2="20" y2="12" />
        <line x1="4" y1="17" x2="20" y2="17" />
    </svg>
)

const CloseIcon = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
        <line x1="5" y1="5" x2="19" y2="19" />
        <line x1="19" y1="5" x2="5" y2="19" />
    </svg>
)

const NAV_LINKS = ['Ride', 'Drive', 'Travel', 'Business']

const LandingPageHeader = () => {
    const [menuOpen, setMenuOpen] = useState(false)

    // Close the menu on Escape
    useEffect(() => {
        const onKeyDown = (e) => {
            if (e.key === 'Escape') setMenuOpen(false)
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [])

    // Close the menu automatically when the screen grows to desktop size
    useEffect(() => {
        const mq = window.matchMedia('(min-width: 769px)')
        const onChange = (e) => {
            if (e.matches) setMenuOpen(false)
        }
        mq.addEventListener('change', onChange)
        return () => mq.removeEventListener('change', onChange)
    }, [])

    // Lock page scroll while the mobile menu is open
    useEffect(() => {
        const prev = document.body.style.overflow
        document.body.style.overflow = menuOpen ? 'hidden' : prev
        return () => {
            document.body.style.overflow = prev
        }
    }, [menuOpen])
    const navigate=useNavigate();
    return (
        <header className="TopHeaderLandingPage">
            <div className="headerGroup headerDesktop">
                <span className="headerLogo">Vistaride</span>
                {NAV_LINKS.map((link) => (
                    <button key={link} className="headerBtn" onClick={()=>{
                    link=='Ride'?navigate('/auth/login'):link=='Drive'?navigate('/auth/login'):<></>
                }}>{link}</button>
                ))}
                <button className="headerBtn">
                    About
                    <ChevronIcon />
                </button>
            </div>

            {/* ===== Mobile logo ===== */}
            <span className="headerLogo headerLogoMobile">Vistaride</span>

            {/* ===== Desktop right ===== */}
            <div className="headerGroup headerDesktop">
                <button className="headerBtn">
                    <GlobeIcon />
                    EN
                </button>
                <button className="headerBtn">Help</button>
                <button className="headerBtn" onClick={()=>{
                    navigate('/auth/login')
                }}>Log in</button>
                <button className="headerBtn headerBtnWhite" onClick={()=>{
                    navigate('/auth/signup')
                }}>Sign up</button>
            </div>

            {/* ===== Mobile right ===== */}
            <div className="headerGroup headerMobile">
                <button className="headerMobilePill headerMobilePillDark" onClick={()=>{
                    navigate('/auth/login')
                }}>Log in</button>
                <button className="headerMobilePill headerMobilePillWhite" onClick={()=>{
                    navigate('/auth/signup')
                }}>Sign up</button>
                <button
                    className="headerMenuBtn"
                    aria-label={menuOpen ? 'Close menu' : 'Open menu'}
                    aria-expanded={menuOpen}
                    aria-controls="mobileMenu"
                    onClick={() => setMenuOpen((o) => !o)}
                >
                    {menuOpen ? <CloseIcon /> : <MenuIcon />}
                </button>
            </div>

            {/* ===== Mobile slide-down menu ===== */}
            <nav
                id="mobileMenu"
                className={`mobileMenu ${menuOpen ? 'open' : ''}`}
                aria-hidden={!menuOpen}
            >
                <ul className="mobileMenuList">
                    {NAV_LINKS.map((link) => (
                        <li key={link}>
                            <button
                                className="mobileMenuItem"
                                tabIndex={menuOpen ? 0 : -1}
                                onClick={() => setMenuOpen(false)}
                            >
                                {link}
                            </button>
                        </li>
                    ))}
                    <li>
                        <button className="mobileMenuItem" tabIndex={menuOpen ? 0 : -1}>
                            About
                            <ChevronIcon />
                        </button>
                    </li>
                </ul>

                <div className="mobileMenuFooter">
                    <button className="mobileMenuSecondary" tabIndex={menuOpen ? 0 : -1}>
                        <GlobeIcon />
                        EN
                    </button>
                    <button className="mobileMenuSecondary" tabIndex={menuOpen ? 0 : -1}>
                        Help
                    </button>
                </div>
            </nav>
        </header>
    )
}

export default LandingPageHeader