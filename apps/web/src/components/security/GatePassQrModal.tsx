'use client';

import React, { useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';

export interface GatePassPreviewData {
  qrToken: string;
  holderName: string;
  passType?: string;
  status?: string;
  eventCode?: string;
  brandName?: string;
  brandLogoUrl?: string | null;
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

export function GatePassQrModal({
  pass,
  locale = 'ar',
  brandName,
  brandLogoUrl,
  onClose,
}: GatePassQrModalProps) {
  const isRtl = locale === 'ar';
  const [copied, setCopied] = useState(false);
  const qrWrapperRef = useRef<HTMLDivElement | null>(null);

  if (!pass) return null;

  const resolvedBrandName = (pass.brandName || brandName || '').trim();
  const resolvedBrandLogo = pass.brandLogoUrl || brandLogoUrl || null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(pass.qrToken);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const handlePrintPass = () => {
    const svgEl = qrWrapperRef.current?.querySelector('svg');
    const svgMarkup = svgEl ? svgEl.outerHTML : '';
    const dir = isRtl ? 'rtl' : 'ltr';
    const titleText = isRtl ? 'تصريح دخول القاعة — رمز QR' : 'Gate Pass QR Ticket';
    const typeLabel = pass.passType ? `${pass.holderName} · ${pass.passType}` : pass.holderName;

    const safeBrandName = resolvedBrandName ? escapeHtml(resolvedBrandName) : '';
    const safeLogoSrc = resolvedBrandLogo ? escapeHtml(resolvedBrandLogo) : '';
    const brandHeaderHtml =
      safeBrandName || safeLogoSrc
        ? `<div class="brand-bar">${
            safeLogoSrc
              ? `<img src="${safeLogoSrc}" alt="${safeBrandName || 'Brand'}" class="brand-logo" />`
              : ''
          }${safeBrandName ? `<span class="brand-name">${safeBrandName}</span>` : ''}</div>`
        : '';

    const eventLabel = pass.eventCode ? `<div class="meta">${escapeHtml(pass.eventCode)}</div>` : '';

    const printWin = window.open('', '_blank', 'width=440,height=660');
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
      margin: 12mm;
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
      height: 100%;
      background: #ffffff;
      color: #0f172a;
      font-family: system-ui, -apple-system, "Segoe UI", Tahoma, Arial, sans-serif;
    }
    .sheet {
      width: 100%;
      max-width: 360px;
      margin: 0 auto;
      padding: 20px;
      border: 2px solid #d4af37;
      border-radius: 16px;
      text-align: center;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .brand-bar {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding-bottom: 10px;
      margin-bottom: 12px;
      border-bottom: 1px solid #e2e8f0;
    }
    .brand-logo {
      width: 32px;
      height: 32px;
      object-fit: contain;
      border-radius: 6px;
    }
    .brand-name {
      font-size: 13px;
      font-weight: 700;
      color: #0f172a;
    }
    .title {
      font-size: 18px;
      font-weight: 700;
      color: #926c06;
      margin: 0 0 6px;
    }
    .holder {
      font-size: 14px;
      font-weight: 600;
      color: #1e293b;
      margin: 0 0 4px;
    }
    .meta {
      font-size: 12px;
      color: #64748b;
      margin-bottom: 14px;
    }
    .qr-box {
      display: inline-flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 16px;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      background: #ffffff;
    }
    .qr-box svg {
      width: 200px;
      height: 200px;
      display: block;
    }
    .token {
      margin-top: 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12px;
      font-weight: 700;
      color: #0f172a;
      word-break: break-all;
    }
  </style>
</head>
<body>
  <div class="sheet">
    ${brandHeaderHtml}
    <h1 class="title">${escapeHtml(titleText)}</h1>
    <div class="holder">${escapeHtml(typeLabel)}</div>
    ${eventLabel}
    <div class="qr-box">
      ${svgMarkup}
      <div class="token" dir="ltr">${escapeHtml(pass.qrToken)}</div>
    </div>
  </div>
  <script>
    window.onload = function () {
      setTimeout(function () {
        window.print();
        window.onafterprint = function () { window.close(); };
      }, 150);
    };
  </script>
</body>
</html>`);
    printWin.document.close();
  };

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm space-y-4 rounded-2xl border border-amber-500/30 bg-slate-900 p-6 text-slate-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {(resolvedBrandName || resolvedBrandLogo) && (
          <div className="flex items-center gap-2.5 rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2">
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
        )}

        <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
          <div>
            <h3 className="text-base font-bold text-amber-400">
              {isRtl ? 'معاينة رمز QR للتصريح' : 'Gate Pass QR Preview'}
            </h3>
            <p className="text-xs text-slate-300">
              {pass.holderName}
              {pass.passType ? ` · ${pass.passType}` : ''}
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
            size={200}
            level="M"
            marginSize={2}
            bgColor="#FFFFFF"
            fgColor="#0F172A"
            title={pass.qrToken}
          />
          <span className="font-mono text-xs font-semibold tracking-wide break-all text-center">
            {pass.qrToken}
          </span>
        </div>

        <div className="flex items-center gap-2">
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
        </div>
      </div>
    </div>
  );
}
