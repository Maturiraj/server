import { ImageResponse } from 'next/og'
import { createElement } from 'react'
import { createClient } from '@supabase/supabase-js'
import SlikaUsporedbe from './SlikaUsporedbe'

export const runtime = 'edge'
// NAPOMENA: `size` / `contentType` / `alt` dopušteni su izvozi samo za konvenciju
// opengraph-image.* (metadata datoteke), ne i za route handler. Next za svaki
// route.js generira tip koji dopušta samo poznate izvoze, pa je `export const
// contentType` rušio type-check (Property 'contentType' is incompatible with index
// signature). ImageResponse ionako sam šalje zaglavlje content-type: image/png.

let cachedSupabase = null

function getSupabaseClient() {
  if (cachedSupabase) return cachedSupabase

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

  if (!supabaseUrl || !anonKey) {
    throw new Error('Missing Supabase env vars: NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.')
  }

  cachedSupabase = createClient(supabaseUrl, anonKey)
  return cachedSupabase
}

export async function GET(req) {
  let supabase
  try {
    supabase = getSupabaseClient()
  } catch {
    return new Response('Supabase is not configured', { status: 500 })
  }

  const { searchParams } = new URL(req.url)
  const ids = [...new Set(searchParams.get('ids')?.split(',').filter(Boolean))]
  if (ids.length < 2 || ids.length > 4) {
    return new Response('Bad request', { status: 400 })
  }

  // Slika je javna: samo naziv i grad.
  const { data, error } = await supabase
    .from('studiji')
    .select('id, naziv, fakulteti(grad, sym, color)')
    .in('id', ids)
  if (error) {
    console.error('[og/compare]', error.message)
    return new Response('Unavailable', { status: 503 })
  }

  const studiji = ids.flatMap(id => (data || []).filter(s => s.id === id))
    .map(({ id, naziv, fakulteti: f }) => ({ id, naziv, grad: f.grad, sym: f.sym, color: f.color }))
  if (studiji.length < 2) {
    return new Response('Not found', { status: 404 })
  }

  return new ImageResponse(
    createElement(SlikaUsporedbe, { studiji }),
    { width: 1200, height: 630 }
  )
}
