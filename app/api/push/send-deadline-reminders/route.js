import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import webpush from 'web-push'
import { continueCron } from '@/app/utils/cronNastavak'
import { validEndpoint, validKeys } from '@/app/utils/pushSubscription'

// Obavijesti idu u skupinama, redom po id-u pretplate. Kad ponestane vremena,
// ostatak preuzima novi poziv; poslane preskače push_deadline_log.
export const maxDuration = 60
const PAGE = 200
const PARALLEL = 20
const START_LIMIT_MS = 40_000 // nova skupina ne kreće nakon toga
const SEND_TIMEOUT_MS = 5_000
const PATH = '/api/push/send-deadline-reminders'

let cachedSupabase = null

function getSupabaseClient() {
  if (cachedSupabase) return cachedSupabase

  const supabaseUrl = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Missing Supabase env vars: SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY.')
  }

  cachedSupabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  })

  return cachedSupabase
}

const vapidPublicKey = process.env.WEB_PUSH_PUBLIC_KEY || process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
const vapidPrivateKey = process.env.WEB_PUSH_PRIVATE_KEY || process.env.VAPID_PRIVATE_KEY
const vapidSubject = process.env.WEB_PUSH_SUBJECT || 'mailto:hello@maturiraj.hr'

let isWebPushConfigured = false

function ensureWebPushConfigured() {
  if (isWebPushConfigured) return true
  if (!vapidPublicKey || !vapidPrivateKey) return false

  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey)
  isWebPushConfigured = true
  return true
}

// Istek u web-pushu mjeri samo neaktivnost, pa bi spor poslužitelj držao cijelu skupinu.
function withDeadline(promise) {
  let timer
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('slanje traje predugo')), SEND_TIMEOUT_MS) })
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer))
}

export async function GET(request) {
  // Cron auth — fail-closed: ako CRON_SECRET nije postavljen, 'Bearer undefined' bi inače prošao
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let supabase
  try {
    supabase = getSupabaseClient()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return NextResponse.json({
      sent: 0,
      failed: 0,
      skipped: 0,
      reason: message,
    })
  }

  if (!ensureWebPushConfigured()) {
    return NextResponse.json({
      sent: 0,
      failed: 0,
      skipped: 0,
      reason: 'Web push is not configured (missing VAPID keys).',
    })
  }

  const now = new Date()
  const daysAhead = [7, 1]  // Pošalji 7 i 1 dan prije
  const tolerance = 12 * 3600 * 1000  // 12h tolerancija da se poklopi s cron intervalom

  const started = Date.now()
  const cursor = new URL(request.url).searchParams.get('nastavak')

  // Studiji s rokovima
  const { data: studiji, error: studijiError } = await supabase
    .from('studiji_view')
    .select('id, naziv, fak_short, sym, color, prijava_do_iso, ispit_iso, prijava_do, ispit')
  if (studijiError) {
    console.error('[send-deadline-reminders] studiji:', studijiError.message)
    return NextResponse.json({ error: 'Interna greška.' }, { status: 500 })
  }

  const results = { sent: 0, failed: 0, skipped: 0, rejected: 0, errors: [] }
  const byId = new Map(studiji.map(s => [s.id, s]))

  // Sve obavijesti koje pretplati danas pripadaju.
  const due = sub => [...new Set(sub.studij_ids || [])].flatMap(studijId => {
    const studij = byId.get(studijId)
    if (!studij) return []
    return ['prijava', 'ispit'].flatMap(kind => {
      const iso = studij[kind === 'prijava' ? 'prijava_do_iso' : 'ispit_iso']
      if (!iso) return []
      const msUntil = new Date(iso).getTime() - now.getTime()
      // Matchamo li jedan od target days-ova s tolerancijom?
      const days = daysAhead.find(d => Math.abs(msUntil - d * 86400000) < tolerance)
      return days === undefined ? [] : [{ sub, studij, kind, days, deadline: String(iso).slice(0, 10) }]
    })
  })

  const record = async (sub, outcome) => {
    const { error } = await supabase.rpc('record_push_result', { p_id: sub.id, p_outcome: outcome })
    if (error) console.error('[send-deadline-reminders] ishod:', error.message)
  }

  const claimOf = ({ sub, studij, kind, days, deadline }) =>
    ({ subscription_id: sub.id, studij_id: studij.id, kind, deadline, days_before: days })
  const keyOf = c => [c.subscription_id, c.studij_id, c.kind, c.deadline, c.days_before].join('|')

  async function send(job) {
    const { sub, studij, kind, days } = job
    const what = kind === 'prijava' ? 'prijava' : 'ispit'
    const when = studij[kind === 'prijava' ? 'prijava_do' : 'ispit']
    const payload = {
      title: days <= 1
        ? `\u23f0 SUTRA: ${what} za ${studij.fak_short}`
        : `\ud83d\udcc5 ${studij.fak_short} \u2014 ${what} za ${days} dana`,
      body: kind === 'prijava' ? `${studij.naziv}: zatvara se prijava ${when}.` : `${studij.naziv}: ispit je ${when}.`,
      level: days <= 1 ? 'critical' : 'urgent',
      tag: `deadline-${studij.id}-${kind}`,
      url: `/prijemni?studij=${studij.id}&tab=datumi`,
      studij_id: studij.id,
    }
    try {
      await withDeadline(webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth_key } },
        JSON.stringify(payload),
        { timeout: SEND_TIMEOUT_MS }
      ))
      results.sent++
      await record(sub, 'sent')
    } catch (err) {
      results.failed++
      results.errors.push({ endpoint: sub.endpoint.slice(-20), error: err.message })
      // Neuspjelu smije poslati ponovljeni poziv.
      await supabase.from('push_deadline_log').delete().match(claimOf(job))

      if (err.statusCode === 404 || err.statusCode === 410) await record(sub, 'gone')
      // 401, 403 i 429 govore o našim ključevima ili količini, ne o ovoj pretplati.
      else if (![401, 403, 429].includes(err.statusCode)) await record(sub, 'failed')
    }
  }

  const broken = (what, error) => {
    console.error(`[send-deadline-reminders] ${what}:`, error.message)
    return NextResponse.json({ ...results, error: 'Interna greška.' }, { status: 500 })
  }

  let last = cursor // zadnja pretplata čije su sve obavijesti obrađene
  let groups = 0
  while (true) {
    const query = supabase.from('push_subscriptions').select('*').eq('active', true)
    const { data: subs, error } = await (last ? query.gt('id', last) : query).order('id').limit(PAGE)
    if (error) return broken('pretplate', error)

    // Neispravna pretplata nikad ne može uspjeti; ne šalje se i gasi se odmah.
    const usable = subs.filter(sub => validEndpoint(sub.endpoint) && validKeys(sub.p256dh, sub.auth_key))
    const unusable = subs.filter(sub => !usable.includes(sub))
    if (unusable.length) {
      results.rejected += unusable.length
      const { error: offError } = await supabase.from('push_subscriptions').delete().in('id', unusable.map(sub => sub.id))
      if (offError) console.error('[send-deadline-reminders] neispravne pretplate:', offError.message)
    }

    const jobs = usable.flatMap(due)
    for (let n = 0; n < jobs.length; n += PARALLEL) {
      // Barem jedna skupina po pozivu, da niz uvijek napreduje.
      if (groups++ && Date.now() - started > START_LIMIT_MS) {
        await continueCron(PATH, { nastavak: last ?? '' })
        return NextResponse.json({ ...results, continued: true })
      }
      const group = jobs.slice(n, n + PARALLEL)
      const { data: claimed, error: claimError } = await supabase.from('push_deadline_log')
        .upsert(group.map(claimOf), { onConflict: 'subscription_id,studij_id,kind,deadline,days_before', ignoreDuplicates: true })
        .select('subscription_id, studij_id, kind, deadline, days_before')
      if (claimError) return broken('zapis slanja', claimError)
      const mine = new Set(claimed.map(keyOf))
      const own = group.filter(job => mine.has(keyOf(claimOf(job))))
      results.skipped += group.length - own.length
      await Promise.all(own.map(send))

      const next = jobs[n + PARALLEL]?.sub.id
      const done = group.filter(job => job.sub.id !== next).at(-1)
      if (done) last = done.sub.id
    }
    if (subs.length < PAGE) return NextResponse.json(results)
    last = subs[subs.length - 1].id
  }
}
