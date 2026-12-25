# Feature update

Without `REDIS_URL` the app stores data and sessions in memory, as before.

## Setup
- `REDIS_URL` + `SECRET_KEY` (32+ chars): saved data, sessions, search cache, job queue, 6-hourly encrypted backups (last 28).
  Keep SECRET_KEY unchanged or saved data cannot be read. Use a paid Render Key Value for data that must survive.
  If you created the Render service by hand, render.yaml is not applied: add the Key Value and REDIS_URL yourself.
- Email (`SMTP_*`, or `RESEND_API_KEY` + `CONTACT_FROM`): needed for sign-in codes.
- Restore a backup: `node scripts/restore.js` to list, `node scripts/restore.js 0` to restore.
- Tracing: `OTEL_EXPORTER_OTLP_ENDPOINT`.
- Rollback check: GitHub secret `RENDER_API_KEY`, variables `RENDER_SERVICE_ID`, `APP_URL`.
