import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { novaBaza } from './nova-baza.mjs'

const dir = resolve(process.cwd(), 'supabase/migrations')

/** Baza sa zadanim pravima kakva daje Supabase i migracijama do uključivo `last`. */
export async function migrated(last) {
  const db = await novaBaza()
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
    create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz,
      raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
    create function auth.role() returns text language sql stable as $f$ select current_user::text $f$;
    create function auth.jwt() returns jsonb language sql stable as $f$ select '{}'::jsonb $f$;
  `)
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql') && f <= last).sort()) {
    try { await db.exec(readFileSync(resolve(dir, file), 'utf8')) } catch (e) { throw new Error(`${file}: ${e.message}`) }
  }
  return db
}

export async function as(db, role, query, params) {
  await db.exec(`set role ${role}`)
  try { return (await db.query(query, params)).rows } finally { await db.exec('reset role') }
}
