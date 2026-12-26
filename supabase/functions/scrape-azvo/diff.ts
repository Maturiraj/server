// Usporedba uvezenog retka s postojećim pragom. Koriste je ova funkcija i scripts/scraper/run.ts.

export interface ThresholdValues {
  prag?: number | null
  prijavljenih?: number | null
  upisanih?: number | null
}

export interface ThresholdDiff {
  status: 'new' | 'changed' | 'unchanged'
  delta?: Record<string, { old: unknown; new: unknown }>
}

/** Red bez praga nema što primijeniti, a druga praznina nije promjena (vidi apply_staging_row). */
export function diffThreshold(existing: ThresholdValues | null | undefined, row: ThresholdValues): ThresholdDiff {
  if (row.prag == null) return { status: 'unchanged' }
  if (!existing) return { status: 'new' }
  const delta: Record<string, { old: unknown; new: unknown }> = {}
  for (const key of ['prag', 'prijavljenih', 'upisanih'] as const) {
    if (row[key] != null && row[key] !== existing[key]) delta[key] = { old: existing[key] ?? null, new: row[key] }
  }
  return Object.keys(delta).length > 0 ? { status: 'changed', delta } : { status: 'unchanged' }
}

/** Isto, iz odgovora baze. Neuspjelo čitanje nije isto što i prag koji ne postoji, pa prekida uvoz. */
export function diffFromQuery(
  result: { data: ThresholdValues | null; error: { message: string } | null }, row: ThresholdValues
): ThresholdDiff {
  if (result.error) throw new Error(`pragovi: ${result.error.message}`)
  return diffThreshold(result.data, row)
}

/**
 * Prag iz izvora kao broj: 654.3, "654,3", "1.000,5" ili "654,3 bodova". Praznina i crtica
 * znače da praga nema. Sve drugo što nije jednoznačan broj s najviše jednom decimalom
 * (npr. "1.000", "654,25") prekida uvoz uz poruku, da se vrijednost ne pogodi ni ne zaokruži.
 */
export function parseThreshold(value: unknown): number | null {
  if (value == null) return null
  const text = String(value).trim().replace(/\s*bod(\.|ova|a)?$/i, '')
  if (/^[-–—]?$/.test(text)) return null
  if (/^\d{1,4}(\.\d)?$/.test(text)) return Number(text)
  if (/^(\d{1,4}|\d\.\d{3}),\d$/.test(text)) return Number(text.replace('.', '').replace(',', '.'))
  throw new Error(`Neispravan prag u izvoru: "${text.slice(0, 40)}"`)
}
