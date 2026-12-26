// Zajedničke provjere za rute koje rade i bez prijave.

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
