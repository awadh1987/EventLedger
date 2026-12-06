# EventLedger — Enhanced Multi-Layer & On-Device Backup Specification

## 1. Objective & Yemeni Operational Context
Venues in Yemen operate across intermittent internet connections, sudden power outages, and multi-device setups (reception PCs, owner Android phones, and venue LAN servers). Relying solely on server-side backups leaves venue owners anxious about connectivity drops or account lockouts.

EventLedger's **Enhanced Backup & Device Sync Engine** provides a **3-2-1 Resilient Backup Strategy**:
1. **Server-Side Encrypted Snapshots:** Automated full-platform and per-tenant encrypted snapshots on the cloud server (`qat` / production) with retention policies and free-disk safety guards.
2. **Encrypted On-Device Backup (Android APK, Windows Desktop & Browser Vault):** Venue Owners and Platform Super Admins can export, store, schedule, and verify AES-256-GCM encrypted backup packages directly onto their local phone storage, Windows PC drive, or USB flash drive—and restore or inspect them even while offline.
3. **Cross-Node Venue LAN Mirroring:** Automatic synchronization between cloud backups and local venue LAN nodes (`http://192.168.x.x:8000`).

---

## 2. Backup Package Architecture (`.elbak` / `.elbak.enc`)

### 2.1 Self-Contained, Verifiable Backup Archive
Every backup (whether platform-wide or tenant-scoped) is packaged as a deterministic, tamper-evident archive:
- **`manifest.json` (Signed & Checksummed):**
  - `backup_id` (`uuid`), `scope` (`PLATFORM` | `TENANT`), `tenant_id` (null for platform), `tenant_slug`, `venue_name`
  - `schema_version` (Alembic migration head) & `app_version` (`3.0.0`)
  - `created_at` (ISO-8601 UTC + Sana'a `+03:00`), `created_by_user_id`, `trigger` (`MANUAL_DEVICE` | `SCHEDULED_DAILY` | `PRE_UPGRADE` | `PRE_RESTORE_SAFETY`)
  - `included_modules`: `["bookings", "accounting_ledger", "clients", "inventory", "beo_kitchen", "gate_passes", "branding_media", "licenses"]`
  - `record_counts` per table & `sha256_checksum` of the payload
  - `encryption`: `{ "algorithm": "AES-256-GCM", "kdf": "Argon2id", "salt_b64": "...", "nonce_b64": "..." }`
- **Data Payload (`data.jsonl.gz`):**
  - Strictly scoped to `tenant_id` for tenant backups (zero cross-tenant data leakage), or complete multi-tenant + platform tables for `SUPER_ADMIN` platform backups.
  - Excludes raw server secrets (`GEMINI_API_KEY`, JWT signing private keys, SMTP/WhatsApp tokens) while preserving hashed user credentials and tenant branding assets.
- **Media Bundle (`media/` - Optional Toggle):**
  - Tenant logos, favicons, signed contract scans, inspection photos, and receipt attachments (with an option for **"Lightweight Data-Only Backup"** vs. **"Full Backup with Media"** for slow mobile connections).

---

## 3. On-Device Backup & Restore Experience (Android, Windows & Web)

### 3.1 Venue Owner & Admin Device Backup Center (`/erp/settings/backups`)
Accessible only to `OWNER` / `TENANT_ADMIN` (scoped strictly to their `tenant_id`) and `SUPER_ADMIN` (for platform or any tenant):
- **One-Tap "Backup to This Device" (`نسخ احتياطي إلى هذا الجهاز`):**
  - Requests a user-defined **Backup Passphrase** (or uses the tenant's saved Recovery Key) to encrypt the archive server-side or locally using `AES-256-GCM` before download.
  - **Android APK (Capacitor Filesystem / Share Sheet):** Saves the `.elbak` file directly into `Documents/EventLedger/Backups/` on the phone's internal storage/SD card and offers one-tap sharing to USB OTG, Google Drive, or WhatsApp Saved Messages.
  - **Windows Desktop (`.exe`):** Saves directly to a user-chosen local folder (`D:\EventLedger_Backups\`) with automatic local rotation (e.g., keep last `15` device backups).
  - **Web Browser:** Streams the encrypted `.elbak` download with live progress bar and displays the verified `SHA-256` fingerprint on screen.
- **Automated Device Backup Reminders & Background Sync:**
  - Configurable reminder badge (e.g., every `3` or `7` days) alerting the venue owner when no fresh on-device backup has been saved recently, plus optional automatic silent sync on the Windows desktop / venue LAN client.

### 3.2 Offline Inspection & Guided Restore Wizard
- **Verify & Preview Before Restore ("Dry-Run Inspector"):**
  - Selecting any `.elbak` file from the phone or PC decrypts and validates its `SHA-256` checksum and `schema_version` locally *before* touching live data, displaying a clear Arabic/English summary card:
    - Venue Name, Backup Date/Time, Total Bookings, Total Journal Entries, Total Clients, and Checksum Status (`VALID` emerald shield vs. `CORRUPTED` red alert).
- **Mandatory Pre-Restore Safety Snapshot:**
  - Before executing any live restore, the backend automatically captures a `PRE_RESTORE_SAFETY` snapshot of the current database state so any restore can be rolled back in one click.
- **Two Restore Modes:**
  1. **Full Tenant Point-in-Time Restore (Super Admin / Owner with Two-Factor Confirmation):** Replaces tenant operational records cleanly inside an atomic database transaction and writes an immutable audit log entry.
  2. **Offline Emergency Read-Only Viewer (Android & Windows):** Even with **zero internet**, an owner can open a saved `.elbak` file on their phone/PC in read-only mode to inspect upcoming bookings, client balances, and phone numbers during an outage.

---

## 4. Platform Super Admin Backup Command Center (`/admin/backups`)

### 4.1 Automated Server Backups & Disk Protection
- **Scheduled Retention Policy:** Configurable daily/weekly automated snapshots (`BACKUP_RETENTION_DAYS`, `BACKUP_MAX_PER_SCOPE`) with automatic pruning of expired archives.
- **Free-Disk Safety Guard (`BACKUP_MIN_FREE_DISK_MB`):** Automatically checks available server disk space before starting a snapshot; aborts safely and alerts the Super Admin if disk headroom drops below threshold.
- **Per-Tenant Export & Migration Tool:** Super Admin can generate an encrypted `.elbak` export for any specific tenant (for onboarding/offboarding or moving a venue between Cloud SaaS and an on-premise Venue LAN server).
- **Backup Health Digest:** Daily status summary in the Super Admin dashboard showing last successful platform backup timestamp, archive size, SHA-256 verification status, and free storage capacity.

---

## 5. API Endpoints & Security Guardrails

| Endpoint | Realm / Role | Purpose |
| :--- | :--- | :--- |
| `POST /api/v1/erp/backups/device-export` | `STAFF` (`OWNER` / `ADMIN`) | Generate encrypted, tenant-scoped `.elbak` archive for immediate device download |
| `POST /api/v1/erp/backups/verify` | `STAFF` (`OWNER` / `ADMIN`) | Upload/inspect `.elbak` manifest, verify SHA-256 & passphrase, return dry-run summary |
| `POST /api/v1/erp/backups/restore` | `STAFF` (`OWNER` + OTP/Password) | Create `PRE_RESTORE_SAFETY` snapshot and restore tenant data atomically |
| `GET /api/v1/admin/backups` | `PLATFORM` (`SUPER_ADMIN`) | List all platform & tenant server backups, disk health, and schedules |
| `POST /api/v1/admin/backups/trigger` | `PLATFORM` (`SUPER_ADMIN`) | Trigger immediate platform or single-tenant snapshot |
| `POST /api/v1/admin/backups/restore` | `PLATFORM` (`SUPER_ADMIN`) | Restore platform or specific tenant snapshot with mandatory audit reason |

### Non-Negotiable Security Rules
- **Zero Cross-Tenant Leakage:** Every query during tenant backup export and restore explicitly filters by `tenant_id` from the authenticated `AuthContext`—never trusting a client-supplied `tenant_id` in `STAFF` realm.
- **Encrypted at Rest & In Transit:** Unencrypted database dumps are never left in `/tmp` or web-accessible directories; temporary files are cleaned up immediately in `finally` blocks, and backup files are never committed to Git.
