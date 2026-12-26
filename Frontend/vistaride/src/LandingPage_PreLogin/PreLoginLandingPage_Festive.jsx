import React, { useEffect, useRef, useState } from 'react';
import './PreloginLandingPage.css';
import LandingPageHeader from '../reusable_Components/LandingPageHeader';
import RequestRide_Section from '../reusable_Components/RequestRide_Section';
import Morewwaystosevistaride from '../reusable_Components/Morewwaystosevistaride';
import { API_BASE_URL, getSession } from '../Components/StateTransfer';
import { useNavigate } from 'react-router-dom';

const API = API_BASE_URL;

const DEBUG = true;
const FETCH_WAIT_MS = 12000;
const FIRST_FIX_WAIT_MS = 30000;
const REFINE_WAIT_MS = 15000;
const TARGET_ACCURACY = 30;
const ROUGH_ACCURACY = 100;
const SEARCH_DEBOUNCE_MS = 400;
const SEARCH_MIN_CHARS = 3;

const log = (...args) => DEBUG && console.log('[Vistaride]', ...args);
const warn = (...args) => DEBUG && console.warn('[Vistaride]', ...args);
const fail = (...args) => console.error('[Vistaride]', ...args);

const IMG =
    'https://cn-geo1.uber.com/image-proc/crop/resizecrop/udam/format=auto/width=1344/height=1344/srcb64=aHR0cHM6Ly90Yi1zdGF0aWMudWJlci5jb20vcHJvZC91ZGFtLWFzc2V0cy83NzM4YTcyYS02NzQ1LTQxNDItOTMxZS1hYWFjMjAyNTIzZDEuanBlZw==';

const COLLAGE = {
    left: [IMG, IMG, IMG],
    right: [IMG, IMG, IMG],
};

const PICKUP_OPTIONS = ['Pickup now', 'Schedule later'];

const SNOW_PRESETS = {
    gentle: { label: 'Gentle', count: 75, speedMult: 0.75 },
    medium: { label: 'Medium', count: 140, speedMult: 1.0 },
    heavy: { label: 'Heavy', count: 240, speedMult: 1.35 },
};

const SNOW_LEVELS = ['gentle', 'medium', 'heavy'];

const SnowfallOverlay = () => {
    const canvasRef = useRef(null);
    const [enabled, setEnabled] = useState(() => {
        if (typeof window === 'undefined' || !window.matchMedia) return true;
        return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    });
    const [level, setLevel] = useState('medium');

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        if (!enabled) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            return;
        }

        const preset = SNOW_PRESETS[level];
        let width = window.innerWidth;
        let height = window.innerHeight;
        let dpr = Math.min(window.devicePixelRatio || 1, 2);
        let rafId = null;

        const resize = () => {
            width = window.innerWidth;
            height = window.innerHeight;
            dpr = Math.min(window.devicePixelRatio || 1, 2);
            canvas.width = Math.floor(width * dpr);
            canvas.height = Math.floor(height * dpr);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        };

        resize();
        window.addEventListener('resize', resize);

        const makeFlake = (randomY = true) => {
            const roll = Math.random();
            // 3 depth layers: 0 = far, 1 = mid, 2 = near
            const layer = roll < 0.5 ? 0 : roll < 0.85 ? 1 : 2;
            const radius =
                layer === 0
                    ? 0.8 + Math.random() * 1.1
                    : layer === 1
                        ? 1.6 + Math.random() * 1.5
                        : 2.6 + Math.random() * 1.9;
            const baseSpeed =
                layer === 0
                    ? 0.35 + Math.random() * 0.45
                    : layer === 1
                        ? 0.75 + Math.random() * 0.65
                        : 1.35 + Math.random() * 0.9;
            const opacity =
                layer === 0
                    ? 0.25 + Math.random() * 0.25
                    : layer === 1
                        ? 0.5 + Math.random() * 0.28
                        : 0.72 + Math.random() * 0.25;

            return {
                x: Math.random() * width,
                y: randomY ? Math.random() * height : -10 - Math.random() * 40,
                radius,
                speedY: baseSpeed * preset.speedMult,
                drift: (Math.random() - 0.5) * (layer === 2 ? 0.55 : 0.3),
                swayAmp: 0.3 + Math.random() * (layer === 2 ? 0.9 : 0.5),
                swayFreq: 0.008 + Math.random() * 0.015,
                phase: Math.random() * Math.PI * 2,
                opacity,
                layer,
            };
        };

        const flakes = Array.from({ length: preset.count }, () => makeFlake(true));
        let tick = 0;

        const render = () => {
            tick += 1;
            ctx.clearRect(0, 0, width, height);
            const breeze = Math.sin(tick * 0.003) * 0.25;

            for (let i = 0; i < flakes.length; i += 1) {
                const f = flakes[i];
                f.y += f.speedY;
                f.x += f.drift + breeze + Math.sin(tick * f.swayFreq + f.phase) * f.swayAmp;

                if (f.y > height + f.radius * 2) {
                    flakes[i] = makeFlake(false);
                    continue;
                }
                if (f.x > width + f.radius * 2) f.x = -f.radius * 2;
                if (f.x < -f.radius * 2) f.x = width + f.radius * 2;

                ctx.beginPath();
                if (f.layer === 2) {
                    const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.radius * 1.4);
                    grad.addColorStop(0, `rgba(255, 255, 255, ${f.opacity})`);
                    grad.addColorStop(0.65, `rgba(255, 255, 255, ${f.opacity * 0.55})`);
                    grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
                    ctx.fillStyle = grad;
                    ctx.arc(f.x, f.y, f.radius * 1.4, 0, Math.PI * 2);
                } else {
                    ctx.fillStyle = `rgba(255, 255, 255, ${f.opacity})`;
                    ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
                }
                ctx.fill();
            }

            rafId = window.requestAnimationFrame(render);
        };

        rafId = window.requestAnimationFrame(render);

        return () => {
            window.removeEventListener('resize', resize);
            if (rafId) window.cancelAnimationFrame(rafId);
        };
    }, [enabled, level]);

    const cycleLevel = () => {
        const nextIdx = (SNOW_LEVELS.indexOf(level) + 1) % SNOW_LEVELS.length;
        setLevel(SNOW_LEVELS[nextIdx]);
        if (!enabled) setEnabled(true);
    };

    return (
        <>
            <canvas
                ref={canvasRef}
                aria-hidden="true"
                style={{
                    position: 'fixed',
                    inset: 0,
                    width: '100vw',
                    height: '100vh',
                    pointerEvents: 'none',
                    zIndex: 9998,
                }}
            />

            <div
                style={{
                    position: 'fixed',
                    right: '20px',
                    bottom: '20px',
                    zIndex: 9999,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '6px 10px',
                    borderRadius: '999px',
                    background: 'rgba(18, 18, 18, 0.82)',
                    backdropFilter: 'blur(10px)',
                    WebkitBackdropFilter: 'blur(10px)',
                    border: '1px solid rgba(255, 255, 255, 0.16)',
                    color: '#ffffff',
                    fontSize: '13px',
                    fontWeight: 500,
                    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)',
                }}
            >
                <button
                    type="button"
                    onClick={() => setEnabled((prev) => !prev)}
                    aria-pressed={enabled}
                    title={enabled ? 'Pause snow' : 'Enable snow'}
                    style={{
                        background: 'transparent',
                        border: 'none',
                        color: enabled ? '#ffffff' : 'rgba(255, 255, 255, 0.5)',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '4px 6px',
                        fontSize: '13px',
                        fontWeight: 500,
                    }}
                >
                    <span aria-hidden="true">❄</span>
                    <span>{enabled ? 'Snow On' : 'Snow Off'}</span>
                </button>

                {enabled && (
                    <>
                        <span
                            aria-hidden="true"
                            style={{
                                width: '1px',
                                height: '14px',
                                background: 'rgba(255, 255, 255, 0.2)',
                            }}
                        />
                        <button
                            type="button"
                            onClick={cycleLevel}
                            title="Change snow intensity"
                            style={{
                                background: 'rgba(255, 255, 255, 0.12)',
                                border: 'none',
                                borderRadius: '999px',
                                color: '#ffffff',
                                cursor: 'pointer',
                                padding: '4px 10px',
                                fontSize: '12px',
                                fontWeight: 500,
                            }}
                        >
                            {SNOW_PRESETS[level].label}
                        </button>
                    </>
                )}
            </div>
        </>
    );
};

const cityText = (d) =>
    d && d.city ? `${d.city}, ${d.country_code || ''}`.replace(/, $/, '') : '';

const newSession = () =>
    window.crypto && window.crypto.randomUUID
        ? window.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;

const isValidNumber = (val) => typeof val === 'number' && Number.isFinite(val);

const buildSearchUrl = (query, session, bias) => {
    const qs = new URLSearchParams({ q: query, session });
    if (bias && isValidNumber(bias.lat) && isValidNumber(bias.lng)) {
        qs.set('lat', String(bias.lat));
        qs.set('lng', String(bias.lng));
    }
    return `/api/location/search?${qs.toString()}`;
};

const apiRequest = async (label, path, options) => {
    const url = `${API}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_WAIT_MS);
    const started = performance.now();
    log(`${label}: request ->`, url, options || {});

    let res;
    try {
        res = await fetch(url, { ...(options || {}), signal: controller.signal });
    } catch (e) {
        fail(
            `${label}: network failure after ${Math.round(performance.now() - started)}ms. ` +
            'Check: server running? correct port (macOS AirPlay uses 5000)? CORS origin allowed? ' +
            'http/https mixed content? REACT_APP_API_URL correct?',
            e
        );
        throw new Error(e.name === 'AbortError' ? `${label}: request timed out` : `${label}: network error`);
    } finally {
        clearTimeout(timer);
    }

    const raw = await res.text();
    log(`${label}: response <-`, res.status, `${Math.round(performance.now() - started)}ms`, raw.slice(0, 500));

    let data;
    try {
        data = JSON.parse(raw);
    } catch (e) {
        fail(`${label}: response was not JSON. Something other than the Flask API may be on this port.`, raw.slice(0, 200));
        throw new Error(`${label}: invalid response (HTTP ${res.status})`);
    }

    if (!res.ok || data.ok === false) {
        fail(`${label}: API reported failure`, res.status, data);
        throw new Error(data.error || `${label} failed (HTTP ${res.status})`);
    }
    return data;
};

const watchBestPosition = (onFix) =>
    new Promise((resolve, reject) => {
        log('gps: starting watch');
        if (!navigator.geolocation) {
            return reject(new Error('Geolocation is not supported in this browser.'));
        }

        let best = null;
        let done = false;
        let watchId = null;
        let timer = null;

        const finish = (err) => {
            if (done) return;
            done = true;
            if (watchId !== null) navigator.geolocation.clearWatch(watchId);
            clearTimeout(timer);
            if (best) {
                log('gps: finished with best accuracy', best.coords.accuracy);
                resolve(best);
            } else {
                reject(err || new Error('GPS timed out'));
            }
        };

        timer = setTimeout(() => {
            warn('gps: no fix received in time (permission prompt ignored or no signal)');
            finish(new Error('GPS timed out'));
        }, FIRST_FIX_WAIT_MS);

        watchId = navigator.geolocation.watchPosition(
            (pos) => {
                const { latitude, longitude, accuracy } = pos.coords;
                log('gps: fix', { latitude, longitude, accuracy });
                if (!best) {
                    clearTimeout(timer);
                    timer = setTimeout(() => {
                        log('gps: refine window ended');
                        finish();
                    }, REFINE_WAIT_MS);
                }
                if (!best || accuracy < best.coords.accuracy) {
                    best = pos;
                    onFix(pos);
                }
                if (accuracy <= TARGET_ACCURACY) finish();
            },
            (err) => {
                warn('gps: error', err.code, err.message, '(1=denied, 2=unavailable, 3=timeout)');
                if (err.code === 1) finish(err);
                else if (best) finish();
            },
            { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
        );
    });

const reverseLookup = async (lat, lng, accuracy, source) => {
    try {
        const data = await apiRequest('reverse', '/api/location/reverse', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ lat, lng, accuracy }),
        });
        return { ...data, source, accuracy };
    } catch (e) {
        warn('reverse: failed, using raw coordinates instead', e.message);
        const label = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
        return {
            ok: true,
            source,
            lat,
            lng,
            accuracy,
            address: label,
            short_address: label,
            city: '',
            country_code: '',
        };
    }
};

const PinIcon = () => (
    <svg viewBox="0 0 24 24" width="20" height="20">
        <path
            fill="currentColor"
            d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"
        />
    </svg>
);

const SuggestionList = ({ items, onPick }) => (
    <ul className="suggestions" role="listbox">
        {items.map((s) => (
            <li key={s.place_id} role="presentation">
                <button type="button" role="option" className="suggestion-item" onClick={() => onPick(s)}>
                    <span className="suggestion-icon" aria-hidden="true">
                        <PinIcon />
                    </span>
                    <span className="suggestion-text">
                        <strong>{s.short_address || s.address}</strong>
                        <span>{s.secondary || s.address}</span>
                    </span>
                </button>
            </li>
        ))}
        <li className="suggestions-attrib" role="presentation">
            Powered by OpenStreetMap
        </li>
    </ul>
);

const usePlaceSearch = (bias) => {
    const [text, setText] = useState('');
    const [suggestions, setSuggestions] = useState([]);
    const [place, setPlace] = useState(null);
    const [error, setError] = useState('');
    const boxRef = useRef(null);
    const timer = useRef(null);
    const seq = useRef(0);
    const pick = useRef(0);
    const session = useRef(newSession());
    const biasRef = useRef(bias);
    biasRef.current = bias;

    useEffect(() => () => clearTimeout(timer.current), []);

    const onChange = (e) => {
        const value = e.target.value;
        setText(value);
        setPlace(null);
        setError('');
        clearTimeout(timer.current);
        pick.current += 1;
        const mySeq = ++seq.current;

        if (value.trim().length < SEARCH_MIN_CHARS) {
            setSuggestions([]);
            return;
        }

        timer.current = setTimeout(async () => {
            try {
                const path = buildSearchUrl(value.trim(), session.current, biasRef.current);
                const data = await apiRequest('dropoff search', path);
                if (mySeq !== seq.current) return;
                setSuggestions(Array.isArray(data.results) ? data.results : []);
            } catch (err) {
                warn('dropoff search failed:', err.message);
                if (mySeq === seq.current) {
                    setSuggestions([]);
                    setError('Could not search right now. Please try again.');
                }
            }
        }, SEARCH_DEBOUNCE_MS);
    };

    const choose = async (s) => {
        clearTimeout(timer.current);
        seq.current += 1;
        const myPick = ++pick.current;
        setSuggestions([]);
        setError('');
        setText(s.short_address || s.address || '');

        const used = session.current;
        session.current = newSession();

        try {
            const qs = new URLSearchParams({ place_id: s.place_id, session: used });
            const data = await apiRequest('dropoff details', `/api/location/details?${qs.toString()}`);
            if (myPick !== pick.current) return;
            setPlace({ ...data, source: 'search', accuracy: null });
            setText(data.short_address || data.address || '');
        } catch (err) {
            warn('dropoff details failed:', err.message);
            if (myPick === pick.current) setError('Could not load that place. Try another search.');
        }
    };

    const clear = () => {
        clearTimeout(timer.current);
        seq.current += 1;
        pick.current += 1;
        setText('');
        setPlace(null);
        setError('');
        setSuggestions([]);
    };

    const closeSuggestions = () => setSuggestions([]);

    return { text, suggestions, place, error, boxRef, onChange, choose, clear, closeSuggestions };
};

const PreLoginLandingPage_Festive = () => {
    const [pickup, setPickup] = useState('');

    const [mode, setMode] = useState(PICKUP_OPTIONS[0]);
    const [open, setOpen] = useState(false);
    const [when, setWhen] = useState('');
    const dropdownRef = useRef(null);
    const pickupBoxRef = useRef(null);

    const [cityLabel, setCityLabel] = useState('');
    const [place, setPlace] = useState(null);
    const [locating, setLocating] = useState(false);
    const [locError, setLocError] = useState('');
    const [suggestions, setSuggestions] = useState([]);
    const dropoff = usePlaceSearch(place);

    const runRef = useRef(0);
    const pickRef = useRef(0);
    const manualRef = useRef(false);
    const searchTimer = useRef(null);
    const searchSeq = useRef(0);
    const sessionRef = useRef(newSession());

    useEffect(() => {
        document.title = 'Earn Money by Driving or Get a Ride Now | Vistaride India';
        log('mount: config', {
            API,
            origin: window.location.origin,
            isSecureContext: window.isSecureContext,
            hasGeolocation: 'geolocation' in navigator,
        });

        if (!window.isSecureContext) {
            warn('mount: page is not a secure context, browsers block precise GPS here. Use https or localhost.');
        }

        if (navigator.permissions && navigator.permissions.query) {
            navigator.permissions
                .query({ name: 'geolocation' })
                .then((status) => {
                    log('mount: geolocation permission =', status.state);
                    status.onchange = () => log('permission changed ->', status.state);
                })
                .catch((e) => warn('mount: permissions API failed', e));
        }

        fetch(`${API}/api/health`)
            .then((r) => r.text().then((t) => log('mount: health check', r.status, t)))
            .catch((e) => fail('mount: health check FAILED - backend unreachable or CORS blocked', e));

        handleLocate();
        return () => clearTimeout(searchTimer.current);
    }, []);

    useEffect(() => {
        const onDown = (e) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target)) setOpen(false);
            if (pickupBoxRef.current && !pickupBoxRef.current.contains(e.target)) setSuggestions([]);
            if (dropoff.boxRef.current && !dropoff.boxRef.current.contains(e.target)) dropoff.closeSuggestions();
        };
        const onKey = (e) => {
            if (e.key === 'Escape') {
                setOpen(false);
                setSuggestions([]);
                dropoff.closeSuggestions();
            }
        };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, []);

    const applyPlace = (data) => {
        log('applyPlace:', data);
        if (!isValidNumber(data.lat) || !isValidNumber(data.lng)) {
            fail('applyPlace: invalid coordinates, ignoring', data);
            return;
        }
        setPlace(data);
        if (data.source !== 'ip') setPickup(data.short_address || data.address || '');
        const c = cityText(data);
        if (c) setCityLabel(c);
    };

    const handleLocate = async () => {
        const runId = ++runRef.current;
        manualRef.current = false;
        log(`handleLocate: run #${runId} started`);
        setLocating(true);
        setLocError('');
        setSuggestions([]);

        const isCurrent = () => runId === runRef.current && !manualRef.current;

        const ipPromise = apiRequest('ip', '/api/location/ip')
            .then((d) => {
                if (runId === runRef.current) {
                    const c = cityText(d);
                    if (c) setCityLabel(c);
                }
                return d;
            })
            .catch((e) => {
                warn('ip lookup failed:', e.message);
                return null;
            });

        try {
            const best = await watchBestPosition((pos) => {
                if (!isCurrent()) return;
                const { latitude, longitude, accuracy } = pos.coords;
                setPlace({
                    ok: true,
                    source: 'gps',
                    lat: latitude,
                    lng: longitude,
                    accuracy,
                    address: 'Finding your address...',
                });
            });

            if (!isCurrent()) {
                log(`handleLocate: run #${runId} superseded, discarding GPS result`);
                return;
            }

            const { latitude, longitude, accuracy } = best.coords;
            const data = await reverseLookup(latitude, longitude, accuracy, 'gps');
            if (!isCurrent()) {
                log(`handleLocate: run #${runId} superseded after reverse, discarding`);
                return;
            }
            applyPlace(data);
            if (accuracy > ROUGH_ACCURACY) {
                setLocError(
                    `Your device gave a rough fix (about ${Math.round(accuracy)} m). Search your address to set the exact pickup spot.`
                );
            }
        } catch (gpsErr) {
            warn('handleLocate: GPS failed, trying IP fallback', gpsErr.message || gpsErr);
            const ipData = await ipPromise;
            if (!isCurrent()) return;
            if (ipData) {
                applyPlace({ ...ipData, source: 'ip' });
            } else {
                setLocError('Could not detect your location. Search your address to set the pickup.');
            }
        } finally {
            if (runId === runRef.current) setLocating(false);
            log(`handleLocate: run #${runId} finished`);
        }
    };

    const handlePickupChange = (e) => {
        const value = e.target.value;
        setPickup(value);
        setLocError('');
        clearTimeout(searchTimer.current);
        const seq = ++searchSeq.current;

        if (value.trim().length < SEARCH_MIN_CHARS) {
            setSuggestions([]);
            return;
        }

        searchTimer.current = setTimeout(async () => {
            try {
                const path = buildSearchUrl(value.trim(), sessionRef.current, place);
                const data = await apiRequest('search', path);
                if (seq !== searchSeq.current) return;
                setSuggestions(Array.isArray(data.results) ? data.results : []);
            } catch (err) {
                warn('search failed:', err.message);
                if (seq === searchSeq.current) {
                    setSuggestions([]);
                    setLocError('Could not search right now. Please try again.');
                }
            }
        }, SEARCH_DEBOUNCE_MS);
    };

    const clearPickup = () => {
        clearTimeout(searchTimer.current);
        searchSeq.current += 1;
        setPickup('');
        setSuggestions([]);
        setLocError('');
    };

    const pickSuggestion = async (s) => {
        log('suggestion: selected', s);
        manualRef.current = true;
        runRef.current += 1;
        searchSeq.current += 1;
        const pickId = ++pickRef.current;
        clearTimeout(searchTimer.current);
        setSuggestions([]);
        setLocating(false);
        setLocError('');
        setPickup(s.short_address || s.address || '');

        const session = sessionRef.current;
        sessionRef.current = newSession();

        try {
            const qs = new URLSearchParams({ place_id: s.place_id, session });
            const data = await apiRequest('details', `/api/location/details?${qs.toString()}`);
            if (pickId !== pickRef.current) {
                log(`suggestion: #${pickId} superseded, discarding`);
                return;
            }
            applyPlace({ ...data, source: 'search', accuracy: null });
        } catch (err) {
            warn('details failed:', err.message);
            if (pickId === pickRef.current) {
                setLocError('Could not load that place. Try another search.');
            }
        }
    };

    const choose = (option) => {
        log('dropdown: selected', option);
        setMode(option);
        setOpen(false);
    };

    const navigate = useNavigate();
    useEffect(() => {
        if (getSession()) {
            navigate('/go/home');
        }
    });

    return (
        <div className="prelandingbody">
            <SnowfallOverlay />
            <LandingPageHeader />

            <main className="hero">
                <section className="hero-left">
                    <div className="hero-city">
                        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                            <path
                                fill="currentColor"
                                d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"
                            />
                        </svg>
                        <span className="hero-city-name">{cityLabel}</span>
                        <button type="button" className="link-btn">Change city</button>
                    </div>

                    <h1 className="hero-title">Go anywhere</h1>

                    <div className="pickup-wrap" ref={dropdownRef}>
                        <button
                            type="button"
                            className="pill-select"
                            aria-haspopup="listbox"
                            aria-expanded={open}
                            onClick={() => setOpen((o) => !o)}
                        >
                            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
                                <path
                                    fill="currentColor"
                                    d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 5v5.2l4 2.4-.8 1.3L11 13V7h2z"
                                />
                            </svg>
                            <span>{mode}</span>
                            <svg
                                className={`chevron ${open ? 'up' : ''}`}
                                viewBox="0 0 24 24"
                                width="20"
                                height="20"
                                aria-hidden="true"
                            >
                                <path fill="currentColor" d="M7 10l5 5 5-5H7z" />
                            </svg>
                        </button>

                        {open && (
                            <ul className="dropdown" role="listbox">
                                {PICKUP_OPTIONS.map((opt) => (
                                    <li key={opt} role="presentation">
                                        <button
                                            type="button"
                                            role="option"
                                            aria-selected={mode === opt}
                                            className="dropdown-item"
                                            onClick={() => choose(opt)}
                                        >
                                            {opt}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>

                    {mode === 'Schedule later' && (
                        <input
                            type="datetime-local"
                            className="when-input"
                            value={when}
                            min={new Date().toISOString().slice(0, 16)}
                            onChange={(e) => setWhen(e.target.value)}
                            aria-label="Pickup date and time"
                        />
                    )}

                    <div className="route-box">
                        <span className="route-line" aria-hidden="true" />

                        <div className="route-input" ref={pickupBoxRef}>
                            <span className="dot" aria-hidden="true" />
                            <input
                                type="text"
                                placeholder="Pickup location"
                                value={pickup}
                                onChange={handlePickupChange}
                                autoComplete="off"
                            />
                            {pickup && (
                                <button
                                    type="button"
                                    className="clear-btn"
                                    onClick={clearPickup}
                                    aria-label="Clear pickup location"
                                    title="Clear"
                                >
                                    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                                        <path
                                            fill="currentColor"
                                            d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.3 12.9-1.4 1.4-2.9-2.9-2.9 2.9-1.4-1.4 2.9-2.9-2.9-2.9 1.4-1.4 2.9 2.9 2.9-2.9 1.4 1.4-2.9 2.9 2.9 2.9z"
                                        />
                                    </svg>
                                </button>
                            )}
                            <button
                                type="button"
                                className={`locate-btn ${locating ? 'busy' : ''}`}
                                onClick={handleLocate}
                                disabled={locating}
                                aria-label="Use my current location"
                                title="Use my current location"
                            >
                                <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
                                    <path fill="currentColor" d="M3 11l18-8-8 18-2-8-8-2z" />
                                </svg>
                            </button>

                            {suggestions.length > 0 && (
                                <ul className="suggestions" role="listbox">
                                    {suggestions.map((s) => (
                                        <li key={s.place_id} role="presentation">
                                            <button
                                                type="button"
                                                role="option"
                                                className="suggestion-item"
                                                onClick={() => pickSuggestion(s)}
                                            >
                                                <span className="suggestion-icon" aria-hidden="true">
                                                    <svg viewBox="0 0 24 24" width="20" height="20">
                                                        <path
                                                            fill="currentColor"
                                                            d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"
                                                        />
                                                    </svg>
                                                </span>
                                                <span className="suggestion-text">
                                                    <strong>{s.short_address || s.address}</strong>
                                                    <span>{s.secondary || s.address}</span>
                                                </span>
                                            </button>
                                        </li>
                                    ))}
                                    <li className="suggestions-attrib" role="presentation">
                                        Powered by OpenStreetMap
                                    </li>
                                </ul>
                            )}
                        </div>

                        <div className="route-input" ref={dropoff.boxRef}>
                            <span className="square" aria-hidden="true" />
                            <input
                                type="text"
                                placeholder="Dropoff location"
                                value={dropoff.text}
                                onChange={dropoff.onChange}
                                autoComplete="off"
                            />
                            {dropoff.text && (
                                <button
                                    type="button"
                                    className="clear-btn"
                                    onClick={dropoff.clear}
                                    aria-label="Clear dropoff location"
                                    title="Clear"
                                >
                                    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                                        <path
                                            fill="currentColor"
                                            d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.3 12.9-1.4 1.4-2.9-2.9-2.9 2.9-1.4-1.4 2.9-2.9-2.9-2.9 1.4-1.4 2.9 2.9 2.9-2.9 1.4 1.4-2.9 2.9 2.9 2.9z"
                                        />
                                    </svg>
                                </button>
                            )}
                            {dropoff.suggestions.length > 0 && (
                                <SuggestionList items={dropoff.suggestions} onPick={dropoff.choose} />
                            )}
                        </div>
                    </div>

                    {locError && <p className="loc-msg" role="status">{locError}</p>}
                    {dropoff.error && <p className="loc-msg" role="status">{dropoff.error}</p>}

                    <div className="hero-actions">
                        <button type="button" className="btn-white">See prices</button>
                        <a href="/auth/login" className="text-link">Log in to check your activity</a>
                    </div>
                </section>

                <section className="hero-right" aria-hidden="true">
                    <div className="collage-col col-left">
                        {COLLAGE.left.map((src, i) => (
                            <img key={i} src={src} alt="" className={`collage-img l${i + 1}`} />
                        ))}
                    </div>
                    <div className="collage-col col-right">
                        {COLLAGE.right.map((src, i) => (
                            <img key={i} src={src} alt="" className={`collage-img r${i + 1}`} />
                        ))}
                    </div>

                    <div className="travel-card">
                        <span>Ready to travel?</span>
                        <button type="button" className="btn-white">Schedule ahead</button>
                    </div>
                </section>
            </main>

            <div className="slidingdesignlandingpage">
                <div className="imgsectionlanding">
                    <img src="https://tb-static.uber.com/prod/udam-assets/f614283b-4cc9-41ab-b7d7-69e7a5bc16be.gif" alt="" />
                </div>
            </div>
            <RequestRide_Section />
            <Morewwaystosevistaride />
        </div>
    );
};

export default PreLoginLandingPage_Festive;