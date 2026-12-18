import { SessionKeepaliveModal } from '@/components/ui/SessionKeepaliveModal';
import { GlobalActionProgressModal } from '@/components/ui/GlobalActionProgressModal';
import React from 'react';
import type { Metadata } from 'next';
import arMessages from '@/messages/ar.json';
import enMessages from '@/messages/en.json';
import { IntlProvider } from '@/components/providers/intl-provider';
import { ThemeBrandingProvider } from '@/components/providers/theme-branding-provider';
import { AuthProvider } from '@/components/providers/auth-provider';
import { LocaleDirSync } from '@/components/providers/locale-dir-sync';
import { NavigationHistoryProvider } from '@/components/navigation/NavigationHistoryProvider';
import { WorkspaceSidebar } from '@/components/layout/WorkspaceSidebar';
import { AgentDockProvider } from '@/components/agent/AgentDockProvider';
import { AgentFloatingTrigger } from '@/components/agent/AgentFloatingTrigger';
import { AgentWorkspaceDrawer } from '@/components/agent/AgentWorkspaceDrawer';
import { EventLedgerAiConciergeWidget } from '@/components/agent/EventLedgerAiConciergeWidget';
import { SlideMotionProvider } from '@/components/ui/SlideMotion';

export function generateStaticParams() {
  return [{ locale: 'ar' }, { locale: 'en' }];
}

export function generateMetadata({ params }: { params: { locale: string } }): Metadata {
  const isEn = params.locale === 'en';
  const title = isEn
    ? 'EventLedger — Venue & Conference Enterprise ERP'
    : 'إيفنت ليدجر — نظام إدارة القاعات والفعاليات المؤسسي | EventLedger';
  const description = isEn
    ? 'Multi-tenant wedding hall, venue & conference ERP and interactive client portal.'
    : 'منصة سحابية متكاملة لإدارة قاعات الأفراح والمؤتمرات والفعاليات مع بوابة عملاء تفاعلية.';
  const localePath = isEn ? '/en' : '/ar';

  return {
    title,
    description,
    alternates: {
      canonical: localePath,
      languages: {
        ar: '/ar',
        en: '/en',
      },
    },
    openGraph: {
      type: 'website',
      siteName: 'EventLedger | إيفنت ليدجر',
      url: localePath,
      title,
      description,
      locale: isEn ? 'en_US' : 'ar_YE',
      alternateLocale: [isEn ? 'ar_YE' : 'en_US'],
      images: [
        {
          url: '/brand/eventledger-icon-512.png',
          width: 512,
          height: 512,
          alt: 'EventLedger — إيفنت ليدجر',
          type: 'image/png',
        },
      ],
    },
    twitter: {
      card: 'summary',
      title,
      description,
      images: ['/brand/eventledger-icon-512.png'],
    },
  };
}

export default function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: { locale: string };
}) {
  const locale = params.locale === 'en' ? 'en' : 'ar';
  const messages = locale === 'ar' ? arMessages : enMessages;

  return (
    <div lang={locale} dir={locale === 'ar' ? 'rtl' : 'ltr'} className="w-full max-w-full min-w-0 overflow-x-clip">
      <LocaleDirSync locale={locale} />
      <IntlProvider locale={locale} messages={messages}>
        <ThemeBrandingProvider>
          <SlideMotionProvider>
            <AuthProvider>
              <NavigationHistoryProvider>
                <AgentDockProvider locale={locale}>
                  <WorkspaceSidebar locale={locale}>{children}</WorkspaceSidebar>
                  <AgentFloatingTrigger locale={locale} />
                  <AgentWorkspaceDrawer locale={locale} />
                  <EventLedgerAiConciergeWidget locale={locale} />
                  <SessionKeepaliveModal />
                  <GlobalActionProgressModal />
                </AgentDockProvider>
              </NavigationHistoryProvider>
            </AuthProvider>
          </SlideMotionProvider>
        </ThemeBrandingProvider>
      </IntlProvider>
    </div>
  );
}
