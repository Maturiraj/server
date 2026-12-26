import { createAdminClient } from '@/lib/supabase/admin'
import { page, verifyOptOut } from '@/lib/email/rangListe'

// Odjava briše adresu. GET je poveznica u poruci, POST je gumb "Odjava" u
// programu za email (RFC 8058).
async function optOut(request) {
  const id = verifyOptOut(new URL(request.url).searchParams.get('token'))
  if (!id) return page('Poveznica ne vrijedi', '<p>Otvori poveznicu za odjavu iz poruke koju si primio ili primila.</p>', 400)
  const { error } = await createAdminClient().from('rank_list_subscriptions').delete().eq('id', id)
  if (error) {
    console.error('[rang-liste] odjava:', error.message)
    return page('Odjava nije uspjela', '<p>Pokušaj ponovno za nekoliko minuta.</p>', 500)
  }
  return page('Odjava je gotova', '<p>Tvoja adresa je obrisana.</p>')
}

export const GET = optOut
export const POST = optOut
