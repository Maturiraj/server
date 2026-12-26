import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { describeError, serverRoute } from './errorReport'

/** Sprema očišćen opis kvara. Nikad ne baca i ne čeka dulje od dvije sekunde. */
export async function saveError(origin, report, count = 1) {
  try {
    const { data, error } = await createAdminClient().rpc('record_error_group', {
      p_origin: origin, p_route: report.route, p_name: report.name,
      p_message: report.message, p_location: report.location, p_count: count,
    }).abortSignal(AbortSignal.timeout(2000))
    if (error) console.error('[kvarovi] zapis nije spremljen:', error.code)
    else if (data === false) console.error('[kvarovi] dosegnuta dnevna granica novih vrsta:', origin)
  } catch (error) {
    console.error('[kvarovi] zapis nije spremljen:', error?.name)
  }
}

// Isti kvar u nizu piše se jednom u deset sekundi, a preskočeni se pribroje sljedećem zapisu.
const recent = new Map()
const WINDOW = 10_000
const MAX_KEYS = 200

/** Kvar poslužitelja. `route` je predložak rute, npr. /api/sim/[subject]/grade. */
export async function recordServerError(error, route) {
  const report = describeError(error, serverRoute(route))
  if (!report) return
  const key = JSON.stringify(report)
  const seen = recent.get(key)
  if (seen && Date.now() - seen.at < WINDOW) {
    seen.skipped++
    return
  }
  recent.delete(key)
  recent.set(key, { at: Date.now(), skipped: 0 })
  if (recent.size > MAX_KEYS) recent.delete(recent.keys().next().value)
  await saveError('posluzitelj', report, 1 + (seen?.skipped ?? 0))
}
