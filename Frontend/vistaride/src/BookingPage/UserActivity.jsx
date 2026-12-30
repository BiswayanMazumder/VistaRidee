import React, { Suspense, lazy, useEffect, useRef, useState } from 'react'
import BookingPageHeader from './BookingPageHeader'
import { PageSkeleton } from './Skeletons'
import HelpCenter from './HelpCenter'

const TripHistory = lazy(() => import('./TripHistory'))

const WinterSnowfall = ({ active, burstSignal }) => {
  const canvasRef = useRef(null)
  const windRef = useRef(0)
  const targetWindRef = useRef(0)
  const burstsRef = useRef([])

  useEffect(() => {
    if (!burstSignal || !active) return
    const { x, y } = burstSignal
    for (let i = 0; i < 14; i += 1) {
      const angle = (Math.PI * 2 * i) / 14 + Math.random() * 0.4
      const speed = 1.2 + Math.random() * 2.4
      burstsRef.current.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 0.8, r: 1.5 + Math.random() * 2.2, alpha: 0.95 })
    }
  }, [burstSignal, active])

  useEffect(() => {
    if (!active) return undefined
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined
    const canvas = canvasRef.current
    if (!canvas) return undefined
    const ctx = canvas.getContext('2d')
    let rafId = null
    let width = (canvas.width = window.innerWidth)
    let height = (canvas.height = window.innerHeight)

    const count = Math.min(55, Math.max(26, Math.floor(width / 28)))
    const flakes = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: 1.2 + Math.random() * 2.4,
      vy: 0.45 + Math.random() * 0.85,
      sway: Math.random() * Math.PI * 2,
      swaySpeed: 0.008 + Math.random() * 0.015,
      alpha: 0.35 + Math.random() * 0.5,
    }))

    const onResize = () => {
      width = canvas.width = window.innerWidth
      height = canvas.height = window.innerHeight
    }

    const onMouseMove = (e) => {
      targetWindRef.current = (e.clientX / Math.max(width, 1) - 0.5) * 1.4
    }

    window.addEventListener('resize', onResize)
    window.addEventListener('mousemove', onMouseMove, { passive: true })

    const dot = (x, y, r, color) => {
      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.fillStyle = color
      ctx.fill()
    }

    const render = () => {
      ctx.clearRect(0, 0, width, height)
      windRef.current += (targetWindRef.current - windRef.current) * 0.04

      flakes.forEach((f) => {
        f.sway += f.swaySpeed
        f.x += Math.sin(f.sway) * 0.45 + windRef.current
        f.y += f.vy
        if (f.y > height + 6) {
          f.y = -6
          f.x = Math.random() * width
        }
        if (f.x > width + 6) f.x = -6
        if (f.x < -6) f.x = width + 6
        dot(f.x, f.y, f.r, `rgba(186, 224, 255, ${f.alpha})`)
      })

      const bursts = burstsRef.current
      for (let i = bursts.length - 1; i >= 0; i -= 1) {
        const b = bursts[i]
        b.x += b.vx
        b.y += b.vy
        b.vy += 0.06
        b.alpha -= 0.028
        if (b.alpha <= 0) bursts.splice(i, 1)
        else dot(b.x, b.y, b.r, `rgba(224, 242, 254, ${b.alpha})`)
      }

      rafId = requestAnimationFrame(render)
    }

    rafId = requestAnimationFrame(render)

    return () => {
      cancelAnimationFrame(rafId)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('mousemove', onMouseMove)
    }
  }, [active])

  if (!active) return null
  return <canvas ref={canvasRef} className="vr-snow-canvas" aria-hidden="true" />
}

const UserActivity = () => {
  const [snowBurst, setSnowBurst] = useState(null)

  const triggerSnowBurst = (e) => {
    const rect = e.currentTarget.getBoundingClientRect()
    setSnowBurst({
      x: e.clientX || rect.left + rect.width / 2,
      y: e.clientY || rect.top + rect.height / 2,
      id: Date.now(),
    })
  }
  useEffect(()=>{
    document.title='Check user activity and trips'
  })
  return (
    <div>
      <WinterSnowfall active burstSignal={snowBurst} />
      <BookingPageHeader />
      <Suspense fallback={<PageSkeleton />}>
        <TripHistory onSelect={triggerSnowBurst} />
      </Suspense>
      <HelpCenter />
    </div>
  )
}

export default UserActivity