'use client';

import React, { useEffect, useState } from 'react';
import { getUserInitials, isValidMediaReference, resolveMediaUrl } from '@/lib/media';
import type { AuthUser } from '@/lib/types';

export type UserAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

const SIZE_CLASSES: Record<UserAvatarSize, string> = {
  xs: 'h-6 w-6 text-[10px]',
  sm: 'h-7 w-7 text-[11px]',
  md: 'h-10 w-10 text-xs',
  lg: 'h-16 w-16 text-lg',
  xl: 'h-20 w-20 text-xl',
};

export function UserAvatar({
  user,
  previewUrl,
  fullName,
  size = 'sm',
  className = '',
}: {
  user?: Pick<AuthUser, 'full_name' | 'avatar_url'> | null;
  previewUrl?: string | null;
  fullName?: string | null;
  size?: UserAvatarSize;
  className?: string;
}) {
  const displayName = fullName || user?.full_name || '';
  const candidate = previewUrl || user?.avatar_url || null;
  const resolved = isValidMediaReference(candidate) ? resolveMediaUrl(candidate) : null;
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [resolved]);

  const initials = getUserInitials(displayName, 'EL');

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-slate-900 font-extrabold text-[var(--brand-primary,#D4AF37)] ring-1 ring-[var(--brand-primary,#D4AF37)]/45 dark:bg-slate-800 ${SIZE_CLASSES[size]} ${className}`}
      aria-label={displayName || 'User avatar'}
    >
      {resolved && !imgFailed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={resolved}
          alt={displayName || 'User avatar'}
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span className="select-none">{initials}</span>
      )}
    </span>
  );
}
