"""GPS Coordinates, Google Maps URL Parsing, and Tenant/Hall Location Serialization."""
import math
import re
from decimal import Decimal
from typing import Any, Optional
from urllib.parse import unquote

from fastapi import HTTPException


_AT_COORD_RE = re.compile(r"@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)")
_PARAM_COORD_RE = re.compile(r"(?:[?&#](?:q|ll|query|center)=)(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)")
_BANG_COORD_RE = re.compile(r"!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)")


def parse_google_maps_coords(url: Optional[str]) -> Optional[tuple[float, float]]:
    if not url:
        return None
    decoded = unquote(str(url).strip())
    for pattern in (_AT_COORD_RE, _BANG_COORD_RE, _PARAM_COORD_RE):
        m = pattern.search(decoded)
        if m:
            try:
                lat = float(m.group(1))
                lon = float(m.group(2))
            except (TypeError, ValueError):
                continue
            if -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0 and math.isfinite(lat) and math.isfinite(lon):
                return round(lat, 7), round(lon, 7)
    return None


def validate_and_resolve_gps(
    *,
    latitude: Optional[float] = None,
    longitude: Optional[float] = None,
    map_zoom: Optional[int] = None,
    google_maps_url: Optional[str] = None,
) -> tuple[Optional[Decimal], Optional[Decimal], Optional[int], Optional[str]]:
    clean_url = google_maps_url.strip()[:1024] if isinstance(google_maps_url, str) and google_maps_url.strip() else None
    if latitude is None and longitude is None and clean_url:
        parsed = parse_google_maps_coords(clean_url)
        if parsed:
            latitude, longitude = parsed

    if (latitude is None) != (longitude is None):
        raise HTTPException(status_code=422, detail="Both latitude and longitude must be provided together")

    lat_dec: Optional[Decimal] = None
    lon_dec: Optional[Decimal] = None
    if latitude is not None and longitude is not None:
        if not math.isfinite(latitude) or latitude < -90 or latitude > 90:
            raise HTTPException(status_code=422, detail="latitude must be between -90 and 90")
        if not math.isfinite(longitude) or longitude < -180 or longitude > 180:
            raise HTTPException(status_code=422, detail="longitude must be between -180 and 180")
        lat_dec = Decimal(f"{float(latitude):.7f}")
        lon_dec = Decimal(f"{float(longitude):.7f}")

    zoom_out: Optional[int] = None
    if map_zoom is not None:
        if map_zoom < 1 or map_zoom > 21:
            raise HTTPException(status_code=422, detail="map_zoom must be between 1 and 21")
        zoom_out = int(map_zoom)

    return lat_dec, lon_dec, zoom_out, clean_url


def build_google_maps_links(
    lat: Optional[float],
    lon: Optional[float],
    zoom: int = 15,
    raw_url: Optional[str] = None,
) -> tuple[Optional[str], Optional[str]]:
    if lat is not None and lon is not None:
        maps_url = raw_url or f"https://www.google.com/maps?q={lat},{lon}&z={zoom}"
        embed_url = f"https://maps.google.com/maps?q={lat},{lon}&z={zoom}&output=embed"
        return maps_url, embed_url
    return raw_url, None


def serialize_location(
    obj: Any,
    *,
    fallback_tenant: Optional[Any] = None,
) -> dict[str, Any]:
    lat_raw = getattr(obj, "latitude", None)
    lon_raw = getattr(obj, "longitude", None)
    inherited = False

    if (lat_raw is None or lon_raw is None) and fallback_tenant is not None:
        t_lat = getattr(fallback_tenant, "latitude", None)
        t_lon = getattr(fallback_tenant, "longitude", None)
        if t_lat is not None and t_lon is not None:
            lat_raw = t_lat
            lon_raw = t_lon
            inherited = True

    lat = float(lat_raw) if lat_raw is not None else None
    lon = float(lon_raw) if lon_raw is not None else None

    zoom_raw = getattr(obj, "map_zoom", None)
    if zoom_raw is None and fallback_tenant is not None:
        zoom_raw = getattr(fallback_tenant, "map_zoom", None)
    zoom = int(zoom_raw) if zoom_raw is not None else 15

    raw_url = getattr(obj, "google_maps_url", None)
    if not raw_url and fallback_tenant is not None:
        raw_url = getattr(fallback_tenant, "google_maps_url", None)

    plus_code = getattr(obj, "plus_code", None) or (
        getattr(fallback_tenant, "plus_code", None) if fallback_tenant is not None else None
    )
    city_ar = getattr(obj, "city_ar", None) or (
        getattr(fallback_tenant, "city_ar", None) if fallback_tenant is not None else None
    )
    city_en = getattr(obj, "city_en", None) or (
        getattr(fallback_tenant, "city_en", None) if fallback_tenant is not None else None
    )

    meta_src = fallback_tenant if fallback_tenant is not None else obj
    meta = ((getattr(meta_src, "settings", None) or {}).get("storefront_meta") or {}) if meta_src is not None else {}

    address_ar = (
        getattr(obj, "address_ar", None)
        or (getattr(fallback_tenant, "address_ar", None) if fallback_tenant is not None else None)
        or meta.get("addressAr")
    )
    address_en = (
        getattr(obj, "address_en", None)
        or (getattr(fallback_tenant, "address_en", None) if fallback_tenant is not None else None)
        or meta.get("addressEn")
    )

    maps_url, embed_url = build_google_maps_links(lat, lon, zoom=zoom, raw_url=raw_url)
    return {
        "latitude": lat,
        "longitude": lon,
        "map_zoom": zoom,
        "google_maps_url": maps_url,
        "embed_url": embed_url,
        "plus_code": plus_code,
        "city_ar": city_ar,
        "city_en": city_en,
        "address_ar": address_ar,
        "address_en": address_en,
        "has_coordinates": lat is not None and lon is not None,
        "inherited_from_tenant": inherited,
    }
