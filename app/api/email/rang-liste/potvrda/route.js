import { createAdminClient } from '@/lib/supabase/admin'
import { hashToken, isToken, optOutUrl, page } from '@/lib/email/rangListe'

const invalid = () => page('Poveznica ne vrijedi', '<p>Istekla je ili nije potpuna. Prijavi se ponovno u kalkulatoru.</p>', 400)

// GET samo prikazuje gumb: provjere poveznica u emailu otvaraju GET i ne smiju
// potvrditi prijavu umjesto osobe.
export async function GET(request) {
  const token = new URL(request.url).searchParams.get('token')
  if (!isToken(token)) return invalid()
  return page('Potvrdi obavijesti', `<p>Poslat ćemo ti samo obavijesti za teme iz poruke. Odjaviti se možeš jednim klikom.</p>
<form method="post"><input type="hidden" name="token" value="${token}"><button style="padding:12px 20px;border:0;border-radius:10px;background:#4b7bff;color:#fff;font-size:16px">Imam 16 ili više godina i potvrđujem</button></form>`)
}

export async function POST(request) {
  const token = (await request.formData().catch(() => null))?.get('token')
  if (!isToken(token)) return invalid()
  const { data, error } = await createAdminClient().rpc('confirm_rank_list_subscription', { p_token_hash: hashToken(token) })
  if (error) {
    console.error('[rang-liste] potvrda:', error.message)
    return page('Potvrda nije uspjela', '<p>Pokušaj ponovno za nekoliko minuta.</p>', 500)
  }
  return data ? page('Prijava je potvrđena', `<p>Javit ćemo ti kad bude novosti za odabrane teme.</p><p><a href="${optOutUrl(data)}" style="color:#7b9cff">Odjavi se i obriši adresu</a></p>`) : invalid()
}
