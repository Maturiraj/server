# Maturiraj/server

Zajednički poslužiteljski kod, Supabase i pozadinski poslovi.

Ovo je modul aplikacije Maturiraj. Paketi, okvir i zaključane verzije modula su u [app](https://github.com/Maturiraj/app), koji mora biti kloniran pokraj ovog repozitorija, na grani `plan/v1-integracija`.

## Opseg

- Mape: `app/api/analytics/`, `app/api/cron/`, `app/api/email/`, `app/api/og/`, `app/api/push/`, `app/api/quick-message/`, `app/api/subscribe-digest/`, `app/api/webhooks/`, `app/utils/`, `lib/analytics/`, `lib/email/`, `lib/supabase/`, `scripts/scraper/`, `supabase/`.
- Pojedinačne datoteke: `docs/API_SECURITY_MATRIX.md`, `lib/rate-limit.ts`, `lib/supabase.js`.
- Uvoz `@/...` može voditi u drugi modul. Vlasnika pokazuje `../app/integration/ownership.json`, a tuđu datoteku mijenjaj u njezinu repozitoriju.
- Postojeću migraciju ne mijenjaj. Dodaj novu, s jedinstvenom verzijom.

## Provjera

Jednom pokreni `npm ci` u `../app`, zatim iz ovog repozitorija:

```
node ../app/scripts/integration/provjeri-modul.mjs
```

- Modul još nema svojih testova, pa ovo pokreće sve testove aplikacije. Nove dodaj u `__tests__/server/`.
- `--dev` pokreće aplikaciju i prati izmjene.

## Rad

- Jedan zadatak, jedna grana (`feat/`, `fix/` ili `chore/`), PR prema `main`. Ne spajaj bez izričitog zahtjeva.
- PR se spaja opcijom *Create a merge commit*, jer `app` pamti točan commit.
- Nakon spajanja `app` preuzima verziju: `npm run sastavi -- --zakljucaj server` i PR u `app`.
- Traži simbol (`rg -l`), zatim čitaj samo potreban raspon redaka.
