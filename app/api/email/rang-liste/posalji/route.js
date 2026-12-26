import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { EVENTS, emailReady, eventEmail, eventOpen, sendEmail } from '@/lib/email/rangListe'

export const maxDuration = 300
const START_LIMIT_MS = 240_000

// Pokreće se ručno, kad je događaj stvarno nastupio:
//   POST /api/email/rang-liste/posalji?dogadaj=ID           samo broji
//   POST /api/email/rang-liste/posalji?dogadaj=ID&slanje=da šalje
// uz Authorization: Bearer CRON_SECRET. Slanje traži i RANG_LISTE_SLANJE_ENABLED=true.
// Ponovljeni poziv istog događaja šalje samo onima koji ga još nisu dobili, a
// skupinu s nepotvrđenim ishodom ponavlja s istom oznakom (unutar 23 sata).
export async function POST(request) {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const db = createAdminClient()
  const params = new URL(request.url).searchParams
  const id = params.get('dogadaj') || ''
  const event = Object.hasOwn(EVENTS, id) ? EVENTS[id] : null
  if (!event) return NextResponse.json({ error: 'Nepoznat događaj.', dogadaji: Object.keys(EVENTS) }, { status: 400 })
  const waiting = async () => {
    const { data, error } = await db.rpc('count_rank_list_waiting', { p_event: id, p_topic: event.tema })
    if (error) throw new Error(error.message)
    return { ceka: data.waiting, nedovrseno: data.unfinished }
  }

  const results = { poslano: 0, odbijeno: 0, nepoznato: 0 }
  try {
    if (params.get('slanje') !== 'da') return NextResponse.json({ probno: true, otvoreno: eventOpen(event), ...await waiting() })
    if (process.env.RANG_LISTE_SLANJE_ENABLED !== 'true' || !emailReady()) {
      return NextResponse.json({ error: 'Slanje nije uključeno.' }, { status: 503 })
    }
    if (!eventOpen(event)) return NextResponse.json({ error: `Događaj se šalje od ${event.od} do ${event.do}.` }, { status: 409 })

    const started = Date.now()
    let unclear = 0
    while (Date.now() - started < START_LIMIT_MS) {
      const { data: batch, error } = await db.rpc('claim_rank_list_batch', { p_event: id, p_topic: event.tema, p_limit: 100 })
      if (error) throw new Error(error.message)
      if (!batch.length) break
      const key = `${id}-${batch[0].batch}`
      const mails = batch.map(b => eventEmail(event, b))
      const settle = async outcome => {
        const { data, error: settleError } = await db.rpc('settle_rank_list_batch', { p_batch: batch[0].batch, p_outcome: outcome })
        if (settleError) throw new Error(settleError.message)
        return data
      }
      let outcome = await settle(await sendEmail(mails, key))
      if (outcome === 'unknown') outcome = await settle(await sendEmail(mails, key))
      results[{ sent: 'poslano', rejected: 'odbijeno', unknown: 'nepoznato' }[outcome]] += batch.length
      // Jedna nejasna skupina ne smije zaustaviti ostale, a trajan kvar smije.
      if (outcome === 'rejected' || (outcome === 'unknown' && ++unclear >= 3)) break
    }
    return NextResponse.json({ ...results, ...await waiting() }, { status: results.odbijeno || results.nepoznato ? 502 : 200 })
  } catch (error) {
    console.error('[rang-liste] slanje:', error.message)
    return NextResponse.json({ ...results, error: 'Interna greška.' }, { status: 500 })
  }
}
