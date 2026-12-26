import { checkRateLimitByKey } from '@/lib/rate-limit'
import { cleanReport } from '@/lib/analytics/errorReport'
import { saveError } from '@/lib/analytics/recordError'
import { readSmallJson, sameOrigin, visitorKey } from '@/app/utils/publicRequest'

// POST /api/quick-message/kvar { route, name, message, location }
// Šalje ga lib/analytics/errorReport.js. Odgovor je uvijek prazan: stranica na njega ne reagira.
export async function POST(request) {
  const done = new Response(null, { status: 204 })
  if (!sameOrigin(request)) return done
  const report = cleanReport(await readSmallJson(request, 2048))
  if (!report) return done
  if ((await checkRateLimitByKey(visitorKey(request), 'kvar', 2000)).limited) return done
  await saveError('preglednik', report)
  return done
}
