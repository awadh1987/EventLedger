# EventLedger — Landing Page Studio & Public Conversion Control Specification

## 1. Objective & Architecture
Give the Platform Super Admin complete, code-free control over EventLedger's public marketing landing page (`https://events-ye.services/ar` and `/en`) from inside the **Platform Super Admin Portal** (`/admin/landing-studio`), while ensuring that live SaaS pricing, feature matrices, native app download links, and active venue showcases stay automatically synchronized with the platform database.

### Core Design Principles
- **Bilingual Side-by-Side Editing (`ar` / `en`):** Every headline, badge, subheadline, button label, FAQ, and SEO tag supports parallel Arabic (RTL) and English (LTR) fields with automatic fallback if one language is left blank.
- **Draft → Live Preview → Publish Versioning:** Super Admins edit a safe `DRAFT` version, preview it on desktop and mobile viewports (including RTL/LTR and Dark/Light themes), and click **Publish** to push changes live instantly—with one-click **Rollback** to any previous published snapshot.
- **Zero-Drift Live Data Binding:** Pricing cards, native APK/Windows download buttons, and public hall showcases pull directly from live platform tables (`/admin/plans`, `/api/v1/public/releases`, and opted-in active venues) so marketing claims never contradict actual system prices or build hashes.

---

## 2. Landing Page Studio Sections & Controls (`/admin/landing-studio`)

### 2.1 Section Ordering, Visibility & Theme Controls
- **Drag-and-Drop Section Manager:** Reorder or toggle individual landing page sections ON/OFF without redeploying:
  1. Hero & Primary Call-to-Action (CTA)
  2. Live Trust Metrics & Active Halls Counter
  3. 3-Month Interactive Booking Calendar Preview
  4. Core ERP & AI Smart Hall Assistant Showcase
  5. Live SaaS Pricing & Tier Comparison Table (`USD` / `SAR` / `YER`)
  6. Native Mobile (Android APK) & Windows Desktop Download Strip
  7. Venue Owner Testimonials & Case Studies
  8. Frequently Asked Questions (FAQ) & WhatsApp Sales Concierge Footer
- **Announcement Ribbon (`Top Promo / Notice Bar`):** Toggleable top banner with optional expiry timestamp (e.g., Ramadan / Eid seasonal promotion or maintenance notice) and clickable CTA link.

### 2.2 Hero, Media & Interactive Demo Controls
- **Hero Copy & CTAs:** Editable eyebrow badge, main headline, subtitle, primary CTA (`Start Free Trial` / `ابدأ تجربتك المجانية` → routes directly to `/onboarding`), and secondary CTA (`Book Live WhatsApp Demo` / `احجز عرضاً مباشراً`).
- **Hero Media Switcher:** Choose between:
  - Interactive live product mockup frame (Arabic/English ERP dashboard + AI assistant preview),
  - Uploaded high-resolution screenshot/banner (stored safely in `/media/platform/landing/...`), or
  - Embedded walkthrough video URL.

### 2.3 Live SaaS Pricing & Currency Switcher Sync
- **Automatic Sync with `/admin/plans`:** When the Super Admin updates `BASIC`, `PRO`, or `ENTERPRISE` prices or feature toggles in the **SaaS Tier Control Panel**, the landing page pricing table updates automatically.
- **Landing Page Display Controls:**
  - Select default landing currency (`YER`, `SAR`, or `USD`) and toggle whether visitors can switch currencies interactively on the landing page.
  - Highlight a **"Most Popular" (`الأكثر طلباً`)** badge on a chosen tier (default: `PRO`) and configure custom annual-discount callout badges (e.g., `Save 20% Annually`).
  - Direct **"Choose Plan"** buttons pass `?plan=PRO&currency=USD` straight into the self-service tenant onboarding wizard.

### 2.4 Opt-In Active Halls Showcase ("القاعات النشطة")
- **Curated Public Directory:** Super Admin can feature verified active halls on the landing page (`featured_on_landing = true`) with city filter (`صنعاء`, `عدن`, `تعز`, `إب`, `المكلا`, `الحديدة`), hall capacity, cover photo, and direct public storefront link (`/ar/t/{slug}/venue`)—only showing tenants that have opted into public showcase visibility.

### 2.5 Native App Downloads & Trust Strip
- **Auto-Bound Release Artifacts:** Displays current version (`v3.0.0`), file size, and SHA-256 verification badge directly from `/api/v1/public/releases` for Android APK and Windows Setup `.exe`, with toggleable visibility per platform.

### 2.6 SEO, OpenGraph & Social Link-Preview Control
- **Per-Locale Meta Editor:** Customize `<title>`, `<meta description>`, canonical keywords, and OpenGraph/WhatsApp preview image (`og:image`, defaulting to `/brand/eventledger-icon-512.png`) with a live **WhatsApp & X/Twitter Link Card Preview** right inside the studio.

---

## 3. Additional Controls Recommended to Keep the Landing Page Under Full Control

1. **Self-Service Trial & Demo Lead Capture Funnel (`/admin/leads`):**
   - Capture every `"Start Trial"` abandonment, `"Request WhatsApp Demo"` submission, and enterprise inquiry into a dedicated **Platform Leads CRM** inside Super Admin with lead status (`NEW`, `CONTACTED`, `DEMO_SCHEDULED`, `CONVERTED`, `LOST`), assigned sales owner, and one-click **"Convert to Tenant"** provisioning.
2. **One-Click WhatsApp Sales Concierge & UTM Attribution:**
   - Configurable official platform WhatsApp number and pre-filled Arabic/English greeting message, plus automatic UTM campaign tracking (`utm_source`, `utm_medium`, `utm_campaign`) on trial signups so Super Admin sees which ads, referrals, or field agents convert into paying venues.
3. **Cache Invalidation & Instant Edge Purge:**
   - Publishing in Landing Page Studio automatically invalidates Redis/Next.js public landing cache keys so visitors see updated copy, banners, and prices immediately without manual SSH restarts.
4. **Compliance, Legal & Support Footer Manager:**
   - Editable Terms of Service, Privacy Policy, SLA summary, support phone/WhatsApp, and commercial registration details in both Arabic and English.
   