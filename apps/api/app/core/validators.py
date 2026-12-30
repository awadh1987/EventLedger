"""Shared strict input validators for phones, slugs, emails, accounts/IBANs, SSRF-safe URLs, and text bounds."""
import ipaddress
import re
import socket
from typing import Optional
from urllib.parse import urlparse

_CGNAT_NETWORK = ipaddress.ip_network("100.64.0.0/10")
ALLOWED_SMTP_PORTS = frozenset({25, 465, 587, 2525})
_FORBIDDEN_HOSTS = frozenset(
    {
        "localhost",
        "localhost.localdomain",
        "metadata.google.internal",
        "metadata.goog",
        "0.0.0.0",
        "::1",
    }
)


def is_forbidden_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """Return True if IP is private, loopback, link-local, CGNAT, multicast, reserved, or unspecified."""
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        return is_forbidden_ip(ip_obj.ipv4_mapped)
    if isinstance(ip_obj, ipaddress.IPv4Address) and ip_obj in _CGNAT_NETWORK:
        return True
    return (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    )


def validate_outbound_http_url(
    raw_url: Optional[str],
    *,
    require_https: bool = True,
    allow_empty: bool = True,
    max_len: int = 512,
) -> Optional[str]:
    """Fail-closed SSRF validator for outbound HTTP/HTTPS URLs."""
    if raw_url is None:
        return None
    cleaned = str(raw_url).strip()
    if not cleaned:
        if allow_empty:
            return None
        raise ValueError("URL is required")
    if len(cleaned) > max_len or any(ch in cleaned for ch in ("\r", "\n", "\x00")):
        raise ValueError("Invalid or overly long URL")
    parsed = urlparse(cleaned)
    scheme = (parsed.scheme or "").lower()
    allowed_schemes = ("https",) if require_https else ("https", "http")
    if scheme not in allowed_schemes:
        raise ValueError(f"URL must use {' or '.join(s + '://' for s in allowed_schemes)}")
    if parsed.username or parsed.password:
        raise ValueError("URL credentials are not allowed")
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if (
        not host
        or host in _FORBIDDEN_HOSTS
        or host.endswith((".localhost", ".local", ".internal", ".home.arpa"))
    ):
        raise ValueError("SSRF guardrail: localhost and internal hostnames are rejected")
    try:
        if is_forbidden_ip(ipaddress.ip_address(host)):
            raise ValueError("SSRF guardrail: private, loopback, link-local, or CGNAT IPs are rejected")
    except ValueError as ip_exc:
        if "SSRF guardrail" in str(ip_exc):
            raise
        try:
            port = parsed.port or (443 if scheme == "https" else 80)
            infos = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
        except socket.gaierror as dns_exc:
            raise ValueError("SSRF guardrail: hostname could not be resolved") from dns_exc
        if not infos:
            raise ValueError("SSRF guardrail: hostname resolved to no addresses")
        for info in infos:
            addr = str(info[4][0]).split("%", 1)[0]
            if is_forbidden_ip(ipaddress.ip_address(addr)):
                raise ValueError("SSRF guardrail: hostname resolves to a forbidden IP address")
    return cleaned


def validate_smtp_target(
    host: Optional[str],
    port: Optional[int],
) -> tuple[Optional[str], Optional[int]]:
    """Fail-closed SSRF validator for outbound SMTP host/port."""
    if port is not None and int(port) not in ALLOWED_SMTP_PORTS:
        raise ValueError(f"SMTP port must be one of {sorted(ALLOWED_SMTP_PORTS)}")
    if host is None:
        return None, port
    clean_host = str(host).strip().lower().rstrip(".")
    if not clean_host:
        return None, port
    if (
        len(clean_host) > 255
        or any(ch in clean_host for ch in ("\r", "\n", "\x00", " ", "/", ":"))
        or clean_host in _FORBIDDEN_HOSTS
        or clean_host.endswith((".localhost", ".local", ".internal", ".home.arpa"))
    ):
        raise ValueError("SSRF guardrail: forbidden SMTP host")
    try:
        if is_forbidden_ip(ipaddress.ip_address(clean_host)):
            raise ValueError("SSRF guardrail: private, loopback, link-local, or CGNAT SMTP IPs are rejected")
    except ValueError as ip_exc:
        if "SSRF guardrail" in str(ip_exc):
            raise
        try:
            infos = socket.getaddrinfo(clean_host, int(port or 587), proto=socket.IPPROTO_TCP)
        except socket.gaierror as dns_exc:
            raise ValueError("SSRF guardrail: SMTP hostname could not be resolved") from dns_exc
        if not infos:
            raise ValueError("SSRF guardrail: SMTP hostname resolved to no addresses")
        for info in infos:
            addr = str(info[4][0]).split("%", 1)[0]
            if is_forbidden_ip(ipaddress.ip_address(addr)):
                raise ValueError("SSRF guardrail: SMTP hostname resolves to a forbidden IP address")
    return clean_host, port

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
