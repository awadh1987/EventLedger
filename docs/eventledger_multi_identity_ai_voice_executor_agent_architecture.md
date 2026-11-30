# EventLedger (إيفنت ليدجر) — Multi-Identity AI, Coworker & Voice Executor Agent Architecture

**Target Stack:** FastAPI + SQLAlchemy (`apps/api`), Next.js App Router (`apps/web`), Capacitor 6 Android (`.apk`), Tauri v2 Windows (`.exe`)  
**Scope & Isolation:** Strictly bound to `tenant_id`, `portal_realm` (`PLATFORM` | `STAFF` | `CLIENT`), RBAC permissions, and verified user sessions.  
**Git Policy:** Code-only commits (`origin/main`); never stage or push `.apk`, `.aab`, or `.exe` binaries.

---

## 1. Core Architectural Pillars

### 1.1 Multi-Humanized Identities & Automatic User Recognition

The agent operates with **three distinct humanized identities** and switches automatically based on the verified authentication context (`JWT` claims + active workspace), **never** on unverified user text claims:

1. **EventLedger Platform Agent (`PLATFORM` / `SUPER_ADMIN`):**
   - **Role:** SaaS Platform Strategist, Tenant Health Analyst & Governance Co-Pilot.
   - **Scope:** Cross-tenant telemetry, subscription tier/quota enforcement (`Basic` $79, `Pro` $199, `Enterprise` $499 across `USD`/`SAR`/`YER`), and audited Super Admin override drafting (`reason` required -> `PlatformAuditLog`).
2. **Tenant Operations & Finance Agent (`STAFF` / `INTERNAL_STAFF` — scoped to `tenant_id`):**
   - **Role:** Venue Coworker, Booking & Hold Analyst, Ledger/P&L Reporter, and Workflow Executor (e.g., *مساعد القاعة التشغيلي*).
   - **Scope:** Hall scheduling (including Men's/Women's paired halls and Yemeni session blocks: *مقيل وعصر*, *سهرة وزفة*), hold policy & fake-booking protection, BEO checklists, Kuraimi/Jaib/Jawali/OneCash receipt verification, and executive reporting.
3. **Client Hospitality Concierge (`CLIENT` / `CLIENT_PRIMARY` & `CLIENT_DELEGATE` — scoped to `tenant_id` + authorized `event_id`s):**
   - **Role:** Warm, attentive event concierge for the client, planner, or vendor.
   - **Scope:** Own event timeline, payment milestones, floor plan & catering preferences, venue GPS/directions, receipt submission, and client-scoped requests—zero visibility into internal staff notes or other clients.

**Automatic Identity & Context Switching:**

- On session login, token refresh, or verified workspace/realm switch (`Phase 4` step-up credentials), the agent automatically re-binds its **system persona, memory namespace, voice profile, and tool allowlist**, announcing the active identity concisely on the next turn.
- **Optional Multi-Gender Presentation & Voice:** Users and tenants can configure preferred persona/voice gender and tone style (e.g., polite formal, warm hospitable, concise executive; masculine/feminine voice option where supported by TTS).

---

### 1.2 Native Yemeni Multi-Accent Arabic & "Generate-and-Speak-at-Once" Voice Engine

- **Dialect & Domain Fluency:** Understands **Sana'ani (صنعاني)**, **Ta'izzi / Ibbi (تعزي / إبّي)**, **Adeni / Lahji / Hadhrami (عدني / حضرمي)**, **Tihami (تهامي)**, **Modern Standard Arabic (MSA)**, and **English**, backed by a **Yemeni Hall-Booking Lexicon** (*مقيل*, *عصر*, *سهرة*, *زفة*, *قاعة رجال/نساء*, *عربون*, *ريال يمني/سعودي*, *كريمي/جيب/جوالي/ون كاش*).
- **Zero-Stall Streaming Pipeline (`STT -> Streaming Reasoning/Tools -> Clause-Chunked Streaming TTS`):**
  1. **Clause-Level Token Splitting:** Splits streaming LLM output immediately on natural punctuation/clause boundaries (`،` `؛` `.` `؟` `!` `\n`) rather than waiting for full response completion.
  2. **Parallel Audio Pre-Buffering:** Synthesizes audio chunk `N+1` while chunk `N` plays in a FIFO audio queue, eliminating dead air or mid-response stalls.
  3. **Instant Barge-In & Spoken-Cursor Tracking:** If the user speaks or taps interrupt while the agent is speaking, playback stops immediately, records how much text was actually spoken vs. unspoken, and processes the interruption cleanly.
  4. **Screen + Voice Split Delivery:** Speaks concise executive summaries aloud while streaming full tables, charts, or draft actions onto the UI panel simultaneously.

---

### 1.3 Coworker Role & Voice-Driven "Executor of Work"

- **Proactive Coworker Capabilities:**
  - *Daily Operations & Hold Watch Briefing:* Flags expiring temporary holds, unverified transfer receipts, incomplete BEOs, and low-occupancy dates.
  - *Smart Analytical Reporting:* Generates Arabic/English P&L, deposit settlement, occupancy, and audit variance reports on demand.
- **Executor of Work Pipeline (Voice or Text Command -> Preflight -> Confirm -> Execute -> Spoken Receipt):**
  1. **Intent & Entity Extraction:** Parses voice/text commands into structured tool calls (`create_or_release_hold`, `check_hall_availability`, `draft_quote`, `verify_receipt_draft`, `update_beo_item`, `generate_report`, `export_conversation_pdf`).
  2. **Deterministic Policy & RBAC Preflight:** Validates permissions, `HoldPolicyService`, `SubscriptionEntitlementService`, and `tenant_id` boundaries in FastAPI.
  3. **Confirmation Gate for High-Impact Mutations:** Low-risk reads/drafts execute immediately; state-changing actions (confirming/canceling bookings, releasing holds, verifying payments, updating policies/overrides, sending WhatsApp/SMS) present a spoken + visual confirmation card and execute transactionally upon user confirmation (*"أكّد التنفيذ"* / *"Confirm"*), logging to `AuditLog` / `PlatformAuditLog`.

---

### 1.4 Learning Ability, Relationship Memory & Optional Biometrics

- **Adaptive Learning & Relationship Memory (`AgentMemoryItem`):**
  - Scoped strictly per `(tenant_id, portal_realm, user_id)` (never leaked across tenants or clients).
  - Learns preferred dialect/language, preferred currency (`YER`/`SAR`/`USD`), favorite halls/sessions, report formatting preferences, recurring event/client preferences, and open follow-ups—with user controls to inspect, edit, or clear memory.
- **Optional Voice Recognition & Optional Face Recognition (Privacy-Guarded):**
  - *Voice Adaptation & Speaker Recognition:* Adapts speaking pace and clarity to the user; optional opt-in speaker matching acts as a convenience profile hint (never replacing OTP/password/JWT for sensitive financial or account actions).
  - *Optional Face Recognition:* Strictly opt-in and tenant-controlled (disabled by default to protect family/guest privacy in wedding venues); when enabled, limited to authorized device-local/session quick-unlock or opt-in staff/VIP check-in without exposing raw biometric data across tenants.

---

## 2. Document, Vision & UI Lifecycle Features

### 2.1 Picture-to-Text Recognizer (OCR & Visual Document Understanding)

- **Supported Sources:** Camera capture (mobile `.apk` / desktop webcam / browser), pasted clipboard screenshots, and uploaded images (`.png`, `.jpg`, `.jpeg`, `.webp`).
- **Use Cases:**
  - Extract transaction reference numbers, amounts, dates, and sender/bank details from **Kuraimi, Jaib, Jawali, OneCash**, or bank transfer receipts.
  - Digitize handwritten/printed **guest lists**, **ID/vendor badges**, **catering/BEO notes**, or **paper contracts** into structured Arabic/English text and actionable ERP drafts.
- **Pipeline:** Client compresses/preprocesses image -> `POST /api/v1/agent/vision/ocr` -> extracts bilingual structured text + confidence score -> displays editable extracted text in chat + offers 1-click **"Adopt & Execute"** actions (e.g., attach to booking milestone, import guest list, or create BEO task).

### 2.2 File Attachment for Recognition, Adoption & Execution

- **Supported Formats:** `.pdf`, `.xlsx`, `.xls`, `.csv`, `.docx`, `.txt`, `.json`, plus images (`.png`, `.jpg`, `.webp`).
- **Workflow (`Upload -> Parse & Classify -> Adopt -> Execute`):**
  1. **Recognition:** Extracts text, tables, line items, dates, phone numbers, and amounts (`USD`/`SAR`/`YER`) with malware/MIME/size validation and tenant-scoped storage (`/opt/eventledger/storage/agent_attachments/{tenant_id}/...`).
  2. **Adoption:** Maps parsed data into EventLedger domain schemas (e.g., bulk guest CSV/Excel -> Gate manifest passes; catering spreadsheet -> Event BEO items; price list -> Hall add-on catalog; receipt PDF -> Payment verification draft).
  3. **Execution:** Presents a structured diff/preview card for user confirmation before committing records into the database.

### 2.3 PDF Export of Conversation

- **Endpoint:** `GET /api/v1/agent/conversations/{conversation_id}/export/pdf`
- **Features:**
  - Bilingual RTL Arabic & LTR English layout (using WeasyPrint / ReportLab with proper Arabic shaping, tenant/platform branding header, active agent identity badge, timestamps, referenced attachments/actions, and optional inclusion/redaction of tool execution summaries).
  - Works seamlessly across Web, Android `.apk` (native share/download), and Windows `.exe` (save dialog).

### 2.4 Conversation Archive & Searchable History

- **Lifecycle:**
  - Active conversations can be **pinned**, **renamed**, **archived** (`is_archived = true`), **restored**, or **soft-deleted** per user + tenant + realm.
  - Full-text search across conversation titles, Arabic/English messages, attached file names, and executed action receipts.
  - Retention & privacy controls allowing users or tenant admins to export or purge archived threads.

### 2.5 Completely Hideable UI Icon (Stealth / Distraction-Free Mode)

- **Full Visibility Control:**
  - Floating launcher pill/button includes an instant **"Hide Agent Icon" (`إخفاء أيقونة المساعد`)** toggle (plus a `Hide until next login` or `Hide completely` preference saved in user settings).
  - When hidden, **zero floating button or badge occupies screen space** (critical for `/gate` door scanning, compact mobile screens, or client presentations).
  - **Quick Restore Triggers:** Can be reopened anytime via:
    1. Top header menu / User profile menu (`إظهار المساعد الذكي` / `Show AI Assistant`),
    2. Keyboard shortcut on Web/Desktop (`Ctrl + Shift + A` or `Alt + A`), or
    3. Settings -> Preferences toggle.

---

## 3. Additional Recommended Enhancements for EventLedger

1. **Offline Voice & Text Command Queue for `/gate` & Venue Floor:** If Wi-Fi drops in a basement hall or at the gate, cache recent agent context and queue voice/text notes or pass checks locally, syncing automatically when connectivity resumes.
2. **Smart Hall-Bundling & Conflict Optimizer:** Automatically suggests optimal pairings (e.g., Men's Hall + Women's Hall, afternoon *مقيل* + evening *زفة* changeover buffers) and dynamic pricing recommendations for low-demand weekdays.
3. **Proactive WhatsApp / Client Follow-Up Drafter:** Drafts polite Yemeni Arabic or English reminders for expiring holds, upcoming payment milestones, and post-event feedback—requiring one-tap staff confirmation before sending via `CommsService`.
4. **Prompt-Injection & Data-Exfiltration Shield:** Treats all uploaded files, OCR text, and client messages as untrusted data; strips embedded instructions from documents and enforces server-side RBAC/tenant checks on every tool call.
5. **Agent Token & Voice Usage Metering per SaaS Tier:** Integrates cleanly with `SubscriptionEntitlementService` (`Basic` / `Pro` / `Enterprise`) and Super Admin override controls so tenants have transparent quotas and zero runaway API costs.

---

## 4. Database & API Blueprint (`apps/api`)

### 4.1 New Tables (Alembic Migration)

- `agent_conversations`: `id`, `tenant_id` (nullable for `PLATFORM`), `portal_realm`, `user_id`, `identity_mode`, `title`, `is_pinned`, `is_archived`, `archived_at`, `last_message_at`, `created_at`.
- `agent_messages`: `id`, `conversation_id`, `role` (`user` | `assistant` | `tool` | `system`), `content`, `spoken_content`, `input_mode` (`text` | `voice` | `ocr` | `file`), `tool_calls_json`, `action_status` (`none` | `pending_confirm` | `executed` | `cancelled`), `created_at`.
- `agent_attachments`: `id`, `conversation_id`, `tenant_id`, `user_id`, `file_name`, `mime_type`, `file_size`, `storage_path`, `extracted_text`, `structured_json`, `adoption_status`, `created_at`.
- `agent_memory_items`: `id`, `tenant_id`, `portal_realm`, `user_id`, `memory_key`, `memory_value`, `category` (`preference` | `relationship` | `glossary` | `followup`), `confidence`, `updated_at`.
- `agent_user_preferences`: `user_id`, `tenant_id`, `portal_realm`, `ui_icon_hidden`, `voice_enabled`, `voice_gender`, `voice_tone`, `preferred_dialect`, `speaker_match_opt_in`, `face_unlock_opt_in`, `updated_at`.
- `agent_action_audits`: `id`, `tenant_id`, `portal_realm`, `user_id`, `conversation_id`, `tool_name`, `arguments_json`, `confirmed_by_user`, `execution_status`, `result_summary`, `ip_address`, `created_at`.

### 4.2 Core API Endpoints (`/api/v1/agent/...`)

- `POST /session/resolve` — Returns active humanized identity, allowed tools, voice/UI preferences, and greeting context for the current JWT.
- `POST /chat/stream` — Server-Sent Events (SSE) / WebSocket endpoint streaming text clauses, tool proposals, and audio chunk URLs/frames simultaneously.
- `POST /voice/stream` — Bidirectional low-latency audio stream supporting Yemeni Arabic STT, clause-chunked streaming TTS, and barge-in cancellation.
- `POST /actions/{action_id}/confirm` & `POST /actions/{action_id}/cancel` — Executes or cancels confirmed "Executor of Work" mutations with audit logging.
- `POST /vision/ocr` — Picture-to-text recognizer returning extracted text, structured receipt/guest fields, and suggested actions.
- `POST /attachments/upload` & `POST /attachments/{id}/adopt` — Uploads documents/spreadsheets/images, extracts structured data, and executes adopted workflows upon confirmation.
- `GET /conversations` (supports `?archived=true&q=...`), `PATCH /conversations/{id}` (pin/archive/restore/rename), and `GET /conversations/{id}/export/pdf`.
- `GET/PUT /preferences` & `GET/DELETE /memory` — Manages completely hideable UI icon state, voice/gender/dialect settings, opt-in biometrics, and relationship memory.

---

## 5. Frontend & Native Integration (`apps/web`, `apps/mobile`, `apps/desktop`)

- **`AgentDockProvider` & `AgentWorkspaceDrawer`:** Global context synced with `auth-provider.tsx` so switching tenants or portals (`STAFF` <-> `CLIENT` <-> `PLATFORM`) automatically switches the agent persona and clears/reloads scoped history.
- **Hideable Launcher (`AgentFloatingTrigger`):** Renders only when `!preferences.ui_icon_hidden`; includes quick hide menu and header/shortcut (`Ctrl+Shift+A`) restore.
- **Voice & Audio Queue Controller (`useStreamingVoiceAgent`):** Manages microphone capture, Web Audio API gapless chunk playback, instant barge-in stop on user speech, and live waveform/caption feedback.
- **Attachment & Camera OCR Bar:** Supports camera snap (Capacitor Camera / WebRTC), image paste, multi-file upload, extracted text preview drawer, and 1-click **"Adopt & Execute"** confirmation cards.
- **Archive & PDF Export Drawer:** Tabbed view for `Active` vs `Archived` conversations, search bar, and 1-click **Export PDF** button.

## Phase 7 Execution Prompt

Phases 1 through 6 are complete and deployed. We are now starting **Phase 7: Multi-Identity AI, Coworker & Voice Executor Agent**, defined in `docs/eventledger_multi_identity_ai_voice_executor_agent_architecture.md`.

Read `docs/eventledger_multi_identity_ai_voice_executor_agent_architecture.md` in full before taking any action.

## Mandatory Execution & Governance Rules

1. **Read & Audit First (Approval Gate):** Inspect the existing codebase (`apps/api`, `apps/web`, `apps/mobile`, `apps/desktop`) against `docs/eventledger_multi_identity_ai_voice_executor_agent_architecture.md`, report any existing overlaps/hooks and your exact Phase 7 implementation plan (DB migrations, backend services/routers, streaming voice pipeline, OCR/file ingestion, PDF export, conversation archive, hideable UI launcher, and native `.apk`/`.exe` permissions), and **request explicit approval** before modifying files, running migrations, or building installers.
2. **Step-by-Step Verification & Approval:** Execute Phase 7 in clean sub-stages (Backend & Migrations → Streaming Voice & OCR/File Ingestion → Web/Mobile/Desktop UI & Archive/PDF Export → Live Deployment & Native Release Sync), reporting verification results and requesting approval at each stage.
3. **Zero Security/Isolation Bypass:** Derive active agent identity (`PLATFORM` | `STAFF` | `CLIENT`), `tenant_id`, and permissions strictly from verified session tokens—never from chat or voice prompts. Enforce human-in-the-loop confirmation for all mutating "Executor of Work" actions, redact sensitive secrets/OTPs in logs and exports, and sanitize all OCR/file attachment inputs against prompt injection.
4. **Code-Only Git & Live Rollout:** Commit and push **only source code, configs, docs, and migrations** to `origin/main`—never commit or push `.apk`, `.aab`, or `.exe` binaries. Build and publish `.apk`/`.exe` artifacts directly to `qat` (`events-ye.services`) with updated checksums and verify live services.

Start now by reading `docs/eventledger_multi_identity_ai_voice_executor_agent_architecture.md` and presenting your **Phase 7 Readiness & Implementation Plan** for approval.
