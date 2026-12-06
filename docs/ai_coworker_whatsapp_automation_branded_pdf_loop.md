# EventLedger — AI Coworker, WhatsApp Automation & Branded PDF Specification

## 1. Proactive AI "Coworker" Capabilities (`مساعد القاعة الذكي`)
Building on the hedged Gemini routing (`gemini-4-argon` + fast fallback) and neural male/female Arabic voice engine (`Orus` / `Aoede`), expand the assistant from reactive Q&A into a proactive venue operations coworker.

### Proactive Daily Briefings & Conflict Checks
- **Morning Operations Briefing:** Role-scoped summary at shift start:
  - Today's confirmed events (*مقيل*, *عصر*, *سهرة*, *زفة*), guest counts, and remaining balances due before doors open.
  - Expiring tentative holds within the next `12 hours` with one-tap "Send Reminder" or "Release Hold" actions.
- **Natural-Language Conflict & Package Assistant:**
  - Understands Yemeni venue phrasing (*"كم باقي لنا قاعات فاضية يوم الخميس الجاي مقيل وسهرة؟"*) and returns real availability, package pricing from the tenant's catalog (never invented figures), and draft quote creation.
- **Confirmation-Gated Write Actions:**
  - Creating a hold, recording a receipt draft, or sending a client WhatsApp reminder always previews the exact structured action card (`tenant_id`, `event_date`, `amount`, `currency`) and requires explicit user confirmation before execution.

---

## 2. WhatsApp Business Automation & Dispatch Tracking
WhatsApp is the primary communication channel for clients and guests in Yemen.

### Automated Event Lifecycle Messages
- **Hold Confirmation & Expiry Warning:** Branded Arabic message with booking reference, hold expiry countdown, and payment instructions.
- **Receipt & Balance Statement:** Automatic dispatch of branded PDF receipt + remaining balance summary upon payment posting.
- **Digital Guest Pass Distribution:** Send individualized QR invitation cards (`رجال` / `نساء` / `VIP` section clearly labeled) to the host or directly to guest lists, with delivery status tracking (`QUEUED`, `SENT`, `DELIVERED`, `FAILED`) in the event dashboard.

---

## 3. Branded Multi-Tenant PDF Engine & Letterheads
- **Consistent Tenant Letterhead:** Every Quote, Contract, Receipt Voucher, Tax/Commercial Invoice, BEO Kitchen Sheet, and Post-Event Settlement PDF automatically renders the tenant's uploaded `logoLightUrl`, venue name (Arabic + English), phone/address, CR/Tax ID, primary brand accent color, and verification QR code.
- **Fallback Safety:** When a tenant has not uploaded a custom logo, the PDF engine renders a clean typographic venue header without broken image boxes.
