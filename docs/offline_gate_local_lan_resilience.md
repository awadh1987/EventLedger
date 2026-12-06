# EventLedger — Offline Gate & Local Venue LAN Resilience Specification

## 1. Operational Context in Yemen
Event venues in Yemen frequently experience intermittent cellular/fiber connectivity and sudden power transitions. Gate security staff, receptionists, and kitchen/BEO teams must never be blocked from validating guest QR passes or viewing live event sheets during an internet outage.

---

## 2. Offline Gate Manifest Pre-Fetch & Sync Engine
### Pre-Event Manifest Caching (`T-4` to `T-2` Hours)
- **Encrypted Local Manifest Store:** Native Android (Capacitor SQLite / encrypted storage) and Desktop Electron clients automatically download signed guest pass manifests for all events starting within the next `4 hours` (configurable per tenant).
- **Compact Verification Payload:** Each cached pass stores `pass_id`, `event_id`, `tenant_id`, `guest_name`, `section` (`رجال` / `نساء` / `VIP`), `allowed_entries`, `used_entries`, `hmac_signature`, and `revoked` flag.
- **Zero-Network QR Validation (`/gate`):**
  - When offline, the live camera QR scanner verifies the pass's HMAC signature and entry count locally in `< 50 ms`, plays distinct audio/haptic feedback (valid chime, duplicate-entry warning, wrong-section alert, or revoked buzzer), and records a timestamped local check-in event.

### Batch Reconciliation (`/api/v1/security/scan-batch`)
- **Automatic Background Flush:** As soon as network connectivity returns (or manually via **"Sync Now"**), the device uploads queued offline check-in events in idempotent batches (`scan_uuid` deduplication).
- **Conflict Resolution:** If two gate tablets scanned the same multi-entry or single-entry pass while both were offline, the server reconciles chronological timestamps, flags over-capacity anomalies for the gate supervisor, and broadcasts updated counts via WebSocket/polling.

---

## 3. Dual-Mode Cloud + Local Venue LAN Server
### Seamless Connection Switching
- **Primary Cloud Mode:** `https://events-ye.services` (multi-tenant SaaS).
- **Local Venue LAN Fallback:** `http://192.168.x.x:8000` (on-premise mini-PC or venue server running EventLedger LAN node).
- **Health Probe & Auto-Failover Banner:**
  - Client apps probe cloud `/api/v1/health/ready` with a fast `3s` timeout. If unreachable and a LAN server URL is configured in **إعدادات الخادم / الشبكة المحلية (LAN)**, the app offers one-tap switch (or automatic read/gate failover) with a clear top status pill (`Cloud Online` vs. `Venue LAN Mode`).
  - When cloud connectivity resumes, local LAN bookings, receipts, and gate scans sync back to the tenant's cloud ledger with strict `tenant_id` scoping.

---

## 4. Offline-Ready Operational Views
- **Cached BEO & Kitchen Sheets:** Today's Banquet Event Orders (guest counts, buffet timing, *مقيل / عصر / سهرة* schedule, special notes) remain readable offline on kitchen and floor-supervisor tablets.
- **Offline Queue Indicator:** Persistent badge showing pending unsynced actions (`0 pending` green, `N pending sync` amber) so staff never close a device before flushing local scans.
