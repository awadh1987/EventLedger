'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAuthSession } from '@/components/providers/auth-provider';
import { useStreamingVoiceAgent } from '@/hooks/useStreamingVoiceAgent';
import { apiFetch, deriveUserRealm, getActiveSession } from '@/lib/api';
import type {
  AgentHideMode,
  AgentOfflineQueuedItem,
  AgentPortalRealm,
  AgentSessionProfile,
  AgentUserPreferences,
} from '@/lib/types';

interface AgentDockContextValue {
  locale: 'ar' | 'en';
  isAuthenticated: boolean;
  sessionProfile: AgentSessionProfile | null;
  profileLoading: boolean;
  drawerOpen: boolean;
  setDrawerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isLauncherHidden: boolean;
  hideMode: AgentHideMode;
  hideLauncher: (mode: 'HIDDEN_SESSION' | 'HIDDEN_ALWAYS') => Promise<void>;
  restoreLauncherAndOpen: () => Promise<void>;
  updatePreferences: (patch: Partial<AgentUserPreferences>) => Promise<AgentUserPreferences | null>;
  refreshSessionProfile: () => Promise<void>;
  activeConversationId: string | null;
  setActiveConversationId: React.Dispatch<React.SetStateAction<string | null>>;
  isOnline: boolean;
  offlineQueue: AgentOfflineQueuedItem[];
  enqueueOfflineCommand: (message: string, inputMode?: 'text' | 'voice') => AgentOfflineQueuedItem;
  flushOfflineQueue: () => Promise<number>;
  voice: ReturnType<typeof useStreamingVoiceAgent>;
  effectiveRealm: AgentPortalRealm | null;
  effectiveSlug: string;
}

const noopVoice: ReturnType<typeof useStreamingVoiceAgent> = {
  isSpeaking: false,
  activeMessageId: null,
  currentClauseIndex: null,
  currentClauseText: '',
  spokenCharsCount: 0,
  queuedCount: 0,
  isListening: false,
  interimTranscript: '',
  micMode: null,
  voiceError: null,
  lastBargeInNotice: null,
  setVoiceError: () => undefined,
  setLastBargeInNotice: () => undefined,
  unlockAudio: () => undefined,
  speakText: () => undefined,
  enqueueClause: () => undefined,
  prepareNewVoiceTurn: () => undefined,
  bindActiveTurnIds: () => undefined,
  bargeIn: async () => undefined,
  stopPlaybackSilent: () => undefined,
  startListening: async () => undefined,
  stopListening: () => undefined,
  startWavRecorder: async () => undefined,
};

const AgentDockContext = createContext<AgentDockContextValue>({
  locale: 'ar',
  isAuthenticated: false,
  sessionProfile: null,
  profileLoading: false,
  drawerOpen: false,
  setDrawerOpen: () => undefined,
  isLauncherHidden: false,
  hideMode: 'VISIBLE',
  hideLauncher: async () => undefined,
  restoreLauncherAndOpen: async () => undefined,
  updatePreferences: async () => null,
  refreshSessionProfile: async () => undefined,
  activeConversationId: null,
  setActiveConversationId: () => undefined,
  isOnline: true,
  offlineQueue: [],
  enqueueOfflineCommand: () => ({
    id: '',
    created_at: new Date().toISOString(),
    message: '',
    locale: 'ar',
    input_mode: 'text',
  }),
  flushOfflineQueue: async () => 0,
  voice: noopVoice,
  effectiveRealm: null,
  effectiveSlug: '',
});

export function useAgentDock() {
  return useContext(AgentDockContext);
}

function readOfflineQueue(storageKey: string): AgentOfflineQueuedItem[] {
  if (typeof window === 'undefined' || !storageKey) return [];
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeOfflineQueue(storageKey: string, items: AgentOfflineQueuedItem[]): void {
  if (typeof window === 'undefined' || !storageKey) return;
  try {
    if (items.length === 0) {
      localStorage.removeItem(storageKey);
    } else {
      localStorage.setItem(storageKey, JSON.stringify(items.slice(-50)));
    }
  } catch {
    // ignore quota errors
  }
}

export function AgentDockProvider({
  locale,
  children,
}: {
  locale: 'ar' | 'en';
  children: React.ReactNode;
}) {
  const { user, tenantSlug, isAuthenticated, loading: authLoading } = useAuthSession();

  const effectiveRealm: AgentPortalRealm | null = useMemo(() => {
    if (!user) return null;
    return deriveUserRealm(user);
  }, [user]);

  const effectiveSlug = useMemo(() => {
    if (!user || effectiveRealm === 'PLATFORM') return '';
    return (user.tenant_slug || tenantSlug || '').trim().toLowerCase();
  }, [effectiveRealm, tenantSlug, user]);

  const scopeKey = effectiveRealm === 'PLATFORM' ? 'platform' : effectiveSlug || 'default';
  const hiddenTokenKey = effectiveRealm ? `el_agent_hidden_token:${scopeKey}:${effectiveRealm}` : '';
  const hiddenSessionKey = effectiveRealm ? `el_agent_hidden_session:${scopeKey}:${effectiveRealm}` : '';
  const offlineQueueKey = effectiveRealm ? `el_agent_offline_queue:${scopeKey}:${effectiveRealm}` : '';

  const [sessionProfile, setSessionProfile] = useState<AgentSessionProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [sessionHiddenLocal, setSessionHiddenLocal] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [offlineQueue, setOfflineQueue] = useState<AgentOfflineQueuedItem[]>([]);

  const lastIdentitySigRef = useRef<string>('');
  const flushingQueueRef = useRef(false);

  const voice = useStreamingVoiceAgent({
    locale,
    voiceEnabled: Boolean(sessionProfile?.preferences?.voice_enabled ?? true),
    preferredDialect: sessionProfile?.preferences?.preferred_dialect ?? 'AUTO',
    voiceGender: sessionProfile?.preferences?.voice_gender ?? 'FEMALE',
    voiceTone: sessionProfile?.preferences?.voice_tone ?? 'EXECUTIVE',
    speakingRate: Number(sessionProfile?.preferences?.speaking_rate ?? 1),
    cloudTtsAvailable: Boolean(sessionProfile?.cloud_tts_available ?? sessionProfile?.llm_configured),
    realmOverride: effectiveRealm ?? undefined,
    slugOverride: effectiveSlug || undefined,
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setIsOnline(typeof navigator !== 'undefined' ? navigator.onLine : true);
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const refreshSessionProfile = useCallback(async () => {
    if (!isAuthenticated || !user || !effectiveRealm) {
      setSessionProfile(null);
      setSessionHiddenLocal(false);
      return;
    }
    const activeSess = getActiveSession(effectiveSlug || null, effectiveRealm);
    if (!activeSess?.token) {
      setSessionProfile(null);
      return;
    }

    setProfileLoading(true);
    try {
      const resolved = await apiFetch<AgentSessionProfile>(
        `/api/v1/agent/session/resolve?locale=${locale}`,
        {
          method: 'POST',
          body: { locale },
          silentProgress: true,
          realmOverride: effectiveRealm,
          slugOverride: effectiveSlug || undefined,
        },
        effectiveSlug || undefined
      );

      const tokenFp = activeSess.token.slice(-16);
      if (resolved?.preferences?.hide_mode === 'HIDDEN_SESSION') {
        const storedFp = typeof window !== 'undefined' && hiddenTokenKey ? localStorage.getItem(hiddenTokenKey) : null;
        let tabHidden = false;
        try {
          tabHidden = typeof window !== 'undefined' && hiddenSessionKey ? sessionStorage.getItem(hiddenSessionKey) === '1' : false;
        } catch {
          tabHidden = false;
        }
        if ((storedFp && storedFp === tokenFp) || tabHidden) {
          setSessionHiddenLocal(true);
          setSessionProfile(resolved);
        } else {
          // New login session detected: auto-restore HIDDEN_SESSION launcher
          setSessionHiddenLocal(false);
          try {
            const restoredPref = await apiFetch<AgentUserPreferences>(
              '/api/v1/agent/preferences',
              {
                method: 'PUT',
                silentProgress: true,
                realmOverride: effectiveRealm,
                slugOverride: effectiveSlug || undefined,
                body: { ui_icon_hidden: false, hide_mode: 'VISIBLE' },
              },
              effectiveSlug || undefined
            );
            setSessionProfile({ ...resolved, preferences: restoredPref });
          } catch {
            setSessionProfile({
              ...resolved,
              preferences: { ...resolved.preferences, ui_icon_hidden: false, hide_mode: 'VISIBLE' },
            });
          }
        }
      } else {
        setSessionHiddenLocal(false);
        setSessionProfile(resolved);
      }
    } catch {
      // Keep UI responsive even if offline when logged in
      setSessionProfile(null);
    } finally {
      setProfileLoading(false);
    }
  }, [effectiveRealm, effectiveSlug, hiddenSessionKey, hiddenTokenKey, isAuthenticated, locale, user]);

  const { stopPlaybackSilent, stopListening } = voice;

  useEffect(() => {
    if (authLoading) return;
    if (!isAuthenticated || !user || !effectiveRealm) {
      lastIdentitySigRef.current = '';
      stopPlaybackSilent();
      stopListening();
      setSessionProfile(null);
      setDrawerOpen(false);
      setActiveConversationId(null);
      setSessionHiddenLocal(false);
      setOfflineQueue([]);
      return;
    }

    const nextSig = `${user.id}:${effectiveRealm}:${effectiveSlug || 'platform'}:${locale}`;
    if (lastIdentitySigRef.current && lastIdentitySigRef.current !== nextSig) {
      stopPlaybackSilent();
      stopListening();
      setActiveConversationId(null);
      setDrawerOpen(false);
    }
    lastIdentitySigRef.current = nextSig;
    if (offlineQueueKey) {
      setOfflineQueue(readOfflineQueue(offlineQueueKey));
    }
    void refreshSessionProfile();
  }, [
    authLoading,
    effectiveRealm,
    effectiveSlug,
    isAuthenticated,
    locale,
    offlineQueueKey,
    refreshSessionProfile,
    stopListening,
    stopPlaybackSilent,
    user,
  ]);

  const updatePreferences = useCallback(
    async (patch: Partial<AgentUserPreferences>): Promise<AgentUserPreferences | null> => {
      if (!isAuthenticated || !user || !effectiveRealm) return null;
      if (patch.voice_gender !== undefined || patch.voice_enabled === false) {
        stopPlaybackSilent();
      }
      let rollbackPrefs: AgentUserPreferences | null = null;
      setSessionProfile((prev) => {
        if (!prev) return prev;
        rollbackPrefs = prev.preferences;
        return { ...prev, preferences: { ...prev.preferences, ...patch } };
      });
      try {
        const updated = await apiFetch<AgentUserPreferences>(
          '/api/v1/agent/preferences',
          {
            method: 'PUT',
            silentProgress: true,
            realmOverride: effectiveRealm,
            slugOverride: effectiveSlug || undefined,
            body: patch,
          },
          effectiveSlug || undefined
        );
        setSessionProfile((prev) => (prev ? { ...prev, preferences: updated } : prev));
        if (updated.hide_mode === 'VISIBLE' || !updated.ui_icon_hidden) {
          setSessionHiddenLocal(false);
          if (typeof window !== 'undefined' && hiddenTokenKey) {
            localStorage.removeItem(hiddenTokenKey);
            try {
              if (hiddenSessionKey) sessionStorage.removeItem(hiddenSessionKey);
            } catch {
              // ignore
            }
          }
        }
        return updated;
      } catch (err) {
        if (rollbackPrefs) {
          const prevSnapshot = rollbackPrefs;
          setSessionProfile((prev) => (prev ? { ...prev, preferences: prevSnapshot } : prev));
        }
        throw err;
      }
    },
    [effectiveRealm, effectiveSlug, hiddenSessionKey, hiddenTokenKey, isAuthenticated, stopPlaybackSilent, user]
  );

  const hideLauncher = useCallback(
    async (mode: 'HIDDEN_SESSION' | 'HIDDEN_ALWAYS') => {
      if (!effectiveRealm) return;
      const activeSess = getActiveSession(effectiveSlug || null, effectiveRealm);
      const tokenFp = activeSess?.token ? activeSess.token.slice(-16) : '';
      setDrawerOpen(false);
      if (mode === 'HIDDEN_SESSION') {
        setSessionHiddenLocal(true);
        if (typeof window !== 'undefined') {
          if (hiddenTokenKey && tokenFp) localStorage.setItem(hiddenTokenKey, tokenFp);
          try {
            if (hiddenSessionKey) sessionStorage.setItem(hiddenSessionKey, '1');
          } catch {
            // ignore
          }
        }
      } else {
        setSessionHiddenLocal(false);
      }
      try {
        await updatePreferences({ ui_icon_hidden: true, hide_mode: mode });
      } catch {
        // Optimistic fallback if offline
        setSessionProfile((prev) =>
          prev
            ? {
                ...prev,
                preferences: {
                  ...prev.preferences,
                  ui_icon_hidden: true,
                  hide_mode: mode,
                },
              }
            : prev
        );
      }
    },
    [effectiveRealm, effectiveSlug, hiddenSessionKey, hiddenTokenKey, updatePreferences]
  );

  const restoreLauncherAndOpen = useCallback(async () => {
    if (!isAuthenticated || !user || !effectiveRealm) return;
    setSessionHiddenLocal(false);
    if (typeof window !== 'undefined') {
      if (hiddenTokenKey) localStorage.removeItem(hiddenTokenKey);
      try {
        if (hiddenSessionKey) sessionStorage.removeItem(hiddenSessionKey);
      } catch {
        // ignore
      }
    }
    setDrawerOpen(true);
    try {
      await updatePreferences({ ui_icon_hidden: false, hide_mode: 'VISIBLE' });
    } catch {
      // Keep drawer open even if network request fails temporarily
    }
  }, [effectiveRealm, hiddenSessionKey, hiddenTokenKey, isAuthenticated, updatePreferences, user]);

  const enqueueOfflineCommand = useCallback(
    (message: string, inputMode: 'text' | 'voice' = 'text'): AgentOfflineQueuedItem => {
      const item: AgentOfflineQueuedItem = {
        id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        created_at: new Date().toISOString(),
        message,
        locale,
        input_mode: inputMode,
      };
      setOfflineQueue((prev) => {
        const next = [...prev, item];
        if (offlineQueueKey) writeOfflineQueue(offlineQueueKey, next);
        return next;
      });
      return item;
    },
    [locale, offlineQueueKey]
  );

  const flushOfflineQueue = useCallback(async (): Promise<number> => {
    if (flushingQueueRef.current || !isAuthenticated || !user || !effectiveRealm || !offlineQueueKey) {
      return 0;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;
    const queued = readOfflineQueue(offlineQueueKey);
    if (queued.length === 0) return 0;

    flushingQueueRef.current = true;
    let syncedCount = 0;
    const remaining: AgentOfflineQueuedItem[] = [];

    try {
      for (const item of queued) {
        try {
          const res = await apiFetch<{ conversation?: { id?: string } }>(
            '/api/v1/agent/chat/stream?stream=false',
            {
              method: 'POST',
              silentProgress: true,
              realmOverride: effectiveRealm,
              slugOverride: effectiveSlug || undefined,
              body: {
                message: item.message,
                conversation_id: activeConversationId,
                locale: item.locale,
                input_mode: item.input_mode,
              },
            },
            effectiveSlug || undefined
          );
          if (res?.conversation?.id && !activeConversationId) {
            setActiveConversationId(res.conversation.id);
          }
          syncedCount += 1;
        } catch {
          remaining.push(item);
        }
      }
      writeOfflineQueue(offlineQueueKey, remaining);
      setOfflineQueue(remaining);
      if (syncedCount > 0 && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('el:agent-offline-synced', { detail: { syncedCount } }));
      }
      return syncedCount;
    } finally {
      flushingQueueRef.current = false;
    }
  }, [activeConversationId, effectiveRealm, effectiveSlug, isAuthenticated, offlineQueueKey, user]);

  useEffect(() => {
    if (isOnline && isAuthenticated && user && offlineQueue.length > 0) {
      void flushOfflineQueue();
    }
  }, [flushOfflineQueue, isAuthenticated, isOnline, offlineQueue.length, user]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (!isAuthenticated || !user) return;
      const keyLower = (e.key || '').toLowerCase();
      const target = e.target as HTMLElement | null;
      const inEditable =
        Boolean(target) &&
        (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || Boolean(target?.isContentEditable));

      if ((e.ctrlKey || e.metaKey) && e.shiftKey && keyLower === 'a') {
        e.preventDefault();
        if (drawerOpen) {
          setDrawerOpen(false);
        } else {
          void restoreLauncherAndOpen();
        }
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && keyLower === 'a' && !inEditable) {
        e.preventDefault();
        if (drawerOpen) {
          setDrawerOpen(false);
        } else {
          void restoreLauncherAndOpen();
        }
      } else if (e.key === 'Escape' && drawerOpen) {
        e.preventDefault();
        setDrawerOpen(false);
      }
    };

    const onRestoreEvent = () => {
      void restoreLauncherAndOpen();
    };

    const onCloseTopLayer = (e: Event) => {
      if (drawerOpen) {
        e.preventDefault();
        setDrawerOpen(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('el:agent-restore', onRestoreEvent);
    window.addEventListener('el:close-top-layer', onCloseTopLayer);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('el:agent-restore', onRestoreEvent);
      window.removeEventListener('el:close-top-layer', onCloseTopLayer);
    };
  }, [drawerOpen, isAuthenticated, restoreLauncherAndOpen, user]);

  const hideMode: AgentHideMode = sessionProfile?.preferences?.hide_mode || (sessionHiddenLocal ? 'HIDDEN_SESSION' : 'VISIBLE');
  const isLauncherHidden =
    Boolean(sessionHiddenLocal) ||
    Boolean(sessionProfile?.preferences?.ui_icon_hidden) ||
    hideMode === 'HIDDEN_ALWAYS' ||
    hideMode === 'HIDDEN_SESSION';

  const value = useMemo<AgentDockContextValue>(
    () => ({
      locale,
      isAuthenticated: Boolean(isAuthenticated && user),
      sessionProfile,
      profileLoading,
      drawerOpen,
      setDrawerOpen,
      isLauncherHidden,
      hideMode,
      hideLauncher,
      restoreLauncherAndOpen,
      updatePreferences,
      refreshSessionProfile,
      activeConversationId,
      setActiveConversationId,
      isOnline,
      offlineQueue,
      enqueueOfflineCommand,
      flushOfflineQueue,
      voice,
      effectiveRealm,
      effectiveSlug,
    }),
    [
      activeConversationId,
      drawerOpen,
      effectiveRealm,
      effectiveSlug,
      enqueueOfflineCommand,
      flushOfflineQueue,
      hideLauncher,
      hideMode,
      isAuthenticated,
      isLauncherHidden,
      isOnline,
      locale,
      offlineQueue,
      profileLoading,
      refreshSessionProfile,
      restoreLauncherAndOpen,
      sessionProfile,
      updatePreferences,
      user,
      voice,
    ]
  );

  return <AgentDockContext.Provider value={value}>{children}</AgentDockContext.Provider>;
}
