'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useTenantBranding } from '@/components/providers/theme-branding-provider';

export interface SpotlightCardProps extends React.HTMLAttributes<HTMLDivElement> {
  interactive?: boolean;
}

export function SpotlightCard({
  children,
  className = '',
  style,
  interactive,
  onClick,
  ...props
}: SpotlightCardProps) {
  const ref = useRef<HTMLDivElement>(null);
  const branding = useTenantBranding();
  const [coords, setCoords] = useState({ x: 0, y: 0 });
  const [hovered, setHovered] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  const isInteractive = interactive ?? Boolean(onClick);

  const update = (cx: number, cy: number) => {
    if (reducedMotion || !ref.current || !branding.enableSpotlight) {
      setHovered(true);
      return;
    }
    const rect = ref.current.getBoundingClientRect();
    setCoords({ x: cx - rect.left, y: cy - rect.top });
    setHovered(true);
  };

  return (
    <div
      ref={ref}
      onClick={onClick}
      onMouseMove={(e) => update(e.clientX, e.clientY)}
      onMouseEnter={(e) => update(e.clientX, e.clientY)}
      onMouseLeave={() => setHovered(false)}
      onPointerDown={(e) => update(e.clientX, e.clientY)}
      onTouchStart={(e) => e.touches[0] && update(e.touches[0].clientX, e.touches[0].clientY)}
      className={`relative w-full max-w-full min-w-0 overflow-hidden border p-4 shadow-sm transition-[border-color,background-color,box-shadow] duration-200 motion-reduce:transition-none sm:p-5 ${
        isInteractive
          ? 'cursor-pointer hover:shadow-md active:shadow-sm'
          : ''
      } ${className}`}
      style={{
        borderRadius: 'var(--brand-radius, 0.75rem)',
        backgroundColor: hovered && isInteractive ? 'var(--brand-surface-hover, var(--card-bg))' : 'var(--card-bg)',
        borderColor: hovered
          ? isInteractive
            ? 'var(--brand-border-hover, var(--brand-primary, #D4AF37))'
            : branding.enableSpotlight
              ? 'var(--brand-border-subtle, var(--card-border))'
              : 'var(--card-border)'
          : 'var(--card-border)',
        ...style,
      }}
      {...props}
    >
      {branding.enableSpotlight && !reducedMotion && (
        <div
          className="pointer-events-none absolute -inset-px transition-opacity duration-200 motion-reduce:transition-none"
          style={{
            borderRadius: 'inherit',
            opacity: hovered ? (isInteractive ? 0.55 : 0.25) : 0,
            background: `radial-gradient(360px circle at ${coords.x}px ${coords.y}px, var(--brand-glow, ${branding.spotlightColor}), transparent 75%)`,
          }}
        />
      )}
      <div className="relative z-10 min-w-0">{children}</div>
    </div>
  );
}

export function SpotlightHeading({
  as: Tag = 'h2',
  children,
  className = '',
  ...props
}: React.HTMLAttributes<HTMLHeadingElement> & { as?: 'h1' | 'h2' | 'h3' | 'h4' }) {
  return (
    <Tag
      className={`min-w-0 break-words font-bold tracking-tight text-slate-900 dark:text-slate-100 ${className}`}
      {...props}
    >
      {children}
    </Tag>
  );
}
