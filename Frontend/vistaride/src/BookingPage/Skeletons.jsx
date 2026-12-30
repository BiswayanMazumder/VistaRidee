import React from 'react'
import './TripHistory.css'

export const CardSkeletons = ({ count }) =>
  Array.from({ length: count }, (_, i) => <div key={i} className="th-sk th-sk-card" aria-hidden="true" />)

export const MapSkeleton = () => <div className="th-sk th-sk-block" aria-hidden="true" />

export const DetailSkeleton = () => (
  <section className="th-detail" aria-hidden="true">
    <div className="th-sk th-sk-line" />
    <div className="th-sk th-sk-line" />
    <div className="th-columns">
      <div>
        <MapSkeleton />
        <CardSkeletons count={2} />
      </div>
      <div>
        <MapSkeleton />
        <CardSkeletons count={2} />
      </div>
    </div>
  </section>
)

export const PageSkeleton = () => (
  <main className="th" role="status" aria-label="Loading your trips">
    <div className="th-bar">
      <div className="th-sk th-sk-line" />
    </div>
    <div className="th-body">
      <aside>
        <CardSkeletons count={5} />
      </aside>
      <DetailSkeleton />
    </div>
  </main>
)