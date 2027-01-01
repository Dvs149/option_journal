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
 * Streams real-time spot price & Strategy Builder leg LTPs via local WebSocket relay
 * (/ws/live-pnl -> Zerodha Kite WS) with automatic / selectable Auto 5s fallback
 * (POST /api/strategy-builder/live-quotes) during Indian F&O market hours.
 */
export function useBuilderLiveQuotes({
  symbol,
  expiry,
  legs,
  onQuotesApplied,
  autoRefreshMs = 5000,
} = {}) {
  const [liveMode, setLiveModeState] = useState(getInitialLiveMode);
  const [streamMode, setStreamMode] = useState('idle'); // 'ws' | 'polling' | 'idle'
  const [liveSource, setLiveSource] = useState(null);
  const [liveUpdatedAt, setLiveUpdatedAt] = useState(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [marketStatus, setMarketStatus] = useState(() => getIndianMarketStatus());
  const [tabVisible, setTabVisible] = useState(() => (typeof document === 'undefined' ? true : !document.hidden));

  const onQuotesRef = useRef(onQuotesApplied);
  onQuotesRef.current = onQuotesApplied;

  const wsRef = useRef(null);
  const reqSeqRef = useRef(0);

  // Only identity/strike/type/expiry changes re-trigger subscription (never ltp/lots updates)
  const serializedLegs = JSON.stringify(
    (legs || [])
      .filter((l) => l && l.isActive !== false && Number(l.strike) > 0 && (l.type === 'CE' || l.type === 'PE'))
      .map((l, idx) => ({
        id: l.id || `leg_${idx}`,
        type: l.type,
        strike: Number(l.strike),
        expiry: l.expiry || expiry || '',
        entryPrice: Number(l.entryPrice || l.ltp || 0),
      }))
  );

  const serializedLegsRef = useRef(serializedLegs);
  serializedLegsRef.current = serializedLegs;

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

  const fetchBuilderQuotes = useCallback(
    async (force = false) => {
      if (!symbol) return;
      const reqId = ++reqSeqRef.current;
      try {
        setLiveLoading(true);
        const legInputs = JSON.parse(serializedLegsRef.current || '[]');
        const res = await api.post('/strategy-builder/live-quotes', {
          symbol,
          expiry: expiry || null,
          legs: legInputs,
          force: force ? 1 : 0,
        });
        if (reqId !== reqSeqRef.current) return;
        const data = res.data || {};
        if (data.status === 'success') {
          setLiveSource(data.source || 'nse_live');
          setLiveUpdatedAt(data.timestamp || new Date().toISOString());
          onQuotesRef.current?.(data);
        }
      } catch (err) {
        console.warn('Builder live quote fetch skipped:', err?.message || err);
      } finally {
        if (reqId === reqSeqRef.current) {
          setLiveLoading(false);
        }
      }
    },
    [symbol, expiry]
  );

  // Initial fetch on mount / symbol / expiry / leg signature change (even after market hours)
  useEffect(() => {
    fetchBuilderQuotes(false);
  }, [symbol, expiry, serializedLegs, fetchBuilderQuotes]);

  // Track market hours & tab visibility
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

  // Push leg/symbol changes over an existing open WS without tearing down socket
  useEffect(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(
          JSON.stringify({
            type: 'refresh_builder',
            symbol,
            expiry: expiry || null,
            legs: JSON.parse(serializedLegs || '[]'),
          })
        );
      } catch {}
    }
  }, [symbol, expiry, serializedLegs]);

  // Live WS connection + Auto 5s fallback during market hours
  useEffect(() => {
    if (!symbol || liveMode === 'paused' || !marketStatus.isOpen || !tabVisible) {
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
        fetchBuilderQuotes(false);
      }, autoRefreshMs);
    };

    const stopPolling = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    if (liveMode === 'polling') {
      if (wsRef.current) {
        try { wsRef.current.close(); } catch {}
        wsRef.current = null;
      }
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
              type: 'subscribe_builder',
              token,
              symbol,
              expiry: expiry || null,
              legs: JSON.parse(serializedLegsRef.current || '[]'),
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
          if (msg.type === 'builder_live_quotes') {
            clearTimeout(connectTimeout);
            wsStreaming = true;
            stopPolling();
            setStreamMode('ws');
            setLiveSource(msg.source || 'zerodha_ws');
            setLiveUpdatedAt(msg.timestamp || new Date().toISOString());
            onQuotesRef.current?.(msg);
          } else if (msg.type === 'ws_fallback') {
            clearTimeout(connectTimeout);
            wsStreaming = false;
            startPolling();
            if (msg.reason && !String(msg.reason).includes('kite_disabled') && !String(msg.reason).includes('no_kite_tokens')) {
              clearTimeout(wsRetryTimer);
              wsRetryTimer = setTimeout(() => {
                if (!cancelled && ws.readyState === WebSocket.OPEN) {
                  try {
                    ws.send(
                      JSON.stringify({
                        type: 'refresh_builder',
                        symbol,
                        expiry: expiry || null,
                        legs: JSON.parse(serializedLegsRef.current || '[]'),
                      })
                    );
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
  }, [symbol, expiry, liveMode, marketStatus.isOpen, tabVisible, autoRefreshMs, fetchBuilderQuotes]);

  const refreshNow = useCallback(() => {
    fetchBuilderQuotes(true);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(
          JSON.stringify({
            type: 'refresh_builder',
            symbol,
            expiry: expiry || null,
            legs: JSON.parse(serializedLegsRef.current || '[]'),
          })
        );
      } catch {}
    }
  }, [symbol, expiry, fetchBuilderQuotes]);

  return {
    liveMode,
    setLiveMode,
    streamMode,
    liveSource,
    liveUpdatedAt,
    liveLoading,
    isMarketOpen: marketStatus.isOpen,
    marketStatusReason: marketStatus.reason,
    refreshNow,
  };
}
