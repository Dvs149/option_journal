import { useState, useEffect, useCallback, useRef } from 'react';
import api from '../api/client';
import { getIndianMarketStatus } from '../utils/holidays';

const LIVE_MODE_STORAGE_KEY = 'tj_live_pnl_mode';

function getInitialLiveMode() {
  try {
    const saved = localStorage.getItem(LIVE_MODE_STORAGE_KEY);
    if (saved === 'ws' || saved === 'polling' || saved === 'paused') {
      return saved;
    }
  } catch {}
  return 'ws';
}

/**
 * Streams live LTP & unrealized/net P&L via local WebSocket relay (/ws/live-pnl -> Zerodha Kite WS)
 * with selectable / automatic fallback to HTTP /api/trades/live-pnl polling (Auto 5s) during
 * Indian F&O market hours (9:15 AM - 3:45 PM IST, Mon-Fri, non-holidays).
 * Fetches once on mount/filter change even outside market hours so closing LTPs still load,
 * and pauses streaming/polling outside market hours or while browser tab is hidden.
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
  const [liveMode, setLiveModeState] = useState(getInitialLiveMode); // 'ws' | 'polling' | 'paused'
  const [marketStatus, setMarketStatus] = useState(() => getIndianMarketStatus());
  const [streamMode, setStreamMode] = useState('idle'); // 'ws' | 'polling' | 'idle'
  const [tabVisible, setTabVisible] = useState(() => (typeof document === 'undefined' ? true : !document.hidden));

  const reqSeqRef = useRef(0);
  const wsRef = useRef(null);
  const serializedParams = JSON.stringify(params || {});

  const setLiveMode = useCallback((nextModeOrUpdater) => {
    setLiveModeState((prev) => {
      const next = typeof nextModeOrUpdater === 'function' ? nextModeOrUpdater(prev) : nextModeOrUpdater;
      const normalized = next === 'polling' || next === 'paused' ? next : 'ws';
      try {
        localStorage.setItem(LIVE_MODE_STORAGE_KEY, normalized);
      } catch {}
      return normalized;
    });
  }, []);

  const autoRefresh = liveMode !== 'paused';
  const setAutoRefresh = useCallback(
    (next) => {
      const val = typeof next === 'function' ? next(autoRefresh) : next;
      setLiveMode(val ? 'ws' : 'paused');
    },
    [autoRefresh, setLiveMode]
  );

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
      if (!enabled) return;
      fetchLive(true);
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        try {
          wsRef.current.send(JSON.stringify({ type: 'refresh', params: JSON.parse(serializedParams) }));
        } catch {}
      }
    };
    window.addEventListener('trades-updated', onUpdated);
    return () => window.removeEventListener('trades-updated', onUpdated);
  }, [enabled, fetchLive, serializedParams]);

  // Re-evaluate market open/closed window every 30s and track tab visibility
  useEffect(() => {
    const syncMarketStatus = () => {
      const next = getIndianMarketStatus();
      setMarketStatus((prev) =>
        prev.isOpen === next.isOpen && prev.reason === next.reason ? prev : next
      );
    };
    const syncVisibility = () => {
      const visible = typeof document === 'undefined' ? true : !document.hidden;
      setTabVisible(visible);
      if (visible) syncMarketStatus();
    };
    syncMarketStatus();
    const marketTimer = setInterval(syncMarketStatus, 30000);
    window.addEventListener('focus', syncMarketStatus);
    document.addEventListener('visibilitychange', syncVisibility);
    return () => {
      clearInterval(marketTimer);
      window.removeEventListener('focus', syncMarketStatus);
      document.removeEventListener('visibilitychange', syncVisibility);
    };
  }, []);

  // Connect real-time WebSocket stream (when liveMode === 'ws') or Auto 5s polling during market hours
  useEffect(() => {
    const openCount = liveSummary?.open_count || 0;
    if (!enabled || liveMode === 'paused' || !marketStatus.isOpen || !tabVisible || openCount <= 0) {
      setStreamMode('idle');
      if (wsRef.current) {
        try { wsRef.current.close(); } catch {}
        wsRef.current = null;
      }
      return undefined;
    }

    const token = localStorage.getItem('tj_token');
    let cancelled = false;
    let pollTimer = null;
    let wsRetryTimer = null;
    let wsStreaming = false;

    const startPolling = () => {
      if (pollTimer || autoRefreshMs <= 0) return;
      setStreamMode('polling');
      pollTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        if (!getIndianMarketStatus().isOpen) {
          setMarketStatus(getIndianMarketStatus());
          return;
        }
        fetchLive(false);
      }, autoRefreshMs);
    };

    const stopPolling = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    // If user selected Auto 5s explicitly (pausing WebSocket), skip WS completely and poll every 5s
    if (liveMode === 'polling') {
      if (wsRef.current) {
        try { wsRef.current.close(); } catch {}
        wsRef.current = null;
      }
      fetchLive(false);
      startPolling();
      return () => {
        cancelled = true;
        stopPolling();
      };
    }

    const connectWs = () => {
      if (cancelled || !token || typeof WebSocket === 'undefined') {
        startPolling();
        return;
      }

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws/live-pnl`;

      let ws;
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        startPolling();
        return;
      }
      wsRef.current = ws;

      const connectTimeout = setTimeout(() => {
        if (!cancelled && !wsStreaming && ws.readyState !== WebSocket.OPEN) {
          try { ws.close(); } catch {}
          startPolling();
        }
      }, 2500);

      ws.onopen = () => {
        if (cancelled) {
          ws.close();
          return;
        }
        try {
          ws.send(
            JSON.stringify({
              type: 'subscribe',
              token,
              params: JSON.parse(serializedParams),
            })
          );
        } catch {
          startPolling();
        }
      };

      ws.onmessage = (ev) => {
        if (cancelled) return;
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'live_pnl') {
            clearTimeout(connectTimeout);
            wsStreaming = true;
            stopPolling();
            setStreamMode('ws');
            if (msg.positions && !Array.isArray(msg.positions)) {
              setLivePositions(msg.positions);
            }
            if (msg.summary) {
              setLiveSummary(msg.summary);
            }
            setLiveSource(msg.source || 'zerodha_ws');
            setLiveUpdatedAt(msg.timestamp || new Date().toISOString());
          } else if (msg.type === 'ws_fallback') {
            clearTimeout(connectTimeout);
            wsStreaming = false;
            startPolling();
            if (msg.reason && !String(msg.reason).includes('kite_disabled') && !String(msg.reason).includes('no_kite_tokens')) {
              clearTimeout(wsRetryTimer);
              wsRetryTimer = setTimeout(() => {
                if (!cancelled && ws.readyState === WebSocket.OPEN) {
                  try {
                    ws.send(JSON.stringify({ type: 'refresh', params: JSON.parse(serializedParams) }));
                  } catch {}
                }
              }, 15000);
            }
          }
        } catch {
          // ignore malformed WS frames
        }
      };

      ws.onerror = () => {
        clearTimeout(connectTimeout);
        if (!cancelled) startPolling();
      };

      ws.onclose = () => {
        clearTimeout(connectTimeout);
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        wsStreaming = false;
        if (cancelled) return;
        startPolling();
        clearTimeout(wsRetryTimer);
        wsRetryTimer = setTimeout(() => {
          if (!cancelled && getIndianMarketStatus().isOpen) {
            connectWs();
          }
        }, 10000);
      };
    };

    connectWs();

    return () => {
      cancelled = true;
      stopPolling();
      clearTimeout(wsRetryTimer);
      if (wsRef.current) {
        try { wsRef.current.close(); } catch {}
        wsRef.current = null;
      }
    };
  }, [enabled, liveMode, marketStatus.isOpen, tabVisible, autoRefreshMs, liveSummary?.open_count, serializedParams, fetchLive]);

  const refreshLivePnl = useCallback(() => {
    fetchLive(true);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify({ type: 'refresh', params: JSON.parse(serializedParams) }));
      } catch {}
    }
  }, [fetchLive, serializedParams]);

  return {
    livePositions,
    liveSummary,
    liveSource,
    liveUpdatedAt,
    liveLoading,
    liveMode,
    setLiveMode,
    autoRefresh,
    setAutoRefresh,
    isMarketOpen: marketStatus.isOpen,
    marketStatusReason: marketStatus.reason,
    streamMode,
    refreshLivePnl,
  };
}
