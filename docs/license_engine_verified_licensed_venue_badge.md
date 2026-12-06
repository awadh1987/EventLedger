# EventLedger — SaaS License Engine & Verified Licensed Venue Badge Specification

## 1. Objective & Business Value
Establish a tamper-evident **SaaS License Engine** and a publicly verifiable **"Licensed by EventLedger" (`مرخص ومعتمد من إيفنت ليدجر`)** trust badge for tenants with active monthly, quarterly, or annual subscriptions.

### Why This Matters for EventLedger & Yemeni Venues
1. **Revenue Protection & Enforcement (Cloud + Local LAN):** Venues running EventLedger in Cloud SaaS mode *or* on an on-premise venue LAN server (`http://192.168.x.x:8000`) automatically enforce paid subscription entitlements, seat/hall quotas, and expiry windows without manual intervention.
2. **Client Trust & Anti-Fraud Differentiation:** Engaged couples and families booking weddings in Yemen frequently worry about unverified middlemen or double-booked halls. A cryptographic, clickable **"Licensed Venue" (`قاعة مرخصة`)** badge on the venue's public storefront, quotes, receipts, and QR guest passes proves the hall is an active, verified EventLedger partner—giving paid tenants a tangible marketing advantage that encourages timely renewals.

---

## 2. Cryptographic License Engine Architecture (`/admin/licenses` & `/api/v1/licenses/*`)

### 2.1 License Key & Signed License Token (`Ed25519` / `RS256`)
Every tenant subscription generates a structured, cryptographically signed license record:
- **Human-Readable License Serial:** `EL-YE-{YEAR}-{TENANT_SHORT}-{CHECKSUM}` (e.g., `EL-YE-2026-QASR-8F4A`).
- **Signed License Certificate Payload (JWT / JWS signed by Platform Private Key):**
  - `license_id`, `tenant_id`, `tenant_slug`, `venue_name_ar`, `venue_name_en`
  - `plan_code` (`BASIC` | `PRO` | `ENTERPRISE`)
  - `billing_cycle` (`MONTHLY` | `QUARTERLY` | `ANNUAL`)
  - `currency` (`USD` | `SAR` | `YER`)
  - `issued_at`, `valid_from`, `expires_at`, `grace_period_ends_at` (configurable, e.g., `5 days` past due before soft-lock)
  - `entitlements`: `{ max_halls, max_staff_users, ai_monthly_turn_quota, offline_lan_sync, neural_tts, whatsapp_automation, custom_domain }`
  - `badge_eligible`: `true` when status is `ACTIVE` (or within grace period if enabled by Super Admin)
  - `key_version` (`kid`) for zero-downtime key rotation

### 2.2 License Lifecycle State Machine
| State | Trigger | ERP & Portal Behavior | Licensed Badge Status |
| :--- | :--- | :--- | :--- |
| **`TRIAL`** | New tenant onboarding (`14`–`30` days) | Full trial entitlements active; countdown banner shown to Owner/Admin | **"Trial Venue" (`فترة تجريبية`)** — Verified badge withheld until first paid invoice |
| **`ACTIVE`** | Paid Monthly / Quarterly / Annual invoice settled | 100% subscribed features unlocked; auto-renews license token | **"Verified Licensed Venue" (`قاعة مرخصة ومعتمدة`)** — Active gold/emerald shield |
| **`GRACE_PERIOD`** | Subscription past `expires_at` (`1`–`5` days configurable) | Full operational access preserved; daily renewal reminder banner & WhatsApp alert to Owner | Active with subtle renewal notice to Owner only |
| **`RESTRICTED` (Soft-Lock)** | Grace period expired without payment | **Read-Only + Gate Check-In Safe Mode:** Existing events, accounting ledgers, receipts, and `/gate` QR check-ins stay accessible so live weddings are never disrupted, while *creating new bookings or AI turns* is paused until renewal | **"Renewal Pending" (`بانتظار التجديد`)** — Public badge automatically hidden |
| **`SUSPENDED` / `REVOKED`** | Manual Super Admin suspension (fraud/abuse/chargeback) | Immediate token revocation across Cloud and LAN nodes | **"License Revoked" (`الترخيص موقوف`)** |

### 2.3 Online & Offline License Verification (Cloud, LAN & Native Apps)
- **Cloud SaaS Mode:** Middleware checks cached tenant license state (`Redis` TTL `60s`, invalidated immediately on payment/override) and enforces feature flags and seat/hall limits on write endpoints.
- **On-Premise Venue LAN & Desktop/Android Offline Mode:**
  - The venue LAN server and native apps store the latest signed `.lic` certificate and verify its `Ed25519`/`RS256` signature locally using the embedded Platform Public Key—requiring **zero internet** during live events.
  - Supports **Offline Renewal File Upload (`.lic`):** If a venue operates in a low-connectivity area, the Super Admin can download a signed `.lic` bundle from `/admin/licenses` and send it via WhatsApp for one-click upload on the venue's LAN server.

---

## 3. Verified "Licensed Venue" Badge (`شارة القاعة المرخصة`)

### 3.1 Where the Badge Appears Automatically
When a tenant has an `ACTIVE` paid subscription (`badge_eligible = true`):
1. **Public Venue Storefront (`/ar/t/{slug}/venue` & Custom Domains):**
   - Renders an official bilingual **EventLedger Verified Licensed Venue (`قاعة مرخصة ومعتمدة • EventLedger`)** shield in the venue header and booking footer, displaying the License Serial (`EL-YE-2026-...`), Plan Tier (`PRO` / `ENTERPRISE`), and `Valid Through` date.
2. **Landing Page Active Halls Showcase ("القاعات النشطة"):**
   - Verified paid tenants receive a gold/emerald **"Licensed"** ribbon on their directory card and priority placement over trial accounts.
3. **Branded PDF Quotes, Contracts, Receipts & Digital Guest Passes:**
   - Renders a compact **"Licensed & Verified by EventLedger"** seal alongside the document verification QR code.
4. **Embeddable Website Widget (`<script>` / `<iframe>` Snippet):**
   - Tenants with their own external website can copy a signed embed snippet from **ERP Settings → License & Badge** that displays their live verification shield.

### 3.2 Public License Verification Page (`/verify-license/:serial` & `/api/v1/public/licenses/verify/:serial`)
- Clicking any tenant's **Licensed Badge** opens a lightweight, public, tamper-proof verification card hosted on `https://events-ye.services/verify-license/{serial}` showing:
  - Verification Status (`VERIFIED ACTIVE` in emerald green vs. `EXPIRED` / `NOT FOUND`)
  - Official Registered Venue Name (Arabic & English) & Governorate/City
  - License Serial (`EL-YE-...`), Tier (`BASIC` / `PRO` / `ENTERPRISE`), Billing Cycle (`Monthly` / `Annual`), and Expiration Date
  - Anti-spoofing notice confirming the domain/slug matches the licensed tenant (`tenant_slug` binding so one venue cannot copy another venue's badge).

---

## 4. Super Admin License Control Panel (`/admin/licenses`) & Strategic Additions

### 4.1 Super Admin Controls
- **License Explorer & Quick Actions:** Filter all licenses by `ACTIVE`, `EXPIRING_7D`, `GRACE_PERIOD`, `RESTRICTED`, `TRIAL`, or `REVOKED`.
- **One-Click Issue / Extend / Renew / Revoke:**
  - Auto-triggers upon recording a SaaS subscription payment in `/admin/tenants/:id`, or manually issued by Super Admin with mandatory audit reason.
  - **Download Offline `.lic` Certificate** button for air-gapped or LAN-only venues.
  - **Toggle Badge Visibility Override:** Super Admin can suppress a venue's public badge independently if the venue is under quality/dispute review without locking their internal ERP.

### 4.2 Additional Strategic Enhancements Recommended for EventLedger
1. **Annual Subscription Incentives & Automatic Badge Upgrade:**
   - Tenants paying **Annually** automatically receive a **"Gold Annual Partner" (`شريك سنوي معتمد`)** variant of the Licensed Badge, priority listing on the EventLedger landing page, and a configurable discount (e.g., `2 months free`).
2. **Automated Renewal Reminders via WhatsApp + Self-Service Payment Proof Upload:**
   - At `T-14d`, `T-7d`, `T-2d`, and `Grace Day 1`, EventLedger sends an automated Arabic/English WhatsApp renewal invoice to the venue owner with a direct link to upload their Kuraimi / Jawali / OneCash / bank transfer receipt—queuing one-click verification and automatic license renewal for the Super Admin.
3. **Hard-Limit Soft Warnings Before Cap Hit:**
   - When a tenant reaches `85%` of their tier's monthly bookings, staff seats, or AI assistant turns, show an in-app upgrade prompt with one-click tier upgrade request instead of abruptly blocking staff mid-shift.
4. **Device & LAN Node Activation Registry:**
   - Track active desktop/Android/LAN installations bound to each tenant license (`max_active_nodes` per tier) with remote device revocation if a staff tablet or reception PC is lost or replaced.
   eventledger_landing_page_studio_public_conversion_control.md