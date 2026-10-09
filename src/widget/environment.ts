import type { ErrorKind } from './strings';

/** In-app webviews that block or break getUserMedia. */
export function isInAppBrowser(ua = navigator.userAgent): boolean {
  return /(FBAN|FBAV|Instagram|VKClient|vkontakte|Telegram|Line\/|MicroMessenger|OKApp|YandexSearch\/[\d.]+ \(.*WebView)/i.test(ua);
}

export function hasWebGL2(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!c.getContext('webgl2');
  } catch {
    return false;
  }
}

export function cameraPrecheck(): ErrorKind | null {
  if (!hasWebGL2()) return 'webgl';
  if (!window.isSecureContext) return 'insecure';
  if (!navigator.mediaDevices?.getUserMedia) return isInAppBrowser() ? 'inapp' : 'nocamera';
  return null;
}

export function cameraErrorKind(err: unknown): ErrorKind {
  const name = (err as { name?: string })?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return isInAppBrowser() ? 'inapp' : 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'NotReadableError') return 'nocamera';
  return 'nocamera';
}

/**
 * Starting tier only: transmission, camera reflections and the hair mask are enabled on capable devices, and
 * the engine then drops quality step by step if camera frames start being skipped.
 */
export function guessTier(): 'high' | 'low' {
  const mem = (navigator as { deviceMemory?: number }).deviceMemory;
  const cores = navigator.hardwareConcurrency ?? 4;
  if (mem !== undefined && mem < 4) return 'low';
  if (cores < 4) return 'low';
  return 'high';
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}
