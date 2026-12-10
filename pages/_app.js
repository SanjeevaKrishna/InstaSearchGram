import { useEffect, useRef } from 'react'
import Link from 'next/link'
import '../styles/globals.css'
import Head from 'next/head'
import Script from 'next/script'
import { useRouter } from 'next/router'
import Navbar from '../components/Navbar'
import BottomNav from '../components/BottomNav'
import Footer from '../components/Footer'

export default function App({ Component, pageProps }) {
  const router = useRouter()
  const isAdmin = router.pathname.startsWith('/admin')
  const trackerRef = useRef({
    activePath: null,
    visibleSince: null,
    accumulatedMs: 0,
    interacted: false,
    humanSent: false,
    lastSentViewKey: '',
  })

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (router.pathname.startsWith('/admin') || router.pathname.startsWith('/api')) return

    const t = trackerRef.current

    const getBotHint = () => {
      try {
        if (navigator.webdriver) return true
        if (!window.screen || window.screen.width === 0 || window.screen.height === 0) return true
      } catch {}
      return false
    }

    const getDevice = () => (window.innerWidth <= 768 ? 'mobile' : 'desktop')

    const sendVisitPayload = (payload, useBeacon = false) => {
      try {
        const json = JSON.stringify(payload)
        if (useBeacon && typeof navigator !== 'undefined' && navigator.sendBeacon) {
          const blob = new Blob([json], { type: 'application/json' })
          if (navigator.sendBeacon('/api/visit', blob)) return
        }
        fetch('/api/visit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: json,
          keepalive: useBeacon,
        }).catch(() => {})
      } catch {}
    }

    const collectDeltaSec = () => {
      let ms = t.accumulatedMs
      if (t.visibleSince && !document.hidden) {
        ms += Date.now() - t.visibleSince
      }
      t.accumulatedMs = 0
      t.visibleSince = document.hidden ? null : Date.now()
      return Math.max(0, Math.round(ms / 1000))
    }

    const flushPageTime = (eventName = 'ping', useBeacon = false) => {
      if (!t.activePath) return
      const deltaSec = collectDeltaSec()
      if (deltaSec <= 0 && !(t.interacted && !t.humanSent)) return
      if (t.interacted) t.humanSent = true
      sendVisitPayload(
        {
          event: eventName,
          path: t.activePath,
          deltaSec,
          interacted: t.interacted,
          isBotHint: getBotHint(),
          device: getDevice(),
        },
        useBeacon
      )
    }

    const onInteract = () => {
      if (!t.interacted) {
        t.interacted = true
        if (!t.humanSent && t.activePath) {
          t.humanSent = true
          const deltaSec = collectDeltaSec()
          sendVisitPayload({
            event: 'ping',
            path: t.activePath,
            deltaSec,
            interacted: true,
            isBotHint: getBotHint(),
            device: getDevice(),
          })
        }
      }
    }

    const onVisibilityChange = () => {
      if (document.hidden) {
        flushPageTime('leave', true)
      } else {
        t.visibleSince = Date.now()
      }
    }

    const onPageHide = () => {
      flushPageTime('leave', true)
    }

    const interactEvents = ['pointerdown', 'touchstart', 'keydown', 'scroll', 'wheel', 'mousemove']
    interactEvents.forEach(ev => window.addEventListener(ev, onInteract, { passive: true }))
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', onPageHide)

    const heartbeat = setInterval(() => {
      if (!document.hidden && t.activePath) {
        flushPageTime('ping', false)
      }
    }, 20000)

    return () => {
      interactEvents.forEach(ev => window.removeEventListener(ev, onInteract))
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', onPageHide)
      clearInterval(heartbeat)
    }
  }, [router.pathname])

  useEffect(() => {
    if (typeof window === 'undefined' || !router.isReady) return
    if (router.pathname.startsWith('/admin') || router.pathname.startsWith('/api')) return

    const cleanPath = (router.asPath.split('?')[0].split('#')[0] || '/').trim() || '/'
    const t = trackerRef.current

    // Flush dwell time for previous page on route navigation
    if (t.activePath && t.activePath !== cleanPath) {
      let ms = t.accumulatedMs
      if (t.visibleSince && !document.hidden) ms += Date.now() - t.visibleSince
      const deltaSec = Math.max(0, Math.round(ms / 1000))
      if (deltaSec > 0 || (t.interacted && !t.humanSent)) {
        if (t.interacted) t.humanSent = true
        try {
          const blob = new Blob([
            JSON.stringify({
              event: 'leave',
              path: t.activePath,
              deltaSec,
              interacted: t.interacted,
              isBotHint: Boolean(navigator.webdriver),
              device: window.innerWidth <= 768 ? 'mobile' : 'desktop',
            }),
          ], { type: 'application/json' })
          if (!navigator.sendBeacon || !navigator.sendBeacon('/api/visit', blob)) {
            fetch('/api/visit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: blob, keepalive: true }).catch(() => {})
          }
        } catch {}
      }
      t.accumulatedMs = 0
    }

    t.activePath = cleanPath
    t.visibleSince = document.hidden ? null : Date.now()

    const timer = setTimeout(() => {
      const now = Date.now()
      if (t.lastSentViewKey === cleanPath && now - (t.lastSentViewAt || 0) < 2000) return
      t.lastSentViewKey = cleanPath
      t.lastSentViewAt = now
      if (t.interacted) t.humanSent = true
      fetch('/api/visit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'view',
          path: cleanPath,
          referrer: document.referrer || '',
          interacted: t.interacted,
          isBotHint: Boolean(navigator.webdriver || !window.screen || window.screen.width === 0),
          device: window.innerWidth <= 768 ? 'mobile' : 'desktop',
        }),
      }).catch(() => {})
    }, 450)

    // Confirm human dwell after 12s visible stay even if user reads without scrolling (filters out 3-5s headless bots)
    const dwellTimer = setTimeout(() => {
      if (!document.hidden && t.activePath === cleanPath && !t.humanSent) {
        let ms = t.accumulatedMs
        if (t.visibleSince) ms += Date.now() - t.visibleSince
        const deltaSec = Math.max(12, Math.round(ms / 1000))
        t.accumulatedMs = 0
        t.visibleSince = Date.now()
        t.humanSent = true
        fetch('/api/visit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event: 'ping',
            path: cleanPath,
            deltaSec,
            interacted: t.interacted,
            isBotHint: Boolean(navigator.webdriver || !window.screen || window.screen.width === 0),
            device: window.innerWidth <= 768 ? 'mobile' : 'desktop',
          }),
        }).catch(() => {})
      }
    }, 12000)

    return () => {
      clearTimeout(timer)
      clearTimeout(dwellTimer)
    }
  }, [router.isReady, router.asPath, router.pathname])

  // Calculate canonical URL dynamically without query parameters
  const canonicalPath = router.asPath.split('?')[0].replace(/\/+$/, '')
  const canonicalUrl = `https://spialr.com${canonicalPath === '' ? '' : canonicalPath}`

  return (
    <>
      <Script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-3089879645930958"
        crossOrigin="anonymous"
        strategy="afterInteractive"
      />
      <Head>
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="icon" href="/favicon.png" type="image/png" />
        <link rel="shortcut icon" href="/favicon.ico" />
        <link rel="apple-touch-icon" href="/favicon.png" />
        
        {/* Canonical Link */}
        <link rel="canonical" href={canonicalUrl} key="canonical" />
        
        {/* Primary Meta Tags */}
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta charSet="utf-8" />
        
        {/* Open Graph / Facebook */}
        <meta property="og:type" content="website" />
        <meta property="og:url" content={canonicalUrl} key="og:url" />
        <meta property="og:site_name" content="Spialr" />
        <meta property="og:image" content="https://spialr.com/og-image.jpg" />
        
        {/* Twitter */}
        <meta property="twitter:card" content="summary_large_image" />
        <meta property="twitter:url" content={canonicalUrl} key="twitter:url" />
        <meta property="twitter:image" content="https://spialr.com/og-image.jpg" />

        {/* Schema.org WebSite JSON-LD */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@graph": [
                {
                  "@type": "WebSite",
                  "name": "Spialr",
                  "url": "https://spialr.com/",
                  "potentialAction": {
                    "@type": "SearchAction",
                    "target": "https://spialr.com/results?q={search_term_string}",
                    "query-input": "required name=search_term_string"
                  }
                },
                {
                  "@type": "Organization",
                  "name": "Spialr Analytics",
                  "url": "https://spialr.com/",
                  "logo": "https://spialr.com/favicon.png",
                  "description": "Curating, indexing, and analyzing top social media creators to provide instant search and insights."
                }
              ]
            })
          }}
        />
      </Head>
      {!isAdmin && <Navbar />}
      <Component {...pageProps} />
      {!isAdmin && <Footer />}
      {!isAdmin && <BottomNav />}
      {!isAdmin && ['/', '/all', '/trending'].includes(router.pathname) && !(router.pathname === '/all' && router.query.compare) && (
        <Link href="/converter">
          <button className="dotart-fab" title="Image to Dot Art Converter">
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="4" />
              <path d="M8 8 L12 12 L16 8 M8 16 L12 12 L16 16" stroke="currentColor" strokeWidth="1.5" />
              <circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none" />
              <circle cx="12" cy="8" r="1.2" fill="currentColor" stroke="none" />
              <circle cx="16" cy="8" r="1.2" fill="currentColor" stroke="none" />
              <circle cx="8" cy="12" r="1.2" fill="currentColor" stroke="none" />
              <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
              <circle cx="16" cy="12" r="1.2" fill="currentColor" stroke="none" />
              <circle cx="8" cy="16" r="1.2" fill="currentColor" stroke="none" />
              <circle cx="12" cy="16" r="1.2" fill="currentColor" stroke="none" />
              <circle cx="16" cy="16" r="1.2" fill="currentColor" stroke="none" />
            </svg>
          </button>
        </Link>
      )}
    </>
  )
}
