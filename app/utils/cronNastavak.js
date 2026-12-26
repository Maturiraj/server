import { appUrl } from '@/app/utils/appUrl'

/**
 * Pokreće sljedeću seriju zakazane rute u zasebnom pozivu, s vlastitim
 * ograničenjem trajanja. Odgovor se ne čeka, pa je istek vremena očekivan.
 */
export async function continueCron(path, params) {
  try {
    const res = await fetch(`${appUrl()}${path}?${new URLSearchParams(params)}`, {
      headers: { 'Authorization': `Bearer ${process.env.CRON_SECRET}` },
      signal: AbortSignal.timeout(3_000),
    })
    if (!res.ok) console.error(`[cron] nastavak ${path}:`, res.status)
  } catch (error) {
    if (error?.name !== 'TimeoutError') console.error(`[cron] nastavak ${path}:`, error?.message)
  }
}
