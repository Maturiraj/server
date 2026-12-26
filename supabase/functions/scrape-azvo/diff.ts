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
