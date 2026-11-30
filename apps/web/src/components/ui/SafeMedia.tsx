'use client';

import React, { useEffect, useState } from 'react';
import { ExternalLink, Film, ImageOff } from 'lucide-react';
import { isValidMediaReference, resolveMediaUrl } from '@/lib/media';

interface SafeVenueImageProps {
  src?: string | null;
  alt: string;
  className?: string;
  fallbackClassName?: string;
  locale?: 'ar' | 'en';
  fallbackNode?: React.ReactNode;
}

export function SafeVenueImage({
  src,
  alt,
  className = 'h-full w-full object-cover',
  fallbackClassName = 'flex h-full w-full items-center justify-center bg-slate-900/80 text-slate-400',
  locale = 'ar',
  fallbackNode,
}: SafeVenueImageProps) {
  const resolved = isValidMediaReference(src) ? resolveMediaUrl(src) : null;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [resolved]);

  if (!resolved || failed) {
    if (fallbackNode) return <>{fallbackNode}</>;
    return (
      <div className={fallbackClassName} role="img" aria-label={alt}>
        <div className="flex flex-col items-center gap-1.5 px-3 py-4 text-center text-[11px]">
          <ImageOff className="h-5 w-5 opacity-60" />
          <span className="opacity-75">
            {locale === 'ar' ? 'الصورة غير متوفرة حالياً' : 'Media preview unavailable'}
          </span>
        </div>
      </div>
    );
  }

  return (
    <img
      src={resolved}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

interface SafeVenueVideoProps {
  src?: string | null;
  poster?: string | null;
  title?: string;
  className?: string;
  locale?: 'ar' | 'en';
  controls?: boolean;
  muted?: boolean;
  autoPlay?: boolean;
}

export function SafeVenueVideo({
  src,
  poster,
  title,
  className = 'h-full w-full rounded-xl bg-black object-cover',
  locale = 'ar',
  controls = true,
  muted = false,
  autoPlay = false,
}: SafeVenueVideoProps) {
  const resolved = isValidMediaReference(src) ? resolveMediaUrl(src) : null;
  const resolvedPoster = isValidMediaReference(poster) ? resolveMediaUrl(poster) ?? undefined : undefined;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [resolved]);

  if (!resolved || failed) {
    return (
      <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 rounded-xl border border-slate-700/60 bg-slate-900/90 p-4 text-center text-xs text-slate-300">
        <Film className="h-6 w-6 text-amber-400 opacity-80" />
        <p>{locale === 'ar' ? 'تعذر تشغيل الفيديو داخل العرض الحالي.' : 'Video could not be played inline.'}</p>
        {resolved && (
          <a
            href={resolved}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 py-1.5 font-bold text-slate-950"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>{locale === 'ar' ? 'فتح الفيديو في المتصفح' : 'Open Video Externally'}</span>
          </a>
        )}
      </div>
    );
  }

  return (
    <video
      src={resolved}
      poster={resolvedPoster}
      title={title}
      controls={controls}
      muted={muted}
      autoPlay={autoPlay}
      playsInline
      preload="metadata"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
