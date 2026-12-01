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
  .el-lh-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    padding-bottom: 10px;
    margin-bottom: 12px;
    border-bottom: 2px solid var(--lh-primary, #d4af37);
    text-align: start;
  }
  .el-lh-brand {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
  }
  .el-lh-logo {
    width: 36px;
    height: 36px;
    object-fit: contain;
    border-radius: 7px;
    flex-shrink: 0;
  }
  .el-lh-monogram {
    width: 36px;
    height: 36px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-weight: 800;
    font-size: 14px;
    background: var(--lh-primary, #d4af37);
    color: #0f172a;
    flex-shrink: 0;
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
    text-align: end;
    font-size: 10px;
    color: #64748b;
    flex-shrink: 0;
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

export function buildPrintLetterheadHtml(opts: PrintLetterheadOptions): {
  headerHtml: string;
  footerHtml: string;
  primaryColor: string;
} {
  const isAr = opts.locale === 'ar';
  const primaryColor = safeColor(opts.primaryColor, '#D4AF37');
  const ts = opts.exportedAtIso || new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const ref = (opts.referenceId || '-').trim();

  if (opts.scope === 'PLATFORM') {
    const scopeLabel = isAr ? 'منصة إيفنت ليدجر السيادية' : 'EventLedger Sovereign Platform';
    const svgCrest = `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 40 40" style="flex-shrink:0"><rect x="1" y="1" width="38" height="38" rx="9" fill="#0F172A" stroke="${primaryColor}" stroke-width="2"/><path d="M12 11h16v4H16v3.5h10v3.8H16V26h12v4H12V11z" fill="${primaryColor}"/></svg>`;
    const headerHtml = `<div class="el-lh-header" style="--lh-primary:${primaryColor};">
      <div class="el-lh-brand">
        ${svgCrest}
        <div>
          <div class="el-lh-name">${escapeHtml(isAr ? 'إيفنت ليدجر | EventLedger' : 'EventLedger | إيفنت ليدجر')}</div>
          <div class="el-lh-sub">${escapeHtml(opts.documentTitle)}</div>
          <div class="el-lh-attr">${escapeHtml(scopeLabel)}</div>
        </div>
      </div>
      <div class="el-lh-meta" dir="ltr">
        <div>#${escapeHtml(ref)}</div>
        <div>${escapeHtml(ts)}</div>
      </div>
    </div>`;
    const footerHtml = `<div class="el-lh-footer">${escapeHtml(scopeLabel)} · <span dir="ltr">${escapeHtml(ref)} · ${escapeHtml(ts)}</span></div>`;
    return { headerHtml, footerHtml, primaryColor };
  }

  const venue = (opts.venueName || '').trim() || (isAr ? 'القاعة' : 'Venue');
  const initial = venue.charAt(0).toUpperCase() || 'V';
  const safeLogo = (opts.logoUrl || '').trim();
  const markHtml = safeLogo
    ? `<img src="${escapeHtml(safeLogo)}" alt="${escapeHtml(venue)}" class="el-lh-logo" onerror="this.style.display='none'" />`
    : `<div class="el-lh-monogram">${escapeHtml(initial)}</div>`;
  const attrLine = isAr ? 'مدعوم من إيفنت ليدجر · Powered by EventLedger' : 'Powered by EventLedger · مدعوم من إيفنت ليدجر';
  const contactParts: string[] = [];
  if (opts.addressLine?.trim()) contactParts.push(escapeHtml(opts.addressLine.trim()));
  if (opts.phoneLine?.trim()) contactParts.push(`<span dir="ltr">${escapeHtml(opts.phoneLine.trim())}</span>`);
  const contactHtml = contactParts.length > 0 ? `<div class="el-lh-contact">${contactParts.join(' · ')}</div>` : '';

  const headerHtml = `<div class="el-lh-header" style="--lh-primary:${primaryColor};">
    <div class="el-lh-brand">
      ${markHtml}
      <div>
        <div class="el-lh-name">${escapeHtml(venue)}</div>
        <div class="el-lh-sub">${escapeHtml(opts.documentTitle)}</div>
        ${contactHtml}
        <div class="el-lh-attr">${escapeHtml(attrLine)}</div>
      </div>
    </div>
    <div class="el-lh-meta" dir="ltr">
      <div>#${escapeHtml(ref)}</div>
      <div>${escapeHtml(ts)}</div>
    </div>
  </div>`;
  const footerHtml = `<div class="el-lh-footer">${escapeHtml(venue)} · <strong>${escapeHtml(attrLine)}</strong> · <span dir="ltr">${escapeHtml(ts)}</span></div>`;
  return { headerHtml, footerHtml, primaryColor };
}
