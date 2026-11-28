/** Shared input sanitizers, phone/slug/email/numeric validators, and WhatsApp share URL builder. */

const ARABIC_PERSIAN_DIGITS = '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹';

export function normalizeAsciiDigits(input: string): string {
  return (input || '').replace(/[٠-٩۰-۹]/g, (ch) => String(ARABIC_PERSIAN_DIGITS.indexOf(ch) % 10));
}

export function sanitizePhoneInput(input: string): string {
  const ascii = normalizeAsciiDigits(input || '').trimStart();
  const hasPlus = ascii.startsWith('+');
  const digitsOnly = ascii.replace(/[^0-9]/g, '');
  const combined = (hasPlus ? '+' : '') + digitsOnly;
  return combined.slice(0, 16);
}

export function normalizePhoneClient(raw: string, defaultCountryCode = '967'): string | null {
  const ascii = normalizeAsciiDigits(raw || '').trim();
  if (!ascii || /[A-Za-z]/.test(ascii) || /[^0-9+\-\s().]/.test(ascii)) return null;
  const cleaned = ascii.replace(/[\s\-().]/g, '');
  if (cleaned.slice(1).includes('+')) return null;

  let digits = '';
  if (cleaned.startsWith('+')) {
    digits = cleaned.slice(1);
  } else if (cleaned.startsWith('00')) {
    digits = cleaned.slice(2);
  } else {
    digits = cleaned;
    if (digits.length === 9 && digits.startsWith('7')) digits = `${defaultCountryCode}${digits}`;
    else if (digits.length === 10 && digits.startsWith('07')) digits = `${defaultCountryCode}${digits.slice(1)}`;
    else if (digits.length === 10 && digits.startsWith('05')) digits = `966${digits.slice(1)}`;
  }
  if (!/^\d+$/.test(digits)) return null;
  if (digits.length < 9 || digits.length > 15) return null;
  if (digits.startsWith('967') && digits.length !== 12) return null;
  return `+${digits}`;
}

export function validatePhoneClient(
  input: string,
  locale: 'ar' | 'en'
): { valid: boolean; normalized: string; error: string | null } {
  const isAr = locale === 'ar';
  const ascii = normalizeAsciiDigits(input || '').trim();
  if (!ascii) {
    return {
      valid: false,
      normalized: '',
      error: isAr ? 'يرجى إدخال رقم الجوال.' : 'Phone number is required.',
    };
  }
  if (/[A-Za-z]/.test(ascii)) {
    return {
      valid: false,
      normalized: '',
      error: isAr ? 'رقم الجوال لا يقبل حروفاً — أدخل أرقاماً فقط.' : 'Phone number must not contain letters.',
    };
  }
  const normalized = normalizePhoneClient(ascii);
  if (!normalized) {
    return {
      valid: false,
      normalized: '',
      error: isAr
        ? 'أدخل رقم جوال صحيحاً (مثال: 771234567 أو +967771234567، من 9 إلى 15 رقماً).'
        : 'Enter a valid mobile number (e.g. 771234567 or +967771234567, 9–15 digits).',
    };
  }
  return { valid: true, normalized, error: null };
}

export function sanitizeSlugInput(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .replace(/--+/g, '-')
    .slice(0, 40);
}

export function clampNumber(value: number | string, min: number, max?: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return min;
  const lo = Math.max(min, n);
  return max !== undefined ? Math.min(max, lo) : lo;
}

export function buildSanitizedWhatsAppUrl(phone: string | null | undefined, text: string): string {
  const normalized = phone ? normalizePhoneClient(phone) : null;
  const encoded = encodeURIComponent(text);
  if (normalized) {
    return `https://wa.me/${normalized.replace(/^\+/, '')}?text=${encoded}`;
  }
  return `https://wa.me/?text=${encoded}`;
}
