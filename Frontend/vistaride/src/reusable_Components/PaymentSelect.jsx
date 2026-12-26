import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './PaymentSelect.css'

const icon = (children) => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
)

const OPTIONS = [
  {
    id: 'cash',
    label: 'Cash',
    hint: 'Pay your driver after the ride',
    color: '#0e8345',
    icon: icon(<><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.8" /><path d="M6 12h.01M18 12h.01" /></>),
  },
  {
    id: 'online',
    label: 'Pay online',
    hint: 'Pay now on a secure checkout page',
    color: '#000',
    icon: icon(<><rect x="2" y="5" width="20" height="14" rx="2.5" /><path d="M2 10h20M6 15h4" /></>),
  },
]

const PaymentSelect = ({ value, onChange, disabled }) => {
  const [anchor, setAnchor] = useState(null) // null = closed
  const triggerRef = useRef(null)
  const menuRef = useRef(null)
  const current = OPTIONS.find((o) => o.id === value) || OPTIONS[0]
  const open = anchor !== null && !disabled

  const close = () => {
    setAnchor(null)
    if (triggerRef.current) triggerRef.current.focus()
  }

  const toggle = () => {
    if (open) return close()
    const r = triggerRef.current.getBoundingClientRect()
    setAnchor({ '--pm-left': r.left + 'px', '--pm-bottom': window.innerHeight - r.top + 10 + 'px' })
  }

  useEffect(() => {
    if (!open) return undefined
    menuRef.current.querySelector('[aria-checked="true"]').focus()
    const dismiss = () => setAnchor(null)
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', dismiss)
    return () => {
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', dismiss)
    }
  }, [open])

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') return close()
    const items = [...menuRef.current.querySelectorAll('[role="radio"]')]
    if (e.key === 'Tab') {
      e.preventDefault()
    } else if (!['ArrowUp', 'ArrowDown'].includes(e.key)) {
      return
    } else {
      e.preventDefault()
    }
    const step = e.key === 'ArrowUp' || e.shiftKey ? -1 : 1
    const i = items.indexOf(document.activeElement)
    items[(i + step + items.length) % items.length].focus()
  }

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        className="pm-trigger"
        onClick={toggle}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <span style={{ color: current.color, display: 'flex' }}>{current.icon}</span>
        <span>{current.label}</span>
        <svg className="pm-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {open &&
        createPortal(
          <div className="pm-layer" onKeyDown={handleKeyDown}>
            <div className="pm-backdrop" onClick={close} />
            <div className="pm-menu" style={anchor} ref={menuRef} role="dialog" aria-label="Payment method">
              <div className="pm-title">Payment method</div>
              <div role="radiogroup" aria-label="Payment method">
                {OPTIONS.map((o) => (
                  <button
                    type="button"
                    key={o.id}
                    role="radio"
                    aria-checked={o.id === value}
                    className="pm-option"
                    onClick={() => {
                      onChange(o.id)
                      close()
                    }}
                  >
                    <span style={{ color: o.color, display: 'flex' }}>{o.icon}</span>
                    <span className="pm-text">
                      <strong>{o.label}</strong>
                      <small>{o.hint}</small>
                    </span>
                    <span className="pm-radio" />
                  </button>
                ))}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  )
}

export default PaymentSelect