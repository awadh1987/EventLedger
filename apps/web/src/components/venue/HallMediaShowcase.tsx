"use client";

import React, { useEffect, useState } from "react";
import { SafeVenueImage, SafeVenueVideo } from "@/components/ui/SafeMedia";
import { apiFetch } from "@/lib/api";
import { classifyMediaType, isValidMediaReference, resolveMediaUrl, toYoutubeEmbedUrl } from "@/lib/media";
import { resolveTenantSlug } from "@/lib/tenant-slug";

type MediaItem = {
  url: string;
  media_type: "image" | "video" | "youtube";
  caption_ar?: string;
  caption_en?: string;
};

type HallMediaEntry = {
  id: string;
  name: string;
  name_ar?: string;
  capacity_banquet?: number;
  capacity_theater?: number;
  base_price?: number;
  media?: {
    cover_image_url?: string | null;
    items?: MediaItem[];
  };
};

export default function HallMediaShowcase({
  locale = "ar",
  tenantSlug,
}: {
  locale?: "ar" | "en";
  tenantSlug?: string | null;
}) {
  const isRtl = locale === "ar";
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [halls, setHalls] = useState<HallMediaEntry[]>([]);
  useEffect(() => {
    const slug = (tenantSlug || resolveTenantSlug() || "").trim();
    if (!slug) return;
    apiFetch<{
      profile_media?: { logo_dark_url?: string | null; logo_light_url?: string | null };
      halls?: HallMediaEntry[];
    }>("/api/v1/public/venue/media", { skipAuth: true }, slug)
      .then((data) => {
        if (!data) return;
        const rawLogo = data.profile_media?.logo_dark_url || data.profile_media?.logo_light_url || null;
        setLogoUrl(isValidMediaReference(rawLogo) ? resolveMediaUrl(rawLogo) : null);
        setHalls(data.halls || []);
      })
      .catch(() => { });
  }, [tenantSlug]);

  const sanitizedHalls = halls.map((hall) => {
    const rawCover = hall.media?.cover_image_url;
    const cover =
      isValidMediaReference(rawCover) && classifyMediaType(rawCover, "image") === "image"
        ? resolveMediaUrl(rawCover)
        : null;
    const items = (hall.media?.items || [])
      .filter((item) => isValidMediaReference(item?.url))
      .map((item) => ({
        ...item,
        url: resolveMediaUrl(item.url) || item.url,
        media_type: classifyMediaType(item.url, item.media_type),
      }));
    return { ...hall, safeCover: cover, safeItems: items };
  });

  const hasAnyMedia =
    Boolean(logoUrl) ||
    sanitizedHalls.some((h) => Boolean(h.safeCover) || h.safeItems.length > 0);

  if (!hasAnyMedia) return null;

  return (
    <section className="mx-auto max-w-6xl space-y-8 px-4 py-12" dir={isRtl ? "rtl" : "ltr"}>
      <div className="flex items-center gap-4 border-b border-slate-200 pb-4 dark:border-amber-500/30">
        {logoUrl && (
          <SafeVenueImage
            src={logoUrl}
            alt="Venue Logo"
            locale={locale}
            className="h-16 w-16 rounded-full border-2 border-[var(--brand-primary,#D4AF37)] object-cover"
            fallbackClassName="hidden"
          />
        )}
        <div className="text-start">
          <h2 className="text-2xl font-bold text-slate-900 dark:text-[var(--brand-primary,#D4AF37)]">
            {tr("معرض الصور والفيديوهات", "Hall Gallery & Virtual Tour")}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {tr(
              "استعرض قاعاتنا وتجهيزاتها بالصور والفيديو قبل حجز موعد مناسبتك",
              "Explore our halls, setups, and virtual tours before locking your event date"
            )}
          </p>
        </div>
      </div>

      <div className="grid gap-8 md:grid-cols-2">
        {sanitizedHalls.map((hall) => {
          if (!hall.safeCover && hall.safeItems.length === 0) return null;
          const hallTitle = (isRtl ? hall.name_ar || hall.name : hall.name || hall.name_ar) || tr("قاعة", "Hall");
          const hallAlt = isRtl ? hall.name : hall.name_ar;
          return (
            <div
              key={hall.id}
              className="overflow-hidden rounded-2xl border border-slate-200 bg-white text-start shadow-sm dark:border-amber-500/25 dark:bg-slate-900/90"
            >
              {hall.safeCover && (
                <SafeVenueImage
                  src={hall.safeCover}
                  alt={hallTitle}
                  locale={locale}
                  className="h-60 w-full object-cover"
                  fallbackClassName="flex h-60 w-full items-center justify-center bg-slate-900 text-slate-400"
                />
              )}
              <div className="space-y-4 p-5">
                <div>
                  <h3 className="text-xl font-bold text-slate-900 dark:text-[var(--brand-primary,#D4AF37)]">
                    {hallTitle}
                  </h3>
                  {hallAlt && hallAlt !== hallTitle && (
                    <p className="text-xs text-slate-500 dark:text-slate-400">{hallAlt}</p>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  {hall.safeItems.map((item, idx) => {
                    const caption = isRtl ? item.caption_ar || item.caption_en : item.caption_en || item.caption_ar;
                    return (
                      <div
                        key={idx}
                        className="overflow-hidden rounded-xl border border-slate-200 bg-slate-100 dark:border-slate-800 dark:bg-slate-950"
                      >
                        {item.media_type === "video" ? (
                          <SafeVenueVideo
                            src={item.url}
                            poster={hall.safeCover}
                            title={caption || hallTitle}
                            locale={locale}
                            className="h-40 w-full object-cover"
                          />
                        ) : item.media_type === "youtube" ? (
                          <iframe
                            src={toYoutubeEmbedUrl(item.url)}
                            title={caption || "Hall Video"}
                            className="h-40 w-full"
                            allowFullScreen
                          />
                        ) : (
                          <SafeVenueImage
                            src={item.url}
                            alt={caption || hallTitle}
                            locale={locale}
                            className="h-40 w-full object-cover"
                            fallbackClassName="flex h-40 w-full items-center justify-center bg-slate-900 text-slate-400"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
