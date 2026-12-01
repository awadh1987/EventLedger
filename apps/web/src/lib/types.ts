export type Locale = 'ar' | 'en';

export type PortalRealm = 'STAFF' | 'CLIENT' | 'PLATFORM';

export type UserType =
  | 'SUPER_ADMIN'
  | 'INTERNAL_STAFF'
  | 'CLIENT_PRIMARY'
  | 'CLIENT_DELEGATE'
  | 'EXTERNAL_VENDOR';

export type StaffRole =
  | 'OWNER'
  | 'ADMIN'
  | 'SALES_MANAGER'
  | 'SALES_REP'
  | 'SALES'
  | 'FINANCE'
  | 'OPS_MANAGER'
  | 'HEAD_CHEF'
  | 'SECURITY'
  | 'STAFF'
  | 'OTHER';

export type SubscriptionTier = 'BASIC' | 'PRO' | 'ENTERPRISE';
export type RecordLifecycle = 'DRAFT' | 'ACTIVE' | 'ARCHIVED' | 'DELETED';

export interface AuthUser {
  id: string;
  tenant_id: string | null;
  tenant_slug?: string | null;
  realm?: PortalRealm;
  full_name: string;
  avatar_url?: string | null;
  email: string | null;
  phone: string;
  user_type: UserType;
  staff_role: StaffRole | null;
  custom_role_title?: string | null;
  permissions?: Record<string, string[]> | null;
  preferred_lang: string;
  is_2fa_enabled: boolean;
  phone_verified?: boolean;
  last_login_at?: string | null;
}

export interface VenueLocation {
  latitude: number | null;
  longitude: number | null;
  map_zoom: number;
  google_maps_url: string | null;
  embed_url: string | null;
  plus_code: string | null;
  city_ar: string | null;
  city_en: string | null;
  address_ar: string | null;
  address_en: string | null;
  has_coordinates: boolean;
  inherited_from_tenant?: boolean;
}

export interface HoldPolicy {
  holds_enabled: boolean;
  hold_window_hours: number;
  max_active_holds_per_client: number;
  max_active_holds_per_phone: number;
  max_holds_per_ip_per_day: number;
  require_phone_otp: boolean;
  require_transfer_reference: boolean;
  min_deposit_percent: number;
  auto_release_enabled: boolean;
}

export type PublicAgendaDisplayMode = 'EVENT_AND_HALL' | 'CATEGORY_ONLY';
export type PublicAgendaStatus = 'NONE' | 'PENDING' | 'APPROVED' | 'HIDDEN';
export type PublicAgendaEffectiveState =
  | 'VISIBLE'
  | 'AWAITING_ADMIN_APPROVAL'
  | 'AWAITING_BOOKING_CONFIRMATION'
  | 'HIDDEN_BY_ADMIN'
  | 'AGENDA_DISABLED_BY_VENUE'
  | 'OPTED_OUT';

export interface PublicAgendaPolicy {
  public_agenda_enabled: boolean;
  public_agenda_requires_approval: boolean;
}

export interface PublicAgendaItem {
  id: string;
  tenant_slug: string;
  venue_name: string;
  city_ar?: string | null;
  city_en?: string | null;
  hall_id: string;
  hall_ids?: string[];
  hall_name: string;
  hall_name_ar: string;
  start_time: string;
  end_time: string;
  event_type: string;
  category_label_ar: string;
  category_label_en: string;
  display_mode: PublicAgendaDisplayMode;
  public_title?: string | null;
}

export interface BrandingTokens {
  theme_preset: string;
  surface_light: string;
  surface_dark: string;
  card_light: string;
  card_dark: string;
  border_light: string;
  border_dark: string;
  button_text_color: string;
  card_radius: string;
}

export interface TenantBrandingInfo {
  primary_color: string;
  accent_color: string;
  spotlight_color: string;
  default_theme: 'LIGHT' | 'DARK' | 'SYSTEM' | string;
  enable_spotlight: boolean;
  logo_light_url: string | null;
  logo_dark_url: string | null;
  favicon_url: string | null;
  invoice_footer_ar?: string | null;
  invoice_footer_en?: string | null;
  theme_preset?: string;
  tokens?: Partial<BrandingTokens>;
  owner_avatar_url?: string | null;
  presets?: Record<string, Record<string, string>>;
}

export interface PublicTenant {
  id: string;
  name: string;
  slug: string;
  currency: string;
  tax_rate: number;
  subscription_tier: SubscriptionTier;
  branding: TenantBrandingInfo;
  location?: VenueLocation;
  hold_policy?: HoldPolicy;
  public_agenda?: PublicAgendaPolicy;
}

export interface PlanInfo {
  tier: SubscriptionTier;
  name_ar: string;
  name_en: string;
  price_monthly_usd: number;
  billing_currency?: 'USD' | 'SAR' | 'YER';
  price_monthly?: number;
  prices?: Record<'USD' | 'SAR' | 'YER', number>;
  max_halls: number;
  max_staff: number;
  max_staff_users?: number;
  max_monthly_bookings?: number;
  monthly_whatsapp_quota?: number;
  features?: Record<string, boolean>;
  features_ar: string[];
  features_en: string[];
}

export interface EntitlementSnapshot {
  tenant_id: string;
  subscription_tier: SubscriptionTier | string;
  subscription_status: string;
  billing_currency: 'USD' | 'SAR' | 'YER' | string;
  monthly_price_usd: number;
  custom_monthly_price?: number | null;
  prices: Record<'USD' | 'SAR' | 'YER', number>;
  trial_ends_at?: string | null;
  grace_ends_at?: string | null;
  quotas: {
    max_halls: number;
    max_staff_users: number;
    max_monthly_bookings: number;
    monthly_whatsapp_quota: number;
  };
  quota_overrides: Record<string, number>;
  features: Record<string, boolean>;
  feature_overrides: Record<string, boolean>;
  whatsapp_used_this_month: number;
  whatsapp_quota_reset_at?: string | null;
  feature_descriptions?: Record<string, { ar: string; en: string }>;
  fx_rates?: Record<string, number>;
}

export interface EntitlementCatalogResponse {
  fx_rates: Record<string, number>;
  tiers: Record<
    SubscriptionTier,
    {
      name_ar: string;
      name_en: string;
      price_monthly_usd: number;
      prices: Record<'USD' | 'SAR' | 'YER', number>;
      max_halls: number;
      max_staff_users: number;
      max_monthly_bookings: number;
      monthly_whatsapp_quota: number;
      features: Record<string, boolean>;
    }
  >;
  feature_descriptions: Record<string, { ar: string; en: string }>;
}

export interface PlatformAuditLogItem {
  id: string;
  actor_id?: string | null;
  actor_email: string | null;
  target_tenant_id: string | null;
  target_tenant_slug?: string | null;
  action: string;
  reason: string;
  previous_state?: Record<string, unknown> | null;
  new_state?: Record<string, unknown> | null;
  ip_address?: string | null;
  created_at: string;
}

export interface HallInfo {
  id: string;
  name: string;
  name_ar: string;
  capacity_banquet: number;
  capacity_theater: number;
  base_price: number;
  morning_price?: number | null;
  evening_price?: number | null;
  full_day_price?: number | null;
  combined_hall_rate_percent?: number;
  cleaning_buffer_minutes: number;
  combinable_with_hall_id: string | null;
  location?: VenueLocation;
  lifecycle?: RecordLifecycle;
  events_count?: number;
}

export interface PaymentMethodRecord {
  id: string;
  code: string;
  method?: string;
  provider_type: 'BANK_ACCOUNT' | 'DIGITAL_WALLET' | 'CASH' | 'CUSTOM' | string;
  label_ar: string;
  label_en: string;
  labelAr?: string;
  labelEn?: string;
  account_holder_name?: string | null;
  account_name?: string | null;
  account_number?: string | null;
  account?: string | null;
  iban?: string | null;
  merchant_code?: string | null;
  currency?: string | null;
  instructions_ar?: string | null;
  instructions_en?: string | null;
  supports_booking_payment?: boolean;
  supports_refund?: boolean;
  is_active: boolean;
  sort_order: number;
}

export interface PlatformInvoiceRecord {
  id: string;
  tenant_id: string;
  tenant_name?: string | null;
  tenant_slug?: string | null;
  invoice_number: string;
  subscription_tier: string;
  billing_cycle: string;
  amount: number;
  currency: string;
  status: string;
  payment_method_code?: string | null;
  transfer_reference?: string | null;
  notes?: string | null;
  issued_at: string;
  due_date?: string | null;
  paid_at?: string | null;
}

export interface MilestoneInfo {
  id: string;
  title: string;
  amount_due: number;
  due_date: string;
  paid_amount: number;
  payment_method: string | null;
  receipt_url: string | null;
  status: string;
  reviewer_remarks?: string | null;
  is_security_deposit?: boolean;
}

export interface PortalEvent {
  id: string;
  event_code: string;
  title?: string | null;
  event_type: string;
  hall_id: string;
  hall_name: string;
  hall_name_ar: string;
  start_time: string;
  end_time: string;
  status: string;
  created_at?: string;
  hold_expires_at?: string | null;
  guest_count: number;
  client_phone?: string | null;
  is_locked: boolean;
  closed_at?: string | null;
  closing_remarks?: string | null;
  security_status?: string;
  inspection?: {
    status: 'PASSED' | 'DAMAGE_CLAIMED';
    approval_status: string;
    deduction_amount: number;
    deduction_items: { category: string; description: string; amount: number; remarks?: string }[];
    notes: string | null;
    client_remarks: string | null;
    amendment_remarks: string | null;
  } | null;
  my_role: string;
  permissions: Record<string, boolean>;
  show_on_public_agenda?: boolean;
  public_agenda_display_mode?: PublicAgendaDisplayMode;
  public_agenda_status?: PublicAgendaStatus;
  public_agenda_effective_state?: PublicAgendaEffectiveState;
  tenant_public_agenda_enabled?: boolean;
  tenant_public_agenda_requires_approval?: boolean;
  invoice: {
    id: string;
    invoice_number: string;
    subtotal: number;
    discount_percent?: number;
    discount_amount: number;
    tax_amount: number;
    total_amount: number;
    security_deposit_amount: number;
    deposit_status: string;
    refund_voucher_number?: string | null;
    refund_payment_method?: string | null;
    status: string;
    milestones: MilestoneInfo[];
  } | null;
}

export interface SystemLookupItem {
  id: string;
  category: string;
  code: string;
  label_ar: string;
  label_en: string;
  sort_order: number;
  lifecycle: RecordLifecycle;
  usage_count?: number;
}

export interface CommunicationTemplateEntry {
  label_ar?: string;
  label_en?: string;
  title_ar: string;
  title_en: string;
  body_ar: string;
  body_en: string;
}

export interface CommunicationSettingsRecord {
  id: string;
  scope: 'TENANT' | 'PLATFORM';
  tenant_id: string | null;
  tenant_slug: string | null;
  tenant_name: string | null;
  whatsapp_enabled: boolean;
  sms_enabled: boolean;
  email_enabled: boolean;
  in_app_enabled: boolean;
  use_platform_fallback: boolean;
  whatsapp_provider: string;
  whatsapp_sender_number: string;
  whatsapp_phone_number_id: string;
  whatsapp_business_account_id: string;
  whatsapp_api_url: string;
  whatsapp_access_token_masked: string;
  has_whatsapp_token: boolean;
  sms_provider: string;
  sms_sender_id: string;
  sms_api_url: string;
  sms_api_key_masked: string;
  has_sms_api_key: boolean;
  email_provider: string;
  email_from_address: string;
  email_from_name_ar: string;
  email_from_name_en: string;
  email_reply_to: string;
  smtp_host: string;
  smtp_port: number;
  smtp_username: string;
  smtp_password_masked: string;
  has_smtp_password: boolean;
  smtp_use_tls: boolean;
  email_api_url: string;
  email_api_key_masked: string;
  has_email_api_key: boolean;
  alert_whatsapp_numbers: string[];
  alert_emails: string[];
  signature_ar: string;
  signature_en: string;
  templates_json: Record<string, CommunicationTemplateEntry>;
  triggers_json: Record<string, boolean>;
  monthly_whatsapp_quota?: number;
  whatsapp_used_this_month?: number;
  updated_at?: string | null;
}

export interface CommunicationLogsSummary {
  total: number;
  sent: number;
  simulated_fallback: number;
  failed: number;
  in_app: number;
}

export interface CommunicationLogItem {
  id: string;
  tenant_id: string | null;
  tenant_slug?: string | null;
  scope: 'TENANT' | 'PLATFORM';
  event_id: string | null;
  recipient_user_id: string | null;
  recipient_address: string | null;
  sender_address: string | null;
  channel: string;
  category: string;
  template_key: string | null;
  subject: string | null;
  title: string;
  content: string;
  delivery_status: string;
  provider_message_id: string | null;
  error_detail: string | null;
  retry_count: number;
  last_attempt_at: string | null;
  whatsapp_url: string | null;
  is_read: boolean;
  created_at: string;
}

export interface FloorPlanElement {
  id: string;
  type: 'ROUND_TABLE' | 'RECT_TABLE' | 'STAGE' | 'DANCE_FLOOR' | 'BUFFET' | 'DJ';
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  seats: number;
  label: string;
}

export type BackupScopeType = 'PLATFORM_DB' | 'TENANT_DATA';
export type BackupTriggerType = 'DAILY' | 'WEEKLY' | 'MANUAL' | 'PRE_RESTORE';
export type BackupStatusType = 'COMPLETED' | 'FAILED' | 'RESTORING';

export interface BackupRecordItem {
  id: string;
  scope: BackupScopeType;
  tenant_id: string | null;
  trigger_type: BackupTriggerType;
  status: BackupStatusType;
  filename: string;
  file_size_bytes: number;
  sha256_checksum: string;
  created_by_id: string | null;
  created_at: string;
  expires_at: string;
  downloaded_at: string | null;
  is_downloaded: boolean;
  is_expired: boolean;
  expires_in_seconds: number;
  notes: string | null;
}

export interface BackupDiskUsage {
  total_bytes: number;
  used_bytes: number;
  free_bytes: number;
  backup_dir_bytes: number;
  archive_files_count: number;
  retention_days: number;
  max_per_scope: number;
}

export interface BackupScheduleStatus {
  daily_enabled: boolean;
  weekly_enabled: boolean;
  retention_days: number;
  max_per_scope: number;
  latest_daily_at: string | null;
  latest_weekly_at: string | null;
  latest_manual_at: string | null;
  latest_pre_restore_at: string | null;
}

export interface BackupOffsiteReminder {
  retention_days: number;
  needs_attention: boolean;
  undownloaded_count: number;
  undownloaded_weekly_count: number;
  downloaded_count: number;
  latest_downloaded_at: string | null;
  recommended_backup_id: string | null;
  recommended_trigger_type: BackupTriggerType | null;
  next_expiring_at: string | null;
}

export interface BackupListResponse {
  scope: BackupScopeType | 'ALL';
  tenant_id?: string;
  tenant_slug?: string;
  items: BackupRecordItem[];
  disk_usage: BackupDiskUsage;
  schedule: BackupScheduleStatus;
  offsite_reminder: BackupOffsiteReminder;
}

export type AgentPortalRealm = 'PLATFORM' | 'STAFF' | 'CLIENT';
export type AgentIdentityMode = 'PLATFORM_STRATEGIST' | 'TENANT_COWORKER' | 'CLIENT_CONCIERGE';
export type AgentHideMode = 'VISIBLE' | 'HIDDEN_SESSION' | 'HIDDEN_ALWAYS';
export type AgentDialectCode = 'AUTO' | 'SANAANI' | 'TAIZZI' | 'ADENI' | 'HADHRAMI' | 'TIHAMI' | 'MSA' | 'EN';
export type AgentVoiceGender = 'FEMALE' | 'MALE';
export type AgentVoiceTone = 'FORMAL' | 'HOSPITABLE' | 'EXECUTIVE';
export type AgentAdoptionType = 'IMPORT_GUESTS' | 'IMPORT_INVENTORY' | 'RECORD_RECEIPT_DRAFT' | 'UPDATE_BEO_DRAFT';

export interface AgentUserPreferences {
  ui_icon_hidden: boolean;
  hide_mode: AgentHideMode;
  voice_enabled: boolean;
  voice_gender: AgentVoiceGender;
  voice_tone: AgentVoiceTone;
  preferred_dialect: AgentDialectCode;
  speaking_rate: number;
  speaker_match_opt_in: boolean;
  face_unlock_opt_in: boolean;
  updated_at: string;
}

export interface AgentAllowedTool {
  tool_name: string;
  mutating: boolean;
  requires_confirmation: boolean;
  title_ar: string;
  title_en: string;
}

export interface AgentSuggestedPrompt {
  label_ar: string;
  label_en: string;
  prompt_ar: string;
  prompt_en: string;
  tool_name?: string | null;
  mutating?: boolean;
}

export interface AgentSessionProfile {
  portal_realm: AgentPortalRealm;
  identity_mode: AgentIdentityMode;
  user_id: string;
  user_name: string;
  user_type: string;
  staff_role?: string | null;
  tenant_id?: string | null;
  tenant_slug?: string | null;
  tenant_name_ar?: string | null;
  tenant_name_en?: string | null;
  persona_title: string;
  persona_title_ar: string;
  persona_title_en: string;
  greeting: string;
  greeting_ar: string;
  greeting_en: string;
  allowed_tools: AgentAllowedTool[];
  suggested_prompts?: AgentSuggestedPrompt[];
  preferences: AgentUserPreferences;
  llm_configured?: boolean;
  cloud_tts_available?: boolean;
}

export interface AgentConversationItem {
  id: string;
  tenant_id?: string | null;
  portal_realm: AgentPortalRealm;
  user_id: string;
  identity_mode: AgentIdentityMode;
  title: string;
  is_pinned: boolean;
  is_archived: boolean;
  archived_at?: string | null;
  last_message_at: string;
  created_at: string;
}

export interface AgentMessageItem {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  spoken_content?: string | null;
  input_mode: 'text' | 'voice' | 'ocr' | 'file';
  tool_calls_json?: Array<{ tool_name: string; mutating?: boolean; result?: Record<string, unknown> }> | null;
  action_status?: string | null;
  spoken_chars_count?: number | null;
  created_at: string;
}

export interface AgentActionAuditItem {
  action_id: string;
  tool_name: string;
  arguments_json: Record<string, unknown>;
  preview_summary?: Record<string, unknown> | null;
  confirmed_by_user: boolean;
  execution_status: 'PENDING_CONFIRM' | 'CONFIRMED_EXECUTED' | 'EXECUTED_READONLY' | 'CANCELLED' | 'DENIED_RBAC' | string;
  result_summary?: Record<string, unknown> | null;
  expires_at?: string | null;
  executed_at?: string | null;
  created_at: string;
}

export interface AgentConversationDetailResponse {
  conversation: AgentConversationItem;
  messages: AgentMessageItem[];
  actions: AgentActionAuditItem[];
}

export interface AgentVoiceClausePacket {
  index: number;
  text: string;
  char_start: number;
  char_end: number;
  estimated_duration_ms: number;
  lang_tag: string;
  voice_gender: AgentVoiceGender;
  voice_tone: AgentVoiceTone;
  speaking_rate: number;
  audio_mime?: string;
  audio_base64?: string;
}

export interface AgentAttachmentStructured {
  detected_kind?: string;
  confidence?: number;
  receipt_fields?: {
    provider?: string | null;
    amount?: string | null;
    currency?: string | null;
    reference?: string | null;
    date?: string | null;
    event_code?: string | null;
  };
  guests?: Array<{ full_name: string; phone?: string; pass_type?: string }>;
  inventory_items?: Array<{ name_ar: string; quantity?: number | string; unit_price?: number | string; category?: string }>;
  beo_notes?: string[];
  image_metadata?: { width?: number; height?: number; format?: string };
  security_scan?: { injection_detected?: boolean; flags?: string[] };
  [key: string]: unknown;
}

export interface AgentAttachmentItem {
  id: string;
  conversation_id?: string | null;
  tenant_id?: string | null;
  portal_realm: AgentPortalRealm;
  user_id: string;
  file_name: string;
  mime_type: string;
  file_size: number;
  sha256_checksum: string;
  extracted_text: string;
  structured_json: AgentAttachmentStructured;
  adoption_status: string;
  created_at: string;
}

export interface AgentMemoryItemRecord {
  id: string;
  memory_key: string;
  memory_value: string;
  category: 'preference' | 'relationship' | 'glossary' | 'followup' | string;
  confidence: number;
  updated_at: string;
  created_at: string;
}

export interface AgentOfflineQueuedItem {
  id: string;
  created_at: string;
  message: string;
  locale: 'ar' | 'en';
  input_mode: 'text' | 'voice';
}

export type AgentGateVerdict =
  | 'APPROVED'
  | 'ALREADY_USED'
  | 'EXPIRED'
  | 'NOT_YET_VALID'
  | 'INVALID_OR_NOT_FOUND'
  | 'WRONG_EVENT_OR_TENANT';

export interface AgentGatePassDetails {
  pass_id: string;
  qr_masked: string;
  guest_display_name: string;
  party_count: number;
  vip_tier: string;
  pass_type: string;
  clearance_category: string;
  clearance_status: string;
  table_label?: string | null;
  event_id: string;
  event_code?: string | null;
  event_title?: string | null;
  hall_id?: string | null;
  hall_name?: string | null;
  is_checked_in: boolean;
  checked_in_at?: string | null;
  valid_from: string;
  valid_until: string;
  entry_allowance?: string;
  event_start_time?: string | null;
  event_end_time?: string | null;
}

export interface AgentGateVerifyResponse {
  verdict: AgentGateVerdict;
  reason_code: string;
  can_enter: boolean;
  qr_masked: string;
  injection_detected: boolean;
  security_flags: string[];
  spoken_announcement_ar: string;
  spoken_announcement_en: string;
  spoken_announcement: string;
  pass_details: AgentGatePassDetails | null;
  voice_clauses: AgentVoiceClausePacket[];
  pending_action?: AgentActionAuditItem | null;
}
