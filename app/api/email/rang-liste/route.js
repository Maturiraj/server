import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { CONSENT_VERSION, confirmationEmail, emailReady, hashIp, hashToken, newToken, sendEmail } from '@/lib/email/rangListe'

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/
const json = (body, status) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const fail = (status, code, error) => json({ error, code }, status)

// POST /api/email/rang-liste { email, privola: true }
// 202 { status: 'provjeri_email' } i kad je adresa već prijavljena, da se ne otkriva.
export async function POST(request) {
  const site = request.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin') return fail(403, 'FORBIDDEN', 'Zahtjev nije dopušten.')

  const body = await request.json().catch(() => null)
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!email || email.length > 254 || !EMAIL.test(email)) return fail(400, 'EMAIL_INVALID', 'Upiši ispravnu email adresu.')
  if (body.privola !== true) return fail(400, 'CONSENT_REQUIRED', 'Za obavijest je potrebna privola.')
  if (!emailReady()) return fail(503, 'UNAVAILABLE', 'Obavijesti trenutačno nisu dostupne.')

  // Na Vercelu x-forwarded-for postavlja platforma; prva adresa je posjetitelj.
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'nepoznato'
  const token = newToken()
  const { data, error } = await createAdminClient().rpc('request_rank_list_subscription', {
    p_email: email, p_consent_version: CONSENT_VERSION, p_token_hash: hashToken(token), p_ip_hash: hashIp(ip),
  })
  if (error) {
    console.error('[rang-liste] prijava:', error.message)
    return fail(500, 'ERROR', 'Prijava nije uspjela. Pokušaj ponovno.')
  }
  if (data === 'limited') return fail(429, 'TOO_MANY', 'Previše zahtjeva. Pokušaj kasnije.')
  if (data === 'send' && await sendEmail(confirmationEmail(email, token)) === 'rejected') {
    // Bez poslane potvrde redak bi sat vremena blokirao novi pokušaj.
    await createAdminClient().from('rank_list_subscriptions').delete().eq('confirm_token_hash', hashToken(token))
    return fail(502, 'EMAIL_FAILED', 'Potvrdu nije moguće poslati. Provjeri adresu i pokušaj ponovno.')
  }
  return json({ status: 'provjeri_email' }, 202)
}
