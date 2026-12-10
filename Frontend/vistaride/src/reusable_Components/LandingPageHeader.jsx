import React from 'react'
import './LandingPageHeader.css'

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

const LandingPageHeader = () => {
    return (
        <header className="TopHeaderLandingPage">
            <div className="headerGroup">
                <span className="headerLogo">Vistaride</span>
                <button className="headerBtn">Ride</button>
                <button className="headerBtn">Drive</button>
                <button className="headerBtn">Travel</button>
                <button className="headerBtn">Business</button>
                <button className="headerBtn">
                    About
                    <ChevronIcon />
                </button>
            </div>

            <div className="headerGroup">
                <button className="headerBtn">
                    <GlobeIcon />
                    EN
                </button>
                <button className="headerBtn">Help</button>
                <button className="headerBtn">Log in</button>
                <button className="headerBtn headerBtnWhite">Sign up</button>
            </div>
        </header>
    )
}

export default LandingPageHeader