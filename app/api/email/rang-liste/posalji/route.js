import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { emailReady, publishedEmail, sendEmail } from '@/lib/email/rangListe'

export const maxDuration = 300
const START_LIMIT_MS = 240_000

// Pokreće se ručno kad su rang-liste stvarno objavljene:
//   POST /api/email/rang-liste/posalji           samo broji
//   POST /api/email/rang-liste/posalji?slanje=da šalje
// uz Authorization: Bearer CRON_SECRET. Slanje traži i RANG_LISTE_SLANJE_ENABLED=true.
export async function POST(request) {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const db = createAdminClient()
  const waiting = async () => {
    const { count, error } = await db.from('rank_list_subscriptions')
      .select('id', { count: 'exact', head: true }).not('confirmed_at', 'is', null).is('sent_at', null)
    if (error) throw new Error(error.message)
    return count
  }

  const results = { poslano: 0, odbijeno: 0, nepoznato: 0 }
  try {
    if (new URL(request.url).searchParams.get('slanje') !== 'da') return NextResponse.json({ probno: true, ceka: await waiting() })
    if (process.env.RANG_LISTE_SLANJE_ENABLED !== 'true' || !emailReady()) {
      return NextResponse.json({ error: 'Slanje nije uključeno.' }, { status: 503 })
    }

    const started = Date.now()
    while (Date.now() - started < START_LIMIT_MS) {
      const { data: batch, error } = await db.rpc('claim_rank_list_batch', { p_limit: 100 })
      if (error) throw new Error(error.message)
      if (!batch.length) break
      const outcome = await sendEmail(batch.map(publishedEmail), `rang-liste-${batch[0].id}`)
      if (outcome === 'sent') { results.poslano += batch.length; continue }
      if (outcome === 'rejected') {
        // Ništa nije poslano: vrati skupinu i stani, isti bi se kvar ponovio.
        results.odbijeno += batch.length
        const { error: releaseError } = await db.rpc('release_rank_list_batch', { p_ids: batch.map(b => b.id) })
        if (releaseError) throw new Error(releaseError.message)
      } else {
        // Možda je poslano. Radije jedna poruka manje nego dvije; provjeri u Resendu.
        results.nepoznato += batch.length
        console.error('[rang-liste] nepoznat ishod:', batch.map(b => b.id).join(','))
      }
      break
    }
    return NextResponse.json({ ...results, ceka: await waiting() }, { status: results.odbijeno || results.nepoznato ? 502 : 200 })
  } catch (error) {
    console.error('[rang-liste] slanje:', error.message)
    return NextResponse.json({ ...results, error: 'Interna greška.' }, { status: 500 })
  }
}
