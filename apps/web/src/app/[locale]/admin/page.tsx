'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  Building2,
  CheckCircle2,
  Edit3,
  FileDown,
  Globe,
  History,
  KeyRound,
  Landmark,
  Loader2,
  Mail,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Trash2,
  TrendingUp,
  Upload,
  UserPlus,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { AppHeader } from '@/components/layout/AppHeader';
import { BackupRestoreManagerPanel } from '@/components/backups/BackupRestoreManagerPanel';
import { useNavigationHistory } from '@/components/navigation/NavigationHistoryProvider';
import { UserProfileSettingsPanel } from '@/components/profile/UserProfileSettingsPanel';
import { BackButton } from '@/components/ui/BackButton';
import { ConfirmActionModal } from '@/components/ui/ConfirmActionModal';
import { ModalOverlay } from '@/components/ui/ModalOverlay';
import { ResponsiveDataList } from '@/components/ui/ResponsiveDataList';
import { useActionLock } from '@/hooks/useActionLock';
import { useAutoDismiss } from '@/hooks/useAutoDismiss';
import { SpotlightCard, SpotlightHeading } from '@/components/ui/spotlight-elements';
import { apiFetch, downloadAuthorizedFile, getAccessToken, tenantPath } from '@/lib/api';
import { resolveCustomBrandAssetUrl } from '@/lib/media';
import { clampNumber, sanitizePhoneInput, sanitizeSlugInput, validatePhoneClient } from '@/lib/validation';
import type {
  CommunicationLogItem,
  CommunicationLogsSummary,
  CommunicationSettingsRecord,
  EntitlementCatalogResponse,
  EntitlementSnapshot,
  PaymentMethodRecord,
  PlatformAuditLogItem,
  PlatformInvoiceRecord,
  StaffRole,
  SubscriptionTier,
} from '@/lib/types';

type AdminTab = 'TENANTS' | 'GOVERNANCE' | 'USERS' | 'PAYMENTS' | 'COMMUNICATIONS' | 'BACKUPS' | 'AUDIT_LOGS' | 'PROFILE';

interface AdminTenantRow {
  id: string;
  name: string;
  slug: string;
  logo_url?: string | null;
  primary_color?: string | null;
  custom_domain: string | null;
  custom_domain_verified: boolean;
  subscription_tier: SubscriptionTier;
  subscription_status?: string;
  max_halls?: number;
  monthly_whatsapp_quota?: number;
  whatsapp_monthly_quota?: number;
  whatsapp_used_this_month?: number;
  currency: string;
  tax_rate?: number;
  is_active: boolean;
  halls_count?: number;
  users_count: number;
  events_count: number;
  total_gmv: number;
  owner_name?: string | null;
  owner_email?: string | null;
  owner_phone?: string | null;
  created_at: string;
}

interface AdminGovRow {
  id: string;
  tenant_id: string | null;
  tenant_name: string | null;
  tenant_slug: string | null;
  scope: 'TENANT_ADMIN' | 'SUPER_ADMIN';
  target_entity_type: string;
  target_entity_id: string;
  request_title: string;
  current_values: Record<string, unknown>;
  proposed_values: Record<string, unknown>;
  status: string;
  requester_name: string;
  requester_remarks: string | null;
  reviewer_remarks: string | null;
  created_at: string;
}

interface AdminUserRow {
  id: string;
  tenant_id: string | null;
  tenant_name: string | null;
  tenant_slug: string | null;
  user_type: string;
  full_name: string;
  email: string | null;
  phone: string;
  is_active: boolean;
  phone_verified: boolean;
  last_login_at: string | null;
  is_2fa_enabled?: boolean;
  staff_role: StaffRole | null;
  custom_role_title: string | null;
  max_discount_percent?: number;
}

interface AdminKpis {
  total_tenants: number;
  active_tenants: number;
  total_events: number;
  total_gmv: number;
}

export default function SuperAdminConsolePage() {
  const params = useParams<{ locale?: string }>();
  const locale: 'ar' | 'en' = params?.locale === 'en' ? 'en' : 'ar';
  const isRtl = locale === 'ar';
  const tr = (ar: string, en: string) => (isRtl ? ar : en);

  const [activeTab, setActiveTab] = useState<AdminTab>('TENANTS');
  const { currentSearch } = useNavigationHistory();

  useEffect(() => {
    if (!currentSearch) return;
    const t = new URLSearchParams(currentSearch).get('tab');
    if (
      t === 'TENANTS' ||
      t === 'GOVERNANCE' ||
      t === 'USERS' ||
      t === 'PAYMENTS' ||
      t === 'COMMUNICATIONS' ||
      t === 'BACKUPS' ||
      t === 'AUDIT_LOGS' ||
      t === 'PROFILE'
    ) {
      setActiveTab(t);
    }
  }, [currentSearch]);
  const [tenants, setTenants] = useState<AdminTenantRow[]>([]);
  const [kpis, setKpis] = useState<AdminKpis | null>(null);
  const [govRequests, setGovRequests] = useState<AdminGovRow[]>([]);
  const [govRemarksMap, setGovRemarksMap] = useState<Record<string, string>>({});
  const [adminUsers, setAdminUsers] = useState<AdminUserRow[]>([]);
  const [platformMethods, setPlatformMethods] = useState<PaymentMethodRecord[]>([]);
  const [platformInvoices, setPlatformInvoices] = useState<PlatformInvoiceRecord[]>([]);
  const [platCommsCfg, setPlatCommsCfg] = useState<CommunicationSettingsRecord | null>(null);
  const [platCommsLogs, setPlatCommsLogs] = useState<CommunicationLogItem[]>([]);
  const [platCommsSummary, setPlatCommsSummary] = useState<CommunicationLogsSummary | null>(null);
  const [platWaTokInput, setPlatWaTokInput] = useState('');
  const [platSmsKeyInput, setPlatSmsKeyInput] = useState('');
  const [platSmtpPassInput, setPlatSmtpPassInput] = useState('');
  const [platLogScope, setPlatLogScope] = useState<'ALL' | 'PLATFORM' | 'TENANT'>('ALL');
  const [platLogChannel, setPlatLogChannel] = useState('ALL');
  const [platTestForm, setPlatTestForm] = useState<{
    channel: 'WHATSAPP' | 'SMS' | 'EMAIL' | 'IN_APP';
    recipient: string;
    message: string;
  }>({ channel: 'WHATSAPP', recipient: '', message: '' });
  const [editingPmId, setEditingPmId] = useState<string | null>(null);
  const [pmForm, setPmForm] = useState({
    code: '',
    provider_type: 'BANK_ACCOUNT',
    label_ar: '',
    label_en: '',
    account_holder_name: 'EventLedger Platform Services',
    account_number: '',
    iban: '',
    merchant_code: '',
    currency: 'USD',
    instructions_ar: '',
    instructions_en: '',
    is_active: true,
    sort_order: '1',
  });
  const [invForm, setInvForm] = useState({
    tenant_id: '',
    subscription_tier: 'PRO' as SubscriptionTier,
    billing_cycle: 'MONTHLY',
    amount: '199',
    currency: 'USD',
    payment_method_code: '',
    notes: '',
  });
  const [userSearch, setUserSearch] = useState('');
  const [userTenantFilter, setUserTenantFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [planFilter, setPlanFilter] = useState<'ALL' | SubscriptionTier>('ALL');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { isBusy, runLocked } = useActionLock();

  useAutoDismiss(notice, () => setNotice(null), 4000);
  const [confirmAdminOp, setConfirmAdminOp] = useState<
    | { type: 'TENANT_TOGGLE'; tenant: AdminTenantRow }
    | { type: 'USER_TOGGLE'; user: AdminUserRow }
    | { type: 'GOV_REJECT'; id: string; title: string }
    | { type: 'PM_DELETE'; pm: PaymentMethodRecord }
    | null
  >(null);

  // Plan/Quota/CNAME/Identity Editor Modal
  const [editTenant, setEditTenant] = useState<AdminTenantRow | null>(null);
  const [editForm, setEditForm] = useState({
    name: '',
    slug: '',
    currency: 'USD',
    tax_rate: 5,
    subscription_tier: 'PRO' as SubscriptionTier,
    max_halls: 1,
    whatsapp_monthly_quota: 2000,
    custom_domain: '',
    custom_domain_verified: false,
  });

  // Admin Create/Reset User Modal
  const [createUserOpen, setCreateUserOpen] = useState(false);
  const [newUserForm, setNewUserForm] = useState({
    tenant_id: '',
    user_type: 'INTERNAL_STAFF',
    full_name: '',
    phone: '',
    email: '',
    password: '',
    staff_role: 'ADMIN' as StaffRole,
    custom_role_title: '',
  });
  const [resetUserTarget, setResetUserTarget] = useState<AdminUserRow | null>(null);
  const [userNewPassword, setUserNewPassword] = useState('');
  const [editingUserTarget, setEditingUserTarget] = useState<AdminUserRow | null>(null);
  const [editUserForm, setEditUserForm] = useState({
    full_name: '',
    phone: '',
    email: '',
    staff_role: 'ADMIN' as StaffRole,
    custom_role_title: '',
    max_discount_percent: '0',
    is_2fa_enabled: false,
    is_active: true,
  });

  // Owner Password Reset Modal
  const [resetTenant, setResetTenant] = useState<AdminTenantRow | null>(null);
  const [ownerNewPassword, setOwnerNewPassword] = useState('');

  // Entitlements & Quota Override Drawer/Modal + Audit Viewer
  const [entitlementCatalog, setEntitlementCatalog] = useState<EntitlementCatalogResponse | null>(null);
  const [entitlementTenant, setEntitlementTenant] = useState<AdminTenantRow | null>(null);
  const [entitlementSnap, setEntitlementSnap] = useState<
    (EntitlementSnapshot & { recent_audit_logs?: PlatformAuditLogItem[] }) | null
  >(null);
  const [entitlementForm, setEntitlementForm] = useState<{
    subscription_tier: SubscriptionTier;
    subscription_status: 'TRIAL' | 'ACTIVE' | 'SUSPENDED';
    billing_currency: 'USD' | 'SAR' | 'YER';
    custom_monthly_price: string;
    clear_custom_monthly_price: boolean;
    grace_ends_at: string;
    clear_grace_ends_at: boolean;
    reset_to_tier_defaults: boolean;
    quota_overrides: {
      max_halls: string;
      max_staff_users: string;
      max_monthly_bookings: string;
      monthly_whatsapp_quota: string;
    };
    feature_overrides: Record<string, '' | 'true' | 'false'>;
    reason: string;
  }>({
    subscription_tier: 'PRO',
    subscription_status: 'ACTIVE',
    billing_currency: 'USD',
    custom_monthly_price: '',
    clear_custom_monthly_price: false,
    grace_ends_at: '',
    clear_grace_ends_at: false,
    reset_to_tier_defaults: false,
    quota_overrides: {
      max_halls: '',
      max_staff_users: '',
      max_monthly_bookings: '',
      monthly_whatsapp_quota: '',
    },
    feature_overrides: {},
    reason: '',
  });
  const [auditLogs, setAuditLogs] = useState<PlatformAuditLogItem[]>([]);
  const [auditTenantFilter, setAuditTenantFilter] = useState<string>('ALL');
  const [auditActionFilter, setAuditActionFilter] = useState<string>('');

  const loadAuditLogs = useCallback(async () => {
    if (!getAccessToken(null, 'PLATFORM')) return;
    try {
      const qs = new URLSearchParams({ limit: '100' });
      if (auditTenantFilter && auditTenantFilter !== 'ALL') qs.set('tenant_id', auditTenantFilter);
      if (auditActionFilter.trim()) qs.set('action', auditActionFilter.trim().toUpperCase());
      const res = await apiFetch<{ items: PlatformAuditLogItem[] }>(
        `/api/v1/admin/audit-logs?${qs.toString()}`,
        { realmOverride: 'PLATFORM' }
      );
      setAuditLogs(res.items || []);
    } catch {
      // ignore if temporarily unavailable
    }
  }, [auditActionFilter, auditTenantFilter]);

  useEffect(() => {
    if (activeTab === 'AUDIT_LOGS') {
      void loadAuditLogs();
    }
  }, [activeTab, loadAuditLogs]);

  const openEntitlementModal = (tenantRow: AdminTenantRow) =>
    runLocked(`entitlements-open:${tenantRow.id}`, async () => {
      setError(null);
      try {
        const [catalog, snap] = await Promise.all([
          entitlementCatalog
            ? Promise.resolve(entitlementCatalog)
            : apiFetch<EntitlementCatalogResponse>('/api/v1/admin/entitlements/catalog', { realmOverride: 'PLATFORM' }),
          apiFetch<EntitlementSnapshot & { recent_audit_logs?: PlatformAuditLogItem[] }>(
            `/api/v1/admin/tenants/${tenantRow.id}/entitlements`,
            { realmOverride: 'PLATFORM' }
          ),
        ]);
        setEntitlementCatalog(catalog);
        setEntitlementTenant(tenantRow);
        setEntitlementSnap(snap);

        const featMap: Record<string, '' | 'true' | 'false'> = {};
        for (const key of Object.keys(catalog.feature_descriptions || {})) {
          const ov = snap.feature_overrides?.[key];
          featMap[key] = ov === true ? 'true' : ov === false ? 'false' : '';
        }

        setEntitlementForm({
          subscription_tier: (snap.subscription_tier as SubscriptionTier) || tenantRow.subscription_tier,
          subscription_status:
            snap.subscription_status === 'TRIAL' || snap.subscription_status === 'SUSPENDED'
              ? snap.subscription_status
              : 'ACTIVE',
          billing_currency:
            snap.billing_currency === 'SAR' || snap.billing_currency === 'YER' ? snap.billing_currency : 'USD',
          custom_monthly_price: snap.custom_monthly_price != null ? String(snap.custom_monthly_price) : '',
          clear_custom_monthly_price: false,
          grace_ends_at: snap.grace_ends_at ? snap.grace_ends_at.slice(0, 10) : '',
          clear_grace_ends_at: false,
          reset_to_tier_defaults: false,
          quota_overrides: {
            max_halls: snap.quota_overrides?.max_halls != null ? String(snap.quota_overrides.max_halls) : '',
            max_staff_users:
              snap.quota_overrides?.max_staff_users != null ? String(snap.quota_overrides.max_staff_users) : '',
            max_monthly_bookings:
              snap.quota_overrides?.max_monthly_bookings != null
                ? String(snap.quota_overrides.max_monthly_bookings)
                : '',
            monthly_whatsapp_quota:
              snap.quota_overrides?.monthly_whatsapp_quota != null
                ? String(snap.quota_overrides.monthly_whatsapp_quota)
                : '',
          },
          feature_overrides: featMap,
          reason: '',
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر تحميل الحصص والصلاحيات', 'Failed to load tenant entitlements'));
      }
    });

  const saveEntitlementOverrides = (e: React.FormEvent) => {
    e.preventDefault();
    if (!entitlementTenant) return;
    if (entitlementForm.reason.trim().length < 5) {
      setError(tr('يجب إدخال سبب واضح لا يقل عن 5 أحرف لتوثيق التعديل في السجل.', 'Please enter a reason (min 5 chars) for audit logging.'));
      return;
    }
    return runLocked(`entitlements-save:${entitlementTenant.id}`, async () => {
      setError(null);
      try {
        const parseOptInt = (raw: string): number | null => {
          const clean = raw.trim();
          if (!clean) return null;
          const n = Number.parseInt(clean, 10);
          return Number.isFinite(n) && n >= 0 ? n : null;
        };
        const featOverridesPayload: Record<string, boolean | null> = {};
        for (const [k, v] of Object.entries(entitlementForm.feature_overrides)) {
          featOverridesPayload[k] = v === 'true' ? true : v === 'false' ? false : null;
        }
        const priceNum = entitlementForm.custom_monthly_price.trim()
          ? Number(entitlementForm.custom_monthly_price)
          : null;

        await apiFetch(`/api/v1/admin/tenants/${entitlementTenant.id}/entitlements`, {
          method: 'PUT',
          realmOverride: 'PLATFORM',
          body: {
            subscription_tier: entitlementForm.subscription_tier,
            subscription_status: entitlementForm.subscription_status,
            billing_currency: entitlementForm.billing_currency,
            reset_to_tier_defaults: entitlementForm.reset_to_tier_defaults,
            clear_custom_monthly_price: entitlementForm.clear_custom_monthly_price,
            custom_monthly_price:
              !entitlementForm.clear_custom_monthly_price && priceNum != null && Number.isFinite(priceNum)
                ? priceNum
                : undefined,
            clear_grace_ends_at: entitlementForm.clear_grace_ends_at,
            grace_ends_at:
              !entitlementForm.clear_grace_ends_at && entitlementForm.grace_ends_at.trim()
                ? `${entitlementForm.grace_ends_at.trim()}T23:59:59Z`
                : undefined,
            quota_overrides: {
              max_halls: parseOptInt(entitlementForm.quota_overrides.max_halls),
              max_staff_users: parseOptInt(entitlementForm.quota_overrides.max_staff_users),
              max_monthly_bookings: parseOptInt(entitlementForm.quota_overrides.max_monthly_bookings),
              monthly_whatsapp_quota: parseOptInt(entitlementForm.quota_overrides.monthly_whatsapp_quota),
            },
            feature_overrides: featOverridesPayload,
            reason: entitlementForm.reason.trim(),
          },
        });
        setNotice(tr(`تم حفظ الحصص والاستثناءات لمنشأة /${entitlementTenant.slug} وتوثيقها في السجل.`, `Saved entitlement overrides for /${entitlementTenant.slug}.`));
        setEntitlementTenant(null);
        setEntitlementSnap(null);
        await load();
        if (activeTab === 'AUDIT_LOGS') await loadAuditLogs();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('فشل حفظ الاستثناءات', 'Failed to update entitlements'));
      }
    });
  };

  const load = useCallback(async () => {
    if (!getAccessToken(null, 'PLATFORM')) {
      setError('Super-admin access required');
      return;
    }
    try {
      const [res, govs, usrs, pms, pinvs, pComms, pLogs] = await Promise.all([
        apiFetch<{ kpis?: AdminKpis; tenants: AdminTenantRow[] } | AdminTenantRow[]>('/api/v1/admin/tenants'),
        apiFetch<AdminGovRow[]>('/api/v1/governance/change-requests').catch(() => [] as AdminGovRow[]),
        apiFetch<AdminUserRow[]>('/api/v1/admin/users').catch(() => [] as AdminUserRow[]),
        apiFetch<PaymentMethodRecord[]>('/api/v1/admin/payment-methods').catch(() => [] as PaymentMethodRecord[]),
        apiFetch<PlatformInvoiceRecord[]>('/api/v1/admin/billing/invoices').catch(() => [] as PlatformInvoiceRecord[]),
        apiFetch<CommunicationSettingsRecord>('/api/v1/admin/communications/settings').catch(() => null),
        apiFetch<{ summary: CommunicationLogsSummary; items: CommunicationLogItem[] }>(
          `/api/v1/admin/communications/logs?scope=${platLogScope}&channel=${platLogChannel}&limit=80`
        ).catch(() => null),
      ]);
      if (Array.isArray(res)) {
        setTenants(res);
      } else {
        setTenants(res.tenants || []);
        if (res.kpis) setKpis(res.kpis);
      }
      setGovRequests(govs);
      setAdminUsers(usrs);
      setPlatformMethods(pms);
      setPlatformInvoices(pinvs);
      if (pComms) setPlatCommsCfg(pComms);
      if (pLogs) {
        setPlatCommsLogs(pLogs.items || []);
        setPlatCommsSummary(pLogs.summary || null);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Super-admin access required');
    }
  }, [platLogChannel, platLogScope]);

  const savePlatformComms = (e: React.FormEvent) => {
    e.preventDefault();
    if (!platCommsCfg) return;
    return runLocked('save-plat-comms', async () => {
      try {
        const updated = await apiFetch<CommunicationSettingsRecord>('/api/v1/admin/communications/settings', {
          method: 'PUT',
          body: {
            whatsapp_enabled: platCommsCfg.whatsapp_enabled,
            sms_enabled: platCommsCfg.sms_enabled,
            email_enabled: platCommsCfg.email_enabled,
            in_app_enabled: platCommsCfg.in_app_enabled,
            whatsapp_provider: platCommsCfg.whatsapp_provider,
            whatsapp_sender_number: platCommsCfg.whatsapp_sender_number,
            whatsapp_phone_number_id: platCommsCfg.whatsapp_phone_number_id,
            whatsapp_business_account_id: platCommsCfg.whatsapp_business_account_id,
            whatsapp_api_url: platCommsCfg.whatsapp_api_url,
            ...(platWaTokInput.trim() ? { whatsapp_access_token: platWaTokInput.trim() } : {}),
            sms_provider: platCommsCfg.sms_provider,
            sms_sender_id: platCommsCfg.sms_sender_id,
            sms_api_url: platCommsCfg.sms_api_url,
            ...(platSmsKeyInput.trim() ? { sms_api_key: platSmsKeyInput.trim() } : {}),
            email_provider: platCommsCfg.email_provider,
            email_from_address: platCommsCfg.email_from_address,
            email_from_name_ar: platCommsCfg.email_from_name_ar,
            email_from_name_en: platCommsCfg.email_from_name_en,
            smtp_host: platCommsCfg.smtp_host,
            smtp_port: Number(platCommsCfg.smtp_port) || 587,
            smtp_username: platCommsCfg.smtp_username,
            smtp_use_tls: platCommsCfg.smtp_use_tls,
            ...(platSmtpPassInput.trim() ? { smtp_password: platSmtpPassInput.trim() } : {}),
            signature_ar: platCommsCfg.signature_ar,
            signature_en: platCommsCfg.signature_en,
          },
        });
        setPlatCommsCfg(updated);
        setPlatWaTokInput('');
        setPlatSmsKeyInput('');
        setPlatSmtpPassInput('');
        setNotice(tr('تم حفظ إعدادات بوابات التواصل لمنصة EventLedger.', 'Platform communication gateway settings saved.'));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to save platform communications settings');
      }
    });
  };

  const sendPlatformTest = (e: React.FormEvent) => {
    e.preventDefault();
    return runLocked('plat-test-send', async () => {
      try {
        const res = await apiFetch<CommunicationLogItem>('/api/v1/admin/communications/test-send', {
          method: 'POST',
          body: { ...platTestForm, locale },
        });
        setNotice(tr(`اختبار المنصة (${res.channel}): ${res.delivery_status}`, `Platform test (${res.channel}): ${res.delivery_status}`));
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Platform test dispatch failed');
      }
    });
  };

  const retryPlatformLog = (logId: string) =>
    runLocked(`plat-retry:${logId}`, async () => {
      try {
        const res = await apiFetch<CommunicationLogItem>(`/api/v1/admin/communications/logs/${logId}/retry`, { method: 'POST' });
        setNotice(tr(`إعادة إرسال السجل: ${res.delivery_status}`, `Log retry result: ${res.delivery_status}`));
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Retry failed');
      }
    });

  const savePlatformMethod = (e: React.FormEvent) => {
    e.preventDefault();
    return runLocked('save-platform-pm', async () => {
      try {
        const body = {
          ...(editingPmId ? {} : { code: pmForm.code.trim().toUpperCase() }),
          provider_type: pmForm.provider_type,
          label_ar: pmForm.label_ar.trim(),
          label_en: pmForm.label_en.trim(),
          account_holder_name: pmForm.account_holder_name.trim() || null,
          account_number: pmForm.account_number.trim() || null,
          iban: pmForm.iban.trim() || null,
          merchant_code: pmForm.merchant_code.trim() || null,
          currency: pmForm.currency.trim().toUpperCase() || 'USD',
          instructions_ar: pmForm.instructions_ar.trim() || null,
          instructions_en: pmForm.instructions_en.trim() || null,
          is_active: pmForm.is_active,
          sort_order: Number(pmForm.sort_order) || 0,
        };
        if (editingPmId) {
          await apiFetch(`/api/v1/admin/payment-methods/${editingPmId}`, { method: 'PATCH', body });
          setNotice(tr('تم تحديث وسيلة الدفع للمنصة.', 'Platform payment method updated.'));
        } else {
          await apiFetch('/api/v1/admin/payment-methods', { method: 'POST', body });
          setNotice(tr('تمت إضافة وسيلة الدفع للمنصة.', 'Platform payment method created.'));
        }
        setEditingPmId(null);
        setPmForm({
          code: '',
          provider_type: 'BANK_ACCOUNT',
          label_ar: '',
          label_en: '',
          account_holder_name: 'EventLedger Platform Services',
          account_number: '',
          iban: '',
          merchant_code: '',
          currency: 'USD',
          instructions_ar: '',
          instructions_en: '',
          is_active: true,
          sort_order: String(platformMethods.length + 1),
        });
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to save platform payment method');
      }
    });
  };

  const deletePlatformMethod = (id: string) =>
    runLocked(`pm-del:${id}`, async () => {
      try {
        await apiFetch(`/api/v1/admin/payment-methods/${id}`, { method: 'DELETE' });
        setNotice(tr('تم حذف وسيلة دفع المنصة.', 'Platform payment method deleted.'));
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to delete payment method');
      }
    });

  const issuePlatformInvoice = (e: React.FormEvent) => {
    e.preventDefault();
    if (!invForm.tenant_id) return;
    return runLocked('issue-platform-inv', async () => {
      try {
        await apiFetch('/api/v1/admin/billing/invoices', {
          method: 'POST',
          body: {
            tenant_id: invForm.tenant_id,
            subscription_tier: invForm.subscription_tier,
            billing_cycle: invForm.billing_cycle,
            amount: Number(invForm.amount) || 199,
            currency: invForm.currency.trim().toUpperCase() || 'USD',
            payment_method_code: invForm.payment_method_code || null,
            notes: invForm.notes.trim() || null,
          },
        });
        setNotice(tr('تم إصدار فاتورة اشتراك منصة جديدة للمنشأة.', 'Platform SaaS invoice issued.'));
        setInvForm((p) => ({ ...p, notes: '' }));
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to issue platform invoice');
      }
    });
  };

  const updatePlatformInvoiceStatus = (id: string, status: string) =>
    runLocked(`inv-st:${id}`, async () => {
      try {
        await apiFetch(`/api/v1/admin/billing/invoices/${id}`, {
          method: 'PATCH',
          body: { status },
        });
        setNotice(tr(`تم تحديث حالة فاتورة المنصة إلى ${status}`, `Platform invoice updated to ${status}`));
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to update platform invoice');
      }
    });

  useEffect(() => {
    load();
  }, [load]);

  const patchTenant = async (tenantId: string, payload: Record<string, unknown>, successMsg: string) => {
    await runLocked(`tenant:${tenantId}`, async () => {
      try {
        await apiFetch(`/api/v1/admin/tenants/${tenantId}`, {
          method: 'PATCH',
          body: payload,
        });
        setNotice(successMsg);
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Update failed');
      }
    });
  };

  const openEditor = (r: AdminTenantRow) => {
    setEditTenant(r);
    setEditForm({
      name: r.name,
      slug: r.slug,
      currency: r.currency || 'USD',
      tax_rate: r.tax_rate ?? 5,
      subscription_tier: r.subscription_tier,
      max_halls: r.max_halls ?? 1,
      whatsapp_monthly_quota: r.whatsapp_monthly_quota ?? r.monthly_whatsapp_quota ?? 2000,
      custom_domain: r.custom_domain || '',
      custom_domain_verified: r.custom_domain_verified,
    });
  };

  const saveEditor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTenant) return;
    await patchTenant(
      editTenant.id,
      {
        name: editForm.name.trim(),
        slug: editForm.slug.trim(),
        currency: editForm.currency.trim().toUpperCase(),
        tax_rate: Number(editForm.tax_rate),
        subscription_tier: editForm.subscription_tier,
        max_halls: Number(editForm.max_halls),
        whatsapp_monthly_quota: Number(editForm.whatsapp_monthly_quota),
        custom_domain: editForm.custom_domain.trim(),
        custom_domain_verified: editForm.custom_domain_verified,
      },
      tr(`تم تحديث إعدادات ${editTenant.slug}`, `Updated settings for ${editTenant.slug}`)
    );
    setEditTenant(null);
  };

  const resolveGov = async (id: string, decision: 'APPROVED' | 'REJECTED' | 'RETURNED_FOR_AMENDMENT') => {
    await runLocked(`gov:${id}`, async () => {
      try {
        await apiFetch(`/api/v1/governance/change-requests/${id}/resolve`, {
          method: 'POST',
          body: { decision, remarks: govRemarksMap[id]?.trim() || null },
        });
        setNotice(tr(`تم تنفيذ قرار المنصة (${decision})`, `Platform governance decision: ${decision}`));
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Governance resolution failed');
      }
    });
  };

  const toggleAdminUserActive = async (u: AdminUserRow) => {
    await runLocked(`user:${u.id}`, async () => {
      try {
        await apiFetch(`/api/v1/admin/users/${u.id}`, {
          method: 'PATCH',
          body: { is_active: !u.is_active },
        });
        setNotice(u.is_active ? tr(`تم تعليق ${u.full_name}`, `Suspended ${u.full_name}`) : tr(`تم تفعيل ${u.full_name}`, `Activated ${u.full_name}`));
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to update user status');
      }
    });
  };

  const toggleAdminUser2fa = async (u: AdminUserRow) => {
    await runLocked(`user-2fa:${u.id}`, async () => {
      try {
        const nextVal = !Boolean(u.is_2fa_enabled);
        await apiFetch(`/api/v1/admin/users/${u.id}`, {
          method: 'PATCH',
          body: { is_2fa_enabled: nextVal },
        });
        setNotice(
          nextVal
            ? tr(`تم تفعيل التحقق الثنائي عبر واتساب (2FA) لحساب ${u.full_name}`, `Enabled WhatsApp 2FA for ${u.full_name}`)
            : tr(`تم إيقاف التحقق الثنائي (2FA) لحساب ${u.full_name}`, `Disabled 2FA for ${u.full_name}`)
        );
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to toggle WhatsApp 2FA');
      }
    });
  };

  const submitCreateAdminUser = async (e: React.FormEvent) => {
    e.preventDefault();
    const phoneCheck = validatePhoneClient(newUserForm.phone, locale);
    if (!phoneCheck.valid) {
      setError(phoneCheck.error || tr('رقم الجوال غير صالح', 'Invalid phone number'));
      return;
    }
    await runLocked('create-admin-user', async () => {
      try {
        await apiFetch('/api/v1/admin/users', {
          method: 'POST',
          body: {
            tenant_id: newUserForm.user_type === 'SUPER_ADMIN' ? null : newUserForm.tenant_id || null,
            user_type: newUserForm.user_type,
            full_name: newUserForm.full_name.trim(),
            phone: phoneCheck.normalized,
            email: newUserForm.email.trim() || null,
            password: newUserForm.password,
            staff_role: newUserForm.user_type === 'INTERNAL_STAFF' ? newUserForm.staff_role : null,
            custom_role_title: newUserForm.staff_role === 'OTHER' ? newUserForm.custom_role_title.trim() || null : null,
          },
        });
        setNotice(tr('تم إنشاء حساب المستخدم بنجاح', 'Platform/Tenant user created'));
        setCreateUserOpen(false);
        setNewUserForm({
          tenant_id: '',
          user_type: 'INTERNAL_STAFF',
          full_name: '',
          phone: '',
          email: '',
          password: '',
          staff_role: 'ADMIN',
          custom_role_title: '',
        });
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to create user');
      }
    });
  };

  const openAdminUserEdit = (u: AdminUserRow) => {
    setEditingUserTarget(u);
    setEditUserForm({
      full_name: u.full_name,
      phone: u.phone || '',
      email: u.email || '',
      staff_role: (u.staff_role || 'ADMIN') as StaffRole,
      custom_role_title: u.custom_role_title || '',
      max_discount_percent: String(u.max_discount_percent ?? 0),
      is_2fa_enabled: Boolean(u.is_2fa_enabled),
      is_active: Boolean(u.is_active),
    });
  };

  const submitEditAdminUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUserTarget) return;
    const phoneCheck = validatePhoneClient(editUserForm.phone, locale);
    if (!phoneCheck.valid) {
      setError(phoneCheck.error || tr('رقم الجوال غير صالح', 'Invalid phone number'));
      return;
    }
    await runLocked(`edit-admin-user:${editingUserTarget.id}`, async () => {
      try {
        await apiFetch(`/api/v1/admin/users/${editingUserTarget.id}`, {
          method: 'PATCH',
          body: {
            full_name: editUserForm.full_name.trim(),
            phone: phoneCheck.normalized,
            email: editUserForm.email.trim() || null,
            is_2fa_enabled: editUserForm.is_2fa_enabled,
            is_active: editUserForm.is_active,
            ...(editingUserTarget.user_type === 'INTERNAL_STAFF'
              ? {
                  staff_role: editUserForm.staff_role,
                  custom_role_title: editUserForm.staff_role === 'OTHER' ? editUserForm.custom_role_title.trim() || null : null,
                  max_discount_percent: clampNumber(editUserForm.max_discount_percent || 0, 0, 100),
                }
              : {}),
          },
        });
        setNotice(tr(`تم تحديث بيانات المستخدم (${editUserForm.full_name}) بنجاح`, `Updated user (${editUserForm.full_name})`));
        setEditingUserTarget(null);
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : tr('تعذر تحديث بيانات المستخدم', 'Failed to update user'));
      }
    });
  };

  const submitResetAdminUserPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetUserTarget || userNewPassword.length < 8) return;
    await runLocked(`reset-user:${resetUserTarget.id}`, async () => {
      try {
        await apiFetch(`/api/v1/admin/users/${resetUserTarget.id}/reset-password`, {
          method: 'POST',
          body: { new_password: userNewPassword },
        });
        setNotice(tr(`تم تعيين كلمة مرور جديدة للمستخدم ${resetUserTarget.full_name}`, `Reset password for ${resetUserTarget.full_name}`));
        setResetUserTarget(null);
        setUserNewPassword('');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to reset user password');
      }
    });
  };

  const submitOwnerPasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTenant || ownerNewPassword.length < 8) return;
    await runLocked(`reset-owner:${resetTenant.id}`, async () => {
      try {
        await apiFetch(`/api/v1/admin/tenants/${resetTenant.id}/reset-owner-password`, {
          method: 'POST',
          body: { new_password: ownerNewPassword },
        });
        setNotice(tr(`تم تعيين كلمة مرور جديدة لمالك ${resetTenant.slug}`, `Reset owner password for ${resetTenant.slug}`));
        setResetTenant(null);
        setOwnerNewPassword('');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Password reset failed');
      }
    });
  };

  const filteredTenants = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tenants.filter((t) => {
      if (planFilter !== 'ALL' && t.subscription_tier !== planFilter) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.slug.toLowerCase().includes(q) ||
        (t.custom_domain || '').toLowerCase().includes(q) ||
        (t.owner_email || '').toLowerCase().includes(q) ||
        (t.owner_name || '').toLowerCase().includes(q)
      );
    });
  }, [planFilter, searchQuery, tenants]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return adminUsers.filter((u) => {
      if (userTenantFilter === 'PLATFORM' && u.tenant_id !== null) return false;
      if (userTenantFilter !== 'ALL' && userTenantFilter !== 'PLATFORM' && u.tenant_id !== userTenantFilter) return false;
      if (!q) return true;
      return (
        u.full_name.toLowerCase().includes(q) ||
        u.phone.toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q) ||
        (u.tenant_slug || '').toLowerCase().includes(q)
      );
    });
  }, [adminUsers, userSearch, userTenantFilter]);

  const activeCount = kpis?.active_tenants ?? tenants.filter((t) => t.is_active).length;
  const totalGmv = kpis?.total_gmv ?? tenants.reduce((acc, t) => acc + (t.total_gmv || 0), 0);
  const totalEvents = kpis?.total_events ?? tenants.reduce((acc, t) => acc + (t.events_count || 0), 0);
  const verifiedDomains = tenants.filter((t) => Boolean(t.custom_domain && t.custom_domain_verified)).length;

  return (
    <div dir={isRtl ? 'rtl' : 'ltr'} className="min-h-screen w-full max-w-full min-w-0 overflow-x-clip bg-slate-50 pb-16 dark:bg-slate-950">
      <AppHeader locale={locale} title={tr('إدارة المنصة (Super Admin)', 'Platform Super Admin')} />
      <main className="mx-auto max-w-7xl min-w-0 space-y-6 px-4 py-8 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-start">
            <SpotlightHeading as="h1" className="text-start text-2xl">
              {tr('لوحة تحكم مدير المنصة والمستأجرين', 'Platform Super-Admin Console')}
            </SpotlightHeading>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              {tr(
                'إدارة المنشآت المشتركة، الباقات، الحصص، نطاقات CNAME، وحسابات الملاك.',
                'Manage tenant activation, subscription tiers, quotas, custom CNAME domains, and owner passwords.'
              )}
            </p>
          </div>
          <Link
            href={`/${locale}`}
            className="min-h-[40px] rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700 dark:text-slate-200"
          >
            {tr('صفحة المنصة الرئيسية', 'SaaS Home')}
          </Link>
        </div>

        {/* Platform 4-KPI Strip */}
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <SpotlightCard className="space-y-1 text-start">
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <Building2 className="h-4 w-4 text-[var(--brand-primary,#D4AF37)]" />
              <span>{tr('المنشآت النشطة', 'Active Tenants')}</span>
            </div>
            <div className="font-mono text-2xl font-extrabold">
              {activeCount} / {kpis?.total_tenants ?? tenants.length}
            </div>
          </SpotlightCard>

          <SpotlightCard className="space-y-1 text-start">
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <TrendingUp className="h-4 w-4 text-emerald-500" />
              <span>{tr('إجمالي GMV المنصة', 'Platform GMV')}</span>
            </div>
            <div className="font-mono text-2xl font-extrabold">{totalGmv.toLocaleString()}</div>
          </SpotlightCard>

          <SpotlightCard className="space-y-1 text-start">
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <CheckCircle2 className="h-4 w-4 text-sky-500" />
              <span>{tr('إجمالي الفعاليات', 'Total Events')}</span>
            </div>
            <div className="font-mono text-2xl font-extrabold">{totalEvents}</div>
          </SpotlightCard>

          <SpotlightCard className="space-y-1 text-start">
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <Globe className="h-4 w-4 text-amber-500" />
              <span>{tr('نطاقات CNAME الموثقة', 'Verified CNAMEs')}</span>
            </div>
            <div className="font-mono text-2xl font-extrabold">{verifiedDomains}</div>
          </SpotlightCard>
        </div>

        {notice && (
          <SpotlightCard className="border-emerald-500/40 bg-emerald-500/10 py-3 text-start text-xs text-emerald-600 dark:text-emerald-300">
            <div className="flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1 break-words">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} aria-label={tr('إغلاق', 'Dismiss')} className="shrink-0 p-0.5 opacity-70 hover:opacity-100">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </SpotlightCard>
        )}

        {error && (
          <SpotlightCard role="alert" className="border-rose-500/40 bg-rose-500/10 py-3 text-start text-xs text-rose-500 dark:text-rose-300">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span className="min-w-0 break-words">{error}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Link href={`/${locale}/staff-login`} className="rounded-lg bg-rose-500 px-3 py-1.5 font-bold text-white">
                  {tr('تسجيل دخول مدير المنصة', 'Sign in as Super Admin')}
                </Link>
                <button type="button" onClick={() => setError(null)} aria-label={tr('إغلاق', 'Dismiss')} className="rounded p-1 opacity-70 hover:opacity-100">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </SpotlightCard>
        )}

        <div className="flex gap-5 overflow-x-auto border-b border-slate-200 dark:border-slate-800" role="tablist">
          {([
            { id: 'TENANTS', labelAr: 'دليل المنشآت', labelEn: 'Registered Venues' },
            { id: 'GOVERNANCE', labelAr: 'اعتمادات المنصة', labelEn: 'Platform Governance' },
            { id: 'USERS', labelAr: 'مستخدمو المنصة والمستأجرون', labelEn: 'Cross-Tenant Users' },
            { id: 'PAYMENTS', labelAr: 'طرق دفع وفوترة المنصة', labelEn: 'Platform Payments & Billing' },
            { id: 'COMMUNICATIONS', labelAr: 'بوابات التواصل والسجلات', labelEn: 'Platform Comms & Logs' },
            { id: 'BACKUPS', labelAr: 'النسخ الاحتياطي والتعافي', labelEn: 'Backups & Disaster Recovery' },
            { id: 'AUDIT_LOGS', labelAr: 'سجل التدقيق السيادي', labelEn: 'Platform Audit Logs' },
            { id: 'PROFILE', labelAr: 'ملفي الشخصي والأمان', labelEn: 'My Profile & Security' },
          ] as { id: AdminTab; labelAr: string; labelEn: string }[]).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`-mb-px whitespace-nowrap border-b-2 px-1 py-3 text-xs transition ${
                  active
                    ? 'border-[var(--brand-primary,#D4AF37)] font-bold text-slate-900 dark:text-white'
                    : 'border-transparent font-medium text-slate-500 hover:text-[var(--brand-primary,#D4AF37)]'
                }`}
              >
                {isRtl ? tab.labelAr : tab.labelEn}
              </button>
            );
          })}
        </div>

        {activeTab === 'BACKUPS' && (
          <BackupRestoreManagerPanel locale={locale} mode="PLATFORM" />
        )}

        {activeTab === 'PROFILE' && (
          <UserProfileSettingsPanel locale={locale} />
        )}

        {activeTab === 'PAYMENTS' && (
          <div className="space-y-6 text-start">
            <SpotlightCard className="space-y-4">
              <SpotlightHeading as="h2" className="flex items-center gap-2 text-lg">
                <Landmark className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
                <span>{tr('حسابات وطرق الدفع الرسمية لمنصة إيفنت ليدجر', 'EventLedger Platform Payment Methods')}</span>
              </SpotlightHeading>

              <form onSubmit={savePlatformMethod} className="space-y-3 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800">
                <div className="grid gap-3 md:grid-cols-4">
                  <input
                    required
                    dir="ltr"
                    disabled={Boolean(editingPmId)}
                    value={pmForm.code}
                    onChange={(e) => setPmForm({ ...pmForm, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '') })}
                    placeholder={tr('الرمز (EL_KURAIMI_BANK)', 'Code (EL_KURAIMI_BANK)')}
                    className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                  />
                  <select
                    value={pmForm.provider_type}
                    onChange={(e) => setPmForm({ ...pmForm, provider_type: e.target.value })}
                    className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="BANK_ACCOUNT">{tr('حساب بنكي', 'Bank Account')}</option>
                    <option value="DIGITAL_WALLET">{tr('محفظة رقمية', 'Digital Wallet')}</option>
                    <option value="CUSTOM">{tr('بوابة / قناة مخصصة', 'Custom Channel')}</option>
                  </select>
                  <input
                    required
                    value={pmForm.label_ar}
                    onChange={(e) => setPmForm({ ...pmForm, label_ar: e.target.value })}
                    placeholder={tr('الاسم بالعربية', 'Arabic Label')}
                    className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    required
                    dir="ltr"
                    value={pmForm.label_en}
                    onChange={(e) => setPmForm({ ...pmForm, label_en: e.target.value })}
                    placeholder="English Label"
                    className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div className="grid gap-3 md:grid-cols-5">
                  <input
                    value={pmForm.account_holder_name}
                    onChange={(e) => setPmForm({ ...pmForm, account_holder_name: e.target.value })}
                    placeholder={tr('اسم المستفيد', 'Account Holder')}
                    className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    dir="ltr"
                    value={pmForm.account_number}
                    onChange={(e) => setPmForm({ ...pmForm, account_number: e.target.value })}
                    placeholder={tr('رقم الحساب / المحفظة', 'Account / Wallet #')}
                    className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    dir="ltr"
                    value={pmForm.iban}
                    onChange={(e) => setPmForm({ ...pmForm, iban: e.target.value })}
                    placeholder="IBAN (optional)"
                    className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    dir="ltr"
                    value={pmForm.merchant_code}
                    onChange={(e) => setPmForm({ ...pmForm, merchant_code: e.target.value })}
                    placeholder="Merchant Code"
                    className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    dir="ltr"
                    value={pmForm.currency}
                    onChange={(e) => setPmForm({ ...pmForm, currency: e.target.value.toUpperCase() })}
                    placeholder="USD / SAR / YER"
                    className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <input
                    value={pmForm.instructions_ar}
                    onChange={(e) => setPmForm({ ...pmForm, instructions_ar: e.target.value })}
                    placeholder={tr('تعليمات التحويل للمنشآت (عربي)', 'SaaS Payment Instructions (AR)')}
                    className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    dir="ltr"
                    value={pmForm.instructions_en}
                    onChange={(e) => setPmForm({ ...pmForm, instructions_en: e.target.value })}
                    placeholder="SaaS Payment Instructions (EN)"
                    className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 font-semibold">
                    <input
                      type="checkbox"
                      checked={pmForm.is_active}
                      onChange={(e) => setPmForm({ ...pmForm, is_active: e.target.checked })}
                    />
                    <span>{tr('تظهر في صفحة التسجيل والفوترة', 'Active on Onboarding & SaaS Billing')}</span>
                  </label>
                  <div className="flex gap-2">
                    {editingPmId && (
                      <button
                        type="button"
                        onClick={() => setEditingPmId(null)}
                        className="min-h-[36px] rounded-lg border border-slate-300 px-3 dark:border-slate-700"
                      >
                        {tr('إلغاء', 'Cancel')}
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={isBusy('save-platform-pm')}
                      className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 font-bold text-slate-950 disabled:opacity-50"
                    >
                      {isBusy('save-platform-pm') ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                      <span>{editingPmId ? tr('تحديث', 'Update') : tr('إضافة وسيلة دفع للمنصة', 'Add Platform Method')}</span>
                    </button>
                  </div>
                </div>
              </form>

              <ResponsiveDataList
                data={platformMethods}
                locale={locale}
                mobileCardHeader={(pm) => `${isRtl ? pm.label_ar : pm.label_en} (${pm.code})`}
                columns={[
                  {
                    key: 'label',
                    headerAr: 'الوسيلة',
                    headerEn: 'Method',
                    render: (pm) => (
                      <div className="text-xs">
                        <div className="font-bold">{isRtl ? pm.label_ar : pm.label_en}</div>
                        <div dir="ltr" className="font-mono text-[10px] text-amber-500">
                          {pm.code} · {pm.provider_type} · {pm.currency || 'USD'}
                        </div>
                      </div>
                    ),
                  },
                  {
                    key: 'acct',
                    headerAr: 'الحساب / IBAN',
                    headerEn: 'Account / IBAN',
                    render: (pm) => (
                      <div dir="ltr" className="font-mono text-[11px]">
                        <div>{pm.account_number || '-'}</div>
                        {pm.iban && <div className="text-[10px] text-slate-500">IBAN: {pm.iban}</div>}
                        {pm.merchant_code && <div className="text-[10px] text-slate-500">Merchant: {pm.merchant_code}</div>}
                      </div>
                    ),
                  },
                  {
                    key: 'status',
                    headerAr: 'الحالة',
                    headerEn: 'Status',
                    render: (pm) => (
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${pm.is_active ? 'bg-emerald-500/20 text-emerald-500' : 'bg-slate-500/20 text-slate-400'}`}>
                        {pm.is_active ? tr('نشط', 'Active') : tr('موقف', 'Paused')}
                      </span>
                    ),
                  },
                  {
                    key: 'act',
                    headerAr: 'إجراءات',
                    headerEn: 'Actions',
                    render: (pm) => (
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingPmId(pm.id);
                            setPmForm({
                              code: pm.code,
                              provider_type: pm.provider_type,
                              label_ar: pm.label_ar,
                              label_en: pm.label_en,
                              account_holder_name: pm.account_holder_name || '',
                              account_number: pm.account_number || '',
                              iban: pm.iban || '',
                              merchant_code: pm.merchant_code || '',
                              currency: pm.currency || 'USD',
                              instructions_ar: pm.instructions_ar || '',
                              instructions_en: pm.instructions_en || '',
                              is_active: pm.is_active,
                              sort_order: String(pm.sort_order ?? 1),
                            });
                          }}
                          className="rounded border border-slate-300 p-1 text-sky-500 dark:border-slate-700"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmAdminOp({ type: 'PM_DELETE', pm })}
                          className="rounded border border-rose-500/30 p-1 text-rose-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ),
                  },
                ]}
              />
            </SpotlightCard>

            <SpotlightCard className="space-y-4">
              <SpotlightHeading as="h2" className="flex items-center gap-2 text-lg">
                <Wallet className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
                <span>{tr('فوترة المنصة للمنشآت واعتماد الاشتراكات', 'Platform -> Tenant SaaS Invoices & Billing')}</span>
              </SpotlightHeading>

              <form onSubmit={issuePlatformInvoice} className="grid gap-3 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800 md:grid-cols-6">
                <select
                  required
                  value={invForm.tenant_id}
                  onChange={(e) => setInvForm({ ...invForm, tenant_id: e.target.value })}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">{tr('اختر المنشأة...', 'Select Tenant...')}</option>
                  {tenants.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.slug} — {t.name}
                    </option>
                  ))}
                </select>
                <select
                  value={invForm.subscription_tier}
                  onChange={(e) => setInvForm({ ...invForm, subscription_tier: e.target.value as SubscriptionTier })}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="BASIC">BASIC</option>
                  <option value="PRO">PRO</option>
                  <option value="ENTERPRISE">ENTERPRISE</option>
                </select>
                <input
                  type="number"
                  min={1}
                  step="0.01"
                  required
                  value={invForm.amount}
                  onChange={(e) => setInvForm({ ...invForm, amount: e.target.value })}
                  placeholder={tr('المبلغ', 'Amount')}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
                <input
                  dir="ltr"
                  value={invForm.currency}
                  onChange={(e) => setInvForm({ ...invForm, currency: e.target.value.toUpperCase() })}
                  placeholder="USD"
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
                <input
                  value={invForm.notes}
                  onChange={(e) => setInvForm({ ...invForm, notes: e.target.value })}
                  placeholder={tr('ملاحظة الفاتورة', 'Notes')}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                />
                <button
                  type="submit"
                  disabled={isBusy('issue-platform-inv')}
                  className="min-h-[38px] rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 font-bold text-slate-950 disabled:opacity-50"
                >
                  {tr('إصدار فاتورة اشتراك', 'Issue SaaS Invoice')}
                </button>
              </form>

              <ResponsiveDataList
                data={platformInvoices}
                locale={locale}
                mobileCardHeader={(inv) => `${inv.invoice_number} · /${inv.tenant_slug}`}
                columns={[
                  {
                    key: 'inv',
                    headerAr: 'الفاتورة والمنشأة',
                    headerEn: 'Invoice & Tenant',
                    render: (inv) => (
                      <div className="text-xs">
                        <div dir="ltr" className="font-mono font-bold">{inv.invoice_number}</div>
                        <div className="text-[11px] text-amber-500">/{inv.tenant_slug || '-'} · {inv.subscription_tier}</div>
                      </div>
                    ),
                  },
                  {
                    key: 'amt',
                    headerAr: 'المبلغ والطريقة',
                    headerEn: 'Amount & Method',
                    render: (inv) => (
                      <div className="text-xs">
                        <div dir="ltr" className="font-mono font-bold">{Number(inv.amount).toLocaleString()} {inv.currency}</div>
                        {inv.transfer_reference && (
                          <div dir="ltr" className="font-mono text-[10px] text-slate-500">
                            {inv.payment_method_code}: {inv.transfer_reference}
                          </div>
                        )}
                      </div>
                    ),
                  },
                  {
                    key: 'st',
                    headerAr: 'الحالة',
                    headerEn: 'Status',
                    render: (inv) => (
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                        {inv.status}
                      </span>
                    ),
                  },
                  {
                    key: 'act',
                    headerAr: 'تحكم',
                    headerEn: 'Actions',
                    render: (inv) => (
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            downloadAuthorizedFile(
                              `/api/v1/exports/platform-invoices/${inv.id}/pdf?locale=${locale}`,
                              `${inv.invoice_number}-${locale}.pdf`
                            )
                          }
                          className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-semibold dark:border-slate-700"
                        >
                          <FileDown className="h-3 w-3" />
                          <span>PDF</span>
                        </button>
                        {inv.status !== 'PAID' && (
                          <button
                            type="button"
                            disabled={isBusy(`inv-st:${inv.id}`)}
                            onClick={() => updatePlatformInvoiceStatus(inv.id, 'PAID')}
                            className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white disabled:opacity-50"
                          >
                            {tr('تأكيد السداد', 'Mark Paid')}
                          </button>
                        )}
                        {inv.status !== 'VOIDED' && inv.status !== 'PAID' && (
                          <button
                            type="button"
                            disabled={isBusy(`inv-st:${inv.id}`)}
                            onClick={() => updatePlatformInvoiceStatus(inv.id, 'VOIDED')}
                            className="rounded border border-rose-500/40 px-2 py-1 text-[11px] font-semibold text-rose-500 disabled:opacity-50"
                          >
                            {tr('إلغاء', 'Void')}
                          </button>
                        )}
                      </div>
                    ),
                  },
                ]}
              />
            </SpotlightCard>
          </div>
        )}

        {activeTab === 'COMMUNICATIONS' && (
          <div className="space-y-6 text-start">
            {platCommsCfg && (
              <SpotlightCard className="space-y-4">
                <SpotlightHeading as="h2" className="flex items-center gap-2 text-lg">
                  <MessageSquare className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
                  <span>{tr('بوابات التواصل الرسمية لمنصة EventLedger (WhatsApp · SMS · Email)', 'EventLedger Platform Communication Gateways')}</span>
                </SpotlightHeading>

                <form onSubmit={savePlatformComms} className="space-y-4 text-xs">
                  <div className="grid gap-3 sm:grid-cols-4">
                    {[
                      { k: 'whatsapp_enabled' as const, label: 'WhatsApp' },
                      { k: 'sms_enabled' as const, label: 'SMS' },
                      { k: 'email_enabled' as const, label: 'Email / SMTP' },
                      { k: 'in_app_enabled' as const, label: 'In-App Alerts' },
                    ].map((c) => (
                      <label key={c.k} className="flex items-center justify-between rounded-lg border border-slate-200 p-2.5 font-bold dark:border-slate-800">
                        <span>{c.label}</span>
                        <input
                          type="checkbox"
                          checked={Boolean(platCommsCfg[c.k])}
                          onChange={(e) => setPlatCommsCfg({ ...platCommsCfg, [c.k]: e.target.checked })}
                        />
                      </label>
                    ))}
                  </div>

                  <div className="grid gap-3 md:grid-cols-3">
                    <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                      <div className="font-bold text-emerald-500">{tr('واتساب المنصة', 'Platform WhatsApp')}</div>
                      <input
                        dir="ltr"
                        type="tel"
                        inputMode="tel"
                        maxLength={16}
                        value={platCommsCfg.whatsapp_sender_number}
                        onChange={(e) => setPlatCommsCfg({ ...platCommsCfg, whatsapp_sender_number: sanitizePhoneInput(e.target.value) })}
                        placeholder={tr('رقم واتساب المنصة (+967...)', 'Platform WhatsApp Number')}
                        className="min-h-[36px] w-full rounded-lg border border-slate-300 bg-white px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                      />
                      <input
                        dir="ltr"
                        value={platCommsCfg.whatsapp_phone_number_id}
                        onChange={(e) => setPlatCommsCfg({ ...platCommsCfg, whatsapp_phone_number_id: e.target.value })}
                        placeholder="Meta Phone Number ID"
                        className="min-h-[36px] w-full rounded-lg border border-slate-300 bg-white px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                      />
                      <input
                        type="password"
                        dir="ltr"
                        value={platWaTokInput}
                        onChange={(e) => setPlatWaTokInput(e.target.value)}
                        placeholder={platCommsCfg.has_whatsapp_token ? platCommsCfg.whatsapp_access_token_masked : 'Access Token'}
                        className="min-h-[36px] w-full rounded-lg border border-slate-300 bg-white px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>

                    <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                      <div className="font-bold text-sky-500">{tr('بوابة SMS للمنصة', 'Platform SMS Gateway')}</div>
                      <input
                        dir="ltr"
                        value={platCommsCfg.sms_sender_id}
                        onChange={(e) => setPlatCommsCfg({ ...platCommsCfg, sms_sender_id: e.target.value })}
                        placeholder="Sender ID (EventLedger)"
                        className="min-h-[36px] w-full rounded-lg border border-slate-300 bg-white px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                      />
                      <input
                        dir="ltr"
                        value={platCommsCfg.sms_api_url}
                        onChange={(e) => setPlatCommsCfg({ ...platCommsCfg, sms_api_url: e.target.value })}
                        placeholder="https://sms.provider.example/send"
                        className="min-h-[36px] w-full rounded-lg border border-slate-300 bg-white px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                      />
                      <input
                        type="password"
                        dir="ltr"
                        value={platSmsKeyInput}
                        onChange={(e) => setPlatSmsKeyInput(e.target.value)}
                        placeholder={platCommsCfg.has_sms_api_key ? platCommsCfg.sms_api_key_masked : 'SMS API Key'}
                        className="min-h-[36px] w-full rounded-lg border border-slate-300 bg-white px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>

                    <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                      <div className="flex items-center gap-1 font-bold text-amber-500">
                        <Mail className="h-3.5 w-3.5" />
                        <span>{tr('بريد و SMTP المنصة', 'Platform Email / SMTP')}</span>
                      </div>
                      <input
                        dir="ltr"
                        value={platCommsCfg.email_from_address}
                        onChange={(e) => setPlatCommsCfg({ ...platCommsCfg, email_from_address: e.target.value })}
                        placeholder="noreply@events-ye.services"
                        className="min-h-[36px] w-full rounded-lg border border-slate-300 bg-white px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                      />
                      <div className="grid grid-cols-3 gap-1.5">
                        <input
                          dir="ltr"
                          value={platCommsCfg.smtp_host}
                          onChange={(e) => setPlatCommsCfg({ ...platCommsCfg, smtp_host: e.target.value })}
                          placeholder="SMTP Host"
                          className="col-span-2 min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                        />
                        <input
                          type="number"
                          dir="ltr"
                          value={platCommsCfg.smtp_port}
                          onChange={(e) => setPlatCommsCfg({ ...platCommsCfg, smtp_port: Number(e.target.value) || 587 })}
                          className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                        />
                      </div>
                      <input
                        type="password"
                        dir="ltr"
                        value={platSmtpPassInput}
                        onChange={(e) => setPlatSmtpPassInput(e.target.value)}
                        placeholder={platCommsCfg.has_smtp_password ? platCommsCfg.smtp_password_masked : 'SMTP Password'}
                        className="min-h-[36px] w-full rounded-lg border border-slate-300 bg-white px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={isBusy('save-plat-comms')}
                      className="min-h-[38px] rounded-lg bg-[var(--brand-primary,#D4AF37)] px-5 font-extrabold text-slate-950 disabled:opacity-50"
                    >
                      {tr('حفظ إعدادات بوابات المنصة', 'Save Platform Gateway Settings')}
                    </button>
                  </div>
                </form>
              </SpotlightCard>
            )}

            <SpotlightCard className="space-y-3">
              <SpotlightHeading as="h2" className="flex items-center gap-2 text-lg">
                <Send className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
                <span>{tr('اختبار إرسال المنصة + سجل الإرسال العام', 'Platform Test Dispatch & Cross-Tenant Delivery Logs')}</span>
              </SpotlightHeading>

              <form onSubmit={sendPlatformTest} className="grid gap-2 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800 md:grid-cols-5">
                <select
                  value={platTestForm.channel}
                  onChange={(e) => setPlatTestForm({ ...platTestForm, channel: e.target.value as 'WHATSAPP' | 'SMS' | 'EMAIL' | 'IN_APP' })}
                  className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="WHATSAPP">WhatsApp</option>
                  <option value="SMS">SMS</option>
                  <option value="EMAIL">Email</option>
                  <option value="IN_APP">In-App</option>
                </select>
                <input
                  required
                  dir="ltr"
                  maxLength={platTestForm.channel === 'WHATSAPP' || platTestForm.channel === 'SMS' ? 16 : 160}
                  inputMode={platTestForm.channel === 'WHATSAPP' || platTestForm.channel === 'SMS' ? 'tel' : undefined}
                  value={platTestForm.recipient}
                  onChange={(e) =>
                    setPlatTestForm({
                      ...platTestForm,
                      recipient:
                        platTestForm.channel === 'WHATSAPP' || platTestForm.channel === 'SMS'
                          ? sanitizePhoneInput(e.target.value)
                          : e.target.value,
                    })
                  }
                  placeholder={tr('مستلم الاختبار (+967... أو إيميل)', 'Test recipient phone/email')}
                  className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
                <input
                  value={platTestForm.message}
                  onChange={(e) => setPlatTestForm({ ...platTestForm, message: e.target.value })}
                  placeholder={tr('نص رسالة الاختبار (اختياري)', 'Optional test message')}
                  className="md:col-span-2 min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                />
                <button
                  type="submit"
                  disabled={isBusy('plat-test-send')}
                  className="min-h-[36px] rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 font-bold text-slate-950"
                >
                  {tr('إرسال اختبار', 'Send Test')}
                </button>
              </form>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={platLogScope}
                    onChange={(e) => setPlatLogScope(e.target.value as 'ALL' | 'PLATFORM' | 'TENANT')}
                    className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2 dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="ALL">{tr('كل النطاقات', 'All Scopes')}</option>
                    <option value="PLATFORM">PLATFORM</option>
                    <option value="TENANT">TENANT</option>
                  </select>
                  <select
                    value={platLogChannel}
                    onChange={(e) => setPlatLogChannel(e.target.value)}
                    className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2 dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="ALL">{tr('كل القنوات', 'All Channels')}</option>
                    <option value="WHATSAPP">WHATSAPP</option>
                    <option value="SMS">SMS</option>
                    <option value="EMAIL">EMAIL</option>
                    <option value="IN_APP">IN_APP</option>
                  </select>
                </div>
                {platCommsSummary && (
                  <div dir="ltr" className="font-mono text-[11px] text-slate-500">
                    Total: {platCommsSummary.total} · Sent: {platCommsSummary.sent} · Sim: {platCommsSummary.simulated_fallback} · Failed: {platCommsSummary.failed}
                  </div>
                )}
              </div>

              <ResponsiveDataList
                data={platCommsLogs}
                locale={locale}
                mobileCardHeader={(r) => `${r.scope} · ${r.channel} · ${r.recipient_address || r.title}`}
                columns={[
                  {
                    key: 'sc',
                    headerAr: 'النطاق والمنشأة',
                    headerEn: 'Scope & Tenant',
                    render: (r) => (
                      <div className="text-xs">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                          {r.scope}
                        </span>
                        {r.tenant_slug && <div className="mt-0.5 font-mono text-[10px] text-amber-500">/{r.tenant_slug}</div>}
                      </div>
                    ),
                  },
                  {
                    key: 'rcp',
                    headerAr: 'القناة والمستلم',
                    headerEn: 'Channel & Recipient',
                    render: (r) => (
                      <div className="text-xs">
                        <div dir="ltr" className="font-mono font-bold">{r.channel} → {r.recipient_address || '-'}</div>
                        <div dir="ltr" className="font-mono text-[10px] text-slate-500">From: {r.sender_address || '-'}</div>
                      </div>
                    ),
                  },
                  {
                    key: 'ttl',
                    headerAr: 'العنوان والحالة',
                    headerEn: 'Message & Status',
                    render: (r) => (
                      <div className="text-xs">
                        <div className="font-bold">{r.title}</div>
                        <div className="font-mono text-[10px] text-emerald-500">
                          {r.delivery_status} {r.template_key ? `· ${r.template_key}` : ''}
                        </div>
                      </div>
                    ),
                  },
                  {
                    key: 'act',
                    headerAr: 'تحكم',
                    headerEn: 'Action',
                    render: (r) =>
                      r.channel !== 'IN_APP' ? (
                        <button
                          type="button"
                          disabled={isBusy(`plat-retry:${r.id}`)}
                          onClick={() => retryPlatformLog(r.id)}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-semibold dark:border-slate-700"
                        >
                          <RefreshCw className="h-3 w-3" />
                          <span>{tr('إعادة', 'Retry')}</span>
                        </button>
                      ) : (
                        <span className="text-[10px] text-slate-400">IN_APP</span>
                      ),
                  },
                ]}
              />
            </SpotlightCard>
          </div>
        )}

        {activeTab === 'TENANTS' && (
          <SpotlightCard className="space-y-4 text-start">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SpotlightHeading as="h2" className="text-start text-lg">
              {tr('دليل المنشآت والاشتراكات', 'Registered Venue Tenants')}
            </SpotlightHeading>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-2.5 start-2.5 h-4 w-4 text-slate-400" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={tr('بحث بالمنشأة، النطاق، المالك...', 'Search venue, slug, owner...')}
                  className="min-h-[36px] rounded-lg border border-slate-300 bg-white ps-8 pe-3 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <select
                value={planFilter}
                onChange={(e) => setPlanFilter(e.target.value as 'ALL' | SubscriptionTier)}
                className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="ALL">{tr('كل الباقات', 'All Plans')}</option>
                <option value="BASIC">BASIC</option>
                <option value="PRO">PRO</option>
                <option value="ENTERPRISE">ENTERPRISE</option>
              </select>
            </div>
          </div>

          <ResponsiveDataList
            data={filteredTenants}
            locale={locale}
            mobileCardHeader={(r) => `${r.name} (/${r.slug})`}
            columns={[
              {
                key: 'venue',
                headerAr: 'المنشأة والمالك',
                headerEn: 'Venue & Owner',
                render: (r) => {
                  const resolvedLogo = resolveCustomBrandAssetUrl(r.logo_url);
                  return (
                    <div className="flex items-start gap-2.5 text-start">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
                        {resolvedLogo ? (
                          <img src={resolvedLogo} alt={r.name} className="h-full w-full object-contain p-0.5" />
                        ) : (
                          <Building2 className="h-4 w-4 text-amber-500" />
                        )}
                      </div>
                      <div className="min-w-0 space-y-1">
                        <div className="font-semibold">{r.name}</div>
                        {r.owner_name && (
                          <div className="text-[11px] text-slate-500">
                            {r.owner_name} · <span dir="ltr">{r.owner_email || r.owner_phone}</span>
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          <span dir="ltr" className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-amber-600 dark:bg-slate-800 dark:text-amber-400">
                            /{r.slug}
                          </span>
                          <Link href={tenantPath(locale, r.slug, '/venue')} className="text-[var(--brand-primary,#D4AF37)] underline">
                            {tr('الواجهة', 'Storefront')}
                          </Link>
                          <Link href={tenantPath(locale, r.slug, '/erp/dashboard')} className="text-sky-500 underline">
                            ERP
                          </Link>
                        </div>
                      </div>
                    </div>
                  );
                },
              },
              {
                key: 'tier',
                headerAr: 'الباقة والحصص',
                headerEn: 'Plan & Quotas',
                render: (r) => (
                  <div className="space-y-1 text-start text-xs">
                    <span className="rounded bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-500">
                      {r.subscription_tier}
                    </span>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {tr('قاعات', 'Halls')}: {r.halls_count ?? 0}/{r.max_halls ?? 1} · WA: {r.whatsapp_used_this_month ?? 0}/
                      {r.whatsapp_monthly_quota ?? r.monthly_whatsapp_quota ?? 2000}
                    </div>
                  </div>
                ),
              },
              {
                key: 'cname',
                headerAr: 'نطاق CNAME',
                headerEn: 'Custom CNAME',
                render: (r) => (
                  <div className="space-y-1 text-start text-xs">
                    <div dir="ltr" className="font-mono text-[11px]">
                      {r.custom_domain || '-'}
                    </div>
                    {r.custom_domain && (
                      <span
                        className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${r.custom_domain_verified ? 'bg-emerald-500/20 text-emerald-500' : 'bg-slate-200 text-slate-600 dark:bg-slate-800'
                          }`}
                      >
                        {r.custom_domain_verified ? tr('موثق ✓', 'Verified ✓') : tr('غير موثق', 'Unverified')}
                      </span>
                    )}
                  </div>
                ),
              },
              {
                key: 'gmv',
                headerAr: 'النشاط و GMV',
                headerEn: 'Activity & GMV',
                render: (r) => (
                  <div className="space-y-0.5 text-start">
                    <div dir="ltr" className="text-start font-mono text-xs font-bold text-[var(--brand-primary,#D4AF37)]">
                      {Number(r.total_gmv || 0).toLocaleString()} {r.currency}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {r.users_count} {tr('مستخدم', 'users')} · {r.events_count} {tr('فعالية', 'events')}
                    </div>
                  </div>
                ),
              },
              {
                key: 'actions',
                headerAr: 'التحكم',
                headerEn: 'Controls',
                render: (r) => (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-600 hover:bg-amber-500/20 dark:text-amber-300">
                      <Upload className="h-3 w-3" />
                      <span>{tr('الشعار', 'Logo')}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/svg+xml"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          if (!file) return;
                          try {
                            const fd = new FormData();
                            fd.append('file', file);
                            const token = getAccessToken();
                            const res = await fetch(`/api/v1/admin/tenants/${encodeURIComponent(r.id)}/logo`, {
                              method: 'POST',
                              body: fd,
                              headers: token ? { Authorization: `Bearer ${token}` } : undefined,
                            });
                            const data = await res.json().catch(() => ({}));
                            if (!res.ok) throw new Error(data.detail || 'Upload failed');
                            setNotice(tr(`تم تحديث شعار المنشأة (${r.slug}) بنجاح`, `Updated logo for ${r.slug}`));
                            await load();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : tr('تعذر رفع الشعار', 'Logo upload failed'));
                          }
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => openEditor(r)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-semibold hover:border-[var(--brand-primary)] dark:border-slate-700"
                    >
                      <Sliders className="h-3 w-3" />
                      <span>{tr('تعديل', 'Edit')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void openEntitlementModal(r)}
                      className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-600 hover:bg-sky-500/20 dark:text-sky-300"
                    >
                      <ShieldCheck className="h-3 w-3" />
                      <span>{tr('الحصص والاستثناءات', 'Entitlements')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setResetTenant(r);
                        setOwnerNewPassword('');
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 px-2.5 py-1 text-[11px] font-semibold text-amber-500"
                    >
                      <KeyRound className="h-3 w-3" />
                      <span>{tr('كلمة المالك', 'Owner PW')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy(`tenant:${r.id}`)}
                      onClick={() => {
                        if (r.is_active) {
                          setConfirmAdminOp({ type: 'TENANT_TOGGLE', tenant: r });
                        } else {
                          void patchTenant(r.id, { is_active: true }, tr(`تم تفعيل ${r.slug}`, `Activated ${r.slug}`));
                        }
                      }}
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50 ${r.is_active ? 'bg-emerald-500/20 text-emerald-500' : 'bg-rose-500/20 text-rose-500'
                        }`}
                    >
                      {isBusy(`tenant:${r.id}`) && <Loader2 className="h-3 w-3 animate-spin" />}
                      {r.is_active ? tr('نشط', 'Active') : tr('موقوف', 'Suspended')}
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </SpotlightCard>
        )}

        {activeTab === 'GOVERNANCE' && (
          <SpotlightCard className="space-y-4 text-start">
            <SpotlightHeading as="h2" className="flex items-center gap-2 text-lg">
              <ShieldCheck className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
              <span>{tr('طابور اعتماد تعديلات المنشآت والحوكمة', 'Super-Admin Governance Queue')}</span>
            </SpotlightHeading>
            {govRequests.length === 0 ? (
              <p className="text-xs text-slate-500">{tr('لا توجد طلبات حوكمة مسجلة.', 'No governance change requests found.')}</p>
            ) : (
              <div className="space-y-3">
                {govRequests.map((g) => (
                  <div key={g.id} className="space-y-2 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-bold">
                        {g.request_title}{' '}
                        {g.tenant_slug && <span className="font-mono text-amber-500">(/{g.tenant_slug})</span>}
                      </div>
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                        {g.scope} · {g.status}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {tr('مقدم الطلب:', 'Requester:')} {g.requester_name} · {g.target_entity_type}
                      {g.requester_remarks ? ` — "${g.requester_remarks}"` : ''}
                    </div>
                    <div className="grid gap-2 rounded-lg bg-slate-100 p-2 font-mono text-[11px] dark:bg-slate-900 sm:grid-cols-2">
                      <div>
                        <div className="text-[10px] font-bold text-slate-500">{tr('الحالي', 'Current')}</div>
                        <pre className="whitespace-pre-wrap">{JSON.stringify(g.current_values, null, 1)}</pre>
                      </div>
                      <div>
                        <div className="text-[10px] font-bold text-emerald-500">{tr('المقترح', 'Proposed')}</div>
                        <pre className="whitespace-pre-wrap">{JSON.stringify(g.proposed_values, null, 1)}</pre>
                      </div>
                    </div>
                    {(g.status === 'PENDING' || g.status === 'RETURNED_FOR_AMENDMENT') && (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          value={govRemarksMap[g.id] || ''}
                          onChange={(e) => setGovRemarksMap((prev) => ({ ...prev, [g.id]: e.target.value }))}
                          placeholder={tr('ملاحظات مدير المنصة...', 'Super-Admin remarks...')}
                          className="min-h-[34px] flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                        />
                        <button
                          type="button"
                          disabled={isBusy(`gov:${g.id}`)}
                          onClick={() => resolveGov(g.id, 'APPROVED')}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white disabled:opacity-50"
                        >
                          {isBusy(`gov:${g.id}`) && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          {tr('اعتماد', 'Approve')}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy(`gov:${g.id}`)}
                          onClick={() => resolveGov(g.id, 'RETURNED_FOR_AMENDMENT')}
                          className="rounded-lg bg-amber-500 px-3 py-1.5 font-bold text-slate-950 disabled:opacity-50"
                        >
                          {tr('إعادة للتعديل', 'Return')}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy(`gov:${g.id}`)}
                          onClick={() => setConfirmAdminOp({ type: 'GOV_REJECT', id: g.id, title: g.request_title })}
                          className="rounded-lg bg-rose-600 px-3 py-1.5 font-bold text-white disabled:opacity-50"
                        >
                          {tr('رفض', 'Reject')}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </SpotlightCard>
        )}

        {activeTab === 'USERS' && (
          <SpotlightCard className="space-y-4 text-start">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SpotlightHeading as="h2" className="flex items-center gap-2 text-lg">
                <Users className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
                <span>{tr('دليل المستخدمين عبر المنشآت والمنصة', 'Platform & Cross-Tenant Users Directory')}</span>
              </SpotlightHeading>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder={tr('بحث بالاسم، الجوال، البريد...', 'Search name, phone, email...')}
                  className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
                <select
                  value={userTenantFilter}
                  onChange={(e) => setUserTenantFilter(e.target.value)}
                  className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="ALL">{tr('كل المنشآت', 'All Workspaces')}</option>
                  <option value="PLATFORM">{tr('إدارة المنصة', 'Platform Root')}</option>
                  {tenants.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} (/{t.slug})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setCreateUserOpen(true)}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 text-xs font-bold text-slate-950"
                >
                  <UserPlus className="h-4 w-4" />
                  <span>{tr('إضافة مستخدم', 'Create User')}</span>
                </button>
              </div>
            </div>

            <ResponsiveDataList
              data={filteredUsers}
              locale={locale}
              mobileCardHeader={(u) => u.full_name}
              columns={[
                {
                  key: 'user',
                  headerAr: 'المستخدم',
                  headerEn: 'User',
                  render: (u) => (
                    <div>
                      <div className="font-bold">{u.full_name}</div>
                      <div dir="ltr" className="font-mono text-[11px] text-slate-500">
                        {u.phone} {u.email ? `· ${u.email}` : ''}
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'tenant',
                  headerAr: 'المنشأة والدور',
                  headerEn: 'Workspace & Role',
                  render: (u) => (
                    <div className="text-xs">
                      <div className="font-semibold">{u.tenant_slug ? `/${u.tenant_slug}` : 'PLATFORM_ROOT'}</div>
                      <div className="text-[11px] text-amber-500">
                        {u.user_type} {u.staff_role ? `· ${u.custom_role_title || u.staff_role}` : ''}
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'controls',
                  headerAr: 'التحكم',
                  headerEn: 'Controls',
                  render: (u) => (
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => openAdminUserEdit(u)}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-semibold hover:border-[var(--brand-primary,#D4AF37)] dark:border-slate-700"
                      >
                        <Edit3 className="h-3 w-3" />
                        {tr('تعديل', 'Edit')}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy(`user-2fa:${u.id}`)}
                        onClick={() => void toggleAdminUser2fa(u)}
                        className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold disabled:opacity-50 ${
                          u.is_2fa_enabled
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-500'
                            : 'border-slate-300 text-slate-500 dark:border-slate-700 dark:text-slate-400'
                        }`}
                      >
                        {isBusy(`user-2fa:${u.id}`) && <Loader2 className="h-3 w-3 animate-spin" />}
                        {u.is_2fa_enabled ? '2FA WA: ON' : '2FA WA: OFF'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setResetUserTarget(u);
                          setUserNewPassword('');
                        }}
                        className="rounded border border-amber-500/40 px-2 py-1 text-[11px] font-semibold text-amber-500"
                      >
                        {tr('كلمة المرور', 'Reset PW')}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy(`user:${u.id}`)}
                        onClick={() => {
                          if (u.is_active) {
                            setConfirmAdminOp({ type: 'USER_TOGGLE', user: u });
                          } else {
                            void toggleAdminUserActive(u);
                          }
                        }}
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50 ${
                          u.is_active ? 'bg-emerald-500/20 text-emerald-500' : 'bg-rose-500/20 text-rose-500'
                        }`}
                      >
                        {isBusy(`user:${u.id}`) && <Loader2 className="h-3 w-3 animate-spin" />}
                        {u.is_active ? tr('نشط', 'Active') : tr('موقوف', 'Suspended')}
                      </button>
                    </div>
                  ),
                },
              ]}
            />
          </SpotlightCard>
        )}

        {activeTab === 'AUDIT_LOGS' && (
          <SpotlightCard className="space-y-4 text-start">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <History className="h-5 w-5 text-[var(--brand-primary,#D4AF37)]" />
                <SpotlightHeading as="h2" className="text-lg">
                  {tr('سجل التدقيق السيادي غير القابل للتعديل (Platform Audit Vault)', 'Append-Only Platform Audit Log')}
                </SpotlightHeading>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={auditTenantFilter}
                  onChange={(e) => setAuditTenantFilter(e.target.value)}
                  className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="ALL">{tr('كل المنشآت', 'All Venues')}</option>
                  {tenants.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} (/{t.slug})
                    </option>
                  ))}
                </select>
                <input
                  dir="ltr"
                  value={auditActionFilter}
                  onChange={(e) => setAuditActionFilter(e.target.value)}
                  placeholder="Action (e.g. ENTITLEMENT_OVERRIDE)"
                  className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
                <button
                  type="button"
                  onClick={() => void loadAuditLogs()}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 px-3 text-xs font-semibold dark:border-slate-700"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>{tr('تحديث', 'Refresh')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const qs =
                      auditTenantFilter && auditTenantFilter !== 'ALL'
                        ? `?tenant_id=${encodeURIComponent(auditTenantFilter)}`
                        : '';
                    void downloadAuthorizedFile(
                      `/api/v1/admin/audit-logs/export.csv${qs}`,
                      'platform-audit-logs.csv',
                      undefined,
                      'PLATFORM'
                    );
                  }}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-3 text-xs font-bold text-slate-950"
                >
                  <FileDown className="h-3.5 w-3.5" />
                  <span>{tr('تصدير CSV', 'Export CSV')}</span>
                </button>
              </div>
            </div>

            <ResponsiveDataList
              data={auditLogs}
              locale={locale}
              mobileCardHeader={(r) => `${r.action} · ${r.target_tenant_slug || 'PLATFORM'}`}
              columns={[
                {
                  key: 'time',
                  headerAr: 'التاريخ والمنفذ',
                  headerEn: 'Timestamp & Actor',
                  render: (r) => (
                    <div className="text-xs">
                      <div dir="ltr" className="font-mono text-[11px] font-bold">
                        {r.created_at.slice(0, 19).replace('T', ' ')}
                      </div>
                      <div dir="ltr" className="text-[11px] text-slate-500">
                        {r.actor_email || 'SYSTEM'} {r.ip_address ? `· ${r.ip_address}` : ''}
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'target',
                  headerAr: 'المنشأة / الإجراء',
                  headerEn: 'Target & Action',
                  render: (r) => (
                    <div className="space-y-1 text-xs">
                      <span dir="ltr" className="rounded bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-500">
                        {r.action}
                      </span>
                      <div dir="ltr" className="font-mono text-[11px] text-slate-500">
                        {r.target_tenant_slug ? `/${r.target_tenant_slug}` : r.target_tenant_id || 'PLATFORM'}
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'reason',
                  headerAr: 'السبب والتفاصيل',
                  headerEn: 'Reason & Diff',
                  render: (r) => (
                    <div className="max-w-md space-y-1 text-xs">
                      <div className="font-semibold text-slate-800 dark:text-slate-200">{r.reason}</div>
                      {(r.previous_state || r.new_state) && (
                        <div dir="ltr" className="truncate font-mono text-[10px] text-slate-500">
                          {r.previous_state ? JSON.stringify(r.previous_state) : '{}'} →{' '}
                          {r.new_state ? JSON.stringify(r.new_state) : '{}'}
                        </div>
                      )}
                    </div>
                  ),
                },
              ]}
            />
          </SpotlightCard>
        )}
      </main>

      {/* Edit Plan / Quotas / CNAME Modal */}
      <ModalOverlay
        open={Boolean(editTenant)}
        onClose={() => setEditTenant(null)}
        onBack={() => setEditTenant(null)}
        busy={Boolean(editTenant && isBusy(`tenant:${editTenant.id}`))}
        locale={locale}
        maxWidthClass="max-w-md"
        title={editTenant ? tr(`تعديل باقة وحصص (${editTenant.slug})`, `Edit Plan & Quotas (${editTenant.slug})`) : ''}
      >
        {editTenant && (
          <form onSubmit={saveEditor} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <label className="mb-1 block font-semibold">{tr('اسم المنشأة', 'Venue Name')}</label>
                <input
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="min-w-0">
                <label className="mb-1 block font-semibold">{tr('المعرف (Slug)', 'Slug')}</label>
                <input
                  dir="ltr"
                  required
                  minLength={3}
                  maxLength={40}
                  value={editForm.slug}
                  onChange={(e) => setEditForm({ ...editForm, slug: sanitizeSlugInput(e.target.value) })}
                  className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="min-w-0">
                <label className="mb-1 block font-semibold">{tr('العملة', 'Currency')}</label>
                <input
                  dir="ltr"
                  value={editForm.currency}
                  onChange={(e) => setEditForm({ ...editForm, currency: e.target.value })}
                  className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="min-w-0">
                <label className="mb-1 block font-semibold">{tr('نسبة الضريبة %', 'Tax Rate %')}</label>
                <input
                  dir="ltr"
                  type="number"
                  step="0.01"
                  min={0}
                  max={100}
                  value={editForm.tax_rate}
                  onChange={(e) => setEditForm({ ...editForm, tax_rate: Number(e.target.value) })}
                  className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block font-semibold">{tr('الباقة', 'Subscription Tier')}</label>
              <select
                value={editForm.subscription_tier}
                onChange={(e) => setEditForm({ ...editForm, subscription_tier: e.target.value as SubscriptionTier })}
                className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="BASIC">BASIC</option>
                <option value="PRO">PRO</option>
                <option value="ENTERPRISE">ENTERPRISE</option>
              </select>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <label className="mb-1 block font-semibold">{tr('الحد الأقصى للقاعات', 'Max Halls')}</label>
                <input
                  type="number"
                  min={1}
                  value={editForm.max_halls}
                  onChange={(e) => setEditForm({ ...editForm, max_halls: Number(e.target.value) })}
                  className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="min-w-0">
                <label className="mb-1 block font-semibold">{tr('حصة واتساب الشهرية', 'Monthly WA Quota')}</label>
                <input
                  type="number"
                  min={0}
                  value={editForm.whatsapp_monthly_quota}
                  onChange={(e) => setEditForm({ ...editForm, whatsapp_monthly_quota: Number(e.target.value) })}
                  className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block font-semibold">{tr('نطاق CNAME المخصص', 'Custom CNAME Domain')}</label>
              <input
                dir="ltr"
                value={editForm.custom_domain}
                onChange={(e) => setEditForm({ ...editForm, custom_domain: e.target.value })}
                placeholder="events.venue.ye"
                className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <label className="flex items-center gap-2 font-semibold">
              <input
                type="checkbox"
                checked={editForm.custom_domain_verified}
                onChange={(e) => setEditForm({ ...editForm, custom_domain_verified: e.target.checked })}
              />
              <span>{tr('توثيق نطاق CNAME', 'CNAME Domain Verified')}</span>
            </label>
            <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
              <button type="button" disabled={isBusy(`tenant:${editTenant.id}`)} onClick={() => setEditTenant(null)} className="min-h-[38px] rounded-lg border border-slate-300 px-4 disabled:opacity-50 dark:border-slate-700">
                {tr('إلغاء', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={isBusy(`tenant:${editTenant.id}`)}
                className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 font-bold text-slate-950 disabled:opacity-50"
              >
                {isBusy(`tenant:${editTenant.id}`) && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {tr('حفظ', 'Save')}
              </button>
            </div>
          </form>
        )}
      </ModalOverlay>

      {/* Owner Password Reset Modal */}
      <ModalOverlay
        open={Boolean(resetTenant)}
        onClose={() => setResetTenant(null)}
        onBack={() => setResetTenant(null)}
        busy={Boolean(resetTenant && isBusy(`reset-owner:${resetTenant.id}`))}
        locale={locale}
        maxWidthClass="max-w-md"
        title={resetTenant ? tr(`إعادة تعيين كلمة مرور المالك (${resetTenant.slug})`, `Reset Owner Password (${resetTenant.slug})`) : ''}
      >
        {resetTenant && (
          <form onSubmit={submitOwnerPasswordReset} className="space-y-3 text-xs">
            <p className="break-words text-slate-500">
              {resetTenant.owner_email || resetTenant.owner_phone || resetTenant.name}
            </p>
            <input
              type="password"
              required
              minLength={8}
              value={ownerNewPassword}
              onChange={(e) => setOwnerNewPassword(e.target.value)}
              placeholder={tr('كلمة المرور الجديدة (8+ أحرف)', 'New password (8+ chars)')}
              className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
            />
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" disabled={isBusy(`reset-owner:${resetTenant.id}`)} onClick={() => setResetTenant(null)} className="min-h-[38px] rounded-lg border border-slate-300 px-4 disabled:opacity-50 dark:border-slate-700">
                {tr('إلغاء', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={ownerNewPassword.length < 8 || isBusy(`reset-owner:${resetTenant.id}`)}
                className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 font-bold text-slate-950 disabled:opacity-50"
              >
                {isBusy(`reset-owner:${resetTenant.id}`) && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {tr('تعيين كلمة المرور', 'Reset Owner Password')}
              </button>
            </div>
          </form>
        )}
      </ModalOverlay>

      {/* Admin Create User Modal */}
      <ModalOverlay
        open={createUserOpen}
        onClose={() => setCreateUserOpen(false)}
        onBack={() => setCreateUserOpen(false)}
        busy={isBusy('create-admin-user')}
        locale={locale}
        maxWidthClass="max-w-md"
        title={tr('إنشاء حساب مستخدم عبر المنصة', 'Create Platform / Tenant User')}
      >
        <form onSubmit={submitCreateAdminUser} className="space-y-3 text-xs">
          <select
            value={newUserForm.user_type}
            onChange={(e) => setNewUserForm({ ...newUserForm, user_type: e.target.value })}
            className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="INTERNAL_STAFF">INTERNAL_STAFF</option>
            <option value="SUPER_ADMIN">SUPER_ADMIN</option>
          </select>
          {newUserForm.user_type !== 'SUPER_ADMIN' && (
            <select
              required
              value={newUserForm.tenant_id}
              onChange={(e) => setNewUserForm({ ...newUserForm, tenant_id: e.target.value })}
              className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">{tr('اختر المنشأة...', 'Select Tenant...')}</option>
              {tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} (/{t.slug})
                </option>
              ))}
            </select>
          )}
          <input
            required
            minLength={2}
            maxLength={120}
            value={newUserForm.full_name}
            onChange={(e) => setNewUserForm({ ...newUserForm, full_name: e.target.value })}
            placeholder={tr('الاسم الكامل', 'Full Name')}
            className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
          />
          <div>
            <input
              dir="ltr"
              type="tel"
              inputMode="tel"
              maxLength={16}
              required
              value={newUserForm.phone}
              onChange={(e) => setNewUserForm({ ...newUserForm, phone: sanitizePhoneInput(e.target.value) })}
              placeholder="+967770000000"
              className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
            />
            {newUserForm.phone.trim().length > 0 && !validatePhoneClient(newUserForm.phone, locale).valid && (
              <p className="mt-1 text-[10px] text-rose-500">{validatePhoneClient(newUserForm.phone, locale).error}</p>
            )}
          </div>
          <input
            dir="ltr"
            type="email"
            maxLength={160}
            value={newUserForm.email}
            onChange={(e) => setNewUserForm({ ...newUserForm, email: e.target.value })}
            placeholder="email@domain.com"
            className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
          />
          {newUserForm.user_type === 'INTERNAL_STAFF' && (
            <select
              value={newUserForm.staff_role}
              onChange={(e) => setNewUserForm({ ...newUserForm, staff_role: e.target.value as StaffRole })}
              className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="OWNER">OWNER</option>
              <option value="ADMIN">ADMIN</option>
              <option value="FINANCE">FINANCE</option>
              <option value="OPS_MANAGER">OPS_MANAGER</option>
              <option value="SALES">SALES</option>
              <option value="SECURITY">SECURITY</option>
              <option value="STAFF">STAFF</option>
              <option value="OTHER">OTHER</option>
            </select>
          )}
          {newUserForm.staff_role === 'OTHER' && newUserForm.user_type === 'INTERNAL_STAFF' && (
            <input
              value={newUserForm.custom_role_title}
              onChange={(e) => setNewUserForm({ ...newUserForm, custom_role_title: e.target.value })}
              placeholder={tr('المسمى المخصص للدور', 'Custom Role Title')}
              className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
            />
          )}
          <input
            type="password"
            required
            minLength={8}
            value={newUserForm.password}
            onChange={(e) => setNewUserForm({ ...newUserForm, password: e.target.value })}
            placeholder={tr('كلمة المرور (8+ أحرف)', 'Password (8+ chars)')}
            className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
          />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" disabled={isBusy('create-admin-user')} onClick={() => setCreateUserOpen(false)} className="min-h-[38px] rounded-lg border border-slate-300 px-4 disabled:opacity-50 dark:border-slate-700">
              {tr('إلغاء', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={isBusy('create-admin-user')}
              className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 font-bold text-slate-950 disabled:opacity-50"
            >
              {isBusy('create-admin-user') && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {tr('إنشاء', 'Create')}
            </button>
          </div>
        </form>
      </ModalOverlay>

      {/* Admin Edit User Modal */}
      <ModalOverlay
        open={Boolean(editingUserTarget)}
        onClose={() => setEditingUserTarget(null)}
        onBack={() => setEditingUserTarget(null)}
        busy={Boolean(editingUserTarget && isBusy(`edit-admin-user:${editingUserTarget.id}`))}
        locale={locale}
        maxWidthClass="max-w-md"
        title={editingUserTarget ? tr(`تعديل بيانات المستخدم (${editingUserTarget.full_name})`, `Edit User (${editingUserTarget.full_name})`) : ''}
      >
        {editingUserTarget && (
          <form onSubmit={submitEditAdminUser} className="space-y-3 text-xs">
            <div className="min-w-0">
              <label className="mb-1 block font-semibold">{tr('الاسم الكامل', 'Full Name')}</label>
              <input
                required
                minLength={2}
                maxLength={120}
                value={editUserForm.full_name}
                onChange={(e) => setEditUserForm({ ...editUserForm, full_name: e.target.value })}
                className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div className="min-w-0">
              <label className="mb-1 block font-semibold">{tr('رقم الجوال / واتساب', 'Phone / WhatsApp')}</label>
              <input
                dir="ltr"
                type="tel"
                inputMode="tel"
                maxLength={16}
                required
                value={editUserForm.phone}
                onChange={(e) => setEditUserForm({ ...editUserForm, phone: sanitizePhoneInput(e.target.value) })}
                placeholder="+967770000000"
                className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
              {editUserForm.phone.trim().length > 0 && !validatePhoneClient(editUserForm.phone, locale).valid && (
                <p className="mt-1 text-[10px] text-rose-500">{validatePhoneClient(editUserForm.phone, locale).error}</p>
              )}
            </div>
            <div className="min-w-0">
              <label className="mb-1 block font-semibold">{tr('البريد الإلكتروني', 'Email')}</label>
              <input
                dir="ltr"
                type="email"
                maxLength={160}
                value={editUserForm.email}
                onChange={(e) => setEditUserForm({ ...editUserForm, email: e.target.value })}
                className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            {editingUserTarget.user_type === 'INTERNAL_STAFF' && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <label className="mb-1 block font-semibold">{tr('الدور', 'Staff Role')}</label>
                  <select
                    value={editUserForm.staff_role}
                    onChange={(e) => setEditUserForm({ ...editUserForm, staff_role: e.target.value as StaffRole })}
                    className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-2.5 dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="OWNER">OWNER</option>
                    <option value="ADMIN">ADMIN</option>
                    <option value="FINANCE">FINANCE</option>
                    <option value="OPS_MANAGER">OPS_MANAGER</option>
                    <option value="SALES_MANAGER">SALES_MANAGER</option>
                    <option value="SALES">SALES</option>
                    <option value="SECURITY">SECURITY</option>
                    <option value="STAFF">STAFF</option>
                    <option value="OTHER">OTHER</option>
                  </select>
                </div>
                <div className="min-w-0">
                  <label className="mb-1 block font-semibold">{tr('أقصى خصم %', 'Max Discount %')}</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    value={editUserForm.max_discount_percent}
                    onChange={(e) => setEditUserForm({ ...editUserForm, max_discount_percent: e.target.value })}
                    className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
            )}
            {editingUserTarget.user_type === 'INTERNAL_STAFF' && editUserForm.staff_role === 'OTHER' && (
              <div className="min-w-0">
                <label className="mb-1 block font-semibold">{tr('المسمى المخصص', 'Custom Role Title')}</label>
                <input
                  maxLength={120}
                  value={editUserForm.custom_role_title}
                  onChange={(e) => setEditUserForm({ ...editUserForm, custom_role_title: e.target.value })}
                  className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            )}
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  checked={editUserForm.is_active}
                  onChange={(e) => setEditUserForm({ ...editUserForm, is_active: e.target.checked })}
                />
                <span>{tr('نشط', 'Active')}</span>
              </label>
              <label className="flex items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  checked={editUserForm.is_2fa_enabled}
                  onChange={(e) => setEditUserForm({ ...editUserForm, is_2fa_enabled: e.target.checked })}
                />
                <span>{tr('تفعيل 2FA واتساب', 'WhatsApp 2FA')}</span>
              </label>
            </div>
            <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
              <button type="button" disabled={isBusy(`edit-admin-user:${editingUserTarget.id}`)} onClick={() => setEditingUserTarget(null)} className="min-h-[38px] rounded-lg border border-slate-300 px-4 disabled:opacity-50 dark:border-slate-700">
                {tr('إلغاء', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={isBusy(`edit-admin-user:${editingUserTarget.id}`)}
                className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 font-bold text-slate-950 disabled:opacity-50"
              >
                {isBusy(`edit-admin-user:${editingUserTarget.id}`) && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {tr('حفظ التعديلات', 'Save Changes')}
              </button>
            </div>
          </form>
        )}
      </ModalOverlay>

      {/* Admin User Password Reset Modal */}
      <ModalOverlay
        open={Boolean(resetUserTarget)}
        onClose={() => setResetUserTarget(null)}
        onBack={() => setResetUserTarget(null)}
        busy={Boolean(resetUserTarget && isBusy(`reset-user:${resetUserTarget.id}`))}
        locale={locale}
        maxWidthClass="max-w-md"
        title={resetUserTarget ? tr(`تعيين كلمة مرور (${resetUserTarget.full_name})`, `Reset User Password (${resetUserTarget.full_name})`) : ''}
      >
        {resetUserTarget && (
          <form onSubmit={submitResetAdminUserPassword} className="space-y-3 text-xs">
            <input
              type="password"
              required
              minLength={8}
              value={userNewPassword}
              onChange={(e) => setUserNewPassword(e.target.value)}
              placeholder={tr('كلمة المرور الجديدة (8+ أحرف)', 'New password (8+ chars)')}
              className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
            />
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" disabled={isBusy(`reset-user:${resetUserTarget.id}`)} onClick={() => setResetUserTarget(null)} className="min-h-[38px] rounded-lg border border-slate-300 px-4 disabled:opacity-50 dark:border-slate-700">
                {tr('إلغاء', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={userNewPassword.length < 8 || isBusy(`reset-user:${resetUserTarget.id}`)}
                className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 font-bold text-slate-950 disabled:opacity-50"
              >
                {isBusy(`reset-user:${resetUserTarget.id}`) && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {tr('تعيين', 'Reset')}
              </button>
            </div>
          </form>
        )}
      </ModalOverlay>

      <ConfirmActionModal
        open={Boolean(confirmAdminOp)}
        locale={locale}
        tone="danger"
        loading={
          confirmAdminOp?.type === 'TENANT_TOGGLE'
            ? isBusy(`tenant:${confirmAdminOp.tenant.id}`)
            : confirmAdminOp?.type === 'USER_TOGGLE'
            ? isBusy(`user:${confirmAdminOp.user.id}`)
            : confirmAdminOp?.type === 'GOV_REJECT'
            ? isBusy(`gov:${confirmAdminOp.id}`)
            : confirmAdminOp?.type === 'PM_DELETE'
            ? isBusy(`pm-del:${confirmAdminOp.pm.id}`)
            : false
        }
        title={
          confirmAdminOp?.type === 'TENANT_TOGGLE'
            ? tr('تأكيد إيقاف المنشأة', 'Confirm Tenant Suspension')
            : confirmAdminOp?.type === 'USER_TOGGLE'
            ? tr('تأكيد تعليق المستخدم', 'Confirm User Suspension')
            : confirmAdminOp?.type === 'PM_DELETE'
            ? tr('تأكيد حذف وسيلة الدفع للمنصة', 'Confirm Platform Method Deletion')
            : tr('تأكيد رفض طلب الحوكمة', 'Confirm Governance Rejection')
        }
        description={
          confirmAdminOp?.type === 'TENANT_TOGGLE'
            ? tr(
                `سيتم إيقاف الوصول لمنشأة (${confirmAdminOp.tenant.slug}) مؤقتاً حتى إعادة التفعيل.`,
                `Tenant (${confirmAdminOp.tenant.slug}) access will be suspended until reactivated.`
              )
            : confirmAdminOp?.type === 'USER_TOGGLE'
            ? tr(
                `سيتم تعليق حساب (${confirmAdminOp.user.full_name}) ومنعه من تسجيل الدخول.`,
                `User (${confirmAdminOp.user.full_name}) will be suspended and blocked from signing in.`
              )
            : confirmAdminOp?.type === 'PM_DELETE'
            ? tr(
                `سيتم حذف قناة سداد المنصة (${confirmAdminOp.pm.label_ar}).`,
                `Platform payment method (${confirmAdminOp.pm.label_en}) will be deleted.`
              )
            : tr(
                `سيتم رفض طلب الحوكمة (${confirmAdminOp?.title || ''}) وإبلاغ المنشأة.`,
                `Governance request (${confirmAdminOp?.title || ''}) will be rejected.`
              )
        }
        confirmLabel={
          confirmAdminOp?.type === 'GOV_REJECT'
            ? tr('رفض الطلب', 'Reject Request')
            : confirmAdminOp?.type === 'PM_DELETE'
            ? tr('حذف', 'Delete')
            : tr('تأكيد الإيقاف', 'Confirm Suspend')
        }
        onCancel={() => setConfirmAdminOp(null)}
        onConfirm={async () => {
          const op = confirmAdminOp;
          if (!op) return;
          if (op.type === 'TENANT_TOGGLE') {
            await patchTenant(op.tenant.id, { is_active: false }, tr(`تم إيقاف ${op.tenant.slug}`, `Suspended ${op.tenant.slug}`));
          } else if (op.type === 'USER_TOGGLE') {
            await toggleAdminUserActive(op.user);
          } else if (op.type === 'GOV_REJECT') {
            await resolveGov(op.id, 'REJECTED');
          } else if (op.type === 'PM_DELETE') {
            await deletePlatformMethod(op.pm.id);
          }
          setConfirmAdminOp(null);
        }}
      />

      {/* Super Admin Entitlements & Quota Override Drawer/Modal */}
      <ModalOverlay
        open={Boolean(entitlementTenant)}
        onClose={() => {
          setEntitlementTenant(null);
          setEntitlementSnap(null);
        }}
        busy={Boolean(entitlementTenant && isBusy(`entitlements-save:${entitlementTenant.id}`))}
        locale={locale}
        maxWidthClass="max-w-2xl"
        title={
          entitlementTenant
            ? tr(
                `تخصيص الباقة والحصص والصلاحيات — /${entitlementTenant.slug}`,
                `Entitlements, Quotas & Audited Overrides — /${entitlementTenant.slug}`
              )
            : ''
        }
      >
        {entitlementTenant && entitlementSnap && (
          <form onSubmit={saveEntitlementOverrides} className="space-y-4 text-start text-xs">
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block font-semibold">{tr('الباقة', 'Subscription Tier')}</label>
                <select
                  value={entitlementForm.subscription_tier}
                  onChange={(e) =>
                    setEntitlementForm({
                      ...entitlementForm,
                      subscription_tier: e.target.value as SubscriptionTier,
                    })
                  }
                  className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-2.5 dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="BASIC">BASIC ($79/mo)</option>
                  <option value="PRO">PRO ($199/mo)</option>
                  <option value="ENTERPRISE">ENTERPRISE ($499/mo)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-semibold">{tr('حالة الاشتراك', 'Status')}</label>
                <select
                  value={entitlementForm.subscription_status}
                  onChange={(e) =>
                    setEntitlementForm({
                      ...entitlementForm,
                      subscription_status: e.target.value as 'TRIAL' | 'ACTIVE' | 'SUSPENDED',
                    })
                  }
                  className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-2.5 dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="TRIAL">TRIAL</option>
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="SUSPENDED">SUSPENDED</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-semibold">{tr('عملة الفوترة', 'Billing Currency')}</label>
                <select
                  value={entitlementForm.billing_currency}
                  onChange={(e) =>
                    setEntitlementForm({
                      ...entitlementForm,
                      billing_currency: e.target.value as 'USD' | 'SAR' | 'YER',
                    })
                  }
                  className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-2.5 dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="USD">USD</option>
                  <option value="SAR">SAR</option>
                  <option value="YER">YER</option>
                </select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="block font-semibold">{tr('سعر شهري مخصص (بالدولار USD)', 'Custom Monthly Price (USD base)')}</label>
                <input
                  dir="ltr"
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={entitlementForm.clear_custom_monthly_price}
                  value={entitlementForm.custom_monthly_price}
                  onChange={(e) => setEntitlementForm({ ...entitlementForm, custom_monthly_price: e.target.value })}
                  placeholder={tr('اتركه فارغاً للسعر الافتراضي', 'Leave blank for tier default')}
                  className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
                <label className="flex items-center gap-1.5 text-[11px] text-slate-500">
                  <input
                    type="checkbox"
                    checked={entitlementForm.clear_custom_monthly_price}
                    onChange={(e) =>
                      setEntitlementForm({ ...entitlementForm, clear_custom_monthly_price: e.target.checked })
                    }
                  />
                  <span>{tr('مسح السعر المخصص', 'Clear custom price')}</span>
                </label>
              </div>

              <div className="space-y-1">
                <label className="block font-semibold">{tr('تمديد فترة السماح حتى تاريخ', 'Grace Period End Date')}</label>
                <input
                  dir="ltr"
                  type="date"
                  disabled={entitlementForm.clear_grace_ends_at}
                  value={entitlementForm.grace_ends_at}
                  onChange={(e) => setEntitlementForm({ ...entitlementForm, grace_ends_at: e.target.value })}
                  className="min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
                <label className="flex items-center gap-1.5 text-[11px] text-slate-500">
                  <input
                    type="checkbox"
                    checked={entitlementForm.clear_grace_ends_at}
                    onChange={(e) =>
                      setEntitlementForm({ ...entitlementForm, clear_grace_ends_at: e.target.checked })
                    }
                  />
                  <span>{tr('مسح فترة السماح', 'Clear grace date')}</span>
                </label>
              </div>
            </div>

            {/* Quota Overrides */}
            <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
              <div className="font-bold text-slate-800 dark:text-slate-200">
                {tr('استثناءات الحصص (اترك الحقل فارغاً لاستخدام الافتراضي)', 'Quota Overrides (blank = tier default)')}
              </div>
              <div className="grid gap-2.5 sm:grid-cols-4">
                {(
                  [
                    { key: 'max_halls', ar: 'أقصى عدد قاعات', en: 'Max Halls', defVal: entitlementSnap.quotas.max_halls },
                    { key: 'max_staff_users', ar: 'أقصى موظفين', en: 'Max Staff', defVal: entitlementSnap.quotas.max_staff_users },
                    { key: 'max_monthly_bookings', ar: 'حجوزات الشهر', en: 'Monthly Bookings', defVal: entitlementSnap.quotas.max_monthly_bookings },
                    { key: 'monthly_whatsapp_quota', ar: 'رسائل واتساب', en: 'WhatsApp Quota', defVal: entitlementSnap.quotas.monthly_whatsapp_quota },
                  ] as const
                ).map((q) => (
                  <div key={q.key}>
                    <label className="mb-1 block text-[11px] font-semibold">
                      {tr(q.ar, q.en)} ({q.defVal})
                    </label>
                    <input
                      dir="ltr"
                      type="number"
                      min={0}
                      value={entitlementForm.quota_overrides[q.key]}
                      onChange={(e) =>
                        setEntitlementForm({
                          ...entitlementForm,
                          quota_overrides: { ...entitlementForm.quota_overrides, [q.key]: e.target.value },
                        })
                      }
                      placeholder={String(q.defVal)}
                      className="min-h-[36px] w-full rounded-lg border border-slate-300 bg-white px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Tri-State Feature Overrides */}
            {entitlementCatalog?.feature_descriptions && (
              <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                <div className="font-bold text-slate-800 dark:text-slate-200">
                  {tr('صلاحيات المزايا (افتراضي الباقة / تفعيل قسري / تعطيل قسري)', 'Feature Entitlement Overrides')}
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {Object.entries(entitlementCatalog.feature_descriptions).map(([fkey, desc]) => (
                    <div key={fkey} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/70 px-2.5 py-1.5 dark:border-slate-800">
                      <span className="min-w-0 truncate text-[11px] font-semibold" title={tr(desc.ar, desc.en)}>
                        {tr(desc.ar, desc.en)}
                      </span>
                      <select
                        value={entitlementForm.feature_overrides[fkey] ?? ''}
                        onChange={(e) =>
                          setEntitlementForm({
                            ...entitlementForm,
                            feature_overrides: {
                              ...entitlementForm.feature_overrides,
                              [fkey]: e.target.value as '' | 'true' | 'false',
                            },
                          })
                        }
                        className="min-h-[30px] shrink-0 rounded border border-slate-300 bg-white px-2 text-[11px] dark:border-slate-700 dark:bg-slate-950"
                      >
                        <option value="">{tr('افتراضي الباقة', 'Default')}</option>
                        <option value="true">{tr('تفعيل (ON)', 'Force ON')}</option>
                        <option value="false">{tr('تعطيل (OFF)', 'Force OFF')}</option>
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <label className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5 font-semibold text-amber-700 dark:text-amber-300">
              <input
                type="checkbox"
                checked={entitlementForm.reset_to_tier_defaults}
                onChange={(e) => setEntitlementForm({ ...entitlementForm, reset_to_tier_defaults: e.target.checked })}
              />
              <span>{tr('إعادة ضبط كل الاستثناءات للقيم الافتراضية للباقة المختارة', 'Reset all custom overrides to tier defaults')}</span>
            </label>

            <div>
              <label className="mb-1 block font-bold text-rose-500">
                {tr('سبب التعديل (إلزامي لسجل التدقيق السيادي — 5+ أحرف)', 'Audit Reason (Required — min 5 chars)')}
              </label>
              <input
                required
                minLength={5}
                value={entitlementForm.reason}
                onChange={(e) => setEntitlementForm({ ...entitlementForm, reason: e.target.value })}
                placeholder={tr('مثال: ترقية استثنائية أو خصم تعاقدي سنوي...', 'e.g. Approved annual enterprise upgrade or quota grant...')}
                className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>

            {entitlementSnap.recent_audit_logs && entitlementSnap.recent_audit_logs.length > 0 && (
              <div className="space-y-1.5 border-t border-slate-200 pt-3 dark:border-slate-800">
                <div className="font-bold text-slate-600 dark:text-slate-300">
                  {tr('آخر التعديلات الموثقة لهذه المنشأة:', 'Recent Audited Changes for This Venue:')}
                </div>
                <div className="max-h-36 space-y-1 overflow-y-auto">
                  {entitlementSnap.recent_audit_logs.map((lg) => (
                    <div key={lg.id} className="rounded bg-slate-100 px-2.5 py-1.5 text-[11px] dark:bg-slate-900">
                      <div className="flex justify-between gap-2 font-mono text-[10px] text-slate-500">
                        <span>{lg.action} · {lg.actor_email || 'ADMIN'}</span>
                        <span>{lg.created_at.slice(0, 16).replace('T', ' ')}</span>
                      </div>
                      <div className="font-semibold text-slate-800 dark:text-slate-200">{lg.reason}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setEntitlementTenant(null);
                  setEntitlementSnap(null);
                }}
                className="min-h-[38px] rounded-lg border border-slate-300 px-4 font-semibold dark:border-slate-700"
              >
                {tr('إغلاق', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={isBusy(`entitlements-save:${entitlementTenant.id}`)}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[var(--brand-primary,#D4AF37)] px-4 font-bold text-slate-950 disabled:opacity-50"
              >
                {isBusy(`entitlements-save:${entitlementTenant.id}`) && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{tr('حفظ وتوثيق الاستثناءات', 'Apply & Audit Overrides')}</span>
              </button>
            </div>
          </form>
        )}
      </ModalOverlay>
    </div>
  );
}
