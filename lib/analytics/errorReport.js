// Opis kvara koji smije u bazu. Izvorna poruka može sadržavati odgovor učenika ili
// e-poštu, pa se nikad ne sprema: prepoznaju se samo poznati oblici poruka, a od
// ostalih ostaju vrsta greške i mjesto u kodu. Isti kod čisti na obje strane.

const CODE = /^(?:PGRST\d{3}|[0-9][0-9A-Z]{4}|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EPIPE|ENOENT)$/
// Poruka je uvijek jedan od ovih tekstova. Naziv polja ili varijable se ne prenosi,
// jer i on može biti upisan odgovor; mjesto u kodu govori gdje je kvar.
// Isti popisi poruka i vrsta provjeravaju se u migraciji 20261226114000.
const TEMPLATES = [
  [/Cannot (?:read|set) propert(?:y|ies) of undefined|undefined is not an object/, 'Cannot read properties of undefined'],
  [/Cannot (?:read|set) propert(?:y|ies) of null|null is not an object/, 'Cannot read properties of null'],
  [/is not a function/, 'is not a function'],
  [/is not a constructor/, 'is not a constructor'],
  [/is not iterable/, 'is not iterable'],
  [/is not defined|Can't find variable/, 'is not defined'],
  [/Minified React error #(\d{1,3})(?!\d)/, (m) => `Minified React error #${m[1]}`],
  [/Hydration failed|hydrating/, 'Hydration failed'],
  [/Loading (?:CSS )?chunk|Failed to load chunk|dynamically imported module/, 'Loading chunk failed'],
  [/Failed to fetch|Load failed|NetworkError|fetch failed/, 'Failed to fetch'],
  [/is not valid JSON|JSON\.parse|Unexpected (?:token|end of JSON)|JSON Parse error/, 'is not valid JSON'],
  [/Maximum call stack|too much recursion/, 'Maximum call stack'],
  [/exceeded the quota|QuotaExceeded/, 'exceeded the quota'],
  [/Invalid time value|Invalid Date/, 'Invalid time value'],
  [/timed? ?out/, 'timed out'],
  [/^kod ([0-9A-Z]{5,16})$/, (m) => (CODE.test(m[1]) ? m[0] : '')],
]
const NAMES = new Set([
  'Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'URIError', 'AggregateError', 'AbortError', 'TimeoutError',
  'NetworkError', 'NotAllowedError', 'NotFoundError', 'NotSupportedError', 'InvalidStateError', 'SecurityError', 'QuotaExceededError',
  'ChunkLoadError', 'PostgrestError', 'AuthApiError', 'AuthError', 'AuthSessionMissingError',
])
// Stvarni dijelovi adresa aplikacije; sve ostalo (oznake, imena, pogrešno upisane adrese) postaje [x].
const WORDS = new Set((
  'ab admin admin-pragovi ai-profesor atlas auth checklist compare confirm dashboard dijete discere engleski engleski-simulator '
  + 'formule game hrv hrvatski impressum kalkulator kolacici login matematika medicinar nova-lozinka obavijesti obitelj odabir-uloge '
  + 'plan-ucenja postavke povezi poziv pregled preporuke pretplata prijava prijemni privatnost pro racun roditelji rokovi runner '
  + 'simulator skripte sociologija success termini test-sim uspjeh uvidi uvjeti zaboravljena-lozinka '
  + 'mat eng soc bio kem fiz pov geo niza visa'
).split(' '))

const NOISE = /^Script error\.?$|ResizeObserver loop/
const EXTENSION = /(?:chrome|moz|safari-web)-extension:/
const text = (value) => (typeof value === 'string' ? value.slice(0, 4000) : '')

function knownMessage(value) {
  for (const [pattern, result] of TEMPLATES) {
    const match = pattern.exec(value)
    if (match) return typeof result === 'string' ? result : result(match)
  }
  return ''
}

const split = (path) => text(path).split(/[?#]/)[0].split('/').filter((s) => s && !/^\(.*\)$/.test(s)).slice(0, 5)

/** Adresa iz preglednika: /dijete/3f2a…?x=1 → /dijete/[x]. Ostaju poznate riječi i oznake poglavlja. */
export function routeTemplate(path) {
  return `/${split(path).map((s) => (WORDS.has(s) || /^(?:[ph]|poglavlje-?)\d{2}[ab]?$/.test(s) ? s : '[x]')).join('/')}`
}

/** Predložak rute koji daje Next, npr. /api/sim/[subject]/grade; dolazi iz koda, ne iz zahtjeva. */
export function serverRoute(path) {
  return `/${split(path).map((s) => (/^[a-z][a-z0-9-]{0,23}$/.test(s) || /^\[{1,2}(?:\.{3})?[A-Za-z]{1,20}\]{1,2}$/.test(s) ? s : '[x]')).join('/')}`
}

// Nazivi paketa u pregledniku: mala slova, brojke i crtice.
const LOCATION = /^[a-z0-9~_-]{1,40}(?:\._)?\.js:\d{1,7}:\d{1,7}$/
const FRAME = /[/\\]([\w.~[\]-]{1,75}\.(?:m?js|jsx|tsx?))(?:\?[^\s:)]*)?:(\d{1,7}):(\d{1,7})/
/** Prvi redak vlastitog koda; okvir i paketi se preskaču. */
function firstLocation(stack) {
  const frames = stack.split('\n').filter((line) => FRAME.test(line))
  const match = FRAME.exec(frames.find((line) => !/node_modules|\.runtime\.(?:prod|dev)\.js|node:/.test(line)) ?? frames[0] ?? '')
  return match ? `${match[1]}:${match[2]}:${match[3]}` : ''
}

const safeName = (value) => (NAMES.has(value) ? value : 'Error')

/** @returns {{route: string, name: string, message: string, location: string}|null} */
export function describeError(error, route) {
  const message = text(typeof error === 'string' ? error : error?.message)
  const stack = text(error?.stack)
  if (NOISE.test(message) || EXTENSION.test(stack)) return null
  const code = text(error?.code)
  return {
    route,
    name: safeName(text(error?.name)),
    message: knownMessage(message) || (CODE.test(code) ? `kod ${code}` : ''),
    location: firstLocation(stack),
  }
}

/** Opis koji je poslao preglednik, ponovno očišćen; njemu se ne vjeruje. */
export function cleanReport(body) {
  if (!body || !text(body.route).startsWith('/')) return null
  const location = text(body.location)
  return {
    route: routeTemplate(body.route),
    name: safeName(text(body.name)),
    message: knownMessage(text(body.message)),
    location: LOCATION.test(location) ? location : '',
  }
}

const sent = new Set()
/** Šalje kvar iz preglednika: svaku vrstu jednom i najviše pet po učitavanju stranice. */
export function reportClientError(error) {
  try {
    const report = describeError(error, routeTemplate(window.location.pathname))
    if (!report) return
    const key = JSON.stringify(report)
    if (sent.size >= 5 || sent.has(key)) return
    sent.add(key)
    fetch('/api/quick-message/kvar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: key, keepalive: true, credentials: 'omit',
    }).catch(() => {})
  } catch { /* dojava ne smije izazvati novi kvar */ }
}
