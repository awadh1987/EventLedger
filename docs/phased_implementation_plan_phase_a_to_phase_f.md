# EventLedger — Phased Implementation Plan (Phase A to Phase F)

## Baseline & Non-Negotiable Architecture Guardrails
- **Baseline Commit:** `78f72a7` (`origin/main`, live on `qat` at `https://events-ye.services`).
- **Realm & Tenant Isolation:** Strictly preserve `PLATFORM` (`el_session:platform:PLATFORM`), `STAFF`, and `CLIENT` realms (`X-Portal-Realm`), `tenant_id` scoping on all tenant queries, RBAC permissions, and confirmation gates on write actions.
- **Secret & Binary Hygiene:** Never stage or commit `.apk`, `.aab`, `.exe`, `.msi`, `.elbak`, `out/`, `.env` secrets, or API keys (`GEMINI_API_KEY`, `AQ.`, license signing private keys) into Git.
- **Bilingual Parity (`ar` / `en`):** Every new screen, modal, badge, and PDF must support full Arabic RTL and English LTR layouts, Hijri + Gregorian dates, and `YER` / `SAR` / `USD` formatting.

---

## Phase A — Platform Super Admin Portal, SaaS Tier Pricing, Tenant Control, Landing Studio & License Engine
**Reference Specs:** `docs/01_platform_super_admin_portal.md`, `docs/06_landing_page_studio.md`, `docs/07_license_engine_and_verified_badge.md`

### A1. Database Models & Alembic Migrations (`apps/api`)
- **`saas_plans` & `saas_plan_prices`:** Versioned tier catalog (`BASIC`, `PRO`, `ENTERPRISE`) storing `monthly`, `quarterly`, and `annual` prices across `USD`, `SAR`, and `YER`, setup fees, `trial_days`, `grace_period_days`, grandfathering rules, and JSON/column feature & quota flags (`max_halls`, `max_staff_users`, `max_monthly_bookings`, `max_active_nodes`, `ai_assistant_enabled`, `ai_monthly_turn_quota`, `neural_tts_enabled`, `offline_lan_sync_enabled`, `whatsapp_automation_enabled`, `custom_domain_enabled`, `verified_badge_enabled`).
- **`tenant_licenses` & `tenant_device_nodes`:** Cryptographically signed (`Ed25519` / `RS256`) license records with human-readable serial (`EL-YE-{YEAR}-{TENANT_SHORT}-{CHECKSUM}`), JWS payload, lifecycle status (`TRIAL`, `ACTIVE`, `GRACE_PERIOD`, `RESTRICTED`, `SUSPENDED`, `REVOKED`), `badge_eligible` flag, badge visibility override, and registered LAN/Desktop/Android node inventory.
- **`tenant_subscription_payments`:** Billing & renewal ledger recording `USD` / `SAR` / `YER` payments (Kuraimi, Jawali, OneCash, bank transfer, cash), uploaded transfer proof receipts, and approval status.
- **`landing_page_snapshots` & `platform_leads`:** Draft/Published/Archived bilingual (`ar`/`en`) JSON content snapshots for the landing page, plus Trial/Demo CRM leads with UTM tracking (`utm_source`, `utm_medium`, `utm_campaign`) and conversion status.
- **`platform_audit_logs`:** Immutable audit trail capturing `actor_id`, `action`, `target_type`, `target_id`, `before_json`, `after_json`, `reason`, and `ip_address`.

### A2. Backend API Routers & Enforcement Middleware (`apps/api`)
- **Super Admin Plan & Pricing API (`/api/v1/admin/plans`):** CRUD for tiers, multi-currency price updates (`USD`/`SAR`/`YER`) with effective-date versioning, and feature-matrix toggles.
- **Super Admin Tenant & Billing API (`/api/v1/admin/tenants`):** Directory search/filter, tier/entitlement overrides, trial extension, suspension/reactivation with mandatory reason, time-boxed (`15m`) read-only support audit mode, and payment approval (which auto-renews the tenant's license).
- **License Engine & Public Badge Verification (`/api/v1/admin/licenses`, `/api/v1/public/licenses/verify/{serial}`):** Sign/issue/renew/revoke JWT/JWS licenses, export offline `.lic` files for LAN servers, enforce tier limits/grace-period soft-locks in middleware (preserving read-only access and `/gate` QR check-ins during `RESTRICTED` state so live events are never disrupted), and expose public tamper-proof badge verification.
- **Landing Page Studio & Leads API (`/api/v1/admin/landing-studio`, `/api/v1/public/landing`, `/api/v1/admin/leads`):** Save draft, preview, publish (with Redis cache invalidation), rollback snapshots, sync live prices/releases/opted-in active halls, and capture/convert leads.

### A3. Frontend Super Admin Portal & Public Badge UI (`apps/web`)
- Build `/[locale]/admin/plans`, `/[locale]/admin/tenants` (with Tenant Detail Drawer), `/[locale]/admin/licenses`, `/[locale]/admin/landing-studio` (side-by-side `ar`/`en` editor + desktop/mobile/WhatsApp link preview), `/[locale]/admin/leads`, and `/[locale]/admin/audit-logs`.
- Render the clickable **Verified Licensed Venue (`قاعة مرخصة ومعتمدة`)** badge (and **Gold Annual Partner** variant) on `/[locale]/t/[slug]/venue`, the landing page active-halls showcase, branded PDFs, and `/[locale]/verify-license/[serial]`.

---

## Phase B — Offline Gate & Local Venue LAN Resilience
**Reference Spec:** `docs/02_offline_gate_and_lan_resilience.md`

### B1. Pre-Event Gate Manifest Cache & HMAC Verification
- Add `/api/v1/security/gate-manifest` returning signed, compact guest pass manifests for events starting within the next `4 hours` (`pass_id`, `event_id`, `tenant_id`, `guest_name`, `section`, `allowed_entries`, `used_entries`, `hmac_signature`, `revoked`).
- Store manifests in encrypted local storage on Android Capacitor and Windows Desktop clients so `/gate` live camera QR scanning validates passes offline in `< 50 ms` with distinct audio/haptic cues.

### B2. Idempotent Batch Scan Sync & Dual-Mode Cloud/LAN Failover
- Implement `POST /api/v1/security/scan-batch` with `scan_uuid` deduplication and chronological conflict reconciliation across multiple gate tablets.
- Add fast `3s` health probing in the client network layer with an automatic/one-tap failover banner (`Cloud Online` vs. `Venue LAN Mode` at `http://192.168.x.x:8000`) and background queue sync indicator (`N pending sync`).

---

## Phase C — Anti-Fake-Hold Controls, Deposit Settlement & Two-Party Approvals
**Reference Spec:** `docs/03_holds_deposits_and_approvals.md`

### C1. Tenant-Configurable Hold & Anti-Fake-Booking Policy
- Add per-tenant hold rules under **ERP Settings → Booking & Hold Policy**: session-specific expiry hours (*مقيل*, *عصر*, *سهرة*, *زفة*), minimum earnest deposit (`عربون`) amount or percentage, optional client OTP verification, repeat ghost-hold flagging (`>= 2` expired holds in 30 days), and automated `T-6h` / `T-1h` WhatsApp expiry reminders.

### C2. Post-Event Security Deposit (`تأمين`) Settlement & Two-Party Approvals
- Build `/api/v1/erp/ops/events/{event_id}/inspection` and mobile checklist UI for post-event room/equipment inspection, photo-backed deductions, and balanced double-entry journal settlement (full refund or partial refund + damage/overtime revenue).
- Implement two-party approval queues with **"Return for Amendments with Remarks"** (highlighting flagged fields in amber and tracking revision history `v1`, `v2`, ...) for high discounts, journal reversals, receipt voids, and last-minute BEO edits.

---

## Phase D — AI Coworker Actions, WhatsApp Automation & Branded PDFs
**Reference Spec:** `docs/04_ai_coworker_whatsapp_and_pdf.md`

### D1. Proactive AI Coworker (`مساعد القاعة الذكي`)
- Add role-scoped morning operations briefings (today's events, remaining balances due, expiring holds in next `12h`) and natural-language Yemeni dialect conflict/package checks backed strictly by catalog data (never invented prices/deposits).
- Enforce structured confirmation cards (`tenant_id`, `event_date`, `amount`, `currency`) before executing any write action (creating holds, receipt drafts, or WhatsApp reminders) while preserving hedged Gemini routing and neural `Orus`/`Aoede` Arabic TTS.

### D2. WhatsApp Dispatch Tracking & Multi-Tenant Branded PDF Engine
- Automate hold confirmations, expiry warnings, payment receipts, and individualized QR guest invitations (`رجال` / `نساء` / `VIP`) with per-message delivery status (`QUEUED`, `SENT`, `DELIVERED`, `FAILED`).
- Standardize branded PDF letterheads (tenant `logoLightUrl`, Arabic/English venue header, primary brand accent, and verification QR code) across Quotes, Contracts, Receipt Vouchers, BEO Kitchen Sheets, and Settlement Vouchers.

---

## Phase E — Enhanced Cloud & On-Device (`.elbak`) Backup Engine
**Reference Spec:** `docs/08_enhanced_backup_and_device_sync.md`

### E1. Encrypted `.elbak` Archive Format & Device Export
- Build `POST /api/v1/erp/backups/device-export` and `/api/v1/admin/backups/*` generating `AES-256-GCM` (`Argon2id` KDF) encrypted, `SHA-256` checksummed `.elbak` archives (`manifest.json`, `data.jsonl.gz`, optional `media/`), strictly filtered by `tenant_id` for venue owners or full-scope for Super Admins.
- Integrate native saving on Android (`Documents/EventLedger/Backups/` + Share Sheet for USB OTG / Drive / WhatsApp), Windows Desktop folder rotation, and browser progress downloads, plus configurable backup reminder nudges.

### E2. Dry-Run Verification, Offline Emergency Viewer & Safe Restore
- Implement `POST /api/v1/erp/backups/verify` (decrypting and validating `SHA-256` and Alembic `schema_version` before touching live data) and an offline read-only `.elbak` viewer in Android/Windows for outage emergencies.
- Enforce automatic `PRE_RESTORE_SAFETY` snapshot creation inside atomic database restore transactions, alongside scheduled daily cloud snapshots, `7-day` retention cleanup, and `BACKUP_MIN_FREE_DISK_MB` disk headroom protection.

---

## Phase F — End-to-End Verification, Clean Git Sync & `qat` Deployment
1. **Automated Test Suite (`pytest`):** Verify realm/tenant isolation, SaaS plan pricing & license enforcement, offline gate batch sync, hold/deposit accounting balance, AI confirmation gates, and `.elbak` encryption/restore integrity.
2. **Frontend & Native Build Verification:** Run `npx tsc --noEmit`, `npm run lint`, and SSR `npm run build` in `apps/web`, plus lean `NATIVE` static export, `npx cap sync android`, and signed v3.x APK/AAB verification when mobile views change.
3. **Clean Code-Only Push & Live `qat` Verification:** Commit and push only source, migration, test, and manifest files to `origin/main` (zero binaries/secrets), fast-forward `/opt/eventledger/app`, run Alembic migrations, restart `eventledger-api`, `eventledger-worker`, and `eventledger-web`, and verify `GET https://events-ye.services/api/v1/health/ready` (`200`) and RTL/LTR UI flows.
