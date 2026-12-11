import React from 'react'

const ExploreSectionLandingPage = () => {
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
  return (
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
  )
}

export default ExploreSectionLandingPage
