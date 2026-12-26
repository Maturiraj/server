import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'

// Runs daily — archives user_target_studiji where ispit_iso + 30 days has passed.
// User's dashboard returns to normal mode automatically (no active targets).

export async function GET(request) {
  // Fail-closed: bez CRON_SECRET-a bi 'Bearer undefined' inače prošao
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabase = createAdminClient()

  // Dnevni termin briše i istekle prijave zadataka i kvarove; neuspjeh ne zaustavlja arhiviranje.
  const { error: purgeErr } = await supabase.rpc('purge_expired_reports')
  if (purgeErr) console.error('[archive-expired-targets] brisanje isteklih prijava:', purgeErr.code)

  // Find all active targets whose exam date was > 30 days ago
  // JOIN studiji to get ispit_iso
  const { data: expired, error: fetchErr } = await supabase
    .from('user_target_studiji')
    .select('id, user_id, studij_id, studiji!inner(ispit_iso)')
    .eq('active', true)
    .not('studiji.ispit_iso', 'is', null)
    .lt('studiji.ispit_iso', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10))

  if (fetchErr) {
    console.error('[archive-expired-targets] fetch error:', fetchErr)
    return NextResponse.json({ error: 'Interna greška.' }, { status: 500 })
  }

  // Dnevni termin vraća i istekle rezervacije AI potrošnje; neuspjeh ne zaustavlja arhiviranje.
  const { error: usageErr } = await supabase.rpc('ai_usage_expire')
  if (usageErr) console.error('[archive-expired-targets] rezervacije:', usageErr.code)

  if (!expired?.length) {
    return NextResponse.json({ archived: 0, message: 'Nothing to archive' })
  }

  const ids = expired.map(r => r.id)

  // Skupine drže URL PostgREST upita kratkim.
  for (let n = 0; n < ids.length; n += 100) {
    const { error: updateErr } = await supabase
      .from('user_target_studiji')
      .update({
        active: false,
        archived_at: new Date().toISOString(),
        archived_reason: 'exam_expired',
      })
      .in('id', ids.slice(n, n + 100))

    if (updateErr) {
      console.error('[archive-expired-targets] update error:', updateErr)
      return NextResponse.json({ error: 'Interna greška.' }, { status: 500 })
    }
  }

  console.log(`[archive-expired-targets] archived ${ids.length} targets`)
  return NextResponse.json({ archived: ids.length, ids })
}
