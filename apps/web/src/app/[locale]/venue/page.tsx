'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  ArrowUpRight,
  CalendarCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Film,
  Image as ImageIcon,
  Layers,
  MapPin,
  MessageCircle,
  Phone,
  Play,
  ShieldCheck,
  Sparkles,
  Tag,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import ThreeMonthBookingEngine, { type StorefrontOffer } from '@/components/booking/ThreeMonthBookingEngine';
import { AppHeader } from '@/components/layout/AppHeader';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';
import { NativeAppDownloadsSection } from '@/components/downloads/NativeAppDownloadsSection';
import { useAuthSession } from '@/components/providers/auth-provider';
import { useTenantBranding } from '@/components/providers/theme-branding-provider';
import { ModalOverlay } from '@/components/ui/ModalOverlay';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { apiFetch, localizedVenueName, tenantPath } from '@/lib/api';
import { resolveTenantSlug } from '@/lib/tenant-slug';

interface MediaItem {
  url: string;
  media_type: 'image' | 'video' | 'youtube';
  caption_ar?: string | null;
  caption_en?: string | null;
}

interface StorefrontHall {
  id: string;
  name: string;
  name_ar: string;
  capacity_banquet: number;
  capacity_theater: number;
  base_price: number;
  morning_price?: number | null;
  evening_price?: number | null;
  full_day_price?: number | null;
  cleaning_buffer_minutes: number;
  combinable_with_hall_id: string | null;
  cover_image_url?: string | null;
  gallery_urls?: string[];
  video_url?: string | null;
  amenities?: string[];
  media_items?: MediaItem[];
}

interface StorefrontOfferItem extends StorefrontOffer {
  description_ar?: string | null;
  description_en?: string | null;
  valid_until?: string | null;
  badge_text?: string | null;
  banner_image_url?: string | null;
}

interface StorefrontPayload {
  id: string;
  name: string;
  slug: string;
  currency: string;
  branding: {
    logoLightUrl?: string | null;
    logoDarkUrl?: string | null;
    heroTaglineAr?: string | null;
    heroTaglineEn?: string | null;
    heroTitleAr?: string | null;
    heroTitleEn?: string | null;
    heroSubtitleAr?: string | null;
    heroSubtitleEn?: string | null;
    heroVideoUrl?: string | null;
    heroBannerUrl?: string | null;
    contactPhone?: string | null;
    whatsappNumber?: string | null;
    addressAr?: string | null;
    addressEn?: string | null;
    socialLinks?: Record<string, string>;
  };
  halls: StorefrontHall[];
  media_gallery?: MediaItem[];
  offers: StorefrontOfferItem[];
}

function toYoutubeEmbed(url: string): string {
  const match = url.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{6,})/);
  return match ? `https://www.youtube.com/embed/${match[1]}` : url;
}

export default function TenantVenueStorefrontPage() {
  const params = useParams<{ locale?: string }>();
  const locale: 'ar' | 'en' = params?.locale === 'en' ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const { tenantSlug } = useAuthSession();
  const effectiveSlug = tenantSlug || resolveTenantSlug();
  const branding = useTenantBranding();

  const [mounted, setMounted] = useState(false);
  const [storefront, setStorefront] = useState<StorefrontPayload | null>(null);
  const [selectedHallId, setSelectedHallId] = useState<string>('');
  const [appliedOffer, setAppliedOffer] = useState<StorefrontOfferItem | null>(null);
  const [activeVideoUrl, setActiveVideoUrl] = useState<string | null>(null);
  const [mediaFilter, setMediaFilter] = useState<'ALL' | 'PHOTOS' | 'VIDEOS'>('ALL');
  const [activePhotoIndex, setActivePhotoIndex] = useState<number | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!effectiveSlug) return;
    let alive = true;
    apiFetch<StorefrontPayload>(`/api/v1/public/tenants/${effectiveSlug}/storefront`, { skipAuth: true }, effectiveSlug)
      .then((data) => {
        if (!alive) return;
        setStorefront(data);
        if (data.halls?.length) {
          setSelectedHallId((prev) => prev || data.halls[0].id);
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [effectiveSlug]);

  const rawTenantName = storefront?.name || branding.venueName || '';
  const tenantName = localizedVenueName(rawTenantName, locale) || tr('واجهة القاعة', 'Venue Storefront');
  const currency = storefront?.currency || branding.currency || 'YER';
  const sfBrand = storefront?.branding;
  const heroLogo = mounted ? sfBrand?.logoDarkUrl || sfBrand?.logoLightUrl || branding.logoDarkUrl || branding.logoLightUrl : null;
  const heroTitle = isRtl
    ? localizedVenueName(sfBrand?.heroTitleAr || '', 'ar') || sfBrand?.heroTitleAr || tenantName
    : localizedVenueName(sfBrand?.heroTitleEn || '', 'en') || sfBrand?.heroTitleEn || tenantName;
  const heroSubtitle = isRtl
    ? sfBrand?.heroSubtitleAr || sfBrand?.heroTaglineAr
    : sfBrand?.heroSubtitleEn || sfBrand?.heroTaglineEn;
  const heroBanner = sfBrand?.heroBannerUrl || '/images/hero_grand_ballroom.jpg';
  const halls = useMemo(() => storefront?.halls || [], [storefront?.halls]);
  const offers = storefront?.offers || [];
  const address = isRtl ? sfBrand?.addressAr : sfBrand?.addressEn;
  const whatsappClean = (sfBrand?.whatsappNumber || '').replace(/[^0-9]/g, '');

  const galleryMedia = useMemo(() => {
    const collected: MediaItem[] = [];
    const seen = new Set<string>();
    const push = (url: string | null | undefined, media_type: MediaItem['media_type'], caption_ar?: string | null, caption_en?: string | null) => {
      const clean = (url || '').trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      collected.push({ url: clean, media_type, caption_ar, caption_en });
    };
    for (const item of storefront?.media_gallery || []) {
      push(item.url, item.media_type, item.caption_ar, item.caption_en);
    }
    for (const h of halls) {
      if (h.cover_image_url) push(h.cover_image_url, 'image', h.name_ar, h.name);
      for (const item of h.media_items || []) {
        push(item.url, item.media_type, item.caption_ar, item.caption_en);
      }
      for (const u of h.gallery_urls || []) {
        push(u, 'image', h.name_ar, h.name);
      }
      if (h.video_url) {
        const isYt = /youtube\.com|youtu\.be|vimeo\.com/i.test(h.video_url);
        push(h.video_url, isYt ? 'youtube' : 'video', h.name_ar, h.name);
      }
    }
    if (sfBrand?.heroVideoUrl) {
      const isYt = /youtube\.com|youtu\.be|vimeo\.com/i.test(sfBrand.heroVideoUrl);
      push(sfBrand.heroVideoUrl, isYt ? 'youtube' : 'video', tr('جولة فيديو في القاعة', 'Venue Tour'), tr('جولة فيديو في القاعة', 'Venue Tour'));
    }
    return collected;
  }, [halls, sfBrand?.heroVideoUrl, storefront?.media_gallery, tr]);

  const photoItems = useMemo(() => galleryMedia.filter((m) => m.media_type === 'image'), [galleryMedia]);
  const videoItems = useMemo(() => galleryMedia.filter((m) => m.media_type !== 'image'), [galleryMedia]);

  const selectHallAndScroll = (hallId: string) => {
    setSelectedHallId(hallId);
    document.getElementById('venue-calendar')?.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 pb-24 dark:bg-slate-950 md:pb-12">
      <AppHeader locale={locale} title={tenantName} />

      <main className="mx-auto max-w-7xl min-w-0 space-y-14 px-4 py-8 sm:px-6">
        {/* Section 1: White-Label Hero Banner */}
        <section className="relative w-full max-w-full min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 bg-slate-900 text-white shadow-xl dark:border-slate-800">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={heroBanner} alt={tenantName} className="absolute inset-0 h-full w-full object-cover opacity-35" />
          <div className="relative z-10 grid min-w-0 gap-6 p-5 sm:p-10 lg:grid-cols-3 lg:items-center">
            <div className="min-w-0 space-y-4 text-start lg:col-span-2">
              <div className="flex flex-wrap items-center gap-3">
                {heroLogo && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={heroLogo}
                    alt={tenantName}
                    className="h-14 w-14 rounded-xl border border-white/20 bg-white/90 object-contain p-1"
                  />
                )}
                {effectiveSlug && (
                  <span
                    dir="ltr"
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--brand-primary,#D4AF37)]/50 bg-slate-950/70 px-3 py-1 font-mono text-xs font-bold text-[var(--brand-primary,#D4AF37)]"
                  >
                    <Sparkles className="h-3.5 w-3.5" />/{effectiveSlug}
                  </span>
                )}
              </div>

              <SpotlightHeading as="h1" className="text-start text-2xl text-white sm:text-4xl">
                {heroTitle}
              </SpotlightHeading>

              {heroSubtitle && <p className="max-w-2xl text-sm text-slate-200 sm:text-base">{heroSubtitle}</p>}

              <div className="flex flex-wrap gap-3 pt-2">
                <a
                  href="#venue-calendar"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-5 py-2.5 text-xs font-bold text-slate-950 shadow-lg"
                >
                  <CalendarCheck className="h-4 w-4" />
                  <span>{tr('فحص التوفر والحجز الفوري', 'Check Live Dates')}</span>
                </a>
                {sfBrand?.heroVideoUrl && (
                  <button
                    type="button"
                    onClick={() => setActiveVideoUrl(sfBrand.heroVideoUrl!)}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/30 bg-slate-950/60 px-4 py-2.5 text-xs font-semibold text-white backdrop-blur"
                  >
                    <Play className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
                    <span>{tr('جولة فيديو في القاعة', 'Watch Venue Tour')}</span>
                  </button>
                )}
                <Link
                  href={tenantPath(locale, effectiveSlug, '/portal/login')}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/30 bg-white/10 px-4 py-2.5 text-xs font-semibold text-white backdrop-blur"
                >
                  <UserRound className="h-4 w-4" />
                  <span>{tr('دخول / تسجيل العميل', 'Client Portal Sign In / Register')}</span>
                </Link>
              </div>
            </div>

            <div className="rounded-xl border border-white/15 bg-slate-950/75 p-4 text-start text-xs backdrop-blur">
              <div className="mb-2 flex items-center gap-2 font-bold text-[var(--brand-primary,#D4AF37)]">
                <ShieldCheck className="h-4 w-4" />
                <span>{tr('واجهة الحجز الرسمية للمنشأة', 'Official Venue Booking Storefront')}</span>
              </div>
              <p className="leading-relaxed text-slate-300">
                {tr(
                  'استعرض القاعات، طبّق العروض الموسمية، واحصل على تسعيرة فورية أو حجز مبدئي لمدة 48 ساعة.',
                  'Explore halls, apply seasonal packages, and lock a 48-hour tentative hold or deposit immediately.'
                )}
              </p>
              <Link
                href={tenantPath(locale, effectiveSlug, '/portal/dashboard')}
                className="mt-3 inline-flex items-center gap-1 font-bold text-[var(--brand-primary,#D4AF37)] hover:underline"
              >
                <span>{tr('متابعة حجوزاتي في بوابة العميل', 'Open My Bookings')}</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        </section>

        {/* Section 2: Primary Hall Overview & Slot Pricing Showcase */}
        {halls.length > 0 && (
          <section className="space-y-5 text-start">
            <SpotlightHeading as="h2" className="text-2xl">
              {halls.length > 1
                ? tr('القاعات والتجهيزات المتوفرة', 'Venue Halls & Facilities')
                : tr('القاعة الرئيسية ومزايا التجهيز والتسعير', 'Primary Hall Specifications & Slot Rates')}
            </SpotlightHeading>

            <div className={`grid grid-cols-1 gap-6 ${halls.length > 1 ? 'md:grid-cols-2' : ''}`}>
              {halls.map((hall) => {
                const isSelected = selectedHallId === hall.id || halls.length === 1;
                const partner = hall.combinable_with_hall_id
                  ? halls.find((h) => h.id === hall.combinable_with_hall_id)
                  : halls.find((h) => h.id !== hall.id && h.combinable_with_hall_id === hall.id);
                const previewPhotos =
                  hall.gallery_urls && hall.gallery_urls.length > 0
                    ? hall.gallery_urls
                    : [sfBrand?.heroBannerUrl || '/images/venue_banquet_table.jpg'];

                return (
                  <SpotlightCard
                    key={hall.id}
                    className={`flex flex-col justify-between gap-4 overflow-hidden !p-0 ${isSelected ? 'ring-2 ring-[var(--brand-primary,#D4AF37)]' : ''}`}
                  >
                    <div className={halls.length === 1 ? 'grid gap-0 lg:grid-cols-5' : ''}>
                      {/* Photo Strip */}
                      <div className={`grid grid-cols-3 gap-1 bg-slate-900 ${halls.length === 1 ? 'lg:col-span-2' : ''}`}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={previewPhotos[0]}
                          alt={isRtl ? hall.name_ar : hall.name}
                          className={`h-56 w-full object-cover lg:h-full ${previewPhotos.length > 1 ? 'col-span-2' : 'col-span-3'}`}
                        />
                        {previewPhotos.length > 1 && (
                          <div className="grid grid-rows-2 gap-1">
                            {previewPhotos.slice(1, 3).map((url, idx) => (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img key={idx} src={url} alt="" className="h-full w-full object-cover" />
                            ))}
                          </div>
                        )}
                      </div>

                      <div className={`flex flex-col justify-between space-y-4 p-5 ${halls.length === 1 ? 'lg:col-span-3' : ''}`}>
                        <div className="space-y-3">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <h3 className="text-lg font-bold text-slate-900 dark:text-white sm:text-xl">
                                {isRtl ? hall.name_ar : hall.name}
                              </h3>
                              <div className="mt-1.5 flex flex-wrap gap-3 text-xs text-slate-500 dark:text-slate-400">
                                <span className="inline-flex items-center gap-1">
                                  <Users className="h-3.5 w-3.5 text-[var(--brand-primary,#D4AF37)]" />
                                  {tr(`مآدب: ${hall.capacity_banquet}`, `Banquet: ${hall.capacity_banquet}`)}
                                </span>
                                <span>{tr(`مسرح: ${hall.capacity_theater}`, `Theater: ${hall.capacity_theater}`)}</span>
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="h-3.5 w-3.5 text-[var(--brand-primary,#D4AF37)]" />
                                  {tr(`تنظيف: ${hall.cleaning_buffer_minutes} د`, `Buffer: ${hall.cleaning_buffer_minutes}m`)}
                                </span>
                              </div>
                            </div>
                            <div dir="ltr" className="font-mono text-lg font-extrabold text-[var(--brand-primary,#D4AF37)]">
                              {Number(hall.base_price).toLocaleString()} {currency}
                            </div>
                          </div>

                          {(hall.morning_price != null || hall.evening_price != null || hall.full_day_price != null) && (
                            <div className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50/80 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/60 sm:grid-cols-3">
                              {hall.morning_price != null && (
                                <div>
                                  <div className="text-[11px] text-slate-500">{tr('الفترة الصباحية', 'Morning Slot')}</div>
                                  <div dir="ltr" className="font-mono font-bold text-slate-900 dark:text-white">
                                    {Number(hall.morning_price).toLocaleString()} {currency}
                                  </div>
                                </div>
                              )}
                              {hall.evening_price != null && (
                                <div>
                                  <div className="text-[11px] text-slate-500">{tr('الفترة المسائية', 'Evening Slot')}</div>
                                  <div dir="ltr" className="font-mono font-bold text-slate-900 dark:text-white">
                                    {Number(hall.evening_price).toLocaleString()} {currency}
                                  </div>
                                </div>
                              )}
                              {hall.full_day_price != null && (
                                <div>
                                  <div className="text-[11px] text-slate-500">{tr('اليوم الكامل', 'Full Day')}</div>
                                  <div dir="ltr" className="font-mono font-bold text-slate-900 dark:text-white">
                                    {Number(hall.full_day_price).toLocaleString()} {currency}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}

                          {partner && (
                            <div className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-600 dark:text-amber-300">
                              <Layers className="h-3.5 w-3.5" />
                              <span>
                                {tr(
                                  `قابلة للدمج مع ${partner.name_ar} (سعة ${hall.capacity_banquet + partner.capacity_banquet})`,
                                  `Combinable with ${partner.name} (Combined ${hall.capacity_banquet + partner.capacity_banquet})`
                                )}
                              </span>
                            </div>
                          )}

                          {hall.amenities && hall.amenities.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {hall.amenities.map((am) => (
                                <span
                                  key={am}
                                  className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                                >
                                  {am}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                          <button
                            type="button"
                            onClick={() => selectHallAndScroll(hall.id)}
                            className="min-h-[42px] flex-1 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-4 text-xs font-bold text-slate-950"
                          >
                            {tr('استعراض التقويم والحجز الفوري', 'Check Dates & Reserve Hall')}
                          </button>
                          {(hall.video_url || videoItems[0]?.url) && (
                            <button
                              type="button"
                              onClick={() => setActiveVideoUrl(hall.video_url || videoItems[0]!.url)}
                              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 px-3.5 text-xs font-semibold dark:border-slate-700"
                            >
                              <Play className="h-3.5 w-3.5 text-[var(--brand-primary,#D4AF37)]" />
                              <span>{tr('فيديو الجولة', 'Watch Tour')}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </SpotlightCard>
                );
              })}
            </div>
          </section>
        )}

        {/* Section 2B: Rich Tenant Media Showcase (Photos & Video Walkthroughs) */}
        {galleryMedia.length > 0 && (
          <section id="venue-media-gallery" className="space-y-5 text-start">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <SpotlightHeading as="h2" className="text-2xl">
                  {tr('معرض الصور وجولات الفيديو', 'Venue Photos & Video Walkthroughs')}
                </SpotlightHeading>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                  {tr(
                    `استعرض ${photoItems.length} صورة و${videoItems.length} مقطع فيديو للقاعة والتجهيزات قبل تأكيد حجزك.`,
                    `Explore ${photoItems.length} photo(s) and ${videoItems.length} video tour(s) showcasing hall setups and ambiance.`
                  )}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {([
                  { id: 'ALL', ar: `الكل (${galleryMedia.length})`, en: `All (${galleryMedia.length})` },
                  ...(photoItems.length > 0 ? [{ id: 'PHOTOS' as const, ar: `الصور (${photoItems.length})`, en: `Photos (${photoItems.length})` }] : []),
                  ...(videoItems.length > 0 ? [{ id: 'VIDEOS' as const, ar: `الفيديوهات (${videoItems.length})`, en: `Videos (${videoItems.length})` }] : []),
                ] as const).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setMediaFilter(f.id)}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                      mediaFilter === f.id
                        ? 'bg-[var(--brand-primary,#D4AF37)] text-slate-950'
                        : 'border border-slate-300 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                    }`}
                  >
                    {isRtl ? f.ar : f.en}
                  </button>
                ))}
              </div>
            </div>

            {mediaFilter !== 'PHOTOS' && videoItems.length > 0 && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {videoItems.map((vid, idx) => {
                  const caption = isRtl ? vid.caption_ar || vid.caption_en : vid.caption_en || vid.caption_ar;
                  return (
                    <SpotlightCard key={`${vid.url}-${idx}`} className="overflow-hidden !p-0">
                      <div className="aspect-video w-full bg-black">
                        {vid.media_type === 'youtube' ? (
                          <iframe
                            src={toYoutubeEmbed(vid.url)}
                            title={caption || 'Venue Video Tour'}
                            className="h-full w-full"
                            allowFullScreen
                          />
                        ) : (
                          <video src={vid.url} controls preload="metadata" className="h-full w-full object-cover" />
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 px-4 py-2.5 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
                          <Film className="h-3.5 w-3.5 text-[var(--brand-primary,#D4AF37)]" />
                          <span>{caption || tr('جولة فيديو', 'Video Walkthrough')}</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => setActiveVideoUrl(vid.url)}
                          className="font-bold text-[var(--brand-primary,#D4AF37)] hover:underline"
                        >
                          {tr('تكبير', 'Expand')}
                        </button>
                      </div>
                    </SpotlightCard>
                  );
                })}
              </div>
            )}

            {mediaFilter !== 'VIDEOS' && photoItems.length > 0 && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {photoItems.map((photo, idx) => {
                  const caption = isRtl ? photo.caption_ar || photo.caption_en : photo.caption_en || photo.caption_ar;
                  return (
                    <button
                      key={`${photo.url}-${idx}`}
                      type="button"
                      onClick={() => setActivePhotoIndex(idx)}
                      className="group relative overflow-hidden rounded-2xl border border-slate-200 bg-slate-900 text-start shadow-sm dark:border-slate-800"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={photo.url}
                        alt={caption || tenantName}
                        className="aspect-[4/3] w-full object-cover transition duration-300 group-hover:scale-105"
                      />
                      <div className="flex items-center justify-between gap-2 bg-white/95 px-3 py-2 text-[11px] font-medium text-slate-800 dark:bg-slate-900/95 dark:text-slate-200">
                        <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                          <ImageIcon className="h-3 w-3 shrink-0 text-[var(--brand-primary,#D4AF37)]" />
                          <span className="truncate">{caption || `${tr('صورة', 'Photo')} ${idx + 1}`}</span>
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Section 3: Special Offers, Seasonal Discounts & Event Packages */}
        {offers.length > 0 && (
          <section className="space-y-5 text-start">
            <SpotlightHeading as="h2" className="flex items-center gap-2 text-2xl">
              <Tag className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
              <span>{tr('العروض الخاصة والباقات الموسمية', 'Special Offers & Event Packages')}</span>
            </SpotlightHeading>

            <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
              {offers.map((offer) => {
                const isApplied = appliedOffer?.id === offer.id;
                return (
                  <SpotlightCard key={offer.id} className="flex flex-col justify-between gap-4">
                    <div className="space-y-2">
                      {offer.banner_image_url && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={offer.banner_image_url} alt="" className="h-32 w-full rounded-lg object-cover" />
                      )}
                      <div className="flex items-center justify-between gap-2">
                        {offer.badge_text && (
                          <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-500">
                            {offer.badge_text}
                          </span>
                        )}
                        {offer.valid_until && (
                          <span dir="ltr" className="font-mono text-[11px] text-slate-500">
                            {tr('حتى', 'Until')} {offer.valid_until}
                          </span>
                        )}
                      </div>
                      <h3 className="text-base font-bold">{isRtl ? offer.title_ar : offer.title_en}</h3>
                      {(isRtl ? offer.description_ar : offer.description_en) && (
                        <p className="text-xs text-slate-600 dark:text-slate-400">
                          {isRtl ? offer.description_ar : offer.description_en}
                        </p>
                      )}
                      <div dir="ltr" className="font-mono text-sm font-extrabold text-emerald-500">
                        {offer.discount_percent ? `-${offer.discount_percent}%` : ''}
                        {offer.package_price ? ` ${Number(offer.package_price).toLocaleString()} ${currency}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setAppliedOffer(isApplied ? null : offer);
                        if (!isApplied) document.getElementById('venue-calendar')?.scrollIntoView({ behavior: 'smooth' });
                      }}
                      className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl text-xs font-bold ${isApplied
                        ? 'bg-emerald-600 text-white'
                        : 'border border-[var(--brand-primary,#D4AF37)] text-[var(--brand-primary,#D4AF37)]'
                        }`}
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      <span>{isApplied ? tr('تم تطبيق العرض ✓', 'Offer Applied ✓') : tr('تطبيق العرض على الحجز', 'Apply Offer')}</span>
                    </button>
                  </SpotlightCard>
                );
              })}
            </div>
          </section>
        )}

        {/* Section 4: 3-Month Interactive Availability & Instant Quote Engine */}
        <section id="venue-calendar" className="scroll-mt-20 space-y-4">
          <ThreeMonthBookingEngine
            mode="TENANT_STOREFRONT"
            tenantSlug={effectiveSlug}
            locale={locale}
            selectedHallId={selectedHallId}
            appliedOffer={appliedOffer}
          />
        </section>

        {/* Section 4.5: Tenant Android Mobile Companion App */}
        <NativeAppDownloadsSection locale={locale} mode="TENANT_CLIENT" tenantSlug={effectiveSlug} tenantName={tenantName} />

        {/* Section 5: Venue Contact, Location & Trust Footer */}
        <footer className="space-y-6 rounded-2xl border border-slate-200 bg-white p-6 text-start dark:border-slate-800 dark:bg-slate-900">
          <div className="grid gap-6 md:grid-cols-3">
            <div className="space-y-2">
              <div className="font-bold text-slate-900 dark:text-white">{tenantName}</div>
              {address && (
                <p className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-400">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[var(--brand-primary,#D4AF37)]" />
                  <span>{address}</span>
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {sfBrand?.contactPhone && (
                <a
                  href={`tel:${sfBrand.contactPhone}`}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-300 px-4 text-xs font-semibold dark:border-slate-700"
                >
                  <Phone className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
                  <span dir="ltr">{sfBrand.contactPhone}</span>
                </a>
              )}
              {whatsappClean && (
                <a
                  href={`https://wa.me/${whatsappClean}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-emerald-600 px-4 text-xs font-bold text-white"
                >
                  <MessageCircle className="h-4 w-4" />
                  <span>{tr('تواصل عبر واتساب', 'Chat on WhatsApp')}</span>
                </a>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3 text-xs">
              {Object.entries(sfBrand?.socialLinks || {}).map(([name, url]) =>
                url ? (
                  <a key={name} href={url} target="_blank" rel="noreferrer" className="capitalize text-slate-500 hover:underline">
                    {name}
                  </a>
                ) : null
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <span>
              {tenantName} · {tr('مدعوم بواسطة EventLedger', 'Powered by EventLedger')}
            </span>
            <Link href={tenantPath(locale, effectiveSlug, '/staff-login')} className="font-semibold text-[var(--brand-primary,#D4AF37)] hover:underline">
              {tr('دخول موظفي القاعة ونظام ERP ›', 'Venue Staff ERP Login ›')}
            </Link>
          </div>
        </footer>
      </main>

      {/* Video Tour Modal */}
      <ModalOverlay
        open={Boolean(activeVideoUrl)}
        onClose={() => setActiveVideoUrl(null)}
        locale={locale}
        tone="dark"
        maxWidthClass="max-w-3xl"
        title={tr('جولة افتراضية في القاعة', 'Virtual Venue Tour')}
      >
        {activeVideoUrl && (
          <div className="aspect-video overflow-hidden rounded-xl bg-black">
            {activeVideoUrl.includes('youtube.com') || activeVideoUrl.includes('youtu.be') || activeVideoUrl.includes('vimeo.com') ? (
              <iframe src={toYoutubeEmbed(activeVideoUrl)} className="h-full w-full" allowFullScreen title="Venue Tour" />
            ) : (
              <video src={activeVideoUrl} controls className="h-full w-full" />
            )}
          </div>
        )}
      </ModalOverlay>

      {/* Photo Lightbox Modal */}
      <ModalOverlay
        open={activePhotoIndex !== null && Boolean(photoItems[activePhotoIndex])}
        onClose={() => setActivePhotoIndex(null)}
        locale={locale}
        tone="dark"
        maxWidthClass="max-w-4xl"
        title={
          activePhotoIndex !== null && photoItems[activePhotoIndex]
            ? (isRtl ? photoItems[activePhotoIndex].caption_ar : photoItems[activePhotoIndex].caption_en) ||
              `${tenantName} (${activePhotoIndex + 1} / ${photoItems.length})`
            : ''
        }
      >
        {activePhotoIndex !== null && photoItems[activePhotoIndex] && (
          <div className="space-y-3">
            <div className="relative flex items-center justify-center overflow-hidden rounded-xl bg-black">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={photoItems[activePhotoIndex].url}
                alt={tenantName}
                className="max-h-[65vh] w-auto max-w-full object-contain"
              />
            </div>
            {photoItems.length > 1 && (
              <div className="flex items-center justify-between gap-2 text-xs text-slate-300">
                <button
                  type="button"
                  onClick={() => setActivePhotoIndex((activePhotoIndex - 1 + photoItems.length) % photoItems.length)}
                  className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-slate-700 px-3 hover:border-[var(--brand-primary,#D4AF37)]"
                >
                  {isRtl ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
                  <span>{tr('السابق', 'Previous')}</span>
                </button>
                <span className="font-mono">
                  {activePhotoIndex + 1} / {photoItems.length}
                </span>
                <button
                  type="button"
                  onClick={() => setActivePhotoIndex((activePhotoIndex + 1) % photoItems.length)}
                  className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-slate-700 px-3 hover:border-[var(--brand-primary,#D4AF37)]"
                >
                  <span>{tr('التالي', 'Next')}</span>
                  {isRtl ? <ChevronLeft className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                </button>
              </div>
            )}
          </div>
        )}
      </ModalOverlay>

      <MobileBottomNav persona="CLIENT" locale={locale} />
    </div>
  );
}
