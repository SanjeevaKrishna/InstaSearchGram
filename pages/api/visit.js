import crypto from 'crypto'
import { getAdminClient } from '../../lib/supabase'
import {
  classifyReferrer,
  decodeVisitorRecord,
  detectDevice,
  encodeVisitorRecord,
  isBotUserAgent,
  normalizePath,
} from '../../lib/visitorTracker'

function parseBody(req) {
  if (!req.body) return {}
  if (typeof req.body === 'object') return req.body
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body)
    } catch {
      return {}
    }
  }
  return {}
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST'])
    return res.status(405).end(`Method ${req.method} Not Allowed`)
  }

  try {
    const supabase = getAdminClient()
    const body = parseBody(req)
    const ua = req.headers['user-agent'] || ''
    const rawIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '127.0.0.1'
    const ip = String(rawIp).split(',')[0].trim() || '127.0.0.1'
    const today = new Date().toISOString().split('T')[0]

    const legacyHash = crypto
      .createHash('sha256')
      .update(ip + today + (process.env.ADMIN_SECRET_CODE || 'default_salt'))
      .digest('hex')
    const shortId = legacyHash.slice(0, 16)

    const event = body.event || 'view'
    const path = normalizePath(body.path || '/')
    const deltaSec = Math.min(Math.max(0, Math.round(Number(body.deltaSec) || 0)), 1800)
    const isHumanInteraction = Boolean(body.interacted)
    const isBot = isBotUserAgent(ua) || Boolean(body.isBotHint)
    const device = body.device === 'mobile' || body.device === 'desktop' ? body.device : detectDevice(ua)
    const refInfo = classifyReferrer(body.referrer || '')

    // Find existing row for this visitor today (either legacy hex or v2: payload)
    const findExisting = async () => {
      const { data } = await supabase
        .from('visits')
        .select('id, visitor_hash, created_at')
        .eq('visit_date', today)
        .or(`visitor_hash.eq.${legacyHash},visitor_hash.like.v2:${shortId}|%`)
        .limit(1)
        .maybeSingle()
      return data || null
    }

    const mergeRecord = (existingRow) => {
      const decoded = existingRow
        ? decodeVisitorRecord(existingRow.visitor_hash, existingRow.created_at)
        : null

      const pages = decoded && Array.isArray(decoded.pages) ? decoded.pages.map(item => [...item]) : []

      if (event === 'view') {
        const last = pages[pages.length - 1]
        if (!last || last[0] !== path) {
          pages.push([path, 0])
        }
      }

      if (deltaSec > 0) {
        // Attribute active dwell seconds to the most recent matching page entry
        let targetIdx = -1
        for (let i = pages.length - 1; i >= 0; i--) {
          if (pages[i][0] === path) {
            targetIdx = i
            break
          }
        }
        if (targetIdx !== -1) {
          pages[targetIdx][1] = Math.min(7200, (Number(pages[targetIdx][1]) || 0) + deltaSec)
        } else {
          pages.push([path, deltaSec])
        }
      } else if (pages.length === 0) {
        pages.push([path, 0])
      }

      const totalDur = pages.reduce((sum, item) => sum + (Number(item[1]) || 0), 0)

      let kind = 'pending'
      if (isBot || decoded?.kind === 'bot') {
        kind = 'bot'
      } else if (decoded?.kind === 'human' || isHumanInteraction || pages.length >= 2 || totalDur >= 12) {
        kind = 'human'
      }

      // Preserve the original external arrival source for the session
      const src = decoded && decoded.isUpgraded && decoded.src && decoded.src !== 'direct'
        ? decoded.src
        : refInfo.src
      const ref = decoded && decoded.isUpgraded && decoded.ref
        ? decoded.ref
        : refInfo.host

      return encodeVisitorRecord(shortId, {
        k: kind,
        src,
        ref,
        dev: decoded?.isUpgraded && decoded.dev !== 'unknown' ? decoded.dev : device,
        ts: decoded?.ts || Date.now(),
        dur: totalDur,
        p: pages,
      })
    }

    const existing = await findExisting()
    if (existing) {
      const nextHash = mergeRecord(existing)
      await supabase
        .from('visits')
        .update({ visitor_hash: nextHash })
        .eq('id', existing.id)
    } else {
      const initialHash = mergeRecord(null)
      const { error: insertErr } = await supabase
        .from('visits')
        .insert({ visit_date: today, visitor_hash: initialHash })

      // Handle concurrent first-load race cleanly
      if (insertErr && insertErr.code === '23505') {
        const retryExisting = await findExisting()
        if (retryExisting) {
          const nextHash = mergeRecord(retryExisting)
          await supabase
            .from('visits')
            .update({ visitor_hash: nextHash })
            .eq('id', retryExisting.id)
        }
      }
    }

    return res.status(200).json({ success: true })
  } catch (err) {
    console.error('Visitor Logging Error:', err)
    return res.status(200).json({ success: true })
  }
}
