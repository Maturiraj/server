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
 * Prag iz izvora kao broj: 654.3, "654,3", "1.000,5" ili "654,3 bodova". Ono što se može
 * pročitati na dva načina (npr. "1.000") ili nije broj daje null, pa se red ne primjenjuje.
 */
export function parseThreshold(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const text = value.trim().replace(/\s*bod(\.|ova|a)?$/i, '')
  if (/^(\d{1,4}|\d\.\d{3})(,\d+)?$/.test(text) && !/^\d\.\d{3}$/.test(text)) return Number(text.replace('.', '').replace(',', '.'))
  return /^\d{1,4}\.\d{1,2}$/.test(text) ? Number(text) : null
}
