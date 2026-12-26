import { readFileSync, readdirSync } from 'node:fs'
import { expect, it } from 'vitest'

it('tjedni podsjetnik broji do prvog ispita iz službenog kalendara', () => {
  const latest = readdirSync('content/termini').filter(f => /^matura-\d{4}\.json$/.test(f)).sort().at(-1)
  const { sessions } = JSON.parse(readFileSync(`content/termini/${latest}`, 'utf8'))
  const source = readFileSync('supabase/functions/weekly-reminder/index.ts', 'utf8')
  expect(source.match(/MATURA_DATE\s*= new Date\('(\d{4}-\d{2}-\d{2})/)[1]).toBe(sessions.prvi.exams[0])
  expect(source).not.toMatch(/lipnja 20\d\d/)
})
