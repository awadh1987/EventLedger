"""Shared strict input validators for phones, slugs, emails, accounts/IBANs, and text bounds."""
import re
from typing import Optional

ARABIC_PERSIAN_DIGIT_MAP = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
RESERVED_SLUGS = {"www", "admin", "api", "app", "mail", "static"}
SLUG_REGEX = re.compile(r"^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$")
EMAIL_REGEX = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]{2,}$")
IBAN_ACCOUNT_REGEX = re.compile(r"^[A-Za-z0-9\- ]{6,34}$")


def normalize_ascii_digits(raw: str) -> str:
    return (raw or "").translate(ARABIC_PERSIAN_DIGIT_MAP)


def validate_strict_phone(raw: str, default_country_code: str = "967") -> str:
    """Validate and normalize a mobile/WhatsApp number to canonical E.164 (+digits)."""
    if raw is None:
        raise ValueError("رقم الجوال مطلوب | Phone number is required")
    s = normalize_ascii_digits(str(raw)).strip()
    if not s:
        raise ValueError("رقم الجوال مطلوب | Phone number is required")
    if re.search(r"[A-Za-z]", s):
        raise ValueError("رقم الجوال لا يقبل حروفاً — أدخل أرقاماً فقط | Phone number must not contain letters")
    if re.search(r"[^0-9+\-\s().]", s):
        raise ValueError("رقم الجوال يحتوي على رموز غير صالحة | Phone number contains invalid characters")

    cleaned = re.sub(r"[\s\-\(\).]", "", s)
    if "+" in cleaned[1:]:
        raise ValueError("صيغة رقم الجوال غير صالحة | Invalid '+' position in phone number")

    if cleaned.startswith("+"):
        digits = cleaned[1:]
    elif cleaned.startswith("00"):
        digits = cleaned[2:]
    else:
        digits = cleaned
        if len(digits) == 9 and digits.startswith("7"):
            digits = f"{default_country_code}{digits}"
        elif len(digits) == 10 and digits.startswith("07"):
            digits = f"{default_country_code}{digits[1:]}"
        elif len(digits) == 10 and digits.startswith("05"):
            digits = f"966{digits[1:]}"

    if not digits.isdigit():
        raise ValueError("رقم الجوال يجب أن يحتوي على أرقام فقط | Phone number must contain digits only")
    if len(digits) < 9 or len(digits) > 15:
        raise ValueError("رقم الجوال يجب أن يتكون من 9 إلى 15 رقماً | Phone number must contain 9 to 15 digits")
    if digits.startswith("967") and len(digits) != 12:
        raise ValueError("رقم الجوال اليمني يجب أن يتكون من 9 أرقام بعد رمز الدولة +967 | Yemen phone numbers must have 9 local digits (+9677XXXXXXXX)")

    return f"+{digits}"


def validate_optional_strict_phone(raw: Optional[str]) -> Optional[str]:
    if raw is None:
        return None
    s = normalize_ascii_digits(str(raw)).strip()
    if not s:
        return None
    return validate_strict_phone(s)


def validate_slug_strict(raw: str) -> str:
    s = (raw or "").strip().lower()
    if not SLUG_REGEX.fullmatch(s) or s in RESERVED_SLUGS:
        raise ValueError(
            "المعرف (slug) يجب أن يكون من 3 إلى 40 حرفاً إنجليزياً صغيراً أو أرقاماً وشرطات فقط دون شرطة في البداية أو النهاية | "
            "Slug must be 3–40 lowercase letters, digits, or internal hyphens and not a reserved keyword"
        )
    return s


def validate_email_strict(raw: Optional[str]) -> Optional[str]:
    if raw is None:
        return None
    s = str(raw).strip().lower()
    if not s:
        return None
    if len(s) > 160 or not EMAIL_REGEX.fullmatch(s):
        raise ValueError("صيغة البريد الإلكتروني غير صالحة أو تتجاوز 160 حرفاً | Invalid email address (max 160 chars)")
    return s


def validate_account_or_iban(raw: Optional[str]) -> Optional[str]:
    if raw is None:
        return None
    s = normalize_ascii_digits(str(raw)).strip()
    if not s:
        return None
    if len(s) < 6 or len(s) > 34 or not IBAN_ACCOUNT_REGEX.fullmatch(s):
        raise ValueError(
            "رقم الحساب / الآيبان يجب أن يكون بين 6 و 34 حرفاً/رقماً | Account number / IBAN must be 6 to 34 alphanumeric characters"
        )
    return s
