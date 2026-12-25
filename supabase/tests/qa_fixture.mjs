import { readFileSync } from 'node:fs';

export const migration = 'migrations/20261220_pin_media_withdrawal.sql';
export const sql = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/^create extension.*$/gm, '');
export const id = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
export const [owner, other, recipient] = [1, 2, 3].map(id);
export const photo = (pin, user = owner) => `${user}/${pin}.jpg`;

export async function bootstrap(db, { createRoles = true } = {}) {
  if (createRoles) await db.exec('create role anon; create role authenticated;');
  await db.exec(`
    create schema auth;
    create table auth.users (id uuid primary key, created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (bucket_id text, name text, created_at timestamptz default now(), primary key (bucket_id, name));
    alter table storage.objects enable row level security;
    create function storage.foldername(name text) returns text[] language sql as $$
      select (string_to_array(name, '/'))[1:1]
    $$;
    create schema net;
    create function net.http_post(url text, headers jsonb, body jsonb) returns bigint language sql as $$ select 1::bigint $$;
    create schema cron;
    create table cron.job (jobid bigint, jobname text);
    create function cron.schedule(text, text, text) returns bigint language sql as $$ select 1::bigint $$;
    create function cron.unschedule(bigint) returns boolean language sql as $$ select true $$;
    grant usage on schema auth, storage to anon, authenticated;
    grant all on storage.objects to anon, authenticated;
    insert into auth.users (id) values ('${owner}'), ('${other}'), ('${recipient}');
  `);
  for (const file of ['schema.sql', 'clover_photos.sql', 'lucky_letters.sql']) await db.exec(sql(file));
  await db.exec('grant all on all tables in schema public to anon, authenticated');
}
