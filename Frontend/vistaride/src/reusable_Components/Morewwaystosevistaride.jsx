import React, { useEffect, useRef, useState } from 'react';

const getPerView = () => {
    if (typeof window === 'undefined') return 3;
    if (window.matchMedia('(max-width: 640px)').matches) return 1;
    if (window.matchMedia('(max-width: 960px)').matches) return 2;
    return 3;
};

const SWIPE_THRESHOLD = 50;

const Morewwaystosevistaride = () => {
    const REQUEST_RIDE = [
        'https://cn-geo1.uber.com/image-proc/crop/resizecrop/udam/format=auto/width=450/height=300/srcb64=aHR0cHM6Ly90Yi1zdGF0aWMudWJlci5jb20vcHJvZC91ZGFtLWFzc2V0cy9mNDg2NmZiNy05NjgyLTQwYjUtODliOC03ZTc4NTA4YTIwZjAucG5n',
        'https://cn-geo1.uber.com/image-proc/crop/resizecrop/udam/format=auto/width=450/height=300/srcb64=aHR0cHM6Ly90Yi1zdGF0aWMudWJlci5jb20vcHJvZC91ZGFtLWFzc2V0cy82NGM5NTk2ZS0wZGE0LTQwMzUtOTY3NS02MmViODcyOTc2MGUucG5n',
        'https://cn-geo1.uber.com/image-proc/crop/resizecrop/udam/format=auto/width=450/height=300/srcb64=aHR0cHM6Ly90Yi1zdGF0aWMudWJlci5jb20vcHJvZC91ZGFtLWFzc2V0cy9iNzY5YjZlYy05MDgwLTQxM2UtOWRiYS1hZGNmNTZmOWJmMDkucG5n'
    ];
    const REQUEST_RIDE_HEADER = [
        'Plan your trip in advance',
        'Ride in style',
        'Send items within the day'
    ];
    const REQUEST_RIDE_body = [
        'Book your ride up to 90 days ahead by choosing Reserve on Uber.com or in the app.',
        "Travel in high-end vehicles with our top-rated drivers.",
        "Get same-day local delivery of forgotten keys, care packages, and much more."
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
                <h2 id="rr-heading" className="rr-title">More ways to use Uber</h2>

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
            </div>
        </section>
    );
};

export default Morewwaystosevistaride;