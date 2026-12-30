'use client';

import React, { useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { downloadAuthorizedFile } from '@/lib/api';
import { parseUtcTimestamp } from '@/lib/hold-policy';
import { buildPrintLetterheadHtml, PRINT_LETTERHEAD_CSS } from '@/lib/pdf-letterhead';

export interface GatePassPreviewData {
  passId?: string | null;
  qrToken: string;
  holderName: string;
  passType?: string;
  status?: string;
  eventCode?: string;
  eventDate?: string | null;
  eventWindow?: string | null;
  hallName?: string | null;
  validFrom?: string | null;
  validUntil?: string | null;
  entryAllowance?: string | null;
  isCheckedIn?: boolean;
  brandName?: string;
  brandLogoUrl?: string | null;
  brandAddress?: string | null;
  brandPhone?: string | null;
}

interface GatePassQrModalProps {
  pass: GatePassPreviewData | null;
  locale?: 'ar' | 'en';
  brandName?: string;
  brandLogoUrl?: string | null;
  onClose: () => void;
}

function escapeHtml(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function humanizePassType(raw: string | undefined, isRtl: boolean): string {
  const key = (raw || '').trim().toUpperCase();
  const map: Record<string, { ar: string; en: string }> = {
    VIP_PASS: { ar: 'بطاقة كبار الشخصيات', en: 'VIP Pass' },
    ATTENDEE_PASS: { ar: 'بطاقة حضور', en: 'Attendee Pass' },
    GUEST_PASS: { ar: 'بطاقة ضيف', en: 'Guest Pass' },
    STAFF_PASS: { ar: 'تصريح طاقم', en: 'Staff Pass' },
    VENDOR_PASS: { ar: 'تصريح مورد', en: 'Vendor Pass' },
    MEDIA_PASS: { ar: 'تصريح إعلامي', en: 'Media Pass' },
  };
  const found = map[key];
  if (!found) return raw || '';
  return isRtl ? `${found.ar} • ${found.en}` : found.en;
}

function formatValidityTimestamp(iso?: string | null): string {
  if (!iso) return '-';
  const clean = iso.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(clean)) {
    return `${clean.slice(0, 10)} ${clean.slice(11, 16)} UTC`;
  }
  return clean;
}

function computePassValiditySummary(pass: GatePassPreviewData, isRtl: boolean): {
  code: 'VALID' | 'USED' | 'EXPIRED' | 'NOT_YET_VALID' | 'BLOCKED';
  label: string;
  cls: string;
} {
  if (pass.isCheckedIn) {
    return {
      code: 'USED',
      label: isRtl ? 'مستخدم مسبقاً (تم الدخول)' : 'USED (Already Checked In)',
      cls: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
    };
  }
  const st = (pass.status || 'APPROVED').toUpperCase();
  if (st !== 'APPROVED' && st !== 'VALID') {
    return {
      code: 'BLOCKED',
      label: isRtl ? `غير معتمد (${st})` : `Not Approved (${st})`,
      cls: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
    };
  }
  const now = Date.now();
  const fromDt = parseUtcTimestamp(pass.validFrom);
  const untilDt = parseUtcTimestamp(pass.validUntil);
  if (untilDt && now > untilDt.getTime()) {
    return {
      code: 'EXPIRED',
      label: isRtl ? 'منتهي الصلاحية (EXPIRED)' : 'EXPIRED',
      cls: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
    };
  }
  if (fromDt && now < fromDt.getTime()) {
    return {
      code: 'NOT_YET_VALID',
      label: isRtl ? 'لم يبدأ وقت الدخول بعد (NOT YET VALID)' : 'NOT YET VALID',
      cls: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    };
  }
  return {
    code: 'VALID',
    label: isRtl ? 'ساري للدخول (VALID)' : 'VALID FOR ENTRY',
    cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  };
}

export function GatePassQrModal({
  pass,
  locale = 'ar',
  brandName,
  brandLogoUrl,
  onClose,
}: GatePassQrModalProps) {
  const isRtl = locale === 'ar';
  const [copied, setCopied] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const qrWrapperRef = useRef<HTMLDivElement | null>(null);

  if (!pass) return null;

  const resolvedBrandName = (pass.brandName || brandName || '').trim();
  const resolvedBrandLogo = pass.brandLogoUrl || brandLogoUrl || null;
  const validitySummary = computePassValiditySummary(pass, isRtl);
  const validFromLabel = formatValidityTimestamp(pass.validFrom);
  const validUntilLabel = formatValidityTimestamp(pass.validUntil);
  const allowanceLabel = isRtl ? 'دخول لمرة واحدة • Single Entry' : 'Single Entry';
  const passTypeHuman = humanizePassType(pass.passType, isRtl);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(pass.qrToken);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!pass.passId || downloadingPdf) return;
    setDownloadingPdf(true);
    setPdfError(null);
    try {
      await downloadAuthorizedFile(
        `/api/v1/exports/passes/${pass.passId}/pdf?locale=${locale}`,
        `gate-pass-${pass.qrToken}-${locale}.pdf`
      );
    } catch (err) {
      setPdfError(
        err instanceof Error
          ? err.message
          : isRtl
            ? 'تعذر تحميل ملف التصريح PDF.'
            : 'Failed to download Gate Pass PDF.'
      );
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handlePrintPass = () => {
    const svgEl = qrWrapperRef.current?.querySelector('svg');
    const svgMarkup = svgEl ? svgEl.outerHTML : '';
    const dir = isRtl ? 'rtl' : 'ltr';
    const titleText = isRtl ? 'تصريح دخول القاعة — رمز QR' : 'Gate Pass & VIP QR Ticket';
    const typeLabel = passTypeHuman ? `${pass.holderName} · ${passTypeHuman}` : pass.holderName;

    const { headerHtml, footerHtml } = buildPrintLetterheadHtml({
      scope: 'TENANT',
      locale,
      documentTitle: titleText,
      referenceId: pass.eventCode ? `${pass.qrToken} · ${pass.eventCode}` : pass.qrToken,
      venueName: resolvedBrandName || (isRtl ? 'القاعة' : 'Venue'),
      logoUrl: resolvedBrandLogo,
      addressLine: pass.brandAddress,
      phoneLine: pass.brandPhone,
    });

    const printWin = window.open('', '_blank', 'width=480,height=740');
    if (!printWin) {
      window.print();
      return;
    }

    printWin.document.open();
    printWin.document.write(`<!doctype html>
<html lang="${locale}" dir="${dir}">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(titleText)} - ${escapeHtml(pass.qrToken)}</title>
  <style>
    @page {
      size: A5 portrait;
      margin: 10mm;
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      background: #ffffff;
      color: #0f172a;
      font-family: system-ui, -apple-system, "Segoe UI", Tahoma, Arial, sans-serif;
    }
    ${PRINT_LETTERHEAD_CSS}
    .sheet {
      width: 100%;
      max-width: 400px;
      margin: 0 auto;
      padding: 18px;
      border: 2px solid #d4af37;
      border-radius: 14px;
      text-align: center;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .holder {
      font-size: 15px;
      font-weight: 700;
      color: #0f172a;
      margin: 4px 0 4px;
    }
    .meta {
      font-size: 11px;
      color: #475569;
      margin-bottom: 10px;
    }
    .qr-box {
      display: inline-flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 14px;
      border: 1px solid #cbd5e1;
      border-radius: 12px;
      background: #ffffff;
    }
    .qr-box svg {
      width: 185px;
      height: 185px;
      display: block;
    }
    .token {
      margin-top: 10px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12px;
      font-weight: 700;
      color: #0f172a;
      word-break: break-all;
    }
    .validity-card {
      margin-top: 12px;
      padding: 10px;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      background: #f8fafc;
      text-align: start;
      font-size: 11px;
      line-height: 1.55;
    }
    .validity-row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
    }
  </style>
</head>
<body>
  <div class="sheet">
    ${headerHtml}
    <div class="holder">${escapeHtml(typeLabel)}</div>
    ${
      pass.eventCode || pass.hallName
        ? `<div class="meta">${[pass.eventCode, pass.hallName].filter(Boolean).map((x) => escapeHtml(String(x))).join(' · ')}</div>`
        : ''
    }
    <div class="qr-box">
      ${svgMarkup}
      <div class="token" dir="ltr">${escapeHtml(pass.qrToken)}</div>
    </div>
    <div class="validity-card">
      ${
        pass.eventDate || pass.eventWindow
          ? `<div class="validity-row"><strong>${isRtl ? 'موعد الفعالية:' : 'Event Window:'}</strong><span dir="ltr">${escapeHtml([pass.eventDate, pass.eventWindow].filter(Boolean).join(' · '))}</span></div>`
          : ''
      }
      <div class="validity-row"><strong>${isRtl ? 'صالح من:' : 'Valid From:'}</strong><span dir="ltr">${escapeHtml(validFromLabel)}</span></div>
      <div class="validity-row"><strong>${isRtl ? 'صالح حتى:' : 'Valid Until:'}</strong><span dir="ltr">${escapeHtml(validUntilLabel)}</span></div>
      <div class="validity-row"><strong>${isRtl ? 'حصة الدخول:' : 'Entry Allowance:'}</strong><span>${escapeHtml(allowanceLabel)}</span></div>
      <div class="validity-row"><strong>${isRtl ? 'الحالة:' : 'Status:'}</strong><span>${escapeHtml(validitySummary.label)}</span></div>
    </div>
    ${footerHtml}
  </div>
</body>
</html>`);
    printWin.document.close();
    // AUD-FE-005: Trigger print from parent window instead of inline <script> tag.
    printWin.addEventListener('load', () => {
      window.setTimeout(() => {
        try {
          printWin.print();
          printWin.addEventListener('afterprint', () => printWin.close(), { once: true });
        } catch {
          // ignore print window close errors
        }
      }, 150);
    }, { once: true });
  };

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      role="dialog"
      aria-modal="true"
      aria-label={isRtl ? 'بطاقة تصريح الدخول — رمز QR' : 'Gate Pass QR Ticket'}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md space-y-4 rounded-2xl border border-amber-500/30 bg-slate-900 p-6 text-slate-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {(resolvedBrandName || resolvedBrandLogo) && (
          <div className="flex items-center justify-between gap-2.5 rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2.5">
              {resolvedBrandLogo && (
                <img
                  src={resolvedBrandLogo}
                  alt={resolvedBrandName || 'Tenant Brand'}
                  className="h-7 w-7 shrink-0 rounded-md object-contain"
                />
              )}
              {resolvedBrandName && (
                <span className="truncate text-xs font-bold text-amber-300">
                  {resolvedBrandName}
                </span>
              )}
            </div>
            <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${validitySummary.cls}`}>
              {validitySummary.label}
            </span>
          </div>
        )}

        <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
          <div>
            <h3 className="text-base font-bold text-amber-400">
              {isRtl ? 'بطاقة تصريح الدخول — رمز QR' : 'Gate Pass QR Ticket'}
            </h3>
            <p className="text-xs text-slate-300">
              {pass.holderName}
              {passTypeHuman ? ` · ${passTypeHuman}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isRtl ? 'إغلاق' : 'Close'}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
          >
            ✕
          </button>
        </div>

        {/* High-contrast white quiet zone for reliable camera/scanner decoding */}
        <div
          ref={qrWrapperRef}
          className="flex flex-col items-center justify-center gap-3 rounded-xl bg-white p-5 text-slate-950"
        >
          <QRCodeSVG
            value={pass.qrToken}
            size={196}
            level="M"
            marginSize={2}
            bgColor="#FFFFFF"
            fgColor="#0F172A"
            title={pass.qrToken}
          />
          <span dir="ltr" className="font-mono text-xs font-semibold tracking-wide break-all text-center">
            {pass.qrToken}
          </span>
        </div>

        {/* Pass Validity Window Details */}
        <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/90 p-3 text-[11px] text-slate-300">
          {(pass.eventCode || pass.hallName) && (
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">{isRtl ? 'الفعالية / القاعة:' : 'Event / Hall:'}</span>
              <span dir="ltr" className="font-mono font-bold text-slate-100">
                {[pass.eventCode, pass.hallName].filter(Boolean).join(' · ')}
              </span>
            </div>
          )}
          {(pass.eventDate || pass.eventWindow) && (
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">{isRtl ? 'تاريخ الفعالية:' : 'Event Date & Time:'}</span>
              <span dir="ltr" className="font-mono text-slate-100">
                {[pass.eventDate, pass.eventWindow].filter(Boolean).join(' · ')}
              </span>
            </div>
          )}
          <div className="flex justify-between gap-2">
            <span className="text-slate-400">{isRtl ? 'صلاحية الدخول من:' : 'Valid From:'}</span>
            <span dir="ltr" className="font-mono text-emerald-300">{validFromLabel}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-400">{isRtl ? 'تنتهي الصلاحية في:' : 'Valid Until:'}</span>
            <span dir="ltr" className="font-mono text-amber-300">{validUntilLabel}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-400">{isRtl ? 'حصة الدخول:' : 'Entry Allowance:'}</span>
            <span>{allowanceLabel}</span>
          </div>
        </div>

        {pdfError && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-300">
            {pdfError}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
          >
            {copied
              ? isRtl
                ? '✔ تم نسخ الرمز'
                : '✔ Copied'
              : isRtl
                ? 'نسخ رمز QR'
                : 'Copy Token'}
          </button>
          <button
            type="button"
            onClick={handlePrintPass}
            className="flex-1 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-3 py-2 text-xs font-bold text-slate-950 hover:opacity-95"
          >
            {isRtl ? 'طباعة التصريح' : 'Print Pass'}
          </button>
          {pass.passId && (
            <button
              type="button"
              disabled={downloadingPdf}
              onClick={() => void handleDownloadPdf()}
              className="flex-1 rounded-xl border border-[var(--brand-primary,#D4AF37)]/50 bg-[var(--brand-primary,#D4AF37)]/15 px-3 py-2 text-xs font-bold text-amber-300 hover:bg-[var(--brand-primary,#D4AF37)]/25 disabled:opacity-50"
            >
              {downloadingPdf
                ? isRtl
                  ? 'جارٍ التحميل...'
                  : 'Loading...'
                : isRtl
                  ? 'تحميل PDF'
                  : 'Download PDF'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
