import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getEffectiveTier } from '@/lib/billing/getEffectiveTier'
import { isParentLinkingV2Enabled } from '@/lib/config/featureFlags'
import { appUrl } from '@/app/utils/appUrl'

// Jedan poziv obrađuje koliko stigne, a ostatak pokreće u novom. Gdje je stao, zna
// se iz ai_briefings: ponovljeni poziv preskače korisnike koji pregled za ovaj
// tjedan već imaju. `nastavak` samo sprječava da neuspjeli korisnik zaustavi niz.
export const maxDuration = 300
const START_LIMIT_MS = 240_000 // novi korisnik ne kreće nakon toga
const CALL_TIMEOUT_MS = 45_000
const LEASE_SEC = 330
const JOB = 'weekly-briefings'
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
  const ids = []
  for (let after = null; ;) {
    const { data, error } = await supabase.rpc('family_pro_user_ids_page', { p_after: after, p_limit: PAGE })
    if (error) throw new Error(`obitelj: ${error.message}`)
    ids.push(...data)
    if (data.length < PAGE) break
    after = data[data.length - 1]
  }
  const own = new Set(ownPro.map(u => u.id))
  const missing = ids.filter(id => !own.has(id))
  const users = []
  // Skupine drže URL PostgREST upita kratkim.
  for (let n = 0; n < missing.length; n += 100) {
    const { data, error } = await supabase.from('profiles').select(SELECT).in('id', missing.slice(n, n + 100))
    if (error) throw new Error(`obitelj: ${error.message}`)
    users.push(...data)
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
  const params = new URL(request.url).searchParams
  const cursor = params.get('nastavak') || ''
  const holder = params.get('niz') || crypto.randomUUID()
  const supabase = createAdminClient()

  const { data: free, error: leaseError } = await supabase.rpc('try_cron_lease', { p_job: JOB, p_holder: holder, p_seconds: LEASE_SEC })
  if (leaseError) {
    console.error('[weekly-briefings] zakup:', leaseError.message)
    return NextResponse.json({ error: 'Posao nije moguće pokrenuti.' }, { status: 500 })
  }
  if (free === false) return NextResponse.json({ busy: true })
  const release = () => supabase.rpc('try_cron_lease', { p_job: JOB, p_holder: holder, p_seconds: 0 })

  let waiting
  let incomplete = false
  try {
    // Istekli plan ostaje upisan u profilu dok ne stigne sljedeći događaj naplate.
    const ownPro = (await selectAll(() => supabase.from('profiles').select(`${SELECT}, pro_expires_at`).eq('plan_type', 'pro'), 'id'))
      .filter(u => getEffectiveTier({ plan_type: 'pro', pro_expires_at: u.pro_expires_at }) === 'pro')
    const done = new Set((await selectAll(
      () => supabase.from('ai_briefings').select('user_id').eq('week_of', mondayOfWeek()), 'user_id',
    )).map(r => r.user_id))
    // Kvar obiteljskog popisa ne smije zaustaviti ostale, ali ni proći kao uspjeh.
    const family = await familyProUsers(supabase, ownPro).catch(error => {
      console.error('[weekly-briefings]', error.message)
      incomplete = true
      return []
    })
    waiting = [...queue(ownPro, 0), ...queue(family, 1)]
      .filter(u => u.key > cursor && !done.has(u.id))
      .sort((a, b) => (a.key < b.key ? -1 : 1))
  } catch (error) {
    console.error('[weekly-briefings] popis korisnika:', error.message)
    await release()
    return NextResponse.json({ error: 'Popis korisnika nije dostupan.' }, { status: 500 })
  }

  const results = { processed: 0, failed: 0, remaining: waiting.length }
  let last = null
  let stopped = false

  for (const user of waiting) {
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
    await release()
    return NextResponse.json({ ...results, stopped: true }, { status: 503 })
  }

  if (results.remaining > 0) {
    // Sljedeća serija radi u vlastitom pozivu; njezin se odgovor ne čeka.
    try {
      const next = await fetch(`${appUrl()}${PATH}?niz=${holder}&nastavak=${encodeURIComponent(last)}`, {
        headers: { 'Authorization': `Bearer ${cronSecret}` },
        signal: AbortSignal.timeout(3_000),
      })
      if (!next.ok) console.error('[weekly-briefings] nastavak:', next.status)
    } catch (error) {
      if (error?.name !== 'TimeoutError') console.error('[weekly-briefings] nastavak:', error?.message)
    }
  } else await release()

  return incomplete
    ? NextResponse.json({ ...results, incomplete }, { status: 500 })
    : NextResponse.json(results)
}
