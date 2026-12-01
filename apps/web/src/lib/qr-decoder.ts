'use client';

import jsQR from 'jsqr';

export interface BarcodeDetectorLike {
  detect: (source: ImageBitmap | HTMLVideoElement | HTMLCanvasElement) => Promise<Array<{ rawValue?: string }>>;
}

interface CapacitorBarcodeScannerPlugin {
  checkPermissions?: () => Promise<{ camera?: string }>;
  requestPermissions?: () => Promise<{ camera?: string }>;
  isSupported?: () => Promise<{ supported?: boolean }>;
  isGoogleBarcodeScannerModuleAvailable?: () => Promise<{ available?: boolean }>;
  installGoogleBarcodeScannerModule?: () => Promise<void>;
  scan?: (options?: { formats?: string[] }) => Promise<{ barcodes?: { rawValue?: string; displayValue?: string }[] }>;
}

export function getNativeQrBarcodeDetector(): BarcodeDetectorLike | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike;
  };
  if (!win.BarcodeDetector) return null;
  try {
    return new win.BarcodeDetector({ formats: ['qr_code'] });
  } catch {
    return null;
  }
}

export async function decodeQrFromVideoElement(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  detector: BarcodeDetectorLike | null
): Promise<string> {
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    return '';
  }

  if (detector) {
    try {
      const hits = await detector.detect(video);
      const nativeVal = hits?.[0]?.rawValue?.trim();
      if (nativeVal) return nativeVal;
    } catch {
      // Fall through to canvas + jsQR decoding
    }
  }

  const maxWidth = 640;
  const scale = Math.min(1, maxWidth / video.videoWidth);
  const targetW = Math.max(1, Math.round(video.videoWidth * scale));
  const targetH = Math.max(1, Math.round(video.videoHeight * scale));

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return '';

  ctx.drawImage(video, 0, 0, targetW, targetH);
  const imgData = ctx.getImageData(0, 0, targetW, targetH);
  const decoded = jsQR(imgData.data, targetW, targetH, {
    inversionAttempts: 'attemptBoth',
  });
  return decoded?.data?.trim() || '';
}

export async function decodeQrFromImageFile(file: File): Promise<string> {
  if (typeof window === 'undefined' || !file) return '';
  const detector = getNativeQrBarcodeDetector();

  if (typeof createImageBitmap === 'function') {
    let bmp: ImageBitmap | null = null;
    try {
      bmp = await createImageBitmap(file);
      if (detector) {
        try {
          const hits = await detector.detect(bmp);
          const nativeVal = hits?.[0]?.rawValue?.trim();
          if (nativeVal) return nativeVal;
        } catch {
          // Fall through to canvas + jsQR
        }
      }

      const maxDim = 1024;
      const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height, 1));
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(bmp, 0, 0, w, h);
        const imgData = ctx.getImageData(0, 0, w, h);
        const decoded = jsQR(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
        if (decoded?.data?.trim()) return decoded.data.trim();
      }
    } catch {
      return '';
    } finally {
      bmp?.close?.();
    }
    return '';
  }

  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 1024;
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight, 1));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve('');
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const imgData = ctx.getImageData(0, 0, w, h);
        const decoded = jsQR(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
        resolve(decoded?.data?.trim() || '');
      } catch {
        resolve('');
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve('');
    };
    img.src = objectUrl;
  });
}

export async function ensureCapacitorCameraPermission(): Promise<'GRANTED' | 'DENIED' | 'UNAVAILABLE'> {
  if (typeof window === 'undefined') return 'UNAVAILABLE';
  const w = window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      Plugins?: {
        BarcodeScanner?: CapacitorBarcodeScannerPlugin;
        BarcodeScanning?: CapacitorBarcodeScannerPlugin;
      };
    };
  };
  const cap = w.Capacitor;
  const isNative = Boolean(cap?.isNativePlatform ? cap.isNativePlatform() : cap);
  if (!isNative) return 'UNAVAILABLE';

  const scanner = cap?.Plugins?.BarcodeScanner ?? cap?.Plugins?.BarcodeScanning;
  if (!scanner?.checkPermissions) return 'GRANTED';

  try {
    const perm = await scanner.checkPermissions();
    if (perm?.camera === 'granted') return 'GRANTED';
    if (scanner.requestPermissions) {
      const req = await scanner.requestPermissions();
      return req?.camera === 'granted' ? 'GRANTED' : 'DENIED';
    }
  } catch {
    // Allow getUserMedia WebView permission handler to prompt directly
  }
  return 'GRANTED';
}

export async function tryNativeCapacitorQrScan(
  locale: 'ar' | 'en',
  onNotice?: (notice: { title: string; detail: string }) => void
): Promise<
  | { status: 'SCANNED'; raw: string }
  | { status: 'CANCELLED' }
  | { status: 'PERMISSION_DENIED' }
  | { status: 'UNAVAILABLE' }
> {
  if (typeof window === 'undefined') {
    return { status: 'UNAVAILABLE' };
  }
  const w = window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      Plugins?: {
        BarcodeScanner?: CapacitorBarcodeScannerPlugin;
        BarcodeScanning?: CapacitorBarcodeScannerPlugin;
      };
    };
  };
  const cap = w.Capacitor;
  const isNative = Boolean(cap?.isNativePlatform ? cap.isNativePlatform() : cap);
  const scanner = cap?.Plugins?.BarcodeScanner ?? cap?.Plugins?.BarcodeScanning;
  if (!isNative || !scanner?.scan) {
    return { status: 'UNAVAILABLE' };
  }

  const isRtl = locale === 'ar';
  try {
    if (scanner.isSupported) {
      const sup = await scanner.isSupported();
      if (sup?.supported === false) {
        return { status: 'UNAVAILABLE' };
      }
    }

    if (scanner.checkPermissions) {
      const perm = await scanner.checkPermissions();
      if (perm?.camera !== 'granted' && scanner.requestPermissions) {
        const req = await scanner.requestPermissions();
        if (req?.camera !== 'granted') {
          return { status: 'PERMISSION_DENIED' };
        }
      }
    }

    if (scanner.isGoogleBarcodeScannerModuleAvailable && scanner.installGoogleBarcodeScannerModule) {
      const avail = await scanner.isGoogleBarcodeScannerModuleAvailable();
      if (avail?.available === false) {
        onNotice?.({
          title: isRtl ? 'جارٍ تهيئة ماسح Google...' : 'Preparing Google Barcode Scanner...',
          detail: isRtl
            ? 'يتم تنزيل وحدة القراءة الضوئية لأول مرة على هذا الجهاز.'
            : 'Downloading Google Barcode Scanner module for first-time use.',
        });
        await scanner.installGoogleBarcodeScannerModule();
      }
    }

    const result = await scanner.scan({ formats: ['QR_CODE'] });
    const raw = (result?.barcodes?.[0]?.rawValue || result?.barcodes?.[0]?.displayValue || '').trim();
    if (raw) {
      return { status: 'SCANNED', raw };
    }
    return { status: 'CANCELLED' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    if (msg.toLowerCase().includes('cancel')) {
      return { status: 'CANCELLED' };
    }
    return { status: 'UNAVAILABLE' };
  }
}
