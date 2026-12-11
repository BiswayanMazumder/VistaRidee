import React, { useEffect, useRef, useState } from 'react';

const getPerView = () => {
    if (typeof window === 'undefined') return 3;
    if (window.matchMedia('(max-width: 640px)').matches) return 1;
    if (window.matchMedia('(max-width: 960px)').matches) return 2;
    return 3;
};

const SWIPE_THRESHOLD = 50;

const RequestRide_Section = () => {
    const REQUEST_RIDE = [
        'https://cn-geo1.uber.com/image-proc/crop/resizecrop/udam/format=auto/width=443/height=249/srcb64=aHR0cHM6Ly90Yi1zdGF0aWMudWJlci5jb20vcHJvZC91ZGFtLWFzc2V0cy80OTI0NDgyZi00M2IyLTRkMTMtODg1OC1lYzVhODc0ZTIyNmIucG5n',
        'https://cn-geo1.uber.com/image-proc/crop/resizecrop/udam/format=auto/width=443/height=249/srcb64=aHR0cHM6Ly90Yi1zdGF0aWMudWJlci5jb20vcHJvZC91ZGFtLWFzc2V0cy9hNDZlNjBmYS00MzQ1LTQ0NTUtYTNjZC04NmEyMjk4MmMxOTIucG5n',
        'https://cn-geo1.uber.com/image-proc/crop/resizecrop/udam/format=auto/width=443/height=249/srcb64=aHR0cHM6Ly90Yi1zdGF0aWMudWJlci5jb20vcHJvZC91ZGFtLWFzc2V0cy9jYTQyYmZjNC1lMjhhLTRhZWEtYTE2YS1lMWYwNjQ3MGZhY2UucG5n',
        'https://cn-geo1.uber.com/image-proc/crop/resizecrop/udam/format=auto/width=443/height=249/srcb64=aHR0cHM6Ly90Yi1zdGF0aWMudWJlci5jb20vcHJvZC91ZGFtLWFzc2V0cy81NzdhYmI0Yi0wMjVlLTRmMWEtOTY0YS1kMGFkMmFmMjVhYmQucG5n',
        'https://cn-geo1.uber.com/image-proc/crop/resizecrop/udam/format=auto/width=443/height=249/srcb64=aHR0cHM6Ly90Yi1zdGF0aWMudWJlci5jb20vcHJvZC91ZGFtLWFzc2V0cy9iY2MzNjZjMi0yOTU0LTQ4NTktOTA3Ni0wNjhhYmE4MGNiZGEucG5n',
    ];
    const REQUEST_RIDE_HEADER = [
        'Get started',
        'Get matched with a driver',
        'Meet your driver',
        'Enjoy the ride',
        'Rate and tip',
    ];
    const REQUEST_RIDE_body = [
        'Enter your destination on Vistaride.com or in the Vistaride app. Choose a ride and confirm.',
        "A nearby driver accepts your request. You'll be notified when they're close.",
        "Verify your driver's name, vehicle details and your destination, then enter the vehicle.",
        'Your driver has turn-by-turn directions for the fastest route.',
        'Please leave feedback about your trip, and you’ll also be able to tip your driver.',
    ];

    const [perView, setPerView] = useState(getPerView);
    const [page, setPage] = useState(0);
    const touchStartX = useRef(null);

    const total = REQUEST_RIDE.length;
    const totalPages = Math.ceil(total / perView);

    useEffect(() => {
        const onResize = () => setPerView(getPerView());
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);

    // keep the page valid when the screen size changes
    useEffect(() => {
        setPage((p) => Math.min(p, totalPages - 1));
    }, [totalPages]);

    const goPrev = () => setPage((p) => Math.max(p - 1, 0));
    const goNext = () => setPage((p) => Math.min(p + 1, totalPages - 1));

    const onTouchStart = (e) => {
        touchStartX.current = e.touches[0].clientX;
    };
    const onTouchEnd = (e) => {
        if (touchStartX.current === null) return;
        const diff = e.changedTouches[0].clientX - touchStartX.current;
        touchStartX.current = null;
        if (diff <= -SWIPE_THRESHOLD) goNext();
        if (diff >= SWIPE_THRESHOLD) goPrev();
    };
    const onKeyDown = (e) => {
        if (e.key === 'ArrowLeft') goPrev();
        if (e.key === 'ArrowRight') goNext();
    };

    return (
        <section className="rr" aria-labelledby="rr-heading">
            <div className="rr-inner">
                <h2 id="rr-heading" className="rr-title">How to request a ride</h2>

                <div
                    className="rr-viewport"
                    onTouchStart={onTouchStart}
                    onTouchEnd={onTouchEnd}
                    onKeyDown={onKeyDown}
                    role="region"
                    aria-roledescription="carousel"
                    aria-label="Steps to request a ride"
                    tabIndex={0}
                >
                    <ul className="rr-track" style={{ transform: `translateX(-${page * 100}%)` }}>
                        {REQUEST_RIDE.map((src, i) => {
                            const visible = i >= page * perView && i < (page + 1) * perView;
                            return (
                                <li
                                    key={REQUEST_RIDE_HEADER[i]}
                                    className="rr-card"
                                    style={{ flexBasis: `${100 / perView}%` }}
                                    aria-hidden={!visible}
                                >
                                    <img className="rr-img" src={src} alt="" loading="lazy" />
                                    <h3 className="rr-card-title">{REQUEST_RIDE_HEADER[i]}</h3>
                                    <p className="rr-card-text">{REQUEST_RIDE_body[i]}</p>
                                </li>
                            );
                        })}
                    </ul>
                </div>

                <div className="rr-controls">
                    <span className="rr-count" aria-live="polite">{page + 1}/{totalPages}</span>
                    <button
                        type="button"
                        className="rr-btn"
                        onClick={goPrev}
                        disabled={page === 0}
                        aria-label="Previous steps"
                    >
                        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                            <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                    </button>
                    <button
                        type="button"
                        className="rr-btn"
                        onClick={goNext}
                        disabled={page === totalPages - 1}
                        aria-label="Next steps"
                    >
                        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                            <path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                    </button>
                </div>
            </div>
        </section>
    );
};

export default RequestRide_Section;