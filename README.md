> **Main app: Node** (`npm start`). Set `DATABASE_URL` and a fixed 32+ character `SECRET_KEY` to keep data. `python_app/` is the older Flask version; the notes below describe it.

# CRM Pro

A customer-relationship app for leads, a sales pipeline, contacts, notes, follow-ups, complaints and
surveys. Built with Flask. Data is stored in PostgreSQL in production and in a local SQLite file for
development. Users sign in with Google or with an email and password.

## Businesses and roles

CRM Pro is multi-business. Every sign-up creates a new business and its owner. Each business gets its
own private workspace: its own leads, contacts, notes, follow-ups, complaints, surveys and activity log.
One business can never see another one's records, even by guessing an address or an id.

| Who | What they can do |
|---|---|
| Business owner | Everything in their business, adds and removes employees, reads employee reports and answers them, and contacts the platform operator from Support |
| Employee | All CRM work in their business. Sends reports to their owner from Support. Cannot open the Team page or add or remove people |
| Platform operator | Signs up with the email in `PLATFORM_OPERATOR_EMAIL`. Sees the Platform page: business names, owner emails, counts, open messages and contract worth. Never sees leads, contacts, notes, complaint text or survey answers |

An email address belongs to exactly one account on the platform. The owner adds employees from the Team
page; an employee who signs in with Google enters the owner's business. A person who signs in with Google
and is not on any team starts their own business.

Contract worth (`deal_value`) is set by the operator from the Platform page. It is not calculated from customer data.

Note for the platform operator: whoever holds the database credentials can technically read the database.
Keep those credentials private, and add encryption and access logging before storing sensitive customer data.

Databases made by the earlier single-workspace version are upgraded automatically on first start: all old
records move into one business owned by the oldest account.

## Run on your computer

```powershell
pip install -r requirements.txt
$env:SECRET_KEY = python -c "import secrets; print(secrets.token_hex(32))"
$env:PLATFORM_OPERATOR_EMAIL = "dev@example.com"   # optional: gives that account the Platform page
$env:SEED_DEMO_USERS = "1"      # optional: creates the Demo Company business with owner ali@crm.com and employee sara@crm.com (password: demopass123)
python run.py                    # open http://127.0.0.1:5000
```

Without `DATABASE_URL`, data is stored in `crm.db`. Delete that file to start again.

## AI chatbot (optional, Botpress)

The site can show a Botpress chat bubble on the landing page and after sign-in. It is off until you set one
environment variable:

| Variable | Value |
|---|---|
| `BOTPRESS_BOT_ID` | your agent's id, from the Botpress embed snippet (`.../edge/bots/<this id>/config`) |
| `BOTPRESS_HOST` | optional; defaults to `https://vdk-viber-runtime-prod.bot.botpress.host` |

Only Botpress domains are accepted. The Content-Security-Policy is widened for Botpress's own domains only
when the bot id is set; otherwise it stays strict. The mount code is in `crm_pro/web/static/js/chatbot.js`.

## Tests

```powershell
$env:SECRET_KEY = "any-secret-that-is-at-least-32-characters-long"
python -m unittest discover -s tests -v
```

The latest run is recorded in [docs/TEST_REPORT.md](docs/TEST_REPORT.md).

## Data structures

| Structure | Where it is used in the app |
|---|---|
| Hash table (own implementation) | User lookup by email at sign-in |
| AVL tree | Users and contacts kept sorted by name |
| Trie | User name prefix search |
| Stack (undo) | Undo for deleted users and surveys |
| FIFO queue | Oldest open complaint is resolved first |
| Priority queue (binary heap) | Most severe open complaint is resolved first |
| Linked list | Activity feed |
| LRU cache | Recent search results |
| Merge sort | Sorting leads |
| Dictionary, sets and totals | Pipeline board and stage totals |
| Graph, Dijkstra, union-find, quick sort, heap sort, binary search | Implemented and unit tested; no page uses them yet |

## Project layout

```
run.py                   start the app locally
wsgi.py                  entry point for gunicorn on the server
crm_pro/
  config.py              settings from environment variables
  errors.py              errors shown to the user
  models.py              records (User, Lead, Complaint, Survey, ...)
  repositories.py        generic Repository base and the user repository
  services.py            accounts, complaints, surveys, undo
  workspace.py           pipeline, notes, follow-ups, contacts
  analytics.py           dashboard numbers and lead risk score
  activity.py            activity feed
  identity.py            sign-in provider interface and Google implementation (PKCE)
  storage.py             storage interface, in-memory and SQL implementations
  security.py            passwords, login throttling, input checks
  data_structures/       one module per data structure
  web/
    __init__.py          create_app() factory and error pages
    helpers.py           shared view helpers
    blueprints/          auth, accounts, workspace route groups
    services.py          objects shared by one running app
    security.py          sessions, CSRF tokens, response headers
    templates/           HTML pages
    static/              stylesheet, scripts, logo
tests/                   unit, storage and end-to-end tests
docs/                    deployment guide and test report
```

## Deployment

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Every push runs the tests in GitHub Actions.
