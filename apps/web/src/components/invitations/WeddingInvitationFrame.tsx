'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getExplicitTenantSlugFromLocation } from '@/lib/api';

interface WeddingInvitationFrameProps {
  locale: 'ar' | 'en';
  eventId?: string;
}

export function WeddingInvitationFrame({ locale, eventId }: WeddingInvitationFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setSearch(window.location.search || '');
    }
  }, []);

  const context = useMemo(() => {
    const incoming = new URLSearchParams(search);
    const routeEventId = eventId && eventId !== '_' ? eventId : '';
    const resolvedEventId = routeEventId || incoming.get('eventId') || incoming.get('event') || '';
    const explicitSlug =
      typeof window !== 'undefined' ? getExplicitTenantSlugFromLocation() || '' : '';
    const resolvedTenant = incoming.get('tenant') || explicitSlug || '';
    const resolvedLang = incoming.get('lang') === 'en' ? 'en' : incoming.get('lang') === 'ar' ? 'ar' : locale;
    return {
      lang: resolvedLang,
      tenant: resolvedTenant,
      eventId: resolvedEventId,
      inviteToken: incoming.get('invite') || incoming.get('token') || '',
      guestName: incoming.get('guest') || '',
      guestEmail: incoming.get('email') || '',
    };
  }, [eventId, locale, search]);

  const iframeSrc = useMemo(() => {
    const params = new URLSearchParams();
    params.set('lang', context.lang);
    if (context.tenant) params.set('tenant', context.tenant);
    if (context.eventId) params.set('eventId', context.eventId);
    // AUD-FE-003: Never leak inviteToken, guestName, or guestEmail in iframe URL query string.
    return `/invitations/index.html?${params.toString()}`;
  }, [context.lang, context.tenant, context.eventId]);

  const postInit = useCallback(() => {
    const frame = iframeRef.current;
    if (!frame?.contentWindow || typeof window === 'undefined') return;
    frame.contentWindow.postMessage(
      {
        type: 'eventledger:init',
        tenant: context.tenant,
        eventId: context.eventId,
        inviteToken: context.inviteToken,
        guestName: context.guestName,
        guestEmail: context.guestEmail,
      },
      window.location.origin
    );
  }, [context]);

  useEffect(() => {
    postInit();
  }, [postInit]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleMessage = (event: MessageEvent) => {
      const frameWin = iframeRef.current?.contentWindow;
      if (!frameWin || event.source !== frameWin || event.origin !== window.location.origin) return;
      if (event.data && typeof event.data === 'object' && (event.data as { type?: string }).type === 'eventledger:ready') {
        postInit();
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [postInit]);

  return (
    <main className="min-h-[100dvh] w-full overflow-hidden bg-[#F7F3EA]">
      <iframe
        ref={iframeRef}
        src={iframeSrc}
        onLoad={postInit}
        title={locale === 'ar' ? 'دعوة الزفاف' : 'Wedding Invitation'}
        className="block h-[100dvh] w-full border-0 bg-[#F7F3EA]"
        allow="clipboard-write"
        referrerPolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-popups"
      />
    </main>
  );
}
