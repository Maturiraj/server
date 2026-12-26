import { ECDH } from 'node:crypto'

// Isto pravilo provode ograničenje push_subscriptions_input_valid u bazi i modul
// prijemni pri prijavi gosta; mijenjaj ih zajedno.
const SERVICES = [
  /^fcm\.googleapis\.com$/,
  /^(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^(?:[a-z0-9-]+\.)*push\.apple\.com$/,
  /^(?:[a-z0-9-]+\.)+notify\.windows\.com$/,
]

export function validEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1024) return false
  let url
  try { url = new URL(endpoint) } catch { return false }
  return url.href === endpoint && url.protocol === 'https:' && !url.port && !url.username && !url.password
    && !endpoint.includes('#') && url.pathname.length > 1 && SERVICES.some(s => s.test(url.hostname))
}

const bytes = (value, length) =>
  (typeof value === 'string' && new RegExp(`^[A-Za-z0-9_-]{${length}}={0,2}$`).test(value) ? Buffer.from(value, 'base64url') : null)

/** Bez točke na krivulji šifriranje poruke uvijek pada, pa slanje nikad ne uspije. */
export function validKeys(p256dh, auth) {
  const key = bytes(p256dh, 87)
  if (key?.length !== 65 || key[0] !== 4 || bytes(auth, 22)?.length !== 16) return false
  try { return !!ECDH.convertKey(key, 'prime256v1') } catch { return false }
}
