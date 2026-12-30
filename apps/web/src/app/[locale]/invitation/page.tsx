import React from 'react';
import { WeddingInvitationFrame } from '@/components/invitations/WeddingInvitationFrame';

export default function InvitationPage({ params }: { params: { locale: string } }) {
  const locale = params.locale === 'en' ? 'en' : 'ar';
  return <WeddingInvitationFrame locale={locale} />;
}
