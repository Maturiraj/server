// Zajedničke provjere za rute koje rade i bez prijave.
import { checkRateLimitByKey } from '@/lib/rate-limit'

export function sameOrigin(request) {
  const site = request.headers.get('sec-fetch-site')
  return !site || site === 'same-origin'
}

/** Ključ za ograničenje zahtjeva. Na Vercelu x-forwarded-for postavlja platforma. */
export function visitorKey(request) {
  return `ip:${request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'nepoznato'}`
}

/** JSON objekt do `max` bajtova ili null. */
export async function readSmallJson(request, max) {
  if (Number(request.headers.get('content-length')) > max) return null
  try {
    const text = await request.text()
    if (Buffer.byteLength(text) > max) return null
    const body = JSON.parse(text)
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null
  } catch {
    return null
  }
}

const HOUR = 3600_000
const PROBES = 4

/** Isprobava četiri slučajna mjesta, pa ni odbijen zahtjev ne opterećuje bazu. Granica je zato približna. */
async function full(key, name, slots, windowMs) {
  const tried = new Set()
  while (tried.size < PROBES) {
    const slot = Math.floor(Math.random() * slots)
    if (tried.has(slot)) continue
    tried.add(slot)
    if (!(await checkRateLimitByKey(key, `${name}:${slot}`, windowMs)).limited) return false
  }
  return true
}

/** Je li potrošena satna ili dnevna granica za račun ili mrežu. */
export async function overLimit(key, name, { hour, day }) {
  return await full(key, `${name}:sat`, hour, HOUR) || await full(key, `${name}:dan`, day, 24 * HOUR)
}
