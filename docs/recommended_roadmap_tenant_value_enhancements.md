# EventLedger — Strategic Product Enhancements & Implementation Roadmap

## 1. High-Value Additions Recommended for EventLedger & Tenants

Beyond the core modules, these additions directly solve day-to-day pain points for Yemeni event-hall owners, protect recurring SaaS revenue, and maximize retention:

1. **Cryptographic License Engine & Public "Verified Licensed Venue" Badge (`شارة القاعة المرخصة`):**
   * Issue signed (`Ed25519`/`RS256`) monthly/quarterly/annual license certificates (`EL-YE-...`) enforced across Cloud SaaS and offline venue LAN nodes, with a graceful read-only/gate-safe fallback on expiry so live weddings are never disrupted.
   * Award paid subscribers a tamper-proof, clickable **"Verified Licensed Venue"** shield on their public storefront, PDF quotes/receipts, digital guest passes, and `/verify-license/:serial` public verification page—plus a **"Gold Annual Partner"** badge for annual subscribers and self-service Kuraimi/Jawali/OneCash renewal proof uploads.
2. **Landing Page Studio, Lead Funnel & Instant Cache Purge:**
   * Give the Platform Super Admin a bilingual (`ar`/`en`) **Landing Page Studio** (`/admin/landing-studio`) with Draft/Preview/Publish versioning, section ordering, live sync with `/admin/plans` pricing (`USD`/`SAR`/`YER`), WhatsApp/OG link-preview cards, and a **Trial & Demo Lead Capture CRM** (`/admin/leads`) with UTM attribution and one-click tenant conversion.
3. **Enhanced Multi-Layer & On-Device Backup Engine (`.elbak`):**
   * Enable Venue Owners and Super Admins to save `AES-256-GCM` encrypted, SHA-256 verified backups directly to their Android phone (`Documents/EventLedger/Backups/`), Windows PC, or USB drive—with lightweight data-only vs. full-media options, an offline read-only emergency viewer, dry-run checksum verification, and mandatory `PRE_RESTORE_SAFETY` snapshots before any restore.
4. **Multi-Currency Exchange Rate & Dual-Currency Receipt Support (`YER` / `SAR` / `USD`):**
   * Allow each tenant to maintain an effective daily/weekly exchange rate table (`USD -> YER`, `SAR -> YER`) with audit history so a client can pay a `USD`-priced wedding package partly in `SAR` and partly in `YER` while the ledger stays 100% balanced.
5. **Vendor & Subcontractor Payout Ledger (Zaffa, Buffet, Decoration, Photography):**
   * Track third-party service costs per event alongside client revenue so venue owners see **net profit per event** (`Gross Package Revenue - Vendor Costs - Overtime/Damage Adjustments`) rather than just gross collections.
6. **Shift Cash-Box Closeout & Handover (`إقفال الصندوق اليومي`):**
   * End-of-shift cash reconciliation for receptionists/cashiers counting physical `YER`, `SAR`, and `USD` notes against system receipts, requiring supervisor sign-off before closing the shift.
7. **Client Self-Service Guest List & Table/Section Portal:**
   * Give the bride/groom or event host a scoped `CLIENT` portal link to upload guest names, allocate `رجال` vs. `نساء` pass quotas, and track live check-in attendance on event night without calling venue staff.

## 2. Recommended Implementation Sequence

| Phase | Scope | Key Deliverables |
| :--- | :--- | :--- |
| **Phase A** | **Platform Super Admin Portal, License Engine & Landing Studio** | `/admin/plans` SaaS Tier & `USD`/`SAR`/`YER` Pricing Editor, `/admin/tenants` Directory & Overrides, `/admin/licenses` Cryptographic License Engine + Public **Verified Licensed Venue Badge** (`/verify-license/:serial`), `/admin/landing-studio` Bilingual CMS (Draft/Publish/Rollback), `/admin/leads` Trial/Demo CRM, and Audit Logs |
| **Phase B** | **Enhanced On-Device & Cloud Backup Engine** | Encrypted `.elbak` Device Export (Android/Windows/Web), Lightweight vs. Full-Media Mode, Dry-Run Checksum Verifier, Offline Emergency Viewer, `PRE_RESTORE_SAFETY` Snapshots & `/admin/backups` Command Center |
| **Phase C** | **Booking Holds, Deposits & Approvals** | Configurable Hold Expiry & Anti-Fake-Hold Rules, Post-Event Deposit Settlement, Two-Party Approval & "Return for Amendments" Loop |
| **Phase D** | **Offline Gate, Local LAN Sync & AI Coworker Polish** | Encrypted Gate Pass Manifest Cache (`T-4h`), Idempotent Batch Sync (`/scan-batch`), Cloud/LAN Auto-Failover Banner, Morning AI Briefing & Dual-Currency Receipts |
