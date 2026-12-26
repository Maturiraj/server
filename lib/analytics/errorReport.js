// Opis kvara koji smije u bazu. Izvorna poruka može sadržavati odgovor učenika ili
// e-poštu, pa se nikad ne sprema: prepoznaju se samo poznati oblici poruka, a od
// ostalih ostaju vrsta greške i mjesto u kodu. Isti kod čisti na obje strane.

const NAME = "([A-Za-z_$][\\w$]{0,39})"
const PATH = "([A-Za-z_$][\\w$]{0,39}(?:\\.[A-Za-z_$][\\w$]{0,39}){0,3})"
const CODE = '((?:PGRST\\d{3}|[0-9][0-9A-Z]{4}|E[A-Z]{4,15}))'
const TEMPLATES = [
  [`Cannot (read|set) properties of (undefined|null)(?: \\((?:reading|setting) '${NAME}'\\))?`,
    (m) => `Cannot ${m[1]} properties of ${m[2]}${m[3] ? ` (${m[1] === 'read' ? 'reading' : 'setting'} '${m[3]}')` : ''}`],
  [`(undefined|null) is not an object(?: \\(evaluating '${PATH}'\\))?`,
    (m) => `${m[1]} is not an object${m[2] ? ` (evaluating '${m[2]}')` : ''}`],
  [`${PATH} is not (a function|a constructor|defined|iterable)`, (m) => `${m[1]} is not ${m[2]}`],
  [`Can't find variable: ${NAME}`, (m) => `${m[1]} is not defined`],
  ['Minified React error #(\\d{1,4})', (m) => `Minified React error #${m[1]}`],
  ['Hydration failed|hydrating', () => 'Hydration failed'],
  ['Loading (?:CSS )?chunk|Failed to load chunk|dynamically imported module', () => 'Loading chunk failed'],
  ['Failed to fetch|Load failed|NetworkError|fetch failed', () => 'Failed to fetch'],
  ['is not valid JSON|JSON\\.parse|Unexpected (?:token|end of JSON)|JSON Parse error', () => 'is not valid JSON'],
  ['Maximum call stack|too much recursion', () => 'Maximum call stack'],
  ['exceeded the quota|QuotaExceeded', () => 'exceeded the quota'],
  ['Invalid time value|Invalid Date', () => 'Invalid time value'],
  ['timed? ?out|aborted due to timeout', () => 'timed out'],
  [`^kod ${CODE}$`, (m) => `kod ${m[1]}`],
].map(([source, format]) => [new RegExp(source), format])
const CODE_ONLY = new RegExp(`^${CODE}$`)

const NOISE = /^Script error\.?$|ResizeObserver loop/
const EXTENSION = /(?:chrome|moz|safari-web)-extension:/
const text = (value) => (typeof value === 'string' ? value.slice(0, 4000) : '')

function knownMessage(value) {
  for (const [pattern, format] of TEMPLATES) {
    const match = pattern.exec(value)
    if (match) return format(match)
  }
  return ''
}

/** /dijete/3f2a…?x=1 → /dijete/[x]. Ostaju samo riječi, oznake poglavlja i predlošci ruta. */
export function routeTemplate(path) {
  const segments = text(path).split(/[?#]/)[0].split('/').filter((s) => s && !/^\(.*\)$/.test(s)).slice(0, 5)
  return `/${segments.map((s) => (
    (s.length <= 24 && /^[a-z]+(?:-[a-z]+)*(?:-?\d{1,2})?$/.test(s)) || /^\[{1,2}(?:\.{3})?[A-Za-z]{1,20}\]{1,2}$/.test(s) ? s : '[x]'
  )).join('/')}`
}

const LOCATION = /^[\w.~-]{1,80}:\d{1,7}:\d{1,7}$/
function firstLocation(stack) {
  const match = /[/\\]([\w.~-]{1,80}\.(?:m?js|jsx|tsx?))(?:\?[^\s:)]*)?:(\d{1,7}):(\d{1,7})/.exec(stack)
  return match ? `${match[1]}:${match[2]}:${match[3]}` : ''
}

const safeName = (value) => (/^(?:[A-Z][A-Za-z]{0,34})?(?:Error|Exception)$/.test(value) ? value : 'Error')

/** @returns {{route: string, name: string, message: string, location: string}|null} */
export function describeError(error, path) {
  const message = text(typeof error === 'string' ? error : error?.message)
  const stack = text(error?.stack)
  if (NOISE.test(message) || EXTENSION.test(stack)) return null
  const code = text(error?.code)
  return {
    route: routeTemplate(path),
    name: safeName(text(error?.name)),
    message: knownMessage(message) || (CODE_ONLY.test(code) ? `kod ${code}` : ''),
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
    const report = describeError(error, window.location.pathname)
    if (!report) return
    const key = JSON.stringify(report)
    if (sent.size >= 5 || sent.has(key)) return
    sent.add(key)
    fetch('/api/quick-message/kvar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: key, keepalive: true, credentials: 'omit',
    }).catch(() => {})
  } catch { /* dojava ne smije izazvati novi kvar */ }
}
