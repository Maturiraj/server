import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { checkRateLimitByKey } from '@/lib/rate-limit'
import { DISCERE_SUBJECTS } from '@/lib/discere/subject-registry'
import { readSmallJson, sameOrigin, visitorKey } from '@/app/utils/publicRequest'

const SUBJECTS = new Set(DISCERE_SUBJECTS.map(({ id }) => id))
const SOURCES = ['ispit', 'skripta']
const REASONS = {
  netocno: 'incorrect', nejasno: 'ambiguous', zastarjelo: 'outdated',
  pravopis: 'typo', prikaz: 'media', drugo: 'other',
}
const HOUR = 3600_000
const SLOTS = 20 // prijava na sat; cijeli razred može dijeliti jednu mrežu
const PROBES = 4

const json = (body, status, headers) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
const fail = (status, code, error, headers) => json({ error, code }, status, headers)

/** Učenik u poruku zna upisati kontakt; on se ne sprema. */
function withoutContacts(text) {
  return text
    .replace(/\S+@\S+/g, '[uklonjeno]')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, '[uklonjeno]')
    .replace(/(?:\+|00)\d(?:[\s/-]?\d){7,13}|\b0\d(?:[\s/-]?\d){6,9}\b/g, '[uklonjeno]')
}

async function limitKey(request) {
  try {
    const { data } = await (await createClient()).auth.getUser()
    if (data?.user) return `racun:${data.user.id}`
  } catch { /* bez prijave vrijedi mrežna adresa */ }
  return visitorKey(request)
}

/** Do 20 prolaza na sat. Isprobava najviše četiri slučajna mjesta, pa ni odbijen zahtjev ne opterećuje bazu. */
async function limited(key) {
  const first = Math.floor(Math.random() * SLOTS)
  for (let i = 0; i < PROBES; i++) {
    const slot = (first + i * (SLOTS / PROBES)) % SLOTS
    if (!(await checkRateLimitByKey(key, `prijava-zadatka:${slot}`, HOUR)).limited) return false
  }
  return true
}

// POST /api/quick-message/zadatak { predmet, izvor, zadatak, vrsta, poruka? }
// Radi s prijavom i bez nje. Račun i adresa služe samo ograničenju i ne spremaju se uz prijavu.
export async function POST(request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN', 'Zahtjev nije dopušten.')
  const body = await readSmallJson(request, 4096)
  if (!body) return fail(400, 'INVALID', 'Prijava nije ispravna.')

  const { predmet, izvor, zadatak, vrsta } = body
  const poruka = body.poruka ?? ''
  if (!SUBJECTS.has(predmet) || !SOURCES.includes(izvor)
      || typeof zadatak !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(zadatak)
      || typeof vrsta !== 'string' || !Object.hasOwn(REASONS, vrsta) || typeof poruka !== 'string') {
    return fail(400, 'INVALID', 'Prijava nije ispravna.')
  }
  if (poruka.length > 300) return fail(400, 'MESSAGE_TOO_LONG', 'Poruka može imati najviše 300 znakova.')

  if (await limited(await limitKey(request))) {
    return fail(429, 'TOO_MANY', 'Previše prijava. Pokušaj kasnije.', { 'Retry-After': '3600' })
  }
  try {
    const { data, error } = await createAdminClient().rpc('submit_question_report', {
      p_subject: predmet, p_source: izvor, p_question: zadatak, p_reason: REASONS[vrsta],
      p_details: withoutContacts(poruka).slice(0, 300),
    })
    if (error) throw error
    if (data === 'limited') return fail(429, 'TOO_MANY', 'Previše prijava. Pokušaj kasnije.', { 'Retry-After': '3600' })
  } catch (error) {
    console.error('[prijava-zadatka]', error?.code ?? error?.name)
    return fail(503, 'UNAVAILABLE', 'Prijava nije spremljena. Pokušaj ponovno.')
  }
  return json({ ok: true }, 201)
}
