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
const SLOTS = 20 // zahtjeva na sat; cijeli razred može dijeliti jednu mrežu
const PROBES = 4

/** Do 20 prolaza na sat. Isprobava četiri slučajna mjesta, pa ni odbijen zahtjev ne opterećuje bazu. */
export async function hourlyLimited(key, name) {
  const tried = new Set()
  while (tried.size < PROBES) {
    const slot = Math.floor(Math.random() * SLOTS)
    if (tried.has(slot)) continue
    tried.add(slot)
    if (!(await checkRateLimitByKey(key, `${name}:${slot}`, HOUR)).limited) return false
  }
  return true
}
