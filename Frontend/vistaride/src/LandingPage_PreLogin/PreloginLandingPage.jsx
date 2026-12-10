import React, { useEffect, useRef, useState } from 'react';
import { MapContainer, TileLayer, Marker, Circle, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './PreloginLandingPage.css';
import LandingPageHeader from '../reusable_Components/LandingPageHeader';

const API =
    (typeof process !== 'undefined' && process.env && process.env.REACT_APP_API_URL) ||
    'http://localhost:5000';

const DEBUG = true;
const FETCH_WAIT_MS = 12000;
const FIRST_FIX_WAIT_MS = 30000;
const REFINE_WAIT_MS = 15000;
const TARGET_ACCURACY = 30;
const ROUGH_ACCURACY = 100;
const SEARCH_DEBOUNCE_MS = 600;
const SEARCH_MIN_CHARS = 4;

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

const SOURCE_LABEL = {
    gps: 'You are here',
    manual: 'Pickup pin',
    search: 'Selected location',
    ip: 'Approximate location',
};

const RIDE_IMG =
    'https://mobile-content.uber.com/launch-experience/nava-icons-may-2026/light-mode/Sedan-160-temp.png';
const RESERVE_IMG =
    'https://cn-geo1.uber.com/static/mobile-content/launch-experience/nava-icons-may-2026/light-mode/Calendar-351-temp.png';
const INTERCITY_IMG = 'https://mobile-content.uber.com/launch-experience/intercity.png';
const PARCEL_IMG = 'https://cn-geo1.uber.com/static/mobile-content/Courier.png';

const EXPLORE_CARDS = [
    {
        id: 'ride',
        title: 'Ride',
        text: 'Go anywhere with Vistaride. Request a ride, hop in, and go.',
        image: RIDE_IMG,
        href: '/ride',
        alt: 'White sedan',
    },
    {
        id: 'reserve',
        title: 'Reserve',
        text: 'Reserve your ride in advance so you can relax on the day of your trip.',
        image: RESERVE_IMG,
        href: '/reserve',
        alt: 'Calendar with a confirmed date',
    },
    {
        id: 'intercity',
        title: 'Intercity',
        text: 'Get convenient, affordable outstation cabs anytime at your door.',
        image: INTERCITY_IMG,
        href: '/intercity',
        alt: 'Traveller with a suitcase beside a car',
    },
    {
        id: 'parcel',
        title: 'Parcel',
        text: 'Vistaride makes same-day item delivery easier than ever.',
        image: PARCEL_IMG,
        href: '/parcel',
        alt: 'Courier carrying a parcel',
    },
    {
        id: 'airport',
        title: 'Airport',
        text: 'Request a ride to or from the airport with room for your luggage.',
        image: 'https://tb-static.uber.com/prod/uber-static/airport-nava-tile.png',
        href: '/airport',
        alt: 'Two suitcases',
    },
    {
        id: 'seniors',
        title: 'Seniors',
        text: 'Request a ride with extra assistance, from your door to your destination.',
        image: 'https://cn-geo1.uber.com/static/mobile-content/launch-experience/nava-icons-may-2026/light-mode/PersonSenior-251-temp.png',
        href: '/seniors',
        alt: 'Senior woman walking with a bag',
    },
];

const youIcon = L.divIcon({
    className: 'you-marker',
    html: '<span></span>',
    iconSize: [22, 22],
    iconAnchor: [11, 11],
});

const cityText = (d) =>
    d && d.city ? `${d.city}, ${d.country_code || ''}`.replace(/, $/, '') : '';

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

const Recenter = ({ position }) => {
    const map = useMap();
    useEffect(() => {
        log('map: recentering', position);
        map.setView(position, Math.max(map.getZoom(), 16));
    }, [map, position]);
    return null;
};

const ClickToPin = ({ onPick }) => {
    useMapEvents({
        click: (e) => {
            log('map: clicked', e.latlng);
            onPick(e.latlng.lat, e.latlng.lng);
        },
    });
    return null;
};

const ExploreSection = () => (
    <section className="explore" aria-labelledby="explore-heading">
        <h2 id="explore-heading" className="explore-title">
            Explore what you can do with Vistaride
        </h2>
        <ul className="explore-grid">
            {EXPLORE_CARDS.map((card) => (
                <li key={card.id} className="explore-card">
                    <div className="explore-card-body">
                        <h3 className="explore-card-title">{card.title}</h3>
                        <p className="explore-card-text">{card.text}</p>
                        <a href={card.href} className="explore-btn">
                            Details
                        </a>
                    </div>
                    <div className="explore-card-media">
                        <img src={card.image} alt={card.alt} loading="lazy" />
                    </div>
                </li>
            ))}
        </ul>
    </section>
);

const PreloginLandingPage = () => {
    const [pickup, setPickup] = useState('');
    const [dropoff, setDropoff] = useState('');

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

    const runRef = useRef(0);
    const pinRef = useRef(0);
    const manualRef = useRef(false);
    const searchTimer = useRef(null);
    const searchSeq = useRef(0);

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
        };
        const onKey = (e) => {
            if (e.key === 'Escape') {
                setOpen(false);
                setSuggestions([]);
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
        if (
            typeof data.lat !== 'number' ||
            typeof data.lng !== 'number' ||
            Number.isNaN(data.lat) ||
            Number.isNaN(data.lng)
        ) {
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
                    `Your device gave a rough fix (about ${Math.round(accuracy)} m). Drag the pin or search your address to set the exact pickup spot.`
                );
            }
        } catch (gpsErr) {
            warn('handleLocate: GPS failed, trying IP fallback', gpsErr.message || gpsErr);
            const ipData = await ipPromise;
            if (!isCurrent()) return;
            if (ipData) {
                applyPlace({ ...ipData, source: 'ip' });
                setLocError(
                    'Showing your approximate location. Allow location access, or search your address / drag the pin for an exact pickup.'
                );
            } else {
                setLocError('Could not detect your location. Search your address to set the pickup.');
            }
        } finally {
            if (runId === runRef.current) setLocating(false);
            log(`handleLocate: run #${runId} finished`);
        }
    };

    const movePin = async (lat, lng) => {
        manualRef.current = true;
        runRef.current += 1;
        const pinId = ++pinRef.current;
        log(`movePin: #${pinId}`, { lat, lng });
        setLocating(false);
        setLocError('');
        setSuggestions([]);
        setPlace({ ok: true, source: 'manual', lat, lng, accuracy: null, address: 'Finding address...' });
        const data = await reverseLookup(lat, lng, null, 'manual');
        if (pinId !== pinRef.current) {
            log(`movePin: #${pinId} superseded, discarding`);
            return;
        }
        applyPlace(data);
    };

    const handlePickupChange = (e) => {
        const value = e.target.value;
        setPickup(value);
        clearTimeout(searchTimer.current);
        const seq = ++searchSeq.current;

        if (value.trim().length < SEARCH_MIN_CHARS) {
            setSuggestions([]);
            return;
        }

        searchTimer.current = setTimeout(async () => {
            try {
                const qs = new URLSearchParams({ q: value.trim() });
                if (place) {
                    qs.set('lat', place.lat);
                    qs.set('lng', place.lng);
                }
                const data = await apiRequest('search', `/api/location/search?${qs.toString()}`);
                if (seq !== searchSeq.current) return;
                setSuggestions(data.results || []);
            } catch (err) {
                warn('search failed:', err.message);
                if (seq === searchSeq.current) setSuggestions([]);
            }
        }, SEARCH_DEBOUNCE_MS);
    };

    const pickSuggestion = (s) => {
        log('suggestion: selected', s);
        manualRef.current = true;
        runRef.current += 1;
        pinRef.current += 1;
        searchSeq.current += 1;
        clearTimeout(searchTimer.current);
        setSuggestions([]);
        setLocating(false);
        setLocError('');
        applyPlace({ ...s, ok: true, source: 'search', accuracy: null });
    };

    const choose = (option) => {
        log('dropdown: selected', option);
        setMode(option);
        setOpen(false);
    };

    return (
        <div className="prelandingbody">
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
                                    {suggestions.map((s, i) => (
                                        <li key={`${s.lat}-${s.lng}-${i}`} role="presentation">
                                            <button
                                                type="button"
                                                role="option"
                                                className="suggestion-item"
                                                onClick={() => pickSuggestion(s)}
                                            >
                                                <strong>{s.short_address || s.address}</strong>
                                                <span>{s.address}</span>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>

                        <label className="route-input">
                            <span className="square" aria-hidden="true" />
                            <input
                                type="text"
                                placeholder="Dropoff location"
                                value={dropoff}
                                onChange={(e) => setDropoff(e.target.value)}
                            />
                        </label>
                    </div>

                    {locError && <p className="loc-msg" role="status">{locError}</p>}

                    <div className="hero-actions">
                        <button type="button" className="btn-white">See prices</button>
                        <a href="/login" className="text-link">Log in to check your activity</a>
                    </div>

                    {place && (
                        <div className="map-card">
                            <MapContainer
                                center={[place.lat, place.lng]}
                                zoom={17}
                                scrollWheelZoom={false}
                                className="map"
                            >
                                <TileLayer
                                    attribution="&copy; OpenStreetMap contributors"
                                    url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                                />
                                <Recenter position={[place.lat, place.lng]} />
                                <ClickToPin onPick={movePin} />
                                {place.accuracy && (
                                    <Circle
                                        center={[place.lat, place.lng]}
                                        radius={Math.min(place.accuracy, 5000)}
                                        pathOptions={{ color: '#276ef1', weight: 1, fillOpacity: 0.12 }}
                                    />
                                )}
                                <Marker
                                    position={[place.lat, place.lng]}
                                    icon={youIcon}
                                    draggable
                                    eventHandlers={{
                                        dragend: (e) => {
                                            const ll = e.target.getLatLng();
                                            movePin(ll.lat, ll.lng);
                                        },
                                    }}
                                />
                            </MapContainer>
                            <div className="map-caption">
                                <strong>
                                    {SOURCE_LABEL[place.source] || 'Pickup'}
                                    {place.source === 'gps' && place.accuracy
                                        ? ` (accuracy about ${Math.round(place.accuracy)} m)`
                                        : ''}
                                </strong>
                                <span>{place.address}</span>
                                <span className="map-hint">Drag the pin or tap the map to fine-tune your pickup spot.</span>
                            </div>
                        </div>
                    )}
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

            <ExploreSection />
        </div>
    );
};

export default PreloginLandingPage;