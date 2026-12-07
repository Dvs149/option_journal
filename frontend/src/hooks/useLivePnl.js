import { useState, useEffect, useCallback, useRef } from 'react';
import api from '../api/client';
import { getIndianMarketStatus } from '../utils/holidays';

/**
 * Polls live LTP & unrealized/net P&L from /api/trades/live-pnl whenever active open/partial
 * trades are present during Indian F&O market hours (9:15 AM - 3:45 PM IST, Mon-Fri, non-holidays).
 * Fetches once on mount/filter change even outside market hours so closing LTPs still load,
 * and pauses 5s auto-polling outside market hours or while browser tab is hidden.
 */
export function useLivePnl({ enabled = true, params = {}, autoRefreshMs = 5000 } = {}) {
  const [livePositions, setLivePositions] = useState({});
  const [liveSummary, setLiveSummary] = useState({
    open_count: 0,
    resolved_count: 0,
    total_unrealized_pnl: 0,
    gross_profit_delta: 0,
    gross_loss_delta: 0,
    net_pnl_delta: 0,
  });
  const [liveSource, setLiveSource] = useState(null);
  const [liveUpdatedAt, setLiveUpdatedAt] = useState(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [marketStatus, setMarketStatus] = useState(() => getIndianMarketStatus());

  const reqSeqRef = useRef(0);
  const serializedParams = JSON.stringify(params || {});

  const fetchLive = useCallback(
    async (force = false) => {
      if (!enabled) {
        setLivePositions({});
        setLiveSummary({
          open_count: 0,
          resolved_count: 0,
          total_unrealized_pnl: 0,
          gross_profit_delta: 0,
          gross_loss_delta: 0,
          net_pnl_delta: 0,
        });
        setLiveSource(null);
        return;
      }

      const reqId = ++reqSeqRef.current;
      try {
        setLiveLoading(true);
        const parsedParams = JSON.parse(serializedParams);
        const res = await api.get('/trades/live-pnl', {
          params: {
            ...parsedParams,
            ...(force ? { force: 1 } : {}),
          },
        });

        if (reqId !== reqSeqRef.current) return;

        const data = res.data || {};
        setLivePositions(data.positions && !Array.isArray(data.positions) ? data.positions : {});
        setLiveSummary(
          data.summary || {
            open_count: 0,
            resolved_count: 0,
            total_unrealized_pnl: 0,
            gross_profit_delta: 0,
            gross_loss_delta: 0,
            net_pnl_delta: 0,
          }
        );
        setLiveSource(data.source || null);
        setLiveUpdatedAt(data.timestamp || new Date().toISOString());
      } catch (err) {
        console.warn('Live P&L fetch skipped:', err?.message || err);
      } finally {
        if (reqId === reqSeqRef.current) {
          setLiveLoading(false);
        }
      }
    },
    [enabled, serializedParams]
  );

  // Fetch immediately on mount or filter change when enabled
  useEffect(() => {
    fetchLive(false);
  }, [fetchLive]);

  // Listen to global trade updates
  useEffect(() => {
    const onUpdated = () => {
      if (enabled) fetchLive(true);
    };
    window.addEventListener('trades-updated', onUpdated);
    return () => window.removeEventListener('trades-updated', onUpdated);
  }, [enabled, fetchLive]);

  // Re-evaluate market open/closed window every 30s and when tab regains focus
  useEffect(() => {
    const syncMarketStatus = () => {
      const next = getIndianMarketStatus();
      setMarketStatus((prev) =>
        prev.isOpen === next.isOpen && prev.reason === next.reason ? prev : next
      );
    };
    syncMarketStatus();
    const marketTimer = setInterval(syncMarketStatus, 30000);
    window.addEventListener('focus', syncMarketStatus);
    return () => {
      clearInterval(marketTimer);
      window.removeEventListener('focus', syncMarketStatus);
    };
  }, []);

  // Auto-poll ONLY while enabled, autoRefresh is on, inside market hours, and at least one open trade exists
  useEffect(() => {
    if (
      !enabled ||
      !autoRefresh ||
      !marketStatus.isOpen ||
      autoRefreshMs <= 0 ||
      (liveSummary?.open_count || 0) <= 0
    ) {
      return undefined;
    }

    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!getIndianMarketStatus().isOpen) {
        setMarketStatus(getIndianMarketStatus());
        return;
      }
      fetchLive(false);
    }, autoRefreshMs);

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        const next = getIndianMarketStatus();
        setMarketStatus(next);
        if (next.isOpen) {
          fetchLive(false);
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [enabled, autoRefresh, marketStatus.isOpen, autoRefreshMs, liveSummary?.open_count, fetchLive]);

  return {
    livePositions,
    liveSummary,
    liveSource,
    liveUpdatedAt,
    liveLoading,
    autoRefresh,
    setAutoRefresh,
    isMarketOpen: marketStatus.isOpen,
    marketStatusReason: marketStatus.reason,
    refreshLivePnl: () => fetchLive(true),
  };
}
