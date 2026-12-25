import 'server-only'

/**
 * Ime bira korisnik, a email šalje naša domena: izbaci sve čime bi se u poruku
 * mogao podmetnuti link ili HTML.
 */
export function safeInviterName(name) {
  const clean = String(name ?? '').normalize('NFC').replace(/[^\p{L}\p{M}' -]/gu, ' ').replace(/\s+/g, ' ').trim()
  return clean.slice(0, 40).trim() || 'Član obitelji'
}

export function familyInviteEmail({ inviterName, role, url }) {
  const name = safeInviterName(inviterName).replaceAll("'", '&#39;')
  const as = role === 'parent' ? 'roditelja' : 'studenta'
  const text = `${safeInviterName(inviterName)} te poziva kao ${as} u obiteljski račun na Maturiraj.hr.\n\n` +
    `Otvori poziv: ${url}\n\nLink vrijedi 7 dana i može se iskoristiti jednom. Prijavit ćeš se svojim računom i ` +
    'svojom lozinkom. Ako ne poznaješ ovu osobu, zanemari poruku.'
  const html = `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;color:#111">
  <h2>Poziv u obiteljski račun</h2>
  <p><strong>${name}</strong> te poziva kao ${as} u obiteljski račun na Maturiraj.hr.</p>
  <p><a href="${url}" style="display:inline-block;padding:12px 20px;border-radius:10px;background:#4b7bff;color:#fff;text-decoration:none">Otvori poziv</a></p>
  <p style="font-size:13px;color:#555">Link vrijedi 7 dana i može se iskoristiti jednom. Prijavit ćeš se svojim računom i svojom lozinkom. Ako ne poznaješ ovu osobu, zanemari poruku.</p>
</div>`
  return { subject: 'Poziv u obiteljski račun — Maturiraj.hr', text, html }
}

/** @returns {Promise<boolean>} je li Resend prihvatio poruku */
export async function sendFamilyInvite({ to, ...invite }) {
  const key = process.env.RESEND_API_KEY
  if (!key) return false
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'Maturiraj <noreply@maturiraj.hr>', to, ...familyInviteEmail(invite) }),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) console.error('[family] slanje poziva:', res.status)
    return res.ok
  } catch (error) {
    console.error('[family] slanje poziva:', error?.name)
    return false
  }
}
