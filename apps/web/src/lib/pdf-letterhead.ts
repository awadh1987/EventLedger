export interface PrintLetterheadOptions {
  scope: 'PLATFORM' | 'TENANT';
  locale: 'ar' | 'en';
  documentTitle: string;
  referenceId?: string | null;
  venueName?: string | null;
  logoUrl?: string | null;
  addressLine?: string | null;
  phoneLine?: string | null;
  primaryColor?: string | null;
  exportedAtIso?: string | null;
}

function escapeHtml(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeColor(hex?: string | null, fallback = '#D4AF37'): string {
  const c = (hex || '').trim();
  return /^#[0-9A-Fa-f]{3,8}$/.test(c) ? c : fallback;
}

export const PRINT_LETTERHEAD_CSS = `
  bdi { unicode-bidi: isolate; }
  .el-lh-header {
    display: table;
    width: 100%;
    border-collapse: separate;
    padding-bottom: 10px;
    margin-bottom: 12px;
    border-bottom: 2px solid var(--lh-primary, #d4af37);
    text-align: start;
    page-break-inside: avoid;
    break-inside: avoid;
  }
  .el-lh-cell {
    display: table-cell;
    vertical-align: middle;
  }
  .el-lh-brand-cell {
    width: 68%;
    padding-inline-end: 16pt;
  }
  .el-lh-brand {
    display: table;
    border-collapse: separate;
  }
  .el-lh-logo-cell {
    display: table-cell;
    vertical-align: middle;
    padding-inline-end: 14pt;
  }
  .el-lh-text-cell {
    display: table-cell;
    vertical-align: middle;
  }
  .el-lh-logo {
    display: block;
    max-width: 64px;
    max-height: 44px;
    width: auto;
    height: auto;
    object-fit: contain;
    background: transparent;
    border: none;
  }
  .el-lh-monogram {
    width: 38px;
    height: 38px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-weight: 800;
    font-size: 14px;
    background: var(--lh-primary, #d4af37);
    color: #0f172a;
  }
  .el-lh-name {
    font-size: 14px;
    font-weight: 800;
    color: #0f172a;
    margin: 0;
  }
  .el-lh-sub {
    font-size: 11px;
    color: #475569;
    margin-top: 2px;
  }
  .el-lh-contact {
    font-size: 10px;
    color: #64748b;
    margin-top: 2px;
  }
  .el-lh-attr {
    display: inline-block;
    margin-top: 3px;
    font-size: 10px;
    font-weight: 700;
    color: #926c06;
  }
  .el-lh-meta {
    width: 32%;
    text-align: end;
    font-size: 10px;
    color: #64748b;
    padding-inline-start: 16pt;
  }
  .el-lh-footer {
    margin-top: 14px;
    padding-top: 8px;
    border-top: 1px solid #e2e8f0;
    font-size: 10px;
    color: #64748b;
    text-align: center;
  }
`;

export function formatRtlBalancedCodes(raw: string): string {
  const text = String(raw || '');
  return text.replace(/\(([A-Za-z0-9×x+\-._/:,\s]{1,48})\)/g, (m, inner) =>
    /[A-Za-z0-9]/.test(inner) ? `<bdi dir="ltr">${escapeHtml(m)}</bdi>` : escapeHtml(m)
  );
}

export function buildPrintLetterheadHtml(opts: PrintLetterheadOptions): {
  headerHtml: string;
  footerHtml: string;
  primaryColor: string;
} {
  const isAr = opts.locale === 'ar';
  const primaryColor = safeColor(opts.primaryColor, '#D4AF37');
  const ts = opts.exportedAtIso || new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const ref = (opts.referenceId || '-').trim();
  const tsMetaHtml = isAr
    ? `<div dir="rtl">تاريخ الإصدار: <bdi dir="ltr">${escapeHtml(ts)}</bdi></div>`
    : `<div dir="ltr">${escapeHtml(ts)}</div>`;

  if (opts.scope === 'PLATFORM') {
    const scopeLabel = isAr ? 'منصة إيفنت ليدجر السيادية' : 'EventLedger Sovereign Platform';
    const svgCrest = `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 40 40"><rect x="1" y="1" width="38" height="38" rx="9" fill="#0F172A" stroke="${primaryColor}" stroke-width="2"/><path d="M12 11h16v4H16v3.5h10v3.8H16V26h12v4H12V11z" fill="${primaryColor}"/></svg>`;
    const headerHtml = `<div class="el-lh-header" style="--lh-primary:${primaryColor};">
      <div class="el-lh-cell el-lh-brand-cell">
        <div class="el-lh-brand">
          <div class="el-lh-logo-cell">${svgCrest}</div>
          <div class="el-lh-text-cell">
            <div class="el-lh-name"><bdi dir="rtl">إيفنت ليدجر</bdi> &nbsp;•&nbsp; <bdi dir="ltr">EventLedger</bdi></div>
            <div class="el-lh-sub">${escapeHtml(opts.documentTitle)}</div>
            <div class="el-lh-attr">${escapeHtml(scopeLabel)}</div>
          </div>
        </div>
      </div>
      <div class="el-lh-cell el-lh-meta">
        <div><bdi dir="ltr">#${escapeHtml(ref)}</bdi></div>
        ${tsMetaHtml}
      </div>
    </div>`;
    const footerHtml = `<div class="el-lh-footer">${escapeHtml(scopeLabel)} · <bdi dir="ltr">${escapeHtml(ref)} · ${escapeHtml(ts)}</bdi></div>`;
    return { headerHtml, footerHtml, primaryColor };
  }

  const venue = (opts.venueName || '').trim() || (isAr ? 'القاعة' : 'Venue');
  const initial = venue.charAt(0).toUpperCase() || 'V';
  const rawLogo = (opts.logoUrl || '').trim();
  const safeLogo =
    rawLogo &&
    !/[<>'"\r\n]/.test(rawLogo) &&
    (/^https?:\/\//i.test(rawLogo) ||
      (rawLogo.startsWith('/') && !rawLogo.startsWith('//')) ||
      /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(rawLogo))
      ? rawLogo
      : '';
  const markHtml = safeLogo
    ? `<img src="${escapeHtml(safeLogo)}" alt="${escapeHtml(venue)}" class="el-lh-logo" />`
    : `<div class="el-lh-monogram">${escapeHtml(initial)}</div>`;
  const attrHtml = `<bdi dir="rtl">مدعوم من إيفنت ليدجر</bdi> &nbsp;•&nbsp; <bdi dir="ltr">Powered by EventLedger</bdi>`;
  const contactParts: string[] = [];
  if (opts.addressLine?.trim()) contactParts.push(escapeHtml(opts.addressLine.trim()));
  if (opts.phoneLine?.trim()) contactParts.push(`<bdi dir="ltr">${escapeHtml(opts.phoneLine.trim())}</bdi>`);
  const contactHtml = contactParts.length > 0 ? `<div class="el-lh-contact">${contactParts.join(' · ')}</div>` : '';

  const headerHtml = `<div class="el-lh-header" style="--lh-primary:${primaryColor};">
    <div class="el-lh-cell el-lh-brand-cell">
      <div class="el-lh-brand">
        <div class="el-lh-logo-cell">${markHtml}</div>
        <div class="el-lh-text-cell">
          <div class="el-lh-name">${escapeHtml(venue)}</div>
          <div class="el-lh-sub">${escapeHtml(opts.documentTitle)}</div>
          ${contactHtml}
          <div class="el-lh-attr">${attrHtml}</div>
        </div>
      </div>
    </div>
    <div class="el-lh-cell el-lh-meta">
      <div><bdi dir="ltr">#${escapeHtml(ref)}</bdi></div>
      ${tsMetaHtml}
    </div>
  </div>`;
  const footerHtml = `<div class="el-lh-footer">${escapeHtml(venue)} · <strong>${attrHtml}</strong> · <bdi dir="ltr">${escapeHtml(ts)}</bdi></div>`;
  return { headerHtml, footerHtml, primaryColor };
}
