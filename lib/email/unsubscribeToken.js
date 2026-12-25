import 'server-only'
import { createHmac, timingSafeEqual } from 'node:crypto'

// Token: <userId>.<HMAC-SHA256 hex>. Isti format izrađuje
// supabase/functions/weekly-reminder/index.ts — mijenjaj ih zajedno.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const sign = (userId, secret) => createHmac('sha256', secret).update(`unsubscribe:${userId}`).digest()

export function createUnsubscribeToken(userId, secret = process.env.UNSUBSCRIBE_SECRET) {
  if (!secret) throw new Error('UNSUBSCRIBE_SECRET nije postavljen')
  return `${userId}.${sign(userId, secret).toString('hex')}`
}

/** @returns {string|null} userId ako je potpis ispravan; bez tajne uvijek null */
export function verifyUnsubscribeToken(token, secret = process.env.UNSUBSCRIBE_SECRET) {
  if (!secret || typeof token !== 'string') return null
  const [userId, signature, extra] = token.split('.')
  if (extra !== undefined || !UUID.test(userId) || !/^[0-9a-f]{64}$/.test(signature ?? '')) return null
  return timingSafeEqual(Buffer.from(signature, 'hex'), sign(userId, secret)) ? userId : null
}
