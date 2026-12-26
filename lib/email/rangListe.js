import 'server-only'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { appUrl } from '@/app/utils/appUrl'

// Oznaka teksta privole uz obrazac. Promijeni je zajedno s tekstom.
export const CONSENT_VERSION = 'rang-liste-2026-12'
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
export const hashIp = ip => sign(`ip:${ip}`).toString('hex')

const optOutToken = id => `${id}.${sign(id).toString('hex')}`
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

export function confirmationEmail(to, token) {
  const url = `${appUrl()}${PATH}/potvrda?token=${token}`
  const body = 'Zatražena je obavijest kad izađu rang-liste za upis na studije. Potvrdi da je ovo tvoja adresa.'
  const note = 'Poveznica vrijedi 7 dana. Ako ovo nije tvoj zahtjev, zanemari poruku: bez potvrde ne šaljemo ništa.'
  return {
    from: FROM, to, subject: 'Potvrdi obavijest o rang-listama — Maturiraj.hr',
    text: `${body}\n\nPotvrda: ${url}\n\n${note}`,
    html: layout('Potvrdi svoju adresu', body, url, 'Otvori potvrdu', note),
  }
}

export function publishedEmail({ id, email }) {
  const optOut = `${appUrl()}${PATH}/odjava?token=${optOutToken(id)}`
  const url = 'https://www.postani-student.hr'
  const body = 'Rang-liste za upis na studije su objavljene. Svoj položaj provjeri na stranici Postani student.'
  const note = 'Ovo je jedina poruka po tvojoj prijavi.'
  return {
    from: FROM, to: email, subject: 'Rang-liste su objavljene — Maturiraj.hr',
    text: `${body}\n\n${url}\n\n${note}\nOdjava i brisanje adrese: ${optOut}`,
    html: layout('Rang-liste su objavljene', body, url, 'Otvori Postani student', `${note} <a href="${optOut}">Odjavi se i obriši adresu</a>`),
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
