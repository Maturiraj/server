import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { isParentLinkingV2Enabled } from '@/lib/config/featureFlags'

const SELECT = 'id, user_target_studiji!inner(studij_id, active)'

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
    const { data } = await supabase.from('profiles').select(SELECT).in('id', missing.slice(n, n + 100))
    users.push(...(data || []))
  }
  return users
}

export async function GET(request) {
  // Fail-closed: ako CRON_SECRET nije postavljen, 'Bearer undefined' bi inače prošao
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabase = createAdminClient()

  // Dohvati sve Pro userove s aktivnim targetima
  const { data: ownPro } = await supabase
    .from('profiles')
    .select(SELECT)
    .eq('plan_type', 'pro')

  const eligibleUsers = [...(ownPro || []), ...await familyProUsers(supabase, ownPro || [])]
  if (!eligibleUsers.length) return NextResponse.json({ processed: 0 })

  const results = { processed: 0, skipped: 0, failed: 0 }

  for (const user of eligibleUsers) {
    const activeTargets = user.user_target_studiji?.filter(t => t.active) || []
    if (activeTargets.length === 0) continue

    // Generate za primary target only
    const primaryTarget = activeTargets[0]

    try {
      const res = await fetch(`${process.env.NEXT_PUBLIC_APP_URL}/api/medicinar/briefing/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${cronSecret}`,
          'X-User-Id': user.id,
        },
        body: JSON.stringify({ studij_id: primaryTarget.studij_id }),
      })

      if (res.ok) results.processed++
      else if (res.status === 200) results.skipped++
      else results.failed++

      // Throttle — Claude rate limits
      await new Promise(r => setTimeout(r, 1500))
    } catch {
      results.failed++
    }
  }

  return NextResponse.json(results)
}
