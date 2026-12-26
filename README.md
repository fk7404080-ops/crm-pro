# CRM Pro

A multi-business CRM for leads, a sales pipeline, contacts, notes, follow-ups, invoices, documents,
complaints and surveys. Built with Node.js, Express and EJS. The earlier Flask version is in
[`python_app/`](python_app/README.md).

## Run on your computer

Needs Node.js 20 or newer.

```bash
npm ci
npm start        # http://localhost:3000
```

Demo accounts are created unless `SEED_DEMO_USERS=0`. Set `DEMO_PASSWORD` and `ADMIN_PASSWORD`
to choose their passwords; random ones are generated otherwise.

## Settings

See `.env.example` for the full list. Set them as environment variables.

| Variable | Purpose |
|---|---|
| `SECRET_KEY` | 32+ characters. Required with saved data, which is encrypted with it. Do not change it. |
| `DATABASE_URL` | PostgreSQL. Saves the data and backups. |
| `REDIS_URL` | Sessions and the job queue. Also saves the data when `DATABASE_URL` is not set. |
| `PLATFORM_OPERATOR_EMAIL` | Sign-in email of the platform operator. |
| `SITE_URL` | Public HTTPS address. Passkeys are tied to it; set it if you use a custom domain. |

With neither `DATABASE_URL` nor `REDIS_URL`, everything is lost on restart. Data saved in Redis is
not copied to PostgreSQL when you add `DATABASE_URL`.

The data is stored as one encrypted snapshot, which suits a demo or small team, not heavy use.

## Backups

Taken every 6 hours when data is saved. `node scripts/restore.js` lists them and
`node scripts/restore.js 0` restores the newest.

## Tests

```bash
npm test
```

## Deployment

`render.yaml` describes a Render setup. The free Key Value store loses data when it restarts, so
set `DATABASE_URL` to a PostgreSQL database to keep it.
