import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { DISCERE_SUBJECTS } from '@/lib/discere/subject-registry'
import { overLimit, readSmallJson, sameOrigin, visitorKey } from '@/app/utils/publicRequest'

const SUBJECTS = new Set(DISCERE_SUBJECTS.map(({ id }) => id))
const SOURCES = ['ispit', 'skripta']
const REASONS = {
  netocno: 'incorrect', nejasno: 'ambiguous', zastarjelo: 'outdated',
  pravopis: 'typo', prikaz: 'media', drugo: 'other',
}

const json = (body, status, headers) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
const fail = (status, code, error, headers) => json({ error, code }, status, headers)

const SEP = '[\\s()./_\\u2010-\\u2014-]{0,3}'
// Hrvatski broj: mobilni 9x i 6–7 znamenki, ostali 7–8 znamenki, uz pozivni broj ili nulu.
const PHONE = new RegExp(`(?<!\\d|\\d[.,])(?:(?:\\+|00)?385${SEP}0?${SEP}|\\(?0\\)?)(?:9(?:${SEP}\\d){7,8}|[1-7](?:${SEP}\\d){6,7})(?!\\d)`, 'g')
const FOREIGN = /(?<!\w)(?:\+|00[1-9])\d(?:[\s()./-]{0,3}\d){7,12}/g
// Binarni zapis, decimalni broj, datum i niz pojedinačnih znamenki nisu telefonski brojevi.
const NUMBER = /^[01\s]+$|^0\.\d+$|^\d{1,2}[./-]\s?\d{1,2}[./-]\s?\d{4}(?!\d)|^\d(?:\s\d)+$/
const withoutPhone = (match) => (NUMBER.test(match) ? match : '[uklonjeno]')

/** Učenik u poruku zna upisati kontakt. Uklanjaju se česti oblici; obrazac mora tražiti da ih ne upisuje. */
function withoutContacts(text) {
  return text
    .replace(/(?:https?:\/\/|www\.)\S+/gi, '[uklonjeno]')
    .replace(/[^\s@]+\s{0,2}(?:@|[([]at[)\]])\s{0,2}[^\s@]+?(?:\.|[([]dot[)\]])[a-z]{2,}/gi, '[uklonjeno]')
    .replace(/\S+\s{1,3}at\s{1,3}(?:live|proton|protonmail|gmail|hotmail|outlook|yahoo|icloud|net|skole)\.[a-z]{2,}/gi, '[uklonjeno]')
    .replace(/(?:(?:instagram|facebook|tiktok|snapchat|discord|linkedin|fb)\.(?:com|me|gg)|(?<!\w)(?:x\.com|t\.me|m\.me|wa\.me))\/\S+/gi, '[uklonjeno]')
    .replace(/(?<![\p{L}\p{N}_])(?:ig|insta|instagram|snap|snapchat|tiktok|discord)\s?:\s?\S+/giu, '[uklonjeno]')
    .replace(/(?<![\p{L}\p{N}_])@[\p{L}\p{N}_.]{2,}/gu, '[uklonjeno]')
    .replace(PHONE, withoutPhone)
    .replace(FOREIGN, withoutPhone)
}

async function limitFor(request) {
  try {
    const { data } = await (await createClient()).auth.getUser()
    if (data?.user) return [`racun:${data.user.id}`, { hour: 20, day: 40 }]
  } catch { /* bez prijave vrijedi mrežna adresa */ }
  return [visitorKey(request), { hour: 60, day: 150 }] // cijeli razred može dijeliti jednu mrežu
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
      || typeof zadatak !== 'string' || !/^[A-Za-z0-9_.,:-]{1,120}$/.test(zadatak)
      || typeof vrsta !== 'string' || !Object.hasOwn(REASONS, vrsta) || typeof poruka !== 'string') {
    return fail(400, 'INVALID', 'Prijava nije ispravna.')
  }
  if (poruka.length > 300) return fail(400, 'MESSAGE_TOO_LONG', 'Poruka može imati najviše 300 znakova.')

  const [key, limits] = await limitFor(request)
  if (await overLimit(key, 'prijava-zadatka', limits)) {
    return fail(429, 'TOO_MANY', 'Previše prijava. Pokušaj kasnije.', { 'Retry-After': '600' })
  }
  try {
    const { data, error } = await createAdminClient().rpc('submit_question_report', {
      p_subject: predmet, p_source: izvor, p_question: zadatak, p_reason: REASONS[vrsta],
      // Postgres ne prima nulti znak ni prepolovljen emoji.
      p_details: withoutContacts(poruka).slice(0, 300).toWellFormed().replaceAll('\0', ''),
    })
    if (error) throw error
    if (data === 'limited') return fail(429, 'TOO_MANY', 'Previše prijava. Pokušaj kasnije.', { 'Retry-After': '600' })
  } catch (error) {
    console.error('[prijava-zadatka]', error?.code ?? error?.name)
    return fail(503, 'UNAVAILABLE', 'Prijava nije spremljena. Pokušaj ponovno.')
  }
  return json({ ok: true }, 201)
}
