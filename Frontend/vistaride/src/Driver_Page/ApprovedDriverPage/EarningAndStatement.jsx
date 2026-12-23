import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Driverpageheader from './driverpageheader'
import './driver_page.css'
import { apiRequest } from '../../Components/StateTransfer'
import DriverDues from './DriverDues'

const call = (path, options) => apiRequest(path, options)

const api = async (path, options) => {
  const res = await call(path, options)
  if (!res || res.ok === false) {
    throw new Error((res && res.error) || 'Something went wrong. Please try again.')
  }
  return res
}

const pdfFromResponse = (res) => {
  if (!res || !res.pdf) throw new Error('Could not load the statement PDF.')
  const bin = atob(res.pdf)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: 'application/pdf' })
}

const NAV = [
  { key: 'overview', label: 'Overview', icon: 'home', path: '/go/home' },
  { key: 'earnings', label: 'Earnings & Statements', icon: 'receipt', path: '/driver/earnings' },
  { key: 'trips', label: 'Trips & Activity', icon: 'user', path: '/driver/trips' },
  { key: 'vehicles', label: 'Vehicles & Documents', icon: 'car', path: '/driver/vehicles' },
  { key: 'banking', label: 'Banking & Payouts', icon: 'bank', path: '/driver/banking' },
  { key: 'tax', label: 'Tax Information', icon: 'percent', path: '/driver/tax' },
  { key: 'inbox', label: 'Inbox & Alerts', icon: 'mail', path: '/driver/inbox' },
  { key: 'help', label: 'Help & Support', icon: 'help', path: '/driver/help' },
  { key: 'settings', label: 'Account Settings', icon: 'settings', path: '/driver/settings' },
]

const ICONS = {
  home: 'M3 11l9-8 9 8M5 10v10h14V10M10 20v-6h4v6',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3zM9 8h6M9 12h6',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4 4-6 8-6s8 2 8 6',
  car: 'M5 16l1.5-6h11L19 16M3 16h18v3H3zM7 19v2M17 19v2',
  bank: 'M3 10l9-6 9 6H3zM5 10v8M9 10v8M15 10v8M19 10v8M3 20h18',
  percent: 'M19 5L5 19M7 9a2 2 0 100-4 2 2 0 000 4zM17 19a2 2 0 100-4 2 2 0 000 4z',
  mail: 'M3 6h18v12H3zM3 7l9 7 9-7',
  help: 'M12 22a10 10 0 100-20 10 10 0 000 20zM9.5 9.5a2.5 2.5 0 115 0c0 1.5-2.5 2-2.5 4M12 17.5v.5',
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
  download: 'M12 3v12M7 11l5 5 5-5M5 21h14',
  chevron: 'M9 6l6 6-6 6',
}

const Icon = ({ name, size = 18 }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={ICONS[name]} />
  </svg>
)

const inr = (n) =>
  '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const duration = (seconds) => {
  const s = Number(seconds || 0)
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
}

const toDate = (iso) => new Date(`${String(iso).slice(0, 10)}T00:00:00`)
const shortDate = (iso) => toDate(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
const longDate = (iso) =>
  toDate(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const fullDate = (iso) =>
  toDate(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
const stamp = (iso) =>
  new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' })

const STATUS_LABEL = { processing: 'Processing', paid: 'Paid', failed: 'Failed', pending: 'Pending' }

const HELP_LINKS = [
  'How payouts are calculated',
  'Understanding tax deductions',
  'Dispute statement or trip fare',
  'Contact earnings support',
]

const Skeleton = ({ w = '100%', h = 14 }) => <div className="es-skel" style={{ width: w, height: h }} />

const EarningAndStatement = () => {
  const navigate = useNavigate()
  const [summary, setSummary] = useState(null)
  const [summaryError, setSummaryError] = useState('')
  const [weekStart, setWeekStart] = useState('')
  const [reloadKey, setReloadKey] = useState(0)

  const [year, setYear] = useState(new Date().getFullYear())
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [history, setHistory] = useState(null)
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyError, setHistoryError] = useState('')

  const [confirmOpen, setConfirmOpen] = useState(false)
  const [cashingOut, setCashingOut] = useState(false)
  const [pdfBusy, setPdfBusy] = useState('')
  const [toast, setToast] = useState(null)

  useEffect(() => {
    let cancelled = false
    setSummaryError('')
    api(`/api/driver/earnings/summary${weekStart ? `?week_start=${weekStart}` : ''}`)
      .then((d) => {
        if (!cancelled) setSummary(d)
      })
      .catch((e) => {
        if (!cancelled) setSummaryError(e.message)
      })
    return () => {
      cancelled = true
    }
  }, [weekStart, reloadKey])

  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(search.trim())
      setPage(1)
    }, 300)
    return () => clearTimeout(t)
  }, [search])

  useEffect(() => {
    let cancelled = false
    setHistoryLoading(true)
    setHistoryError('')
    const params = new URLSearchParams({ year: String(year), page: String(page), per_page: '5' })
    if (debounced) params.set('q', debounced)
    api(`/api/driver/earnings/statements?${params.toString()}`)
      .then((d) => {
        if (!cancelled) {
          setHistory(d)
          setHistoryLoading(false)
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setHistoryError(e.message)
          setHistoryLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [year, page, debounced, reloadKey])

  useEffect(() => {
    if (!toast) return undefined
    const t = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(t)
  }, [toast])

  const showError = (message) => setToast({ type: 'error', message })

  const downloadPdf = async (ws) => {
    setPdfBusy(`d-${ws}`)
    try {
      const res = await api(`/api/driver/earnings/statements/${ws}/pdf`)
      const url = URL.createObjectURL(pdfFromResponse(res))
      const a = document.createElement('a')
      a.href = url
      a.download = res.filename || `Vistaride-statement-${ws}.pdf`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    } catch (e) {
      showError(e.message)
    } finally {
      setPdfBusy('')
    }
  }

  const viewPdf = async (ws) => {
    const win = window.open('', '_blank')
    setPdfBusy(`v-${ws}`)
    try {
      const res = await api(`/api/driver/earnings/statements/${ws}/pdf`)
      const url = URL.createObjectURL(pdfFromResponse(res))
      if (win) win.location.href = url
      else window.open(url, '_blank')
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch (e) {
      if (win) win.close()
      showError(e.message)
    } finally {
      setPdfBusy('')
    }
  }

  const cashOut = async () => {
    setCashingOut(true)
    try {
      const d = await api('/api/driver/payouts/instant', { method: 'POST', body: {} })
      setConfirmOpen(false)
      setToast({ type: 'success', message: `${inr(d.net)} is on its way to ${d.method}.` })
      setReloadKey((k) => k + 1)
    } catch (e) {
      setConfirmOpen(false)
      showError(e.message)
    } finally {
      setCashingOut(false)
    }
  }

  const sel = summary ? summary.selected : null
  const instant = summary ? summary.instant_pay : null
  const method = summary ? summary.payout_method : null
  const firstName = summary ? String(summary.driver_name || '').split(' ')[0] : ''

  const pageNumbers = () => {
    if (!history) return []
    const pages = history.pages
    const start = Math.max(1, Math.min(history.page - 2, pages - 4))
    const end = Math.min(pages, start + 4)
    const out = []
    for (let i = start; i <= end; i += 1) out.push(i)
    return out
  }

  const showingFrom = history && history.total ? (history.page - 1) * history.per_page + 1 : 0
  const showingTo = history ? Math.min(history.page * history.per_page, history.total) : 0

  return (
    <div>
      <Driverpageheader />
      <div className="ejfdnsndsf">
        <aside className="dov-side">
          <nav className="dov-nav" aria-label="Driver navigation">
            {NAV.map((item) => (
              <button
                key={item.key}
                type="button"
                className={`dov-nav-item ${item.key === 'earnings' ? 'active' : ''}`}
                onClick={() => navigate(item.path)}
              >
                <Icon name={item.icon} size={20} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </aside>

        <main className="dov-main es-main">
          <div className="es-crumbs">
            Home / <span>Earnings &amp; Statements</span>
          </div>

          <div className="es-head">
            <div>
              <h1 className="es-title">Earnings &amp; Statements</h1>
              <p className="es-sub">
                Weekly statements, breakdowns, and payment history{firstName ? ` for ${firstName}` : ''}.
              </p>
            </div>
            <div className="es-tools">
              <select
                className="es-select"
                value={sel ? sel.week_start : ''}
                onChange={(e) => setWeekStart(e.target.value)}
                disabled={!summary}
              >
                {summary ? (
                  summary.weeks.map((w) => (
                    <option key={w.week_start} value={w.week_start}>
                      {w.label}
                      {w.is_current ? ' (Current Week)' : ''}
                    </option>
                  ))
                ) : (
                  <option value="">Loading…</option>
                )}
              </select>
              <button
                type="button"
                className="es-btn-dark"
                disabled={!sel || pdfBusy === `d-${sel.week_start}`}
                onClick={() => sel && downloadPdf(sel.week_start)}
              >
                <Icon name="download" size={14} />
                Download Statement (PDF)
              </button>
            </div>
          </div>

          {summaryError && <div className="es-error">{summaryError}</div>}

          <section className="es-cards">
            <div className="es-card">
              <p className="es-stat-label">{sel && !sel.is_current ? 'Week Earnings' : 'Current Week Earnings'}</p>
              {sel ? (
                <>
                  <p className="es-stat-value">{inr(sel.net)}</p>
                  <p className="es-stat-line">
                    <span>
                      {sel.is_current ? 'Estimated payout' : 'Payout'}: {shortDate(sel.payout_date)}
                    </span>
                    <button
                      type="button"
                      className="es-pill"
                      disabled={!instant || !instant.can_cash_out}
                      onClick={() => setConfirmOpen(true)}
                    >
                      Cash Out
                    </button>
                  </p>
                  <p className="es-stat-foot">
                    Fares: {inr(sel.fares)} • Tips: {inr(sel.tips)} • Promos: {inr(sel.promos)}
                  </p>
                </>
              ) : (
                <>
                  <Skeleton w="60%" h={30} />
                  <div style={{ height: 8 }} />
                  <Skeleton w="90%" />
                </>
              )}
            </div>

            <div className="es-card">
              <p className="es-stat-label">Time Online</p>
              {sel ? (
                <>
                  <p className="es-stat-value">{duration(sel.online_seconds)}</p>
                  <p className="es-stat-line">
                    <span>
                      {sel.trips} completed trips • {sel.trips_per_hour == null ? '0' : sel.trips_per_hour} trips / hr
                    </span>
                  </p>
                  <div className="es-bar">
                    <div style={{ width: `${sel.progress_pct}%` }} />
                  </div>
                </>
              ) : (
                <>
                  <Skeleton w="50%" h={30} />
                  <div style={{ height: 8 }} />
                  <Skeleton w="80%" />
                </>
              )}
            </div>

            <div className="es-card">
              <p className="es-stat-label">Next Payout</p>
              {summary ? (
                <>
                  <p className="es-stat-value">{inr(summary.next_payout.amount)}</p>
                  <p className="es-stat-line">
                    <span>Processing • Est. {longDate(summary.next_payout.date)}</span>
                  </p>
                  <p className="es-stat-foot">{method ? method.label : 'No bank account added'}</p>
                </>
              ) : (
                <>
                  <Skeleton w="60%" h={30} />
                  <div style={{ height: 8 }} />
                  <Skeleton w="85%" />
                </>
              )}
            </div>

            <div className="es-card">
              <p className="es-stat-label">Total {summary ? summary.month.label : ''} Earnings</p>
              {summary ? (
                <>
                  <p className="es-stat-value">{inr(summary.month.earnings)}</p>
                  <p className="es-stat-line">
                    <span>
                      {summary.month.statements} completed statement{summary.month.statements === 1 ? '' : 's'}
                    </span>
                  </p>
                  <p className="es-stat-foot">
                    {summary.last_payout
                      ? `Last payout: ${inr(summary.last_payout.amount)} on ${stamp(summary.last_payout.at)}`
                      : 'No payouts yet'}
                  </p>
                </>
              ) : (
                <>
                  <Skeleton w="60%" h={30} />
                  <div style={{ height: 8 }} />
                  <Skeleton w="85%" />
                </>
              )}
            </div>
          </section>

          <div className="es-layout">
            <div className="es-col">
              <section className="es-card">
                <h2 className="es-card-title">Earnings Breakdown ({sel ? sel.label : '…'})</h2>
                <p className="es-card-note">
                  {sel && !sel.is_current ? 'Weekly statement breakdown' : 'Current week statement breakdown'}
                </p>
                {sel ? (
                  <>
                    <div className="es-row"><span>Trip Fares</span><span>{inr(sel.fares)}</span></div>
                    <div className="es-row"><span>Rider Tips</span><span>{inr(sel.tips)}</span></div>
                    <div className="es-row"><span>Promotions &amp; Incentives</span><span>{inr(sel.promos)}</span></div>
                    <div className="es-row"><span>Tolls &amp; Surcharges</span><span>{inr(sel.tolls)}</span></div>
                    <div className="es-row es-gross"><span>Gross Earnings</span><span>{inr(sel.gross)}</span></div>
                    <div className="es-row"><span>Vistaride commission</span><span>- {inr(sel.fees)}</span></div>
                    <div className="es-row es-net"><span>Net Earnings</span><span>{inr(sel.net)}</span></div>
                    <p className="es-card-note" style={{ marginTop: 10, marginBottom: 0 }}>
                      {method
                        ? `Cash fares are already with you. Your wallet balance goes to ${method.label}.`
                        : 'Add a bank account to receive your online earnings.'}
                    </p>
                  </>
                ) : (
                  <div style={{ display: 'grid', gap: 10 }}>
                    <Skeleton /><Skeleton /><Skeleton /><Skeleton /><Skeleton w="70%" />
                  </div>
                )}
              </section>

              <section className="es-card">
                <div className="es-hist-head">
                  <h2 className="es-card-title">Statement History</h2>
                  <div className="es-hist-tools">
                    <select
                      className="es-select es-select-sm"
                      value={year}
                      onChange={(e) => {
                        setYear(Number(e.target.value))
                        setPage(1)
                      }}
                    >
                      {(history ? history.years : [year]).map((y) => (
                        <option key={y} value={y}>Year: {y}</option>
                      ))}
                    </select>
                    <input
                      className="es-search"
                      type="text"
                      placeholder="Search statements..."
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                  </div>
                </div>

                {historyError && <div className="es-error">{historyError}</div>}

                <div className="es-table-wrap">
                  <table className="es-table">
                    <thead>
                      <tr>
                        <th>Statement Period</th>
                        <th>Trips</th>
                        <th>Hours</th>
                        <th>Net Earnings</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {historyLoading && !history && (
                        <tr><td colSpan="6" className="es-empty">Loading statements…</td></tr>
                      )}
                      {history && history.items.length === 0 && (
                        <tr><td colSpan="6" className="es-empty">No statements found.</td></tr>
                      )}
                      {history &&
                        history.items.map((row) => (
                          <tr key={row.week_start} style={{ opacity: historyLoading ? 0.55 : 1 }}>
                            <td>{row.label}</td>
                            <td>{row.trips}</td>
                            <td>{duration(row.online_seconds)}</td>
                            <td>{inr(row.net)}</td>
                            <td>
                              <span className={`es-badge ${row.status}`}>{STATUS_LABEL[row.status] || row.status}</span>
                            </td>
                            <td>
                              <span className="es-actions">
                                <button
                                  type="button"
                                  className="es-link"
                                  disabled={pdfBusy === `d-${row.week_start}`}
                                  onClick={() => downloadPdf(row.week_start)}
                                >
                                  Download PDF
                                </button>
                                <button
                                  type="button"
                                  className="es-link"
                                  disabled={pdfBusy === `v-${row.week_start}`}
                                  onClick={() => viewPdf(row.week_start)}
                                >
                                  View
                                </button>
                              </span>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>

                <div className="es-pager">
                  <span>
                    {history && history.total
                      ? `Showing ${showingFrom}–${showingTo} of ${history.total} statements`
                      : 'Showing 0 statements'}
                  </span>
                  <div className="es-pages">
                    <button
                      type="button"
                      className="es-page-btn"
                      disabled={!history || history.page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      ‹
                    </button>
                    {pageNumbers().map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`es-page-btn${history && history.page === n ? ' active' : ''}`}
                        onClick={() => setPage(n)}
                      >
                        {n}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="es-page-btn"
                      disabled={!history || history.page >= history.pages}
                      onClick={() => setPage((p) => p + 1)}
                    >
                      ›
                    </button>
                  </div>
                </div>
              </section>
            </div>

            <div className="es-col">
              <DriverDues refreshKey={reloadKey} onPaid={() => setReloadKey((k) => k + 1)} />

              <section className="es-card">
                <h2 className="es-card-title">Instant Pay</h2>
                <div className="es-row" style={{ marginTop: 6 }}>
                  <span>Available for cash out:</span>
                  <span className="es-big-amount">{instant ? inr(instant.available) : '—'}</span>
                </div>
                <p className="es-small">
                  {method ? `Transfer to ${method.label}` : 'Add a bank account to cash out'}
                </p>
                <div style={{ height: 8 }} />
                {method ? (
                  <button
                    type="button"
                    className="es-btn-dark es-btn-block"
                    disabled={!instant || !instant.can_cash_out}
                    onClick={() => setConfirmOpen(true)}
                  >
                    Cash Out Now
                  </button>
                ) : (
                  <button
                    type="button"
                    className="es-btn-dark es-btn-block"
                    onClick={() => navigate('/go/home')}
                  >
                    Add Bank Account
                  </button>
                )}
                {instant && (
                  <p className="es-warn">Minimum cash out is {inr(instant.min_amount).replace('.00', '')}.</p>
                )}
                {summary && summary.last_payout && (
                  <p className="es-small">
                    Last payout: {inr(summary.last_payout.amount)} on {stamp(summary.last_payout.at)}
                  </p>
                )}
              </section>

              <section className="es-card">
                <h2 className="es-card-title">Payout Method</h2>
                {summary ? (
                  method ? (
                    <>
                      <div className="es-method">
                        <div className="es-method-main">
                          <Icon name="bank" size={28} />
                          <div>
                            <p className="es-method-name">{method.label}</p>
                            <p className="es-method-sub">{method.holder_name}</p>
                          </div>
                        </div>
                        <span className="es-tag">Primary Account</span>
                      </div>
                      <button type="button" className="es-link" onClick={() => navigate('/driver/banking')}>
                        <strong>Change bank account</strong>
                      </button>
                    </>
                  ) : (
                    <>
                      <p className="es-small" style={{ margin: '10px 0' }}>No bank account added yet.</p>
                      <button type="button" className="es-link" onClick={() => navigate('/go/home')}>
                        <strong>Add bank account</strong>
                      </button>
                    </>
                  )
                ) : (
                  <Skeleton h={40} />
                )}
              </section>

              <section className="es-card">
                <h2 className="es-card-title">Tax Documents</h2>
                {summary ? (
                  <>
                    <p className="es-small" style={{ marginTop: 8 }}><strong>{summary.tax.title}</strong></p>
                    <p className="es-small">Available {summary.tax.available_on}</p>
                    {summary.tax.monthly_available && <p className="es-small">Monthly TDS &amp; invoices available</p>}
                    <div style={{ height: 6 }} />
                    <button type="button" className="es-link" onClick={() => navigate('/driver/tax')}>
                      <strong>View Tax Information</strong>
                    </button>
                  </>
                ) : (
                  <Skeleton h={40} />
                )}
              </section>

              <section className="es-card">
                <h2 className="es-card-title">Help &amp; Support</h2>
                <div style={{ marginTop: 8 }}>
                  {HELP_LINKS.map((label) => (
                    <button key={label} type="button" className="es-help-link" onClick={() => navigate('/driver/help')}>
                      <span>{label}</span>
                      <Icon name="chevron" size={10} />
                    </button>
                  ))}
                </div>
              </section>
            </div>
          </div>
        </main>
      </div>

      {confirmOpen && instant && method && (
        <div className="es-overlay" onClick={() => !cashingOut && setConfirmOpen(false)}>
          <div className="es-modal" onClick={(e) => e.stopPropagation()}>
            <h3>Cash out {inr(instant.available)}?</h3>
            <p>The money will be sent to {method.label}.</p>
            <div className="es-row"><span>Amount</span><span>{inr(instant.available)}</span></div>
            <div className="es-row">
              <span>Instant transfer fee</span>
              <span>{instant.fee > 0 ? `- ${inr(instant.fee)}` : 'Free'}</span>
            </div>
            <div className="es-row es-net">
              <span>You receive</span>
              <span>{inr(instant.available - instant.fee)}</span>
            </div>
            <div className="es-modal-actions">
              <button type="button" className="es-btn-light" disabled={cashingOut} onClick={() => setConfirmOpen(false)}>
                Cancel
              </button>
              <button type="button" className="es-btn-dark" disabled={cashingOut} onClick={cashOut}>
                {cashingOut ? 'Sending…' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={`es-toast ${toast.type}`}>{toast.message}</div>}
    </div>
  )
}

export default EarningAndStatement
