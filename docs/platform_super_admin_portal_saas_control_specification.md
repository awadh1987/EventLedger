# EventLedger — Platform Super Admin Portal & SaaS Control Specification

## 1. Objective & Realm Architecture
Provide a dedicated, enterprise-grade **Platform Super Admin Portal** (`PLATFORM` realm, isolated from `STAFF` and `CLIENT` realms) to manage multi-tenant venue operators, SaaS subscription tiers, multi-currency pricing (`USD`, `SAR`, `YER`), cryptographic software licenses & verified venue badges, feature entitlements, platform health, and global compliance/audit logs across `https://events-ye.services`.

### Realm & Security Isolation
- **Strict Realm Separation:** Platform Super Admins authenticate strictly under `X-Portal-Realm: PLATFORM` with session storage isolated under `el_session:platform:PLATFORM`.
- **RBAC & Guardrails:** Only verified `SUPER_ADMIN` / `PLATFORM_ADMIN` accounts can access `/api/v1/admin/*` endpoints. All destructive or billing-impacting mutations require explicit confirmation dialogs, reason remarks, and immutable audit log entries (`actor_id`, `ip_address`, `before_json`, `after_json`, `timestamp`).
- **Secret Redaction:** API keys (`GEMINI_API_KEY`, `AQ.`, WhatsApp tokens, S3 secrets, and Ed25519 license signing private keys) are never returned in plaintext to the UI.

---

## 2. SaaS Tier & Multi-Currency Pricing Control Panel (`/admin/plans`)
Enable Platform Super Admins to create, edit, version, and publish SaaS subscription tiers without code deployments or server restarts.

### Tier Structure & Entitlements
| Tier Code | Target Venue Profile | Core Limits & Entitlements |
| :--- | :--- | :--- |
| **`BASIC`** | Single hall / boutique venue | 1 Venue/Hall, up to 5 Staff seats, Standard Calendar & Holds, Branded PDF Receipts/Invoices, Basic Gate QR Scanner, Standard Verified Licensed Badge |
| **`PRO`** | Multi-hall wedding & event complex | Up to 4 Halls/Sections (`رجال` / `نساء`), up to 25 Staff seats, Offline Gate + Local LAN Sync (2 LAN/Desktop nodes), Two-Party Approval Workflows, WhatsApp Dispatch Logs, AI Smart Hall Assistant (Standard Quota), Verified Licensed Badge + Embed Widget |
| **`ENTERPRISE`** | Hotel chains, royal complexes, multi-branch operators | Unlimited Halls & Staff seats, Custom Domain (`hall.ye`), Dedicated White-Label Branding, Unlimited LAN/Desktop Nodes, Advanced Accounting & Post-Event Deposit Settlement, High-Quota AI Coworker + Neural Voice TTS, Gold Annual Partner Badge & Priority SLA |

### Dynamic Pricing & Currency Matrix (`USD` / `SAR` / `YER`)
Because Yemeni venues operate across `YER` (North/South exchange realities), `SAR`, and `USD`:
- **Per-Tier Editable Price Table:**
  - `monthly_price_usd`, `quarterly_price_usd`, `annual_price_usd`
  - `monthly_price_sar`, `quarterly_price_sar`, `annual_price_sar`
  - `monthly_price_yer`, `quarterly_price_yer`, `annual_price_yer`
  - `setup_fee` (optional one-time onboarding/hardware setup fee per currency)
  - `trial_days` (configurable default trial period, e.g., `14` or `30` days)
  - `grace_period_days` (configurable post-expiry grace window, e.g., `5` days)
- **Price Versioning & Grandfathering:**
  - Editing a tier's price creates a new effective price version (`effective_from`) while letting the Super Admin choose whether existing active tenants stay grandfathered until renewal or migrate at next billing cycle.
- **Feature Flag Matrix (Per-Tier Toggle Grid):**
  - Toggle switches per tier for: `max_halls`, `max_staff_users`, `max_monthly_bookings`, `max_active_nodes`, `ai_assistant_enabled`, `ai_monthly_turn_quota`, `neural_tts_enabled`, `offline_lan_sync_enabled`, `whatsapp_automation_enabled`, `custom_domain_enabled`, `multi_currency_accounting_enabled`, `verified_badge_enabled`.

---

## 3. Tenants Control Panel (`/admin/tenants`) & License Operations (`/admin/licenses`)
A centralized command center to inspect, onboard, license, configure, suspend, or upgrade any tenant on the platform.

### Tenant Directory & Search Filters
- Filter by **Status** (`ACTIVE`, `TRIAL`, `GRACE_PERIOD`, `RESTRICTED`, `SUSPENDED`, `ARCHIVED`), **License State** (`VERIFIED_ACTIVE`, `EXPIRING_7D`, `REVOKED`), **Tier** (`BASIC`, `PRO`, `ENTERPRISE`), **City/Governorate** (Sana'a, Aden, Taiz, Ibb, Mukalla, Hodeidah, Marib), and **Custom Domain / Subdomain**.
- Quick KPI cards at top: Total Tenants, Active Licensed Tenants, Expiring Licenses (next 7 days), Grace/Restricted Subscriptions, Total Platform Bookings (30d), and AI Quota Utilization.

### Tenant Detail Drawer & Controls (`/admin/tenants/:tenantId`)
1. **Subscription, License & Tier Override:**
   - Assign or switch tier (`BASIC` / `PRO` / `ENTERPRISE`), billing cycle (`MONTHLY` / `QUARTERLY` / `ANNUAL`), billing currency (`USD` / `SAR` / `YER`), and renewal date.
   - **Cryptographic License Control:** View active license serial (`EL-YE-...`), issue/renew signed JWT/JWS license token, download offline `.lic` bundle for LAN nodes, toggle **Verified Licensed Venue Badge** visibility, or revoke compromised tokens.
   - **Per-Tenant Entitlement Overrides:** Grant custom add-ons (e.g., `+2 extra halls`, `+500 AI turns`, `+2 LAN nodes`, or temporary `PRO` trial extension) without changing global tier defaults.
2. **Account Lifecycle & Safety Controls:**
   - **Activate / Extend Trial / Suspend / Reactivate** with mandatory reason note and automated WhatsApp/email notification option to the venue owner.
   - **Read-Only Impersonation / Support Audit Mode:** Time-boxed (`15 min`), read-only diagnostic view with visible banner and mandatory audit log entry (never silently mutating tenant financial records).
3. **Domain, Branding & Release Readiness:**
   - Verify subdomain (`{slug}.events-ye.services`) and custom domain DNS/SSL status, inspect uploaded logos/favicons, and view bound desktop/Android/LAN node versions.
4. **Tenant Billing & Platform Invoices:**
   - Record SaaS subscription payments (bank transfer, Kuraimi, Jawali, OneCash, cash receipt), review uploaded transfer proofs, issue platform subscription invoices (which automatically renew the tenant's license and activate their Verified Badge), and track overdue balances.

---

## 4. Standard & Professional Super Admin Portal UX
- **Bilingual RTL/LTR Parity (`ar` / `en`):** Instant Arabic/English toggle with full RTL layout mirroring, Hijri + Gregorian date display, and localized currency formatting.
- **Global Platform Health & Observability Bar:** Live indicators for API readiness, PostgreSQL, Redis, Celery worker queue depth, Gemini LLM/TTS routing health & cooldown status, license signing key status, and release binary SHA-256 verification.
- **Platform Audit Trail (`/admin/audit-logs`):** Searchable, exportable CSV/PDF log of all Super Admin actions, price changes, license issuances/revocations, tenant suspensions, and security events.
