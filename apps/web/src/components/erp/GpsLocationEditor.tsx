'use client';

import React, { useState } from 'react';
import { Crosshair, ExternalLink, Link2, MapPin, Trash2 } from 'lucide-react';

export interface GpsLocationValue {
  latitude: string;
  longitude: string;
  map_zoom: string;
  google_maps_url: string;
  plus_code: string;
  city_ar: string;
  city_en: string;
  address_ar: string;
  address_en: string;
}

export const EMPTY_GPS_LOCATION: GpsLocationValue = {
  latitude: '',
  longitude: '',
  map_zoom: '15',
  google_maps_url: '',
  plus_code: '',
  city_ar: '',
  city_en: '',
  address_ar: '',
  address_en: '',
};

export function parseGoogleMapsCoordsClient(raw: string): { lat: number; lng: number } | null {
  const s = (raw || '').trim();
  if (!s) return null;
  const patterns = [
    /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /[?&](?:q|ll|query|destination)=(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) {
      const lat = Number(m[1]);
      const lng = Number(m[2]);
      if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
      }
    }
  }
  return null;
}

interface Props {
  locale: 'ar' | 'en';
  value: GpsLocationValue;
  onChange: (next: GpsLocationValue) => void;
  compact?: boolean;
  titleAr?: string;
  titleEn?: string;
}

export function GpsLocationEditor({ locale, value, onChange, compact = false, titleAr, titleEn }: Props) {
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const [geoMsg, setGeoMsg] = useState<string | null>(null);

  const latNum = Number(value.latitude);
  const lngNum = Number(value.longitude);
  const zoomNum = Math.min(21, Math.max(1, Math.round(Number(value.map_zoom) || 15)));
  const hasCoords =
    value.latitude.trim() !== '' &&
    value.longitude.trim() !== '' &&
    Number.isFinite(latNum) &&
    Number.isFinite(lngNum) &&
    latNum >= -90 &&
    latNum <= 90 &&
    lngNum >= -180 &&
    lngNum <= 180;

  const embedUrl = hasCoords
    ? `https://maps.google.com/maps?q=${latNum},${lngNum}&z=${zoomNum}&hl=${locale}&output=embed`
    : null;
  const directionsUrl = hasCoords
    ? `https://www.google.com/maps/dir/?api=1&destination=${latNum},${lngNum}`
    : value.google_maps_url.trim() || null;

  const handleExtractFromUrl = (rawUrl: string) => {
    const coords = parseGoogleMapsCoordsClient(rawUrl);
    if (coords) {
      onChange({
        ...value,
        google_maps_url: rawUrl,
        latitude: String(coords.lat),
        longitude: String(coords.lng),
      });
      setGeoMsg(tr(`تم استخراج الإحداثيات: ${coords.lat}, ${coords.lng}`, `Extracted coordinates: ${coords.lat}, ${coords.lng}`));
    } else {
      onChange({ ...value, google_maps_url: rawUrl });
      setGeoMsg(
        tr(
          'لم يتم العثور على إحداثيات صريحة داخل الرابط — يمكنك إدخال خطوط الطول والعرض يدوياً.',
          'No explicit coordinates found in URL — enter latitude & longitude manually if using a short link.'
        )
      );
    }
  };

  const handleUseCurrentGps = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoMsg(tr('المتصفح لا يدعم تحديد الموقع التلقائي.', 'Geolocation is unavailable in this browser.'));
      return;
    }
    setGeoMsg(tr('جارٍ قراءة إحداثيات GPS الحالية...', 'Reading current GPS coordinates...'));
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude.toFixed(6);
        const lng = pos.coords.longitude.toFixed(6);
        onChange({
          ...value,
          latitude: lat,
          longitude: lng,
          google_maps_url: value.google_maps_url || `https://maps.google.com/?q=${lat},${lng}`,
        });
        setGeoMsg(tr(`تم التقاط موقعك الحالي (${lat}, ${lng})`, `Captured current GPS (${lat}, ${lng})`));
      },
      (err) => {
        setGeoMsg(err.message || tr('تعذر الحصول على الموقع', 'Unable to capture GPS location'));
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const inputCls =
    'min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950';

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-start text-xs dark:border-slate-800 dark:bg-slate-900/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
          <MapPin className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
          <span>{titleAr || titleEn ? tr(titleAr || '', titleEn || '') : tr('موقع القاعة وإحداثيات خرائط جوجل (GPS)', 'Venue GPS Coordinates & Google Maps')}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={handleUseCurrentGps}
            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[var(--brand-primary,#D4AF37)]/50 bg-[var(--brand-primary,#D4AF37)]/10 px-2.5 text-[11px] font-bold text-[var(--brand-primary,#D4AF37)]"
          >
            <Crosshair className="h-3.5 w-3.5" />
            <span>{tr('استخدام موقعي الحالي GPS', 'Use Current GPS')}</span>
          </button>
          {hasCoords && (
            <button
              type="button"
              onClick={() => onChange({ ...value, latitude: '', longitude: '' })}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-rose-500/30 px-2.5 text-[11px] font-semibold text-rose-500"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{tr('مسح الإحداثيات', 'Clear Pin')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Google Maps URL + Link Parser */}
      <div className="grid gap-2 sm:grid-cols-4">
        <div className="sm:col-span-3">
          <label className="mb-1 block font-semibold">{tr('رابط خرائط جوجل (Google Maps URL)', 'Google Maps Link')}</label>
          <input
            dir="ltr"
            value={value.google_maps_url}
            onChange={(e) => onChange({ ...value, google_maps_url: e.target.value })}
            placeholder="https://www.google.com/maps/place/.../@15.369445,44.191006,17z"
            className={inputCls}
          />
        </div>
        <div className="flex items-end">
          <button
            type="button"
            onClick={() => handleExtractFromUrl(value.google_maps_url)}
            className="inline-flex min-h-[38px] w-full items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-3 font-bold hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700 dark:bg-slate-950"
          >
            <Link2 className="h-3.5 w-3.5" />
            <span>{tr('استخراج من الرابط', 'Parse Coords')}</span>
          </button>
        </div>
      </div>

      {geoMsg && <p className="text-[11px] font-semibold text-amber-600 dark:text-amber-300">{geoMsg}</p>}

      <div className="grid gap-3 sm:grid-cols-4">
        <div>
          <label className="mb-1 block font-semibold">{tr('خط العرض (Latitude)', 'Latitude')}</label>
          <input
            dir="ltr"
            type="number"
            step="any"
            min={-90}
            max={90}
            value={value.latitude}
            onChange={(e) => onChange({ ...value, latitude: e.target.value })}
            placeholder="15.369445"
            className={inputCls}
          />
        </div>
        <div>
          <label className="mb-1 block font-semibold">{tr('خط الطول (Longitude)', 'Longitude')}</label>
          <input
            dir="ltr"
            type="number"
            step="any"
            min={-180}
            max={180}
            value={value.longitude}
            onChange={(e) => onChange({ ...value, longitude: e.target.value })}
            placeholder="44.191006"
            className={inputCls}
          />
        </div>
        <div>
          <label className="mb-1 block font-semibold">{tr('تقريب الخريطة (1–21)', 'Map Zoom (1–21)')}</label>
          <input
            dir="ltr"
            type="number"
            min={1}
            max={21}
            value={value.map_zoom}
            onChange={(e) => onChange({ ...value, map_zoom: e.target.value })}
            className={inputCls}
          />
        </div>
        <div>
          <label className="mb-1 block font-semibold">{tr('رمز الموقع (Plus Code)', 'Plus Code')}</label>
          <input
            dir="ltr"
            maxLength={32}
            value={value.plus_code}
            onChange={(e) => onChange({ ...value, plus_code: e.target.value })}
            placeholder="959R+Q9"
            className={inputCls}
          />
        </div>
      </div>

      {!compact && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block font-semibold">{tr('المدينة (عربي)', 'City (Arabic)')}</label>
            <input value={value.city_ar} onChange={(e) => onChange({ ...value, city_ar: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className="mb-1 block font-semibold">{tr('المدينة (إنجليزي)', 'City (English)')}</label>
            <input dir="ltr" value={value.city_en} onChange={(e) => onChange({ ...value, city_en: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className="mb-1 block font-semibold">{tr('العنوان التفصيلي (عربي)', 'Street Address (Arabic)')}</label>
            <input value={value.address_ar} onChange={(e) => onChange({ ...value, address_ar: e.target.value })} className={inputCls} />
          </div>
          <div>
            <label className="mb-1 block font-semibold">{tr('العنوان التفصيلي (إنجليزي)', 'Street Address (English)')}</label>
            <input dir="ltr" value={value.address_en} onChange={(e) => onChange({ ...value, address_en: e.target.value })} className={inputCls} />
          </div>
        </div>
      )}

      {embedUrl && (
        <div className="space-y-2 pt-1">
          <div className="overflow-hidden rounded-xl border border-slate-300 bg-slate-900 dark:border-slate-700">
            <iframe
              src={embedUrl}
              title={tr('معاينة خريطة جوجل', 'Google Maps Pin Preview')}
              className="h-52 w-full border-0"
              loading="lazy"
              referrerPolicy="no-referrer-when-downgrade"
            />
          </div>
          {directionsUrl && (
            <a
              href={directionsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[var(--brand-primary,#D4AF37)] hover:underline"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>{tr('فتح الموقع والاتجاهات في خرائط جوجل', 'Open Pin & Directions in Google Maps')}</span>
            </a>
          )}
        </div>
      )}
    </div>
  );
}
