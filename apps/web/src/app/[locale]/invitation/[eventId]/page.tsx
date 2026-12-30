import React from 'react';
import { WeddingInvitationFrame } from '@/components/invitations/WeddingInvitationFrame';

export default function InvitationEventPage({
  params,
}: {
  params: { locale: string; eventId: string };
}) {
  const locale = params.locale === 'en' ? 'en' : 'ar';
  return <WeddingInvitationFrame locale={locale} eventId={params.eventId} />;
}
