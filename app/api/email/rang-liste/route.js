import { NextResponse, after } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { CONSENT_VERSIONS, TOPICS, confirmationEmail, emailReady, hashEmail, hashNetwork, hashToken, newToken, sendEmail } from '@/lib/email/rangListe'

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/
const json = (body, status) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const fail = (status, code, error) => json({ error, code }, status)

// POST /api/email/rang-liste { email, teme: [...], dob16: true, privola: true, verzija }
// dob16 je izjava "imam 16 ili više godina". Datum rođenja se ne traži ni ne sprema.
// 202 { status: 'provjeri_email' } i kad je adresa već prijavljena, da se ne otkriva.
// Prijavljena adresa s drugim temama dobiva novu potvrdu; dotad vrijede stare.
export async function POST(request) {
  const site = request.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin') return fail(403, 'FORBIDDEN', 'Zahtjev nije dopušten.')

  const body = await request.json().catch(() => null)
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!email || email.length > 254 || !EMAIL.test(email)) return fail(400, 'EMAIL_INVALID', 'Upiši ispravnu email adresu.')
  const topics = Array.isArray(body.teme) ? [...new Set(body.teme)] : []
  if (!topics.length || !topics.every(t => typeof t === 'string' && Object.hasOwn(TOPICS, t))) return fail(400, 'TOPIC_INVALID', 'Odaberi barem jednu temu.')
  if (body.dob16 !== true) return fail(400, 'AGE_REQUIRED', 'Obavijesti su dostupne samo osobama koje imaju 16 ili više godina.')
  if (body.privola !== true || !CONSENT_VERSIONS.includes(body.verzija)) return fail(400, 'CONSENT_REQUIRED', 'Za obavijesti je potrebna privola. Osvježi stranicu i pokušaj ponovno.')
  if (!emailReady()) return fail(503, 'UNAVAILABLE', 'Obavijesti trenutačno nisu dostupne.')

  // Na Vercelu x-forwarded-for postavlja platforma; prva adresa je posjetitelj.
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'nepoznato'
  const token = newToken()
  const { data, error } = await createAdminClient().rpc('request_rank_list_subscription', {
    p_email: email, p_topics: topics, p_version: body.verzija, p_token_hash: hashToken(token), p_ip_hash: hashNetwork(ip), p_email_hash: hashEmail(email),
  })
  if (error) {
    console.error('[rang-liste] prijava:', error.message)
    return fail(500, 'ERROR', 'Prijava nije uspjela. Pokušaj ponovno.')
  }
  if (data === 'limited') return fail(429, 'TOO_MANY', 'Previše zahtjeva. Pokušaj kasnije.')
  // Nakon odgovora, da ni trajanje ni kvar slanja ne otkriju je li adresa nova.
  if (data === 'send') after(async () => {
    if (await sendEmail(confirmationEmail(email, token, topics)) !== 'rejected') return
    await createAdminClient().rpc('reopen_rank_list_request', { p_token_hash: hashToken(token) })
  })
  return json({ status: 'provjeri_email' }, 202)
}
