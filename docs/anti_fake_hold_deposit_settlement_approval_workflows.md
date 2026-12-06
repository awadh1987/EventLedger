# EventLedger — Anti-Fake-Hold, Deposit Settlement & Two-Party Approval Specification

## 1. Tenant-Configurable Hold & Anti-Fake-Booking Controls
Venues lose revenue when tentative holds block peak Thursday/Friday dates without commitment. Replace rigid global hold assumptions with per-tenant configurable policies under **ERP Settings → Booking & Hold Policy**.

### Configurable Hold Rules
- **Hold Expiry Windows by Session Type:** Configurable hold duration (e.g., `24h` for peak weekend *سهرة* / *مقيل*, `48h` for weekday events) with automatic countdown badges on the 3-month booking calendar.
- **Minimum Earnest Deposit (`عربون`) Rule:** Tenant owners can set a minimum confirmation deposit (fixed amount in `YER`/`SAR`/`USD` or percentage of package total) required before a `HOLD` transitions to `CONFIRMED`.
- **Anti-Fake-Hold Safeguards:**
  - **Phone OTP / WhatsApp Verification:** Optional OTP verification for client-portal hold requests.
  - **Duplicate & Ghost-Hold Detection:** Flag phone numbers or clients with `>= 2` expired unpaid holds within `30 days`, requiring manager approval or immediate deposit before placing another hold.
  - **Automated Expiry Reminders & Release:** Send automated WhatsApp warnings at `T-6h` and `T-1h` before hold expiration, and auto-release expired unpaid holds (or queue for manager confirmation based on tenant preference).

---

## 2. Post-Event Inspection & Security Deposit Settlement
Many Yemeni halls collect a refundable security/damage deposit (`تأمين`) alongside the event fee.

### Structured Settlement Workflow (`/api/v1/erp/ops/events/:id/inspection`)
1. **Post-Event Checklist:** Hall supervisor completes a mobile checklist after the event (`sound/lighting`, `furniture/carpets`, `kitchen/buffetware`, `overtime hours`).
2. **Itemized Deductions (Optional):** Attach photos and line-item deduction amounts (e.g., broken glassware, overtime hall fee) with Arabic/English descriptions.
3. **Accounting Integration:**
   - **Full Refund:** Posts clean debit/credit journal entry reversing the liability from `Client Security Deposits Held` to `Cash / Bank Refunded` and generates a signed PDF refund voucher.
   - **Partial Refund + Damage Revenue:** Splits the deposit liability cleanly into `Refunded to Client` and `Damage / Overtime Recovery Revenue`, preserving balanced double-entry ledgers.

---

## 3. Two-Party Approval & "Return for Amendments" Loop
Prevent unauthorized discounts, backdated receipt edits, or unapproved floor-plan changes.

### Approval-Gated Actions
- Discounts exceeding the sales agent's allowed threshold (e.g., `> 5%`).
- Journal entry reversals, receipt voids, or deposit refunds.
- Major BEO changes within `24 hours` of event start (menu headcount changes, section swaps between `رجال` and `نساء`).

### "Return for Amendments with Remarks" UX
- Approvers can **Approve**, **Reject**, or **Return for Amendments** with structured field-level remarks.
- Returned drafts highlight the exact flagged fields in amber for the creator, preserve full revision history (`v1`, `v2`, ...), and notify the creator in-app and via WhatsApp.
