import { getAdminClient } from '../../../lib/supabase'
import { decodeVisitorRecord, formatPageLabel } from '../../../lib/visitorTracker'

function verifyAdmin(req) {
  const auth = req.headers['x-admin-token']
  if (!auth) return false
  try {
    const decoded = Buffer.from(auth, 'base64').toString('utf8')
    return decoded === process.env.ADMIN_SECRET_CODE + ':admin'
  } catch {
    return false
  }
}

export default async function handler(req, res) {
  try {
    if (!verifyAdmin(req)) {
      return res.status(401).json({ error: 'Unauthorized' })
    }

    const supabase = getAdminClient()

    // Get total row count first so we can paginate past Supabase's 1,000-row query cap
    const { count: totalRows, error: countError } = await supabase
      .from('visits')
      .select('id', { count: 'exact', head: true })

    if (countError) return res.status(500).json({ error: countError.message })
    if (!totalRows) {
      return res.status(200).json({
        visits: [],
        selectedDate: null,
        detail: null,
      })
    }

    const pageSize = 1000
    const totalPages = Math.ceil(totalRows / pageSize)
    const byDate = {}

    const addRows = (rows) => {
      for (const row of rows) {
        const d = row.visit_date
        if (!byDate[d]) {
          byDate[d] = {
            rows: [],
            human: 0,
            bot: 0,
            pending: 0,
            legacy: 0,
            total: 0,
            humanDurSum: 0,
            googleHuman: 0,
            dailyGrowthHuman: 0,
            trendingHuman: 0,
            humanBounced: 0,
          }
        }
        const decoded = decodeVisitorRecord(row.visitor_hash, row.created_at)
        const bucket = byDate[d]
        bucket.rows.push(decoded)
        bucket.total += 1
        if (decoded.kind === 'human') {
          bucket.human += 1
          bucket.humanDurSum += decoded.dur
          if (decoded.src === 'google') bucket.googleHuman += 1
          if (decoded.visitedDailyGrowth) bucket.dailyGrowthHuman += 1
          if (decoded.visitedTrending) bucket.trendingHuman += 1
          if (decoded.bounced) bucket.humanBounced += 1
        } else if (decoded.kind === 'bot') {
          bucket.bot += 1
        } else if (decoded.kind === 'pending') {
          bucket.pending += 1
        } else {
          bucket.legacy += 1
        }
      }
    }

    const fetchPage = async (pageIdx) => {
      const from = pageIdx * pageSize
      const { data, error } = await supabase
        .from('visits')
        .select('visit_date, visitor_hash, created_at')
        .order('visit_date', { ascending: true })
        .order('id', { ascending: true })
        .range(from, from + pageSize - 1)

      if (error) throw error
      return data || []
    }

    const batchSize = 10
    let lastPageCount = 0
    for (let start = 0; start < totalPages; start += batchSize) {
      const end = Math.min(start + batchSize, totalPages)
      const batchPromises = []
      for (let p = start; p < end; p++) {
        batchPromises.push(fetchPage(p))
      }
      const batchResults = await Promise.all(batchPromises)
      for (const rows of batchResults) {
        lastPageCount = rows.length
        addRows(rows)
      }
    }

    let extraPage = totalPages
    while (lastPageCount === pageSize) {
      const rows = await fetchPage(extraPage)
      lastPageCount = rows.length
      addRows(rows)
      extraPage++
    }

    const sortedDates = Object.keys(byDate).sort((a, b) => b.localeCompare(a))

    const visitsList = sortedDates.map(date => {
      const b = byDate[date]
      const isUpgraded = b.human + b.bot + b.pending > 0
      return {
        visit_date: date,
        unique_visitors: b.total,
        human_visitors: b.human,
        bot_visitors: b.bot,
        pending_visitors: b.pending,
        legacy_visitors: b.legacy,
        is_upgraded: isUpgraded,
        avg_duration: b.human > 0 ? Math.round(b.humanDurSum / b.human) : 0,
        google_visitors: b.googleHuman,
        daily_growth_visitors: b.dailyGrowthHuman,
        trending_visitors: b.trendingHuman,
        bounced_visitors: b.humanBounced,
      }
    })

    // Determine which date's detailed behavior to return
    const requestedDate = req.query?.date
    const latestUpgradedDate = visitsList.find(v => v.is_upgraded)?.visit_date || sortedDates[0]
    const selectedDate = (requestedDate && byDate[requestedDate]) ? requestedDate : latestUpgradedDate
    const filterMode = req.query?.filter || 'humans' // 'humans' | 'bots' | 'all'

    const selectedBucket = byDate[selectedDate]
    let detail = null

    if (selectedBucket) {
      const upgradedRows = selectedBucket.rows.filter(r => r.isUpgraded)
      const activePool = filterMode === 'bots'
        ? upgradedRows.filter(r => r.kind === 'bot' || r.kind === 'pending')
        : filterMode === 'all'
        ? selectedBucket.rows
        : upgradedRows.filter(r => r.kind === 'human')

      const humanRows = upgradedRows.filter(r => r.kind === 'human')
      const totalDur = activePool.reduce((s, r) => s + r.dur, 0)
      const totalHops = activePool.reduce((s, r) => s + r.pages.length, 0)
      const bouncedCount = activePool.filter(r => r.bounced).length
      const dailyGrowthCount = activePool.filter(r => r.visitedDailyGrowth).length
      const trendingCount = activePool.filter(r => r.visitedTrending).length
      const allProfilesCount = activePool.filter(r => r.visitedAll).length
      const mobileCount = activePool.filter(r => r.dev === 'mobile').length
      const desktopCount = activePool.filter(r => r.dev === 'desktop').length

      // Google Search Funnel (calculated on real humans when available, or activePool)
      const funnelBase = filterMode === 'all' && humanRows.length > 0 ? humanRows : activePool
      const googleRows = funnelBase.filter(r => r.src === 'google')
      const googleProfileRows = googleRows.filter(r => r.landing && r.landing.startsWith('/profile/'))
      const googleProfileBounced = googleProfileRows.filter(r => r.bounced).length
      const googleProfileExplored = googleProfileRows.length - googleProfileBounced

      const googleFunnel = {
        googleTotal: googleRows.length,
        googleProfileLanding: googleProfileRows.length,
        googleProfileBounced,
        googleProfileExplored,
        googleToDailyGrowth: googleRows.filter(r => r.visitedDailyGrowth).length,
        googleToTrending: googleRows.filter(r => r.visitedTrending).length,
        googleToAllProfiles: googleRows.filter(r => r.visitedAll).length,
        googleToAnotherProfile: googleRows.filter(r => {
          const uniqueProfiles = new Set(r.pages.map(p => p[0]).filter(p => p.startsWith('/profile/')))
          return uniqueProfiles.size >= 2
        }).length,
      }

      // Source breakdown
      const srcMap = {}
      for (const r of activePool) {
        if (!srcMap[r.src]) srcMap[r.src] = { source: r.src, count: 0, durSum: 0, explored: 0 }
        srcMap[r.src].count += 1
        srcMap[r.src].durSum += r.dur
        if (!r.bounced) srcMap[r.src].explored += 1
      }
      const sources = Object.values(srcMap)
        .map(s => ({
          source: s.source,
          count: s.count,
          avgDurationSec: s.count > 0 ? Math.round(s.durSum / s.count) : 0,
          exploredCount: s.explored,
        }))
        .sort((a, b) => b.count - a.count)

      // Top watched pages breakdown
      const pageMap = {}
      for (const r of activePool) {
        const seenInSession = new Set()
        r.pages.forEach(([path, sec], idx) => {
          if (!pageMap[path]) {
            pageMap[path] = {
              path,
              label: formatPageLabel(path),
              visitors: 0,
              views: 0,
              landings: 0,
              bounces: 0,
              durSum: 0,
            }
          }
          pageMap[path].views += 1
          pageMap[path].durSum += Number(sec || 0)
          if (!seenInSession.has(path)) {
            pageMap[path].visitors += 1
            seenInSession.add(path)
          }
          if (idx === 0) {
            pageMap[path].landings += 1
            if (r.bounced) pageMap[path].bounces += 1
          }
        })
      }
      const topPages = Object.values(pageMap)
        .map(p => ({
          path: p.path,
          label: p.label,
          visitors: p.visitors,
          views: p.views,
          landings: p.landings,
          bounces: p.bounces,
          avgDurationSec: p.views > 0 ? Math.round(p.durSum / p.views) : 0,
        }))
        .sort((a, b) => b.visitors - a.visitors || b.views - a.views)
        .slice(0, 40)

      // Individual visitor journeys (newest first, up to 100)
      const journeys = activePool
        .filter(r => r.isUpgraded)
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 100)
        .map(r => ({
          id: r.id,
          kind: r.kind,
          src: r.src,
          ref: r.ref,
          dev: r.dev,
          ts: r.ts,
          dur: r.dur,
          landing: r.landing,
          visitedDailyGrowth: r.visitedDailyGrowth,
          visitedTrending: r.visitedTrending,
          visitedAll: r.visitedAll,
          bounced: r.bounced,
          pages: r.pages.map(([path, sec]) => ({
            path,
            label: formatPageLabel(path),
            sec: Number(sec || 0),
          })),
        }))

      const poolLen = activePool.length
      detail = {
        date: selectedDate,
        filter: filterMode,
        overview: {
          humanVisitors: selectedBucket.human,
          botVisitors: selectedBucket.bot,
          pendingVisitors: selectedBucket.pending,
          legacyVisitors: selectedBucket.legacy,
          totalRaw: selectedBucket.total,
          filteredCount: poolLen,
          avgDurationSec: poolLen > 0 ? Math.round(totalDur / poolLen) : 0,
          avgPagesPerVisitor: poolLen > 0 ? Number((totalHops / poolLen).toFixed(1)) : 0,
          bounceRatePct: poolLen > 0 ? Math.round((bouncedCount / poolLen) * 100) : 0,
          exploredCount: poolLen - bouncedCount,
          bouncedCount,
          dailyGrowthCount,
          dailyGrowthPct: poolLen > 0 ? Math.round((dailyGrowthCount / poolLen) * 100) : 0,
          trendingCount,
          trendingPct: poolLen > 0 ? Math.round((trendingCount / poolLen) * 100) : 0,
          allProfilesCount,
          mobileCount,
          desktopCount,
        },
        googleFunnel,
        sources,
        topPages,
        journeys,
      }
    }

    return res.status(200).json({
      visits: visitsList,
      selectedDate,
      detail,
    })
  } catch (err) {
    console.error('Visits API Error:', err)
    return res.status(500).json({ error: err.message || 'Internal Server Error' })
  }
}
