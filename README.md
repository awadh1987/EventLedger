# EventLedger (إيفنت ليدجر) — Multi-Tenant Venue, Wedding Hall & Conference ERP

Production SaaS platform (v3.0.0) powering venue operations, double-entry accounting, client portals, offline QR gate clearance, AI concierge/agent workflows, and integrated wedding invitations.

## Actual Production Architecture

| Layer | Technology | Location |
|---|---|---|
| **Backend API** | FastAPI + SQLAlchemy 2.0 (asyncpg) + Pydantic v2 + Alembic | `apps/api/` |
| **Background Worker** | Celery + Redis (worker & beat) | `apps/api/app/workers/celery_tasks.py` |
| **Web Frontend** | Next.js 14 (App Router, `next-intl`, Tailwind CSS) | `apps/web/` |
| **Wedding Invitation Module** | Standalone TypeScript SPA built to `apps/web/public/invitations/` | `apps/web/src/modules/wedding-invitation/` |
| **Desktop / Mobile** | Tauri v2 (`apps/desktop`) & Capacitor Android (`apps/mobile`) | `apps/desktop/`, `apps/mobile/` |
| **Data Stores** | PostgreSQL 16 + Redis 7 | `infra/docker/docker-compose.yml` |
| **PDF / QR Exports** | WeasyPrint (hardened `url_fetcher`) + pure-Python/TS ISO/IEC 18004 QR encoders | `apps/api/app/core/qr_svg.py`, `apps/web/src/modules/wedding-invitation/src/lib/qrEncoder.ts` |

## Quick Verification Commands

```bash
# Backend tests (isolated SQLite; safety-guarded in tests/conftest.py)
cd apps/api && PYTHONDONTWRITEBYTECODE=1 pytest -v

# Wedding invitation static bundle build
cd apps/web && npm run build:invitation

# Frontend type-check & unit tests
cd apps/web && npx tsc --noEmit --incremental false && npm test
```

## Documentation Notes
- Core MVP API contract: [apps/api/API_CONTRACT.md](apps/api/API_CONTRACT.md) (for all current routers, inspect `apps/api/app/routers/`).
- Environment templates: [.env.example](.env.example) and [apps/api/.env.example](apps/api/.env.example).
- Always set `DEBUG=false` and a strong random `JWT_SECRET` (≥32 chars) in production.
