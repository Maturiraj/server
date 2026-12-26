import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { isParentLinkingV2Enabled } from '@/lib/config/featureFlags'
import { appUrl } from '@/app/utils/appUrl'

// Jedan poziv obradi seriju i pokrene sljedeću. Gdje je stao, zna se iz
// ai_briefings: ponovljeni poziv preskače korisnike koji pregled za ovaj tjedan
// već imaju. `nastavak` samo sprječava da neuspjeli korisnik zaustavi niz.
export const maxDuration = 60
const SERIES = 10
const START_LIMIT_MS = 25_000 // novi korisnik ne kreće nakon toga
const CALL_TIMEOUT_MS = 28_000
const THROTTLE_MS = 1_500 // Claude rate limits
const PAGE = 1000 // supabase/config.toml: max_rows

const PATH = '/api/cron/medicinar/weekly-briefings'
const SELECT = 'id, user_target_studiji!inner(studij_id, active)'

// PostgREST tiho reže odgovor na PAGE redaka; tek tada treba čitati po stranicama.
async function selectAll(query, key) {
  const { data, error } = await query()
  if (error) throw new Error(error.message)
  if ((data?.length ?? 0) < PAGE) return data || []
  const rows = []
  for (let last = null; ;) {
    const ordered = query().order(key).limit(PAGE)
    const { data: page, error: pageError } = await (last === null ? ordered : ordered.gt(key, last))
    if (pageError) throw new Error(pageError.message)
    rows.push(...page)
    if (page.length < PAGE) return rows
    last = page[page.length - 1][key]
  }
}

// Korisnici bez vlastitog Pro plana čiji ga član obitelji ima (SQL: isti uvjet
// kao family_plan_for_user).
async function familyProUsers(supabase, ownPro) {
  if (!isParentLinkingV2Enabled()) return []
  const { data: ids, error } = await supabase.rpc('family_pro_user_ids')
  if (error) {
    console.error('[weekly-briefings] family_pro_user_ids:', error.message)
    return []
  }
  const own = new Set(ownPro.map(u => u.id))
  const missing = (ids || []).filter(id => !own.has(id))
  const users = []
  // Serije drže URL PostgREST upita kratkim.
  for (let n = 0; n < missing.length; n += 100) {
    const { data, error: pageError } = await supabase.from('profiles').select(SELECT).in('id', missing.slice(n, n + 100))
    if (pageError) console.error('[weekly-briefings] obitelj:', pageError.message)
    users.push(...(data || []))
  }
  return users
}

// Isti izračun kao u /api/medicinar/briefing/generate.
function mondayOfWeek(d = new Date()) {
  const result = new Date(d)
  const day = result.getDay()
  result.setDate(result.getDate() + (day === 0 ? -6 : 1 - day))
  result.setHours(0, 0, 0, 0)
  return result.toISOString().split('T')[0]
}

// Redoslijed: vlastiti Pro pa obiteljski, unutar skupine po id-u.
const queue = (users, group) => users
  .map(u => ({ key: `${group}:${u.id}`, id: u.id, target: u.user_target_studiji?.find(t => t.active) }))
  .filter(u => u.target)

export async function GET(request) {
  // Fail-closed: ako CRON_SECRET nije postavljen, 'Bearer undefined' bi inače prošao
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const started = Date.now()
  const cursor = new URL(request.url).searchParams.get('nastavak') || ''
  const supabase = createAdminClient()

  let waiting
  try {
    const ownPro = await selectAll(() => supabase.from('profiles').select(SELECT).eq('plan_type', 'pro'), 'id')
    const done = new Set((await selectAll(
      () => supabase.from('ai_briefings').select('user_id').eq('week_of', mondayOfWeek()), 'user_id',
    )).map(r => r.user_id))
    waiting = [...queue(ownPro, 0), ...queue(await familyProUsers(supabase, ownPro), 1)]
      .filter(u => u.key > cursor && !done.has(u.id))
      .sort((a, b) => (a.key < b.key ? -1 : 1))
  } catch (error) {
    console.error('[weekly-briefings] popis korisnika:', error.message)
    return NextResponse.json({ error: 'Popis korisnika nije dostupan.' }, { status: 500 })
  }

  const results = { processed: 0, failed: 0, remaining: waiting.length }
  let last = null
  let stopped = false

  for (const user of waiting.slice(0, SERIES)) {
    if (last) {
      if (Date.now() - started > START_LIMIT_MS) break
      await new Promise(r => setTimeout(r, THROTTLE_MS))
    }
    try {
      const res = await fetch(`${appUrl()}/api/medicinar/briefing/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${cronSecret}`,
          'X-User-Id': user.id,
        },
        // Samo prvi aktivni cilj.
        body: JSON.stringify({ studij_id: user.target.studij_id }),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      })
      if (res.ok) results.processed++
      else {
        results.failed++
        // Isključen AI ili pogrešna tajna vrijede za sve; ne ponavljaj po korisniku.
        const body = await res.json().catch(() => null)
        stopped = res.status === 401 || body?.code === 'FEATURE_DISABLED'
      }
    } catch {
      results.failed++
    }
    last = user.key
    results.remaining--
    if (stopped) break
  }

  if (stopped) {
    console.error('[weekly-briefings] prekinuto: generiranje nije dostupno')
    return NextResponse.json({ ...results, stopped: true }, { status: 503 })
  }

  if (results.remaining > 0) {
    // Sljedeća serija radi u vlastitom pozivu; njezin se odgovor ne čeka.
    try {
      const next = await fetch(`${appUrl()}${PATH}?nastavak=${encodeURIComponent(last)}`, {
        headers: { 'Authorization': `Bearer ${cronSecret}` },
        signal: AbortSignal.timeout(3_000),
      })
      if (!next.ok) console.error('[weekly-briefings] nastavak:', next.status)
    } catch (error) {
      if (error?.name !== 'TimeoutError') console.error('[weekly-briefings] nastavak:', error?.message)
    }
  }

  return NextResponse.json(results)
}
