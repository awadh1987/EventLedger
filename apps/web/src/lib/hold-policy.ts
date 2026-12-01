import type { HoldPolicy } from './types';

export const DEFAULT_HOLD_POLICY: HoldPolicy = {
  holds_enabled: true,
  hold_window_hours: 12,
  max_active_holds_per_client: 3,
  max_active_holds_per_phone: 3,
  max_holds_per_ip_per_day: 15,
  require_phone_otp: false,
  require_transfer_reference: false,
  min_deposit_percent: 50,
  auto_release_enabled: true,
};

export function parseUtcTimestamp(iso?: string | null): Date | null {
  const clean = (iso || '').trim();
  if (!clean) return null;
  const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(clean);
  const dt = new Date(hasTz ? clean : `${clean}Z`);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export function formatHoldCountdown(
  holdExpiresAt: string | null | undefined,
  locale: 'ar' | 'en',
  nowMs = Date.now()
): { expired: boolean; text: string } {
  const dt = parseUtcTimestamp(holdExpiresAt);
  if (!dt) {
    return {
      expired: false,
      text: locale === 'ar' ? 'بانتظار التأكيد' : 'Pending confirmation',
    };
  }
  const diffMs = dt.getTime() - nowMs;
  if (diffMs <= 0) {
    return {
      expired: true,
      text: locale === 'ar' ? 'منتهي الصلاحية' : 'Expired',
    };
  }
  const totalMinutes = Math.floor(diffMs / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (locale === 'ar') {
    return {
      expired: false,
      text: hours > 0 ? `${hours} س و ${minutes} د متبقية` : `${minutes} د متبقية`,
    };
  }
  return {
    expired: false,
    text: hours > 0 ? `${hours}h ${minutes}m remaining` : `${minutes}m remaining`,
  };
}

export function isProvisionalHoldStatus(status?: string | null): boolean {
  const code = (status || '').trim().toUpperCase();
  return code === 'HOLD_12H' || code === 'HOLD_48H' || code === 'PROVISIONAL_HOLD' || code === 'HELD';
}

export function formatEventStatusLabel(
  status: string,
  locale: 'ar' | 'en',
  holdWindowHours?: number
): string {
  const isAr = locale === 'ar';
  const code = (status || '').trim().toUpperCase();
  if (isProvisionalHoldStatus(code)) {
    if (holdWindowHours && holdWindowHours > 0) {
      return isAr ? `حجز مؤقت (${holdWindowHours} س)` : `Provisional Hold (${holdWindowHours}h)`;
    }
    return isAr ? 'حجز مؤقت' : 'Provisional Hold';
  }
  if (code === 'CONFIRMED') return isAr ? 'مؤكد' : 'Confirmed';
  if (code === 'CONTRACT_PENDING') return isAr ? 'بانتظار العقد' : 'Contract Pending';
  if (code === 'COMPLETED') return isAr ? 'مكتمل' : 'Completed';
  if (code === 'CLOSED') return isAr ? 'مغلق' : 'Closed';
  if (code === 'CANCELLED') return isAr ? 'ملغى' : 'Cancelled';
  if (code === 'INQUIRY') return isAr ? 'استفسار' : 'Inquiry';
  return code.includes('HOLD_48H') ? (isAr ? 'حجز مؤقت' : 'Provisional Hold') : status;
}

export function sanitizeHoldTermsCopy(raw: string, locale: 'ar' | 'en', holdWindowHours = 12): string {
  const h = Math.max(1, Math.min(24, Number(holdWindowHours) || 12));
  if (locale === 'ar') {
    return raw
      .replace(/48\s*ساعة/g, `${h} ساعة`)
      .replace(/12\s*ساعة/g, `${h} ساعة`);
  }
  return raw
    .replace(/48-hour/gi, `${h}-hour`)
    .replace(/48\s*hours?/gi, `${h} hour${h === 1 ? '' : 's'}`)
    .replace(/12-hour/gi, `${h}-hour`)
    .replace(/12\s*hours?/gi, `${h} hour${h === 1 ? '' : 's'}`);
}
