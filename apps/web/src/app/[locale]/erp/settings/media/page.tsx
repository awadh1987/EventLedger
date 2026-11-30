'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import {
  ArrowDown,
  ArrowUp,
  Film,
  Image as ImageIcon,
  Loader2,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import ErpWorkspaceShell from '@/components/erp/ErpWorkspaceShell';
import { AppHeader } from '@/components/layout/AppHeader';
import { MobileBottomNav } from '@/components/layout/MobileBottomNav';
import { useAuthSession } from '@/components/providers/auth-provider';
import { useTenantBranding } from '@/components/providers/theme-branding-provider';
import { SafeVenueImage, SafeVenueVideo } from '@/components/ui/SafeMedia';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { useActionLock } from '@/hooks/useActionLock';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { apiFetch } from '@/lib/api';
import { classifyMediaType, isValidMediaReference, resolveMediaUrl, toYoutubeEmbedUrl } from '@/lib/media';
import type { HallInfo } from '@/lib/types';

interface HallMediaItemDraft {
  url: string;
  media_type: 'image' | 'video' | 'youtube';
  caption_ar: string;
  caption_en: string;
}

interface LegacyHallMediaEntry {
  gallery_urls: string[];
  video_url: string;
  amenities: string[];
}

const inputCls =
  'min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950';

export default function ErpMediaStudioPage() {
  const params = useParams<{ locale?: string }>();
  const locale: 'ar' | 'en' = params?.locale === 'en' ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);
  const { tenantSlug } = useAuthSession();
  const { refreshBranding } = useTenantBranding();
  const { busy, isBusy, runLocked } = useActionLock();

  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);

  // Profile media
  const [avatarUrl, setAvatarUrl] = useState('');
  const [logoLightUrl, setLogoLightUrl] = useState('');
  const [logoDarkUrl, setLogoDarkUrl] = useState('');
  const [faviconUrl, setFaviconUrl] = useState('');

  // Halls + rich media items
  const [halls, setHalls] = useState<HallInfo[]>([]);
  const [selectedHallId, setSelectedHallId] = useState('');
  const [coverByHall, setCoverByHall] = useState<Record<string, string>>({});
  const [itemsByHall, setItemsByHall] = useState<Record<string, HallMediaItemDraft[]>>({});
  const [legacyMap, setLegacyMap] = useState<Record<string, LegacyHallMediaEntry>>({});

  // Quick manual add fields
  const [newItemUrl, setNewItemUrl] = useState('');
  const [newItemCaptionAr, setNewItemCaptionAr] = useState('');
  const [newItemCaptionEn, setNewItemCaptionEn] = useState('');

  useAutoDismiss(notice, () => setNotice(null), 4000);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const slug = tenantSlug || undefined;
      const [hallList, publicMedia, storefront] = await Promise.all([
        apiFetch<HallInfo[]>('/api/v1/venue/halls').catch(() => [] as HallInfo[]),
        apiFetch<{
          profile_media?: {
            avatar_url?: string | null;
            logo_light_url?: string | null;
            logo_dark_url?: string | null;
            favicon_url?: string | null;
          };
          halls?: {
            id: string;
            media?: {
              cover_image_url?: string | null;
              items?: { url: string; media_type?: string; caption_ar?: string | null; caption_en?: string | null }[];
            };
          }[];
        }>('/api/v1/public/venue/media', { skipAuth: true }, slug).catch(() => null),
        apiFetch<{
          hall_media?: Record<string, { gallery_urls?: string[]; video_url?: string | null; amenities?: string[] }>;
        }>('/api/v1/erp/settings/storefront').catch(() => null),
      ]);

      setHalls(hallList);
      setSelectedHallId((prev) => (prev && hallList.some((h) => h.id === prev) ? prev : hallList[0]?.id || ''));

      const pm = publicMedia?.profile_media || {};
      setAvatarUrl(pm.avatar_url || '');
      setLogoLightUrl(pm.logo_light_url || '');
      setLogoDarkUrl(pm.logo_dark_url || '');
      setFaviconUrl(pm.favicon_url || '');

      const covers: Record<string, string> = {};
      const itemsMap: Record<string, HallMediaItemDraft[]> = {};
      const leg: Record<string, LegacyHallMediaEntry> = {};

      for (const h of hallList) {
        const pubHall = publicMedia?.halls?.find((x) => x.id === h.id);
        const sfEntry = storefront?.hall_media?.[h.id];
        const rawCover = pubHall?.media?.cover_image_url || '';
        covers[h.id] = isValidMediaReference(rawCover) ? rawCover : '';
        itemsMap[h.id] = (pubHall?.media?.items || [])
          .filter((it) => isValidMediaReference(it?.url))
          .map((it) => ({
            url: it.url.trim(),
            media_type: classifyMediaType(it.url, it.media_type),
            caption_ar: it.caption_ar || '',
            caption_en: it.caption_en || '',
          }));
        leg[h.id] = {
          gallery_urls: (sfEntry?.gallery_urls || []).filter((u) => isValidMediaReference(u)),
          video_url: isValidMediaReference(sfEntry?.video_url) ? sfEntry?.video_url || '' : '',
          amenities: sfEntry?.amenities || [],
        };
      }
      setCoverByHall(covers);
      setItemsByHall(itemsMap);
      setLegacyMap(leg);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('تعذر تحميل ملفات الوسائط', 'Failed to load studio media'));
    } finally {
      setLoading(false);
    }
  }, [tenantSlug]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const uploadMediaFile = async (file: File, folder: string, key: string, onUrl: (url: string) => void) => {
    setUploadingKey(key);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('folder', folder);
      const res = await apiFetch<{ url: string }>('/api/v1/erp/uploads/media', { method: 'POST', formData });
      onUrl(res.url);
      setNotice(tr(`تم رفع ${file.name} بنجاح — احفظ القسم لتثبيت التغييرات.`, `Uploaded ${file.name} — save to persist.`));
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('فشل رفع الملف', 'Upload failed'));
    } finally {
      setUploadingKey(null);
    }
  };

  const handleSaveProfileMedia = (e: React.FormEvent) => {
    e.preventDefault();
    return runLocked('save-profile-media', async () => {
      setError(null);
      try {
        await apiFetch('/api/v1/erp/settings/profile-media', {
          method: 'PUT',
          body: {
            avatar_url: avatarUrl.trim() || null,
            logo_light_url: logoLightUrl.trim() || null,
            logo_dark_url: logoDarkUrl.trim() || null,
            favicon_url: faviconUrl.trim() || null,
          },
        });
        await refreshBranding();
        setNotice(tr('تم حفظ شعارات وهوية المنشأة.', 'Profile media saved cleanly.'));
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر حفظ الشعارات', 'Save failed'));
      }
    });
  };

  const activeItems = itemsByHall[selectedHallId] || [];
  const activeCover = coverByHall[selectedHallId] || '';
  const activeLegacy = legacyMap[selectedHallId] || { gallery_urls: [], video_url: '', amenities: [] };

  const setActiveItems = (updater: (prev: HallMediaItemDraft[]) => HallMediaItemDraft[]) => {
    if (!selectedHallId) return;
    setItemsByHall((prev) => ({ ...prev, [selectedHallId]: updater(prev[selectedHallId] || []) }));
  };

  const addMediaItem = (url: string, captionAr = '', captionEn = '') => {
    const clean = url.trim();
    if (!clean || !isValidMediaReference(clean)) {
      setError(
        tr(
          'الرابط غير صالح. استخدم رابطاً مباشراً (https://...) أو ارفع الملف من زر الرفع بدلاً من اسم ملف محلي مثل Screenshot.',
          'Invalid media reference. Upload a file or paste a valid URL (/media/... or https://...), not a bare screenshot filename.'
        )
      );
      return;
    }
    const detected = classifyMediaType(clean);
    setActiveItems((prev) => [
      ...prev,
      { url: clean, media_type: detected, caption_ar: captionAr.trim(), caption_en: captionEn.trim() },
    ]);
  };

  const moveItem = (idx: number, delta: -1 | 1) => {
    setActiveItems((prev) => {
      const target = idx + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [picked] = copy.splice(idx, 1);
      copy.splice(target, 0, picked);
      return copy;
    });
  };

  const handleSaveHallGallery = () => {
    if (!selectedHallId) return;
    return runLocked(`save-hall-media:${selectedHallId}`, async () => {
      setError(null);
      try {
        const sanitizedCover = isValidMediaReference(activeCover) ? activeCover.trim() : null;
        const sanitizedItems = activeItems
          .filter((it) => isValidMediaReference(it.url))
          .map((it) => ({
            url: it.url.trim(),
            media_type: classifyMediaType(it.url, it.media_type),
            caption_ar: it.caption_ar.trim() || null,
            caption_en: it.caption_en.trim() || null,
          }));

        await apiFetch(`/api/v1/venue/halls/${selectedHallId}/media`, {
          method: 'PUT',
          body: {
            cover_image_url: sanitizedCover,
            items: sanitizedItems,
          },
        });

        const nextLegacyMap: Record<string, { gallery_urls: string[]; video_url: string | null; amenities: string[] }> = {};
        for (const [hid, val] of Object.entries(legacyMap)) {
          nextLegacyMap[hid] = {
            gallery_urls: (val.gallery_urls || []).filter((u) => isValidMediaReference(u)),
            video_url: isValidMediaReference(val.video_url) ? val.video_url.trim() : null,
            amenities: val.amenities || [],
          };
        }
        if (nextLegacyMap[selectedHallId]) {
          const extraImages = sanitizedItems.filter((i) => i.media_type === 'image').map((i) => i.url);
          const mergedGallery = Array.from(
            new Set([...(sanitizedCover ? [sanitizedCover] : []), ...extraImages, ...nextLegacyMap[selectedHallId].gallery_urls])
          ).filter((u) => isValidMediaReference(u) && classifyMediaType(u) === 'image');
          nextLegacyMap[selectedHallId].gallery_urls = mergedGallery;
        }
        await apiFetch('/api/v1/erp/settings/storefront', {
          method: 'PUT',
          body: { hall_media: nextLegacyMap },
        });

        setNotice(tr('تم حفظ معرض القاعة وتحديث الواجهة العامة.', 'Hall gallery and storefront media saved.'));
        await loadAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر حفظ معرض القاعة', 'Failed to save hall media'));
      }
    });
  };

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 pb-24 dark:bg-slate-950 md:pb-12">
      <AppHeader locale={locale} />
      <ErpWorkspaceShell
        title={tr('استوديو الصور والفيديو للقاعات', 'Venue & Hall Media Studio')}
        subtitle={tr(
          'ارفع الصور والفيديوهات (MP4/WebM حتى 100 ميجا) ونظّم غلاف كل قاعة مع تصفية الروابط غير الصالحة تلقائياً.',
          'Upload verified photos & MP4/WebM video tours (up to 100 MB) and manage per-hall covers cleanly.'
        )}
      >
        {notice && (
          <div className="flex items-start justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
            <span className="min-w-0 flex-1 break-words">{notice}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label={tr('إغلاق', 'Dismiss')} className="shrink-0 p-0.5">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {error && (
          <div role="alert" className="flex items-start justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300">
            <span className="min-w-0 flex-1 break-words">{error}</span>
            <button type="button" onClick={() => setError(null)} aria-label={tr('إغلاق', 'Dismiss')} className="shrink-0 p-0.5">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* 1. Profile Media (Logos & Avatar) */}
        <SpotlightCard className="space-y-4 text-start">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
            <SpotlightHeading as="h2" className="text-base">
              {tr('شعارات المنشأة وأيقونة المتصفح', 'Venue Profile Logos & Favicon')}
            </SpotlightHeading>
          </div>

          <form onSubmit={handleSaveProfileMedia} className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              {(
                [
                  { key: 'logo_light', labelAr: 'الشعار (الوضع النهاري)', labelEn: 'Light Mode Logo', val: logoLightUrl, set: setLogoLightUrl },
                  { key: 'logo_dark', labelAr: 'الشعار (الوضع الليلي)', labelEn: 'Dark Mode Logo', val: logoDarkUrl, set: setLogoDarkUrl },
                  { key: 'avatar', labelAr: 'صورة ملف المنشأة', labelEn: 'Venue Avatar', val: avatarUrl, set: setAvatarUrl },
                  { key: 'favicon', labelAr: 'أيقونة التبويب (Favicon)', labelEn: 'Browser Favicon', val: faviconUrl, set: setFaviconUrl },
                ] as const
              ).map((field) => (
                <div key={field.key} className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                    <span>{tr(field.labelAr, field.labelEn)}</span>
                    <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-bold hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700">
                      {uploadingKey === field.key ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Upload className="h-3.5 w-3.5" />
                      )}
                      <span>{tr('رفع صورة', 'Upload')}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        disabled={Boolean(uploadingKey)}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void uploadMediaFile(file, 'branding', field.key, field.set);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                  <div className="flex items-center gap-3">
                    {isValidMediaReference(field.val) && (
                      <SafeVenueImage
                        src={field.val}
                        alt={field.labelEn}
                        locale={locale}
                        className="h-12 w-12 shrink-0 rounded-lg border border-slate-200 object-contain p-0.5 dark:border-slate-700"
                        fallbackClassName="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-900 text-slate-500"
                      />
                    )}
                    <input
                      dir="ltr"
                      value={field.val}
                      onChange={(e) => field.set(e.target.value)}
                      placeholder="/media/..."
                      className={inputCls}
                    />
                  </div>
                </div>
              ))}
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-4 text-xs font-bold text-slate-950 disabled:opacity-50"
              >
                {isBusy('save-profile-media') ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                <span>{tr('حفظ شعارات المنشأة', 'Save Profile Media')}</span>
              </button>
            </div>
          </form>
        </SpotlightCard>

        {/* 2. Per-Hall Media Gallery & Video Walkthroughs */}
        <SpotlightCard className="space-y-5 text-start">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3 dark:border-slate-800">
            <div>
              <SpotlightHeading as="h2" className="text-base">
                {tr('غلاف القاعات والمعرض التفاعلي', 'Per-Hall Cover, Gallery & Video Tour')}
              </SpotlightHeading>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {tr(
                  'تُصنّف ملفات الفيديو تلقائياً (.mp4 / .webm / .mov) وتُمنع أسماء اللقطات غير المرفوعة.',
                  'Uploaded .mp4/.webm/.mov assets auto-classify as video and bare unuploaded filenames are blocked.'
                )}
              </p>
            </div>

            {halls.length > 0 && (
              <select
                value={selectedHallId}
                onChange={(e) => setSelectedHallId(e.target.value)}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950"
              >
                {halls.map((h) => (
                  <option key={h.id} value={h.id}>
                    {isRtl ? h.name_ar : h.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {loading ? (
            <div className="flex items-center gap-2 py-8 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{tr('جارٍ تحميل القاعات والوسائط...', 'Loading halls & media...')}</span>
            </div>
          ) : !selectedHallId ? (
            <p className="text-xs text-slate-500">{tr('لا توجد قاعات مضافة بعد.', 'No halls configured yet.')}</p>
          ) : (
            <div className="space-y-5">
              {/* Cover Image + Tour Video */}
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <div className="flex items-center justify-between gap-2 text-xs font-bold">
                    <span>{tr('صورة الغلاف الرئيسية للقاعة', 'Primary Hall Cover Image')}</span>
                    <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700">
                      {uploadingKey === 'hall_cover' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                      <span>{tr('رفع غلاف', 'Upload Cover')}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        disabled={Boolean(uploadingKey)}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            void uploadMediaFile(file, 'halls', 'hall_cover', (url) =>
                              setCoverByHall((prev) => ({ ...prev, [selectedHallId]: url }))
                            );
                          }
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                  <input
                    dir="ltr"
                    value={activeCover}
                    onChange={(e) => setCoverByHall((prev) => ({ ...prev, [selectedHallId]: e.target.value }))}
                    placeholder="/media/..."
                    className={inputCls}
                  />
                  {isValidMediaReference(activeCover) && (
                    <SafeVenueImage
                      src={activeCover}
                      alt="Cover"
                      locale={locale}
                      className="h-36 w-full rounded-lg object-cover"
                      fallbackClassName="flex h-36 w-full items-center justify-center rounded-lg bg-slate-900 text-slate-400"
                    />
                  )}
                </div>

                <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <div className="flex items-center justify-between gap-2 text-xs font-bold">
                    <span>{tr('فيديو جولة القاعة (MP4 / YouTube)', 'Hall Walkthrough Video')}</span>
                    <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700">
                      {uploadingKey === 'hall_tour_video' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                      <span>{tr('رفع فيديو', 'Upload Video')}</span>
                      <input
                        type="file"
                        accept="video/mp4,video/webm,video/quicktime"
                        className="hidden"
                        disabled={Boolean(uploadingKey)}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            void uploadMediaFile(file, 'storefront', 'hall_tour_video', (url) =>
                              setLegacyMap((prev) => ({
                                ...prev,
                                [selectedHallId]: {
                                  ...(prev[selectedHallId] || { gallery_urls: [], amenities: [], video_url: '' }),
                                  video_url: url,
                                },
                              }))
                            );
                          }
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                  <input
                    dir="ltr"
                    value={activeLegacy.video_url}
                    onChange={(e) =>
                      setLegacyMap((prev) => ({
                        ...prev,
                        [selectedHallId]: {
                          ...(prev[selectedHallId] || { gallery_urls: [], amenities: [], video_url: '' }),
                          video_url: e.target.value,
                        },
                      }))
                    }
                    placeholder="/media/...mp4 or https://youtube.com/..."
                    className={inputCls}
                  />
                  {isValidMediaReference(activeLegacy.video_url) && (
                    <div className="h-36 overflow-hidden rounded-lg bg-black">
                      {classifyMediaType(activeLegacy.video_url, 'video') === 'youtube' ? (
                        <iframe
                          src={toYoutubeEmbedUrl(activeLegacy.video_url)}
                          className="h-full w-full"
                          title="Tour Video"
                          allowFullScreen
                        />
                      ) : (
                        <SafeVenueVideo
                          src={activeLegacy.video_url}
                          poster={resolveMediaUrl(activeCover)}
                          locale={locale}
                          className="h-36 w-full object-cover"
                        />
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Add Item Toolbar */}
              <div className="space-y-3 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-4 dark:border-slate-700 dark:bg-slate-900/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold">
                    {tr('إضافة صورة أو فيديو جديد للمعرض', 'Add Gallery Photo or Video Item')}
                  </span>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 dark:bg-slate-800">
                    {uploadingKey === 'gallery_item' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                    <span>{tr('رفع ملف صورة / فيديو مباشرة', 'Upload Image / Video File')}</span>
                    <input
                      type="file"
                      accept="image/*,video/mp4,video/webm,video/quicktime"
                      className="hidden"
                      disabled={Boolean(uploadingKey)}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          void uploadMediaFile(file, 'halls', 'gallery_item', (url) => {
                            addMediaItem(url, newItemCaptionAr, newItemCaptionEn);
                            setNewItemCaptionAr('');
                            setNewItemCaptionEn('');
                          });
                        }
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>

                <div className="grid gap-2 md:grid-cols-4">
                  <input
                    dir="ltr"
                    value={newItemUrl}
                    onChange={(e) => setNewItemUrl(e.target.value)}
                    placeholder="https://... or /media/... (.jpg/.mp4/youtube)"
                    className={`${inputCls} md:col-span-2`}
                  />
                  <input
                    value={newItemCaptionAr}
                    onChange={(e) => setNewItemCaptionAr(e.target.value)}
                    placeholder={tr('وصف عربي (اختياري)', 'Arabic caption')}
                    className={inputCls}
                  />
                  <div className="flex gap-2">
                    <input
                      dir="ltr"
                      value={newItemCaptionEn}
                      onChange={(e) => setNewItemCaptionEn(e.target.value)}
                      placeholder="English caption"
                      className={inputCls}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newItemUrl.trim()) return;
                        addMediaItem(newItemUrl, newItemCaptionAr, newItemCaptionEn);
                        setNewItemUrl('');
                        setNewItemCaptionAr('');
                        setNewItemCaptionEn('');
                      }}
                      className="inline-flex min-h-[40px] shrink-0 items-center gap-1 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 text-xs font-bold text-slate-950"
                    >
                      <Plus className="h-4 w-4" />
                      <span>{tr('إضافة', 'Add')}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Existing Items Grid */}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {activeItems.map((item, idx) => (
                  <div key={`${item.url}-${idx}`} className="flex flex-col justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900/70">
                    <div className="aspect-video overflow-hidden rounded-lg bg-slate-950">
                      {item.media_type === 'video' ? (
                        <SafeVenueVideo src={item.url} poster={activeCover} locale={locale} className="h-full w-full object-cover" />
                      ) : item.media_type === 'youtube' ? (
                        <iframe src={toYoutubeEmbedUrl(item.url)} title="YouTube" className="h-full w-full" allowFullScreen />
                      ) : (
                        <SafeVenueImage
                          src={item.url}
                          alt={item.caption_en || item.caption_ar || 'Hall Photo'}
                          locale={locale}
                          className="h-full w-full object-cover"
                        />
                      )}
                    </div>

                    <div className="space-y-1.5 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 font-mono font-bold uppercase text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          {item.media_type === 'video' || item.media_type === 'youtube' ? (
                            <Film className="h-3 w-3 text-[var(--brand-primary,#D4AF37)]" />
                          ) : (
                            <ImageIcon className="h-3 w-3 text-[var(--brand-primary,#D4AF37)]" />
                          )}
                          {item.media_type === 'video'
                            ? tr('فيديو', 'Video')
                            : item.media_type === 'youtube'
                              ? tr('يوتيوب', 'YouTube')
                              : tr('صورة', 'Photo')}
                        </span>
                        <div className="flex items-center gap-1">
                          <button type="button" onClick={() => moveItem(idx, -1)} disabled={idx === 0} className="rounded border border-slate-200 p-1 disabled:opacity-30 dark:border-slate-700">
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button type="button" onClick={() => moveItem(idx, 1)} disabled={idx === activeItems.length - 1} className="rounded border border-slate-200 p-1 disabled:opacity-30 dark:border-slate-700">
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setActiveItems((prev) => prev.filter((_, i) => i !== idx))}
                            className="rounded border border-rose-500/30 p-1 text-rose-500 hover:bg-rose-500/10"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      <input
                        value={item.caption_ar}
                        onChange={(e) =>
                          setActiveItems((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, caption_ar: e.target.value } : row))
                          )
                        }
                        placeholder={tr('وصف عربي', 'Arabic caption')}
                        className="w-full rounded border border-slate-200 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
                      />
                      <input
                        dir="ltr"
                        value={item.caption_en}
                        onChange={(e) =>
                          setActiveItems((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, caption_en: e.target.value } : row))
                          )
                        }
                        placeholder="English caption"
                        className="w-full rounded border border-slate-200 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex justify-end border-t border-slate-200 pt-3 dark:border-slate-800">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleSaveHallGallery}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[var(--brand-primary,#D4AF37)] px-5 text-xs font-bold text-slate-950 disabled:opacity-50"
                >
                  {isBusy(`save-hall-media:${selectedHallId}`) ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Save className="h-4 w-4" />
                  )}
                  <span>{tr('حفظ معرض القاعة', 'Save Hall Media Gallery')}</span>
                </button>
              </div>
            </div>
          )}
        </SpotlightCard>
      </ErpWorkspaceShell>
      <MobileBottomNav persona="ERP_STAFF" locale={locale} />
    </div>
  );
}
