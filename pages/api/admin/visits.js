import { getAdminClient } from '../../../lib/supabase'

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
    if (!totalRows) return res.status(200).json({ visits: [] })

    const pageSize = 1000
    const totalPages = Math.ceil(totalRows / pageSize)
    const counts = {}
    const addRows = (rows) => {
      for (const row of rows) {
        const d = row.visit_date
        counts[d] = (counts[d] || 0) + 1
      }
    }

    // Order ascending so new visits inserted for today land at the end and don't shift earlier pages
    const fetchPage = async (pageIdx) => {
      const from = pageIdx * pageSize
      const { data, error } = await supabase
        .from('visits')
        .select('visit_date')
        .order('visit_date', { ascending: true })
        .order('id', { ascending: true })
        .range(from, from + pageSize - 1)

      if (error) throw error
      return data || []
    }

    // Fetch pages in bounded concurrent batches of 10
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

    // Pick up any rows inserted after the initial head count
    let extraPage = totalPages
    while (lastPageCount === pageSize) {
      const rows = await fetchPage(extraPage)
      lastPageCount = rows.length
      addRows(rows)
      extraPage++
    }

    const visitsList = Object.entries(counts)
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([date, count]) => ({
        visit_date: date,
        unique_visitors: count
      }))

    return res.status(200).json({ visits: visitsList })
  } catch (err) {
    console.error('Visits API Error:', err)
    return res.status(500).json({ error: err.message || 'Internal Server Error' })
  }
}
