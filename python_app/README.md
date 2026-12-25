# CRM Pro (Python / Flask) — Complete Upgraded Edition

Multi-tenant CRM Pro built with **Python 3.11+**, **Flask**, and **SQLAlchemy 2.0** (PostgreSQL / SQLite).

## Key Features Implemented
- **Three-Level RBAC (Backend-Enforced)**:
  - **Platform Owner / Super Admin** (`/platform`): Total businesses, business registration management, subscriptions (`Starter`/`Growth`/`Enterprise`), suspend/reactivate accounts, technical settings, platform logs, system errors, and password-free JSON metadata backups. No default access to business customers, leads, invoices, or user passwords.
  - **Business Owner**: Full business dashboard, leads, pipeline, customers, invoices & sales, business reports (employee-wise performance), team management, single-use employee invitations, granular employee permissions, task assignment, audit logs, login history, business settings, and soft-delete trash recovery.
  - **Employee**: Personal dashboard and strictly isolated access to assigned leads, assigned customers, assigned follow-ups/tasks, authorized invoices/sales, own notes/complaints/surveys, and changing their own password only.
- **Individual Lead & Customer Assignment**: Business Owner assigns, reassigns, or unassigns leads, customers, follow-ups, and invoices to same-business employees. Employees cannot reassign records or access other employees' assigned records (enforced on backend routes, global search, and LRU cache keys).
- **Security & Privacy**:
  - Salted `scrypt` password hashing via Python stdlib `hashlib.scrypt` + constant-time `hmac.compare_digest`.
  - Nobody can view or change another user's actual password.
  - Verified single-use password reset links (`/forgot-password`, `/reset-password/<token>`).
  - Single-use employee invitation links (`/invite/<token>`).
  - Active session listing & revocation + automatic revocation on password change or business suspension.
  - CSRF token + `Origin` verification, CSP headers, login throttling, CSV formula escaping (`csv_safe`).
  - Soft-delete & restore for leads, customers, invoices, and employees.
- **Global Search**: Top-center search bar filtered by role and record assignments, with per-user LRU cache keys.
- **UI**: Preserves CRM Pro's original blue gradient theme, logo, and animations with a clean left sidebar, SVG icons, rounded active menu pill, top-center global search, notification badge, and quick action buttons.
- **Backward-Compatible Migrations**: `SqlStorage` creates tables and safely runs `ALTER TABLE` upgrades for existing CRM Pro databases (PostgreSQL and SQLite).

## Quick Start (Local)
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Optional: set DATABASE_URL=sqlite:///crm_pro.db
python run.py
```
Open `http://127.0.0.1:5000`.

## Production Deployment (Gunicorn / Render)
```bash
gunicorn wsgi:app --bind 0.0.0.0:${PORT:-5000} --workers 2
```
Or deploy directly with the included `render.yaml`.

## Running Tests (stdlib unittest — zero extra dependencies required)
```bash
python3 -m unittest discover -s tests -v
```

## Demo Accounts (Password: `demopass123`)
| Role | Email | Business |
| --- | --- | --- |
| Platform Owner | `admin@crm.com` | Platform |
| Business Owner | `ali@crm.com` | Demo Company |
| Employee | `sara@crm.com` | Demo Company |
| Employee | `bilal@crm.com` | Demo Company |
| Business Owner | `zain@apex.com` | Apex Logistics |
