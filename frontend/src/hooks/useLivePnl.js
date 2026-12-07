import { useState, useEffect, useCallback, useRef } from 'react';
import api from '../api/client';

/**
 * Polls live LTP & unrealized/net P&L from /api/trades/live-pnl whenever active open/partial
 * trades are present. Automatically pauses while browser tab is hidden.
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

  // Auto-poll only while enabled, autoRefresh is on, and at least one open trade exists
  useEffect(() => {
    if (!enabled || !autoRefresh || autoRefreshMs <= 0 || (liveSummary?.open_count || 0) <= 0) {
      return undefined;
    }

    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchLive(false);
    }, autoRefreshMs);

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        fetchLive(false);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [enabled, autoRefresh, autoRefreshMs, liveSummary?.open_count, fetchLive]);

  return {
    livePositions,
    liveSummary,
    liveSource,
    liveUpdatedAt,
    liveLoading,
    autoRefresh,
    setAutoRefresh,
    refreshLivePnl: () => fetchLive(true),
  };
}
