'use client';

export interface ActionProgressState {
  activeCount: number;
  titleAr: string;
  titleEn: string;
  detailAr: string;
  detailEn: string;
}

type Listener = (state: ActionProgressState) => void;

const DEFAULT_STATE: ActionProgressState = {
  activeCount: 0,
  titleAr: 'جاري تنفيذ الإجراء...',
  titleEn: 'Executing action...',
  detailAr: 'جاري معالجة الطلب وتحديث البيانات',
  detailEn: 'Processing request and syncing updates',
};

let state: ActionProgressState = { ...DEFAULT_STATE };
const listeners = new Set<Listener>();
let showTimer: ReturnType<typeof setTimeout> | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;
let visibleSince = 0;
let modalVisible = false;
const MIN_VISIBLE_MS = 280;
const modalListeners = new Set<(visible: boolean, current: ActionProgressState) => void>();

function emit() {
  for (const fn of listeners) fn({ ...state });
  for (const fn of modalListeners) fn(modalVisible, { ...state });
}

export function subscribeActionProgress(listener: Listener): () => void {
  listeners.add(listener);
  listener({ ...state });
  return () => listeners.delete(listener);
}

export function subscribeActionPopup(
  listener: (visible: boolean, current: ActionProgressState) => void,
): () => void {
  modalListeners.add(listener);
  listener(modalVisible, { ...state });
  return () => modalListeners.delete(listener);
}

export function beginActionProgress(opts?: {
  titleAr?: string;
  titleEn?: string;
  detailAr?: string;
  detailEn?: string;
  delayMs?: number;
}): () => void {
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }

  state = {
    activeCount: state.activeCount + 1,
    titleAr: opts?.titleAr || DEFAULT_STATE.titleAr,
    titleEn: opts?.titleEn || DEFAULT_STATE.titleEn,
    detailAr: opts?.detailAr || DEFAULT_STATE.detailAr,
    detailEn: opts?.detailEn || DEFAULT_STATE.detailEn,
  };

  const delay = opts?.delayMs ?? 120;
  if (!modalVisible && !showTimer) {
    if (delay <= 0) {
      modalVisible = true;
      visibleSince = Date.now();
      emit();
    } else {
      showTimer = setTimeout(() => {
        showTimer = null;
        if (state.activeCount > 0) {
          modalVisible = true;
          visibleSince = Date.now();
          emit();
        }
      }, delay);
    }
  } else {
    emit();
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    state = {
      ...state,
      activeCount: Math.max(0, state.activeCount - 1),
    };
    if (state.activeCount === 0) {
      if (showTimer) {
        clearTimeout(showTimer);
        showTimer = null;
      }
      if (modalVisible) {
        const elapsed = Date.now() - visibleSince;
        const remaining = Math.max(0, MIN_VISIBLE_MS - elapsed);
        if (remaining > 0) {
          hideTimer = setTimeout(() => {
            hideTimer = null;
            if (state.activeCount === 0) {
              modalVisible = false;
              state = { ...DEFAULT_STATE };
              emit();
            }
          }, remaining);
          emit();
          return;
        }
      }
      modalVisible = false;
      state = { ...DEFAULT_STATE };
    }
    emit();
  };
}

/**
 * Triggers brief, non-flickering 12-cycle visual feedback during section/tab/modal transitions.
 */
export function pulseTransitionProgress(opts?: {
  titleAr?: string;
  titleEn?: string;
  detailAr?: string;
  detailEn?: string;
  durationMs?: number;
}): void {
  if (typeof window === 'undefined') return;
  const duration = Math.max(180, opts?.durationMs ?? 300);
  const stop = beginActionProgress({
    delayMs: 0,
    titleAr: opts?.titleAr || 'جاري تحديث الواجهة...',
    titleEn: opts?.titleEn || 'Updating view...',
    detailAr: opts?.detailAr || 'يرجى الانتظار لحظة لإتمام الانتقال',
    detailEn: opts?.detailEn || 'Preparing the selected view cleanly',
  });
  window.setTimeout(() => {
    stop();
  }, duration);
}

export async function runWithActionPopup<T>(
  task: () => Promise<T>,
  opts?: {
    titleAr?: string;
    titleEn?: string;
    detailAr?: string;
    detailEn?: string;
  },
): Promise<T> {
  const stop = beginActionProgress({ ...opts, delayMs: 0 });
  try {
    return await task();
  } finally {
    stop();
  }
}
