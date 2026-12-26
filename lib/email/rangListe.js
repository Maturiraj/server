import 'server-only'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { appUrl } from '@/app/utils/appUrl'

// Oznake tekstova privole koje obrazac smije poslati. Novi tekst dobiva novu
// oznaku; stara ostaje dok je neka otvorena stranica još može poslati.
export const CONSENT_VERSIONS = ['obavijesti-2026-12']

export const TOPICS = { 'rang-liste': 'rang-liste', rezultati: 'rezultati mature', prijemni: 'prijemni ispiti', prijave: 'rokovi prijava' }

// Datumi upisa: studij.hr/kalendar (AZVO), rezultati: content/termini/matura-2027.json
// (NCVVO). Provjereno 26. 12. 2026. Slanje je moguće samo od `od` do `do`, da
// pogrešno pokretanje ne pošalje obavijest prerano ni prekasno.
// Tema "prijemni" još nema događaja: rokovi fakulteta za 2027. nisu objavljeni.
export const EVENTS = {
  'prijave-pocetak-2027': { tema: 'prijave', od: '2027-02-01', do: '2027-02-08', naslov: 'Prijave studija su otvorene', tekst: 'Počele su prijave za upis na studije. Ljetni rok traje do 16. srpnja 2027. u 13:59, a neki fakulteti imaju raniji rok.' },
  'rang-liste-orijentacijske-2027': { tema: 'rang-liste', od: '2027-04-26', do: '2027-05-03', naslov: 'Orijentacijske rang-liste su objavljene', tekst: 'Objavljene su orijentacijske rang-liste za upis na studije. Poredak se još mijenja.' },
  'rang-liste-privremene-2027': { tema: 'rang-liste', od: '2027-07-07', do: '2027-07-15', naslov: 'Privremene rang-liste su objavljene', tekst: 'Objavljene su privremene rang-liste ljetnog roka. Listu prioriteta možeš mijenjati do 16. srpnja 2027. u 13:59.' },
  'rezultati-privremeni-2027': { tema: 'rezultati', od: '2027-07-07', do: '2027-07-09', naslov: 'Privremeni rezultati mature su objavljeni', tekst: 'Objavljeni su privremeni rezultati ljetnog roka državne mature. Prigovori se podnose do 9. srpnja 2027.' },
  'prijave-kraj-ljeto-2027': { tema: 'prijave', od: '2027-07-12', do: '2027-07-15', naslov: 'Prijave studija završavaju 16. srpnja', tekst: 'Prijave i promjene liste prioriteta u ljetnom roku završavaju 16. srpnja 2027. u 13:59. Neki fakulteti imaju raniji rok.' },
  'rang-liste-konacne-ljeto-2027': { tema: 'rang-liste', od: '2027-07-16', do: '2027-07-23', naslov: 'Konačne rang-liste su objavljene', tekst: 'Objavljene su konačne rang-liste ljetnog roka za upis na studije.' },
  'rezultati-konacni-2027': { tema: 'rezultati', od: '2027-07-16', do: '2027-07-23', naslov: 'Konačni rezultati mature su objavljeni', tekst: 'Objavljeni su konačni rezultati ljetnog roka državne mature.' },
  'rang-liste-konacne-jesen-2027': { tema: 'rang-liste', od: '2027-09-15', do: '2027-09-22', naslov: 'Konačne rang-liste jesenskog roka su objavljene', tekst: 'Objavljene su konačne rang-liste jesenskog roka za upis na studije.' },
}

/** Je li danas (Zagreb) u razdoblju u kojem se događaj smije poslati. */
export function eventOpen(event, now = new Date()) {
  const today = now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Zagreb' })
  return today >= event.od && today <= event.do
}
const PATH = '/api/email/rang-liste'
const FROM = 'Maturiraj <noreply@maturiraj.hr>'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const secret = () => process.env.UNSUBSCRIBE_SECRET || ''
const sign = text => createHmac('sha256', secret()).update(`rang-liste:${text}`).digest()

/** Bez ključa za slanje i tajne za odjavu prijava se ne prima. */
export const emailReady = () => !!process.env.RESEND_API_KEY && !!secret()

export const hashToken = token => createHash('sha256').update(token).digest('hex')
export const newToken = () => randomBytes(32).toString('hex')
export const isToken = token => typeof token === 'string' && /^[0-9a-f]{64}$/.test(token)
export const hashEmail = email => sign(`email:${email}`).toString('hex')

/** Otisak mreže. IPv6 korisnik ima cijeli /64 blok, pa se broji blok, a ne adresa. */
export function hashNetwork(ip) {
  let network = ip
  if (ip.includes(':') && !ip.includes('.')) {
    const [head, tail = ''] = ip.toLowerCase().split('::')
    const left = head.split(':').filter(Boolean), right = tail.split(':').filter(Boolean)
    const full = ip.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left
    network = full.slice(0, 4).map(part => parseInt(part, 16).toString(16)).join(':')
  }
  return sign(`ip:${network}`).toString('hex')
}

export const optOutUrl = id => `${appUrl()}${PATH}/odjava?token=${id}.${sign(id).toString('hex')}`
/** @returns {string|null} id prijave ako je potpis ispravan */
export function verifyOptOut(token) {
  const [id, signature, extra] = typeof token === 'string' ? token.split('.') : []
  if (!secret() || extra !== undefined || !UUID.test(id ?? '') || !isToken(signature)) return null
  return timingSafeEqual(Buffer.from(signature, 'hex'), sign(id)) ? id : null
}

const layout = (title, body, url, action, note) => `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;color:#111">
  <h2>${title}</h2>
  <p>${body}</p>
  <p><a href="${url}" style="display:inline-block;padding:12px 20px;border-radius:10px;background:#4b7bff;color:#fff;text-decoration:none">${action}</a></p>
  <p style="font-size:13px;color:#555">${note}</p>
</div>`

export function confirmationEmail(to, token, topics) {
  const url = `${appUrl()}${PATH}/potvrda?token=${token}`
  const body = `Zatražene su obavijesti za teme: ${topics.map(t => TOPICS[t]).join(', ')}. Potvrdi da je ovo tvoja adresa.`
  const note = 'Poveznica vrijedi 7 dana. Ako ovo nije tvoj zahtjev, zanemari poruku: bez potvrde ne šaljemo ništa.'
  return {
    from: FROM, to, subject: 'Potvrdi obavijesti o upisima — Maturiraj.hr',
    text: `${body}\n\nPotvrda: ${url}\n\n${note}`,
    html: layout('Potvrdi svoju adresu', body, url, 'Otvori potvrdu', note),
  }
}

export function eventEmail(event, { id, email }) {
  const optOut = optOutUrl(id)
  const url = 'https://www.postani-student.hr'
  const note = 'Ovu poruku dobivaš jer su na ovoj adresi potvrđene obavijesti o upisima.'
  return {
    from: FROM, to: email, subject: `${event.naslov} — Maturiraj.hr`,
    text: `${event.tekst}\n\n${url}\n\n${note}\nOdjava i brisanje adrese: ${optOut}`,
    html: layout(event.naslov, event.tekst, url, 'Otvori Postani student', `${note} <a href="${optOut}">Odjavi se i obriši adresu</a>`),
    headers: { 'List-Unsubscribe': `<${optOut}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  }
}

/**
 * Šalje jednu poruku ili polje poruka (najviše 100).
 * @returns {Promise<'sent'|'rejected'|'unknown'>} unknown = Resend nije odgovorio
 */
export async function sendEmail(message, idempotencyKey) {
  try {
    const res = await fetch(`https://api.resend.com/emails${Array.isArray(message) ? '/batch' : ''}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json',
        ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }),
      },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(15_000),
    })
    if (res.ok) return 'sent'
    console.error('[rang-liste] Resend:', res.status)
    if (res.status === 409) {
      // Isti ključ s drugim sadržajem (npr. netko se odjavio): prvi zahtjev je primljen.
      const name = (await res.json().catch(() => null))?.name
      return name === 'invalid_idempotent_request' ? 'sent' : 'unknown'
    }
    return res.status >= 500 ? 'unknown' : 'rejected'
  } catch (error) {
    console.error('[rang-liste] Resend:', error?.name)
    return 'unknown'
  }
}

/** Mala samostalna stranica za poveznice iz emaila. */
export function page(title, body, status = 200) {
  return new Response(`<!doctype html><html lang="hr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#07090f;color:#e8ecf8;font-family:Arial,sans-serif"><main style="max-width:400px;padding:24px;line-height:1.6"><h1 style="font-size:24px">${title}</h1>${body}<p><a href="/" style="color:#7b9cff">Na početnu</a></p></main></body></html>`, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  })
}
