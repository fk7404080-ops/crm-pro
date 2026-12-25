# Security Summary

## Reviewed Files

### Node.js / Express Stack
- `/server.js` — Application bootstrap, session cookie configuration, rate limiters, and startup seeding
- `/lib/config.js` — Environment configuration (`ADMIN_PASSWORD`, `SMTP_*` settings)
- `/lib/mailer.js` — Outbound SMTP / STARTTLS email delivery for password resets
- `/lib/httpSecurity.js` — Content Security Policy, HSTS, Origin checks, and CSRF verification
- `/lib/viewHelpers.js` — Session creation, cookie policies, RBAC middleware, and CSV export helpers
- `/lib/security.js` — Password hashing/policy, `TokenBucket` rate limiters, input sanitization, and CSV formula escaping
- `/lib/services.js` — Business CRM service RBAC and undo authorization
- `/lib/routes/auth.js` — Sign-in, signup, password reset, team invitations, and Google OAuth
- `/lib/routes/accounts.js` — Dashboard scoping, team management, and AI assistant endpoints
- `/lib/routes/workspace.js` — Complaints, surveys, pipeline leads, contacts, and invoices routes
- `/lib/routes/support.js` — Support tickets and platform operator routes
- `/views/pages/forgot_password.ejs`, `/views/pages/complaints.ejs`, `/views/pages/surveys.ejs`, `/views/pages/dashboard.ejs` — Server-rendered templates and role-gated UI controls
- `/public/js/landing.js` — Landing page animation script

### Python / Flask Stack
- `/python_app/crm_pro/config.py` — Environment configuration (`admin_password`, `smtp_*` settings)
- `/python_app/crm_pro/mailer.py` — Outbound SMTP / STARTTLS / SSL email delivery for password resets
- `/python_app/crm_pro/security.py` — Password hashing/policy, `TokenBucket` rate limiters, and CSV formula escaping
- `/python_app/crm_pro/services.py` — Business CRM service RBAC and undo authorization
- `/python_app/crm_pro/web/__init__.py` & `/python_app/crm_pro/web/app_state.py` — App initialization, proxy headers, startup password handling, and rate limiters
- `/python_app/crm_pro/web/http_security.py` — CSP, HSTS, Origin scheme validation, 8-hour session lifetime, and CSRF verification
- `/python_app/crm_pro/web/blueprints/auth.py` — Sign-in, signup, password reset, invitations, and Google OAuth
- `/python_app/crm_pro/web/blueprints/accounts.py` — Dashboard scoping and AI assistant rate limiting
- `/python_app/crm_pro/web/blueprints/workspace.py` & `/python_app/crm_pro/web/blueprints/support.py` — Workspace and platform operator routes
- `/python_app/crm_pro/web/templates/pages/forgot_password.html`, `complaints.html`, `surveys.html`, `dashboard.html` — Jinja2 templates
- `/python_app/crm_pro/web/static/js/landing.js` — Landing page animation script
- `/python_app/requirements.txt` & `/python_app/pyproject.toml` — Python dependency version pins

## Issues Resolved

| Severity | Issue | Resolution | Locations |
| --- | --- | --- | --- |
| Critical | Source archive download route & bundle exposed unauthenticated | Deleted `CRM_Pro_Complete_Final.zip` and removed the download route from Express | `/server.js` |
| Critical | Password reset token/link leaked in HTTP response and HTML templates | Added `lib/mailer.js` and `crm_pro/mailer.py` with SMTP configuration fields, delivered reset links over SMTP when configured, and removed token rendering from both forgot-password views | `/lib/mailer.js`, `/python_app/crm_pro/mailer.py`, `/lib/routes/auth.js`, `/python_app/crm_pro/web/blueprints/auth.py`, `/views/pages/forgot_password.ejs`, `/python_app/crm_pro/web/templates/pages/forgot_password.html` |
| Critical | Hardcoded `"demopass123"` fallback for platform admin and seeded users | Replaced hardcoded fallback with `ADMIN_PASSWORD` / `DEMO_PASSWORD` config fields and cryptographically random runtime generation when unset | `/server.js`, `/lib/config.js`, `/python_app/crm_pro/config.py`, `/python_app/crm_pro/web/app_state.py` |
| High | Missing rate limiting on signup, password reset, invite, and AI assistant routes | Enforced `TokenBucket` rate limiters returning HTTP `429` across both Node and Flask stacks | `/server.js`, `/lib/routes/auth.js`, `/lib/routes/accounts.js`, `/python_app/crm_pro/web/app_state.py`, `/python_app/crm_pro/web/blueprints/auth.py`, `/python_app/crm_pro/web/blueprints/accounts.py` |
| High | Missing owner authorization and complaint scoping on workspace routes & undo | Scoped `/complaints` and `/dashboard` counts to employee's own records; restricted complaint resolution, CSV export, survey creation/deletion, and lead/contact/invoice assignment/deletion to `ownerRequired`; enforced owner check in service layer and `ownerOnly` on survey deletion undo; hardened assignee business/active validation | `/lib/routes/workspace.js`, `/lib/routes/accounts.js`, `/lib/services.js`, `/python_app/crm_pro/services.py`, `/python_app/crm_pro/web/blueprints/accounts.py`, `/views/pages/complaints.ejs`, `/views/pages/surveys.ejs`, `/views/pages/dashboard.ejs` |
| High | Vulnerable Gunicorn constraint (`>=22.0`) with HTTP request/response smuggling risk | Raised minimum pin to `gunicorn>=23.0.0` | `/python_app/requirements.txt`, `/python_app/pyproject.toml` |
| Medium | Weak `Math.random()` session/CSRF IDs and missing session regeneration on invite/OAuth | Replaced `Math.random()` with `crypto.randomBytes(24)` and routed invite acceptance and OAuth callback through `req.session.regenerate` | `/lib/viewHelpers.js`, `/lib/routes/auth.js` |
| Medium | Missing permanent session lifetime in Flask, permissive Origin scheme check, missing `object-src 'none'` in Node CSP, and `X-Powered-By` exposure | Set 8-hour `PERMANENT_SESSION_LIFETIME` and HTTP/HTTPS scheme check in Flask; added `object-src 'none'`, `app.disable("x-powered-by")`, and normalized proxy proto parsing in Node | `/server.js`, `/lib/httpSecurity.js`, `/lib/viewHelpers.js`, `/python_app/crm_pro/web/http_security.py` |
| Low | CSV formula injection gaps (`\t`, `\r`) and `innerHTML` string concatenation in static landing script | Extended `csvSafe`/`csv_safe` to escape leading `\t` and `\r`; replaced `innerHTML` in `landing.js` with `createElement` + `textContent` | `/lib/security.js`, `/python_app/crm_pro/security.py`, `/public/js/landing.js`, `/python_app/crm_pro/web/static/js/landing.js` |

## Safeguards Verified

- **Template & DOM Escaping**: All EJS (`<%=`) and Jinja2 (autoescaped `{{`) templates safely escape user data; the only unescaped `<%- inner %>` / `{{ inner|safe }}` injections render trusted server sub-templates, and `assistant.ejs` / `assistant.html` escape embedded JSON via `\u003c`.
- **Multi-Tenant Isolation**: Workspace entities (`leads`, `contacts`, `invoices`, `followups`, `notes`, `complaints`, `tickets`, `search`) filter strictly by `tenant.business.id` and `user` visibility rules (`owner` vs assigned/authored employee).
- **Session Cookies & Transport Headers**: Node cookies set `httpOnly: true`, `maxAge: 8h`, and `SameSite=Lax` on local HTTP or `SameSite=None; Secure; Partitioned` behind HTTPS proxies (preserving iframe compatibility); Flask sets `SESSION_COOKIE_HTTPONLY = True`, `SameSite=Lax`, `SESSION_COOKIE_SECURE = settings.https`, `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `Permissions-Policy`, and `Strict-Transport-Security` when HTTPS is active.
- **Dependency Hygiene**: Express `4.22.3`, `express-session@1.19.0`, `ejs@3.1.10`, and `flask==3.1.3` are free of the audited CVEs; `gunicorn` pin updated to `>=23.0.0`.

## PoC Verification

Live verification against the Node/Express application on an ephemeral test port (`3199`) and Python `unittest` execution (`20/20` tests passing):

1. **Exposed Source Bundle Removal**:
   - `GET /download/CRM_Pro_Complete_Final.zip` returned `404 Not Found` (`CRM_Pro_Complete_Final.zip` deleted from disk and route removed).
2. **Password Reset Token Non-Disclosure & Mailer Safety**:
   - `POST /forgot-password` for an active user returned HTTP `200` with a uniform message and `LEAKS_RESET_TOKEN: false` (no `/reset-password/<token>` in HTML).
   - Python unit test `test_config_mailer_and_rate_limiter_security` confirmed `send_password_reset` strips `\r`/`\n` headers to block SMTP header injection and falls back cleanly when SMTP is unconfigured.
3. **No Hardcoded Default Password**:
   - With `ADMIN_PASSWORD` and `DEMO_PASSWORD` explicitly configured (or omitted for CSPRNG fallback), `POST /login` with `"demopass123"` returned HTTP `401` (`Wrong email or password.`).
4. **Session Regeneration & Cookie/Header Hardening**:
   - `POST /login` as `sara@crm.com` returned HTTP `200` with a newly regenerated `crmpro.sid` cookie (`SESSION_REGENERATED: true`).
   - Requests with `X-Forwarded-Proto: https, http` received `Strict-Transport-Security`, `Content-Security-Policy` including `object-src 'none'`, no `X-Powered-By`, and `HttpOnly; Secure; SameSite=None; Partitioned` cookie flags.
5. **IDOR & Owner-Only Authorization**:
   - Authenticated employee `sara@crm.com` requesting `GET /complaints` saw only her own complaint (`seesOwn: true`), did not see `Bilal Khan`'s complaint (`seesBilal: false`), and had owner-only buttons hidden (`seesOwnerButtons: false`).
   - Direct `POST /complaints/resolve/fifo` and `POST /surveys/new` as employee `sara@crm.com` were blocked with `302 -> /dashboard`.
   - Python unit test `test_owner_only_complaints_surveys_and_undo` verified `ForbiddenError` for employee calls to `resolve_oldest`, `resolve_most_severe`, `create_survey`, `delete_survey`, and `undo_last` on an owner-deleted survey.
6. **Rate Limiting (`429`)**:
   - Sending `>5` `POST /signup` requests triggered HTTP `429`.
   - Sending `>20` `POST /api/assistant/ask` requests triggered HTTP `429`.
