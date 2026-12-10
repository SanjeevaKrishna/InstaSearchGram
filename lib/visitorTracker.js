// Shared utilities for human vs bot visitor tracking, source attribution, and journey serialization

const BOT_UA_REGEX = /bot|crawl|spider|slurp|mediapartners|adsbot|google-inspectiontool|googleother|bingpreview|headlesschrome|phantomjs|puppeteer|playwright|selenium|webdriver|curl\/|wget\/|python-requests|python-urllib|axios\/|node-fetch|undici|lighthouse|pagespeed|gtmetrix|pingdom|uptimerobot|bytespider|gptbot|oai-searchbot|claudebot|anthropic-ai|ccbot|semrush|ahrefs|mj12bot|dotbot|yandex|baiduspider|duckduckbot|facebookexternalhit|whatsapp|telegrambot|twitterbot|linkedinbot|applebot|petalbot|ia_archiver/i

export function isBotUserAgent(ua = '') {
  if (!ua || typeof ua !== 'string' || ua.trim().length < 10) return true
  return BOT_UA_REGEX.test(ua)
}

export function detectDevice(ua = '') {
  return /mobile|android|iphone|ipad|ipod|blackberry|iemobile|opera mini/i.test(ua) ? 'mobile' : 'desktop'
}

function hostMatches(host, domain) {
  return host === domain || host.endsWith('.' + domain)
}

export function classifyReferrer(referrer = '') {
  if (!referrer || typeof referrer !== 'string') {
    return { src: 'direct', host: '' }
  }
  try {
    const url = new URL(referrer)
    const host = url.hostname.toLowerCase().replace(/^www\./, '')
    if (!host || host === 'spialr.com' || host === 'localhost' || host === '127.0.0.1') {
      return { src: 'direct', host: '' }
    }
    if (hostMatches(host, 'gemini.google.com') || hostMatches(host, 'bard.google.com')) return { src: 'gemini', host }
    if (hostMatches(host, 'chatgpt.com') || hostMatches(host, 'chat.openai.com')) return { src: 'chatgpt', host }
    if (hostMatches(host, 'perplexity.ai')) return { src: 'perplexity', host }
    if (hostMatches(host, 'claude.ai')) return { src: 'claude', host }
    if (host === 'google.com' || host.startsWith('google.') || host.includes('.google.')) return { src: 'google', host }
    if (hostMatches(host, 'bing.com')) return { src: 'bing', host }
    if (hostMatches(host, 'instagram.com')) return { src: 'instagram', host }
    if (hostMatches(host, 'youtube.com') || hostMatches(host, 'youtu.be')) return { src: 'youtube', host }
    if (hostMatches(host, 'facebook.com') || hostMatches(host, 'fb.com') || hostMatches(host, 'messenger.com')) return { src: 'facebook', host }
    if (hostMatches(host, 't.co') || hostMatches(host, 'twitter.com') || hostMatches(host, 'x.com')) return { src: 'x', host }
    if (hostMatches(host, 'reddit.com') || hostMatches(host, 'redd.it')) return { src: 'reddit', host }
    if (hostMatches(host, 'linkedin.com') || hostMatches(host, 'lnkd.in')) return { src: 'linkedin', host }
    if (hostMatches(host, 'whatsapp.com') || hostMatches(host, 'wa.me')) return { src: 'whatsapp', host }
    if (hostMatches(host, 't.me') || hostMatches(host, 'telegram.org')) return { src: 'telegram', host }
    if (hostMatches(host, 'pinterest.com') || hostMatches(host, 'pin.it')) return { src: 'pinterest', host }
    if (hostMatches(host, 'duckduckgo.com') || hostMatches(host, 'yahoo.com')) return { src: 'search', host }
    return { src: 'other', host }
  } catch {
    return { src: 'direct', host: '' }
  }
}

export function normalizePath(rawPath = '/') {
  if (!rawPath || typeof rawPath !== 'string') return '/'
  const clean = rawPath.split('?')[0].split('#')[0].trim()
  if (!clean) return '/'
  return clean.length > 120 ? clean.slice(0, 120) : clean
}

export function formatPageLabel(path = '/') {
  if (!path || path === '/') return 'Home (/)'
  if (path === '/live') return 'Daily Growth (/live)'
  if (path === '/trending') return 'Trending & Most Viewed (/trending)'
  if (path === '/all') return 'All Profiles (/all)'
  if (path === '/most-liked-posts') return 'Most Liked Posts'
  if (path === '/most-liked-reels') return 'Most Liked Reels'
  if (path === '/most-viewed-reels') return 'Most Viewed Reels'
  if (path === '/most-liked-comments') return 'Most Liked Comments'
  if (path === '/converter') return 'Dot Art Converter'
  if (path === '/blog') return 'Blog'
  if (path.startsWith('/profile/')) return `Profile: @${path.slice(9)}`
  if (path.startsWith('/milestone/')) {
    const parts = path.slice(11).split('/')
    return `Milestone: @${parts[0] || ''}${parts[1] ? ` (${parts[1]})` : ''}`
  }
  if (path.startsWith('/reels/')) return `Reel: ${path.slice(7)}`
  return path
}

/**
 * Encodes a daily visitor session record into the visits.visitor_hash text column.
 * Format: `v2:<16-char-id>|<compact-json>`
 * Preserves 1 row per (visit_date, visitor) without requiring DDL schema migrations.
 */
export function encodeVisitorRecord(shortId, record) {
  const safePages = Array.isArray(record.p) ? record.p.slice(-25) : []
  const compact = {
    k: record.k || 'pending', // 'human' | 'bot' | 'pending'
    src: record.src || 'direct',
    ...(record.ref ? { ref: String(record.ref).slice(0, 48) } : {}),
    dev: record.dev || 'desktop',
    ts: record.ts || Date.now(),
    dur: Math.max(0, Math.round(record.dur || 0)),
    p: safePages,
  }
  return `v2:${shortId}|${JSON.stringify(compact)}`
}

export function decodeVisitorRecord(visitorHash = '', createdAt = null) {
  if (typeof visitorHash === 'string' && visitorHash.startsWith('v2:')) {
    const pipeIdx = visitorHash.indexOf('|')
    if (pipeIdx !== -1) {
      const shortId = visitorHash.slice(3, pipeIdx)
      try {
        const parsed = JSON.parse(visitorHash.slice(pipeIdx + 1))
        const pages = Array.isArray(parsed.p) ? parsed.p : []
        const paths = pages.map(item => (Array.isArray(item) ? item[0] : String(item)))
        const totalDur = Math.max(
          Math.round(parsed.dur || 0),
          pages.reduce((sum, item) => sum + (Array.isArray(item) ? Number(item[1] || 0) : 0), 0)
        )
        // Re-evaluate stored referrer host so past substring misclassifications (e.g. chatgpt.com matching t.co) self-heal on read
        let resolvedSrc = parsed.src || 'direct'
        if (parsed.ref) {
          const rechecked = classifyReferrer(`https://${parsed.ref}`)
          if (rechecked.src && rechecked.src !== 'direct') {
            resolvedSrc = rechecked.src
          }
        }
        return {
          isUpgraded: true,
          id: shortId,
          kind: parsed.k || 'pending', // 'human' | 'bot' | 'pending'
          src: resolvedSrc,
          ref: parsed.ref || '',
          dev: parsed.dev || 'desktop',
          ts: parsed.ts || (createdAt ? new Date(createdAt).getTime() : 0),
          dur: totalDur,
          pages, // [[path, secs], ...]
          landing: paths[0] || '/',
          visitedDailyGrowth: paths.includes('/live'),
          visitedTrending: paths.some(p => p === '/trending' || p.startsWith('/most-viewed') || p.startsWith('/most-liked')),
          visitedAll: paths.includes('/all'),
          bounced: paths.length <= 1,
        }
      } catch {
        // Fallback if JSON malformed
      }
    }
  }

  // Legacy 64-char SHA256 hex rows (logged before upgraded tracking)
  return {
    isUpgraded: false,
    id: String(visitorHash).slice(0, 12),
    kind: 'legacy',
    src: 'unknown',
    ref: '',
    dev: 'unknown',
    ts: createdAt ? new Date(createdAt).getTime() : 0,
    dur: 0,
    pages: [],
    landing: null,
    visitedDailyGrowth: false,
    visitedTrending: false,
    visitedAll: false,
    bounced: false,
  }
}
