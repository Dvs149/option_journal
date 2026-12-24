const PENDING_ZERODHA_SYNC_KEY = 'tj_pending_zerodha_sync';
const MAX_PENDING_AGE_MS = 10 * 60 * 1000;

/**
 * Redirects the browser to Zerodha Kite OAuth login and queues an automatic
 * Sync Zerodha resume once authentication finishes and redirects back.
 */
export function startZerodhaLoginForSync({ loginUrl, showToast, navigate } = {}) {
  if (typeof window === 'undefined') return;

  if (!loginUrl) {
    showToast?.('Zerodha Kite API key not configured. Please connect Kite first.', 'warning');
    navigate?.('/zerodha');
    return;
  }

  try {
    localStorage.setItem(
      PENDING_ZERODHA_SYNC_KEY,
      JSON.stringify({
        returnTo: `${window.location.pathname}${window.location.search}`,
        ts: Date.now(),
      })
    );
  } catch {
    // ignore storage quota errors
  }

  if (window.location.origin) {
    fetch(`http://localhost:5173/__set_origin?origin=${encodeURIComponent(window.location.origin)}`, {
      mode: 'no-cors',
    }).catch(() => {});
  }

  showToast?.('Zerodha session expired. Redirecting to Zerodha Kite login...', 'info');
  window.location.assign(loginUrl);
}

/**
 * Reads and clears any unexpired pending Zerodha sync request saved prior to OAuth redirect.
 */
export function consumePendingZerodhaSync() {
  try {
    const raw = localStorage.getItem(PENDING_ZERODHA_SYNC_KEY);
    if (!raw) return null;
    localStorage.removeItem(PENDING_ZERODHA_SYNC_KEY);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.ts !== 'number' || Date.now() - parsed.ts > MAX_PENDING_AGE_MS) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
