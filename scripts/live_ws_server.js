#!/usr/bin/env node
/**
 * Local Zero-Dependency WebSocket Relay for TradeJournal Live P&L.
 * Bridges Zerodha Kite Ticker (wss://ws.kite.trade) binary LTP ticks to browser clients
 * without exposing broker API keys/access tokens to client JavaScript.
 */
const http = require('http');
const crypto = require('crypto');

const WS_PORT = Number(process.env.LIVE_WS_PORT || 8081);
const BACKEND_HOST = process.env.BACKEND_HOST || '127.0.0.1';
const BACKEND_PORT = Number(process.env.BACKEND_PORT || 8000);
const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const BROADCAST_THROTTLE_MS = 100;
const CONFIG_REFRESH_MS = 20000;

/** @type {Set<ClientSession>} */
const clients = new Set();

/** @type {Map<string, UpstreamKitePool>} */
const upstreamPools = new Map();

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function sendWsJson(socket, data) {
  if (!socket || socket.destroyed || !socket.writable) return;
  try {
    const payload = Buffer.from(JSON.stringify(data), 'utf8');
    socket.write(encodeWsFrame(0x1, payload));
  } catch (err) {
    // ignore broken pipe on closing socket
  }
}

function sendWsPong(socket, payloadBuf) {
  if (!socket || socket.destroyed || !socket.writable) return;
  try {
    socket.write(encodeWsFrame(0xA, payloadBuf || Buffer.alloc(0)));
  } catch (err) {
    // ignore
  }
}

function fetchBackendJson(pathAndQuery, bearerToken, postBody = null) {
  return new Promise((resolve, reject) => {
    const bodyStr = postBody ? JSON.stringify(postBody) : null;
    const headers = {
      Accept: 'application/json',
      Authorization: `Bearer ${bearerToken}`,
      Host: `${BACKEND_HOST}:${BACKEND_PORT}`,
    };
    if (bodyStr !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr);
    }

    const req = http.request(
      {
        hostname: BACKEND_HOST,
        port: BACKEND_PORT,
        path: pathAndQuery,
        method: bodyStr !== null ? 'POST' : 'GET',
        headers,
        timeout: 6000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`Backend HTTP ${res.statusCode}: ${raw.slice(0, 200)}`));
            return;
          }
          try {
            resolve(JSON.parse(raw));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Backend request timed out'));
    });
    req.on('error', reject);
    if (bodyStr !== null) {
      req.write(bodyStr);
    }
    req.end();
  });
}

function buildStreamQuery(params = {}) {
  const sp = new URLSearchParams();
  if (params && typeof params === 'object') {
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') {
        sp.set(k, String(v));
      }
    });
  }
  const qs = sp.toString();
  return qs ? `/api/trades/live-stream-config?${qs}` : '/api/trades/live-stream-config';
}

function computeBuilderPayload(session) {
  const ltpMap = session.upstream ? session.upstream.ltpByToken : session.localLtpMap;
  const spotTok = Number(session.spotToken || 0);
  const liveSpot = spotTok > 0 ? ltpMap.get(spotTok) : null;
  const spotPrice = liveSpot > 0 ? round2(liveSpot) : (session.initialSpot != null ? Number(session.initialSpot) : null);

  let spotChange = session.spotChange != null ? Number(session.spotChange) : null;
  let spotChangePct = session.spotChangePct != null ? Number(session.spotChangePct) : null;
  if (spotPrice > 0 && session.initialSpot > 0 && spotChange != null) {
    const prevClose = Number(session.initialSpot) - spotChange;
    if (prevClose > 0) {
      spotChange = round2(spotPrice - prevClose);
      spotChangePct = round2((spotChange / prevClose) * 100);
    }
  }

  const legs = {};
  for (const bl of session.builderLegs || []) {
    const tok = Number(bl.instrument_token || 0);
    const live = tok > 0 ? ltpMap.get(tok) : null;
    const ltp = live > 0 ? round2(live) : (bl.initial_ltp != null ? round2(Number(bl.initial_ltp)) : null);
    if (ltp == null) continue;
    legs[String(bl.key)] = {
      id: bl.id ?? bl.key,
      ltp,
      iv: bl.iv ?? null,
    };
  }

  return {
    type: 'builder_live_quotes',
    status: 'success',
    timestamp: new Date().toISOString(),
    source: 'zerodha_ws',
    symbol: session.builderParams?.symbol || 'NIFTY',
    spot_price: spotPrice,
    spot_change: spotChange,
    spot_change_pct: spotChangePct,
    legs,
  };
}

function computeClientPayload(session) {
  if (session.mode === 'builder') {
    return computeBuilderPayload(session);
  }
  const trades = session.trades || [];
  const fallbackPositions = session.fallbackPositions || {};
  const ltpMap = session.upstream ? session.upstream.ltpByToken : session.localLtpMap;
  const positions = {};
  let totalUnrealizedPnl = 0;
  let grossProfitDelta = 0;
  let grossLossDelta = 0;
  let netPnlDelta = 0;
  let resolvedCount = 0;

  // Include non-WS fallback positions (e.g. Option Chain resolved trades without a Kite token)
  Object.entries(fallbackPositions).forEach(([tid, fb]) => {
    if (!fb) return;
    positions[String(tid)] = { ...fb };
    resolvedCount += 1;
    const unr = Number(fb.unrealized_pnl || 0);
    const liveGross = Number(fb.live_gross_pnl || 0);
    const oldGP = Number(fb.old_gross_profit || 0);
    const oldGL = Number(fb.old_gross_loss || 0);
    totalUnrealizedPnl += unr;
    netPnlDelta += unr;
    grossProfitDelta += (liveGross >= 0 ? liveGross : 0) - oldGP;
    grossLossDelta += (liveGross < 0 ? Math.abs(liveGross) : 0) - oldGL;
  });

  for (const t of trades) {
    const openQty = Number(t.open_quantity || 0);
    if (openQty <= 0) continue;

    const optType = String(t.option_type || 'CE').toUpperCase();
    const isShort = Boolean(t.is_short);
    const realizedGross = Number(t.realized_gross_pnl || 0);
    const oldGP = Number(t.old_gross_profit || 0);
    const oldGL = Number(t.old_gross_loss || 0);
    const charges = Number(t.charges || 0);

    let ltp = 0;
    let ceLtp = null;
    let peLtp = null;
    let entryPrice = Number(t.entry_price || 0);
    let unrealizedPnl = 0;

    if (optType === 'BOTH' && Number(t.ce_entry_price) > 0 && Number(t.pe_entry_price) > 0) {
      const ceEntry = Number(t.ce_entry_price);
      const peEntry = Number(t.pe_entry_price);
      const ceLive = ltpMap.get(Number(t.ce_instrument_token)) ?? (t.initial_ce_ltp != null ? Number(t.initial_ce_ltp) : null);
      const peLive = ltpMap.get(Number(t.pe_instrument_token)) ?? (t.initial_pe_ltp != null ? Number(t.initial_pe_ltp) : null);
      if (!(ceLive > 0) || !(peLive > 0)) continue;

      ceLtp = round2(ceLive);
      peLtp = round2(peLive);
      ltp = round2(ceLtp + peLtp);
      entryPrice = round2(ceEntry + peEntry);

      const ceUnr = isShort ? (ceEntry - ceLtp) * openQty : (ceLtp - ceEntry) * openQty;
      const peUnr = isShort ? (peEntry - peLtp) * openQty : (peLtp - peEntry) * openQty;
      unrealizedPnl = round2(ceUnr + peUnr);
    } else {
      const live = ltpMap.get(Number(t.instrument_token)) ?? (t.initial_ltp != null ? Number(t.initial_ltp) : null);
      if (!(live > 0) || !(entryPrice > 0)) continue;
      ltp = round2(live);
      unrealizedPnl = round2(isShort ? (entryPrice - ltp) * openQty : (ltp - entryPrice) * openQty);
    }

    const liveGrossPnl = round2(realizedGross + unrealizedPnl);
    const liveNetPnl = round2(liveGrossPnl - charges);
    const pnlPct = entryPrice > 0
      ? round2(((isShort ? entryPrice - ltp : ltp - entryPrice) / entryPrice) * 100)
      : 0;
    const capitalBasis = entryPrice * openQty;
    const netPnlPct = capitalBasis > 0 ? round2((liveNetPnl / capitalBasis) * 100) : 0;

    positions[String(t.trade_id)] = {
      trade_id: t.trade_id,
      trade_date: t.trade_date,
      ltp,
      ce_ltp: ceLtp,
      pe_ltp: peLtp,
      change: null,
      change_pct: null,
      entry_price: round2(entryPrice),
      open_quantity: openQty,
      is_short: isShort,
      pnl_pct: pnlPct,
      net_pnl_pct: netPnlPct,
      unrealized_pnl: unrealizedPnl,
      realized_gross_pnl: round2(realizedGross),
      live_gross_pnl: liveGrossPnl,
      charges: round2(charges),
      live_net_pnl: liveNetPnl,
      expiry_used: t.expiry_used || null,
      spot_price: null,
      tradingsymbol: t.tradingsymbol || null,
      source: 'zerodha_ws',
    };

    resolvedCount += 1;
    totalUnrealizedPnl += unrealizedPnl;
    netPnlDelta += unrealizedPnl;
    const newGP = liveGrossPnl >= 0 ? liveGrossPnl : 0;
    const newGL = liveGrossPnl < 0 ? Math.abs(liveGrossPnl) : 0;
    grossProfitDelta += newGP - oldGP;
    grossLossDelta += newGL - oldGL;
  }

  return {
    type: 'live_pnl',
    status: 'success',
    timestamp: new Date().toISOString(),
    source: 'zerodha_ws',
    positions,
    summary: {
      open_count: Math.max(Number(session.totalOpenCount || 0), trades.length + Object.keys(fallbackPositions).length),
      resolved_count: resolvedCount,
      total_unrealized_pnl: round2(totalUnrealizedPnl),
      gross_profit_delta: round2(grossProfitDelta),
      gross_loss_delta: round2(grossLossDelta),
      net_pnl_delta: round2(netPnlDelta),
    },
  };
}

class UpstreamKitePool {
  constructor(poolKey, apiKey, accessToken, wsUrl) {
    this.poolKey = poolKey;
    this.apiKey = apiKey;
    this.accessToken = accessToken;
    this.wsUrl = wsUrl || 'wss://ws.kite.trade';
    this.sessions = new Set();
    this.ws = null;
    this.isOpen = false;
    this.subscribedTokens = new Set();
    this.exchangeByToken = new Map();
    this.ltpByToken = new Map();
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.heartbeatWatchdogTimer = null;
    this.lastBinaryAt = 0;
    this.destroyed = false;
  }

  attachSession(session) {
    this.sessions.add(session);
    for (const t of session.trades || []) {
      const exch = String(t.exchange || 'NFO').toUpperCase();
      if (t.instrument_token) {
        this.exchangeByToken.set(Number(t.instrument_token), exch);
        if (!this.ltpByToken.has(Number(t.instrument_token)) && Number(t.initial_ltp) > 0) {
          this.ltpByToken.set(Number(t.instrument_token), Number(t.initial_ltp));
        }
      }
      if (t.ce_instrument_token) {
        this.exchangeByToken.set(Number(t.ce_instrument_token), exch);
        if (!this.ltpByToken.has(Number(t.ce_instrument_token)) && Number(t.initial_ce_ltp) > 0) {
          this.ltpByToken.set(Number(t.ce_instrument_token), Number(t.initial_ce_ltp));
        }
      }
      if (t.pe_instrument_token) {
        this.exchangeByToken.set(Number(t.pe_instrument_token), exch);
        if (!this.ltpByToken.has(Number(t.pe_instrument_token)) && Number(t.initial_pe_ltp) > 0) {
          this.ltpByToken.set(Number(t.pe_instrument_token), Number(t.initial_pe_ltp));
        }
      }
    }
    if (session.spotToken && Number(session.initialSpot) > 0) {
      this.exchangeByToken.set(Number(session.spotToken), String(session.spotExchange || 'NSE').toUpperCase());
      if (!this.ltpByToken.has(Number(session.spotToken))) {
        this.ltpByToken.set(Number(session.spotToken), Number(session.initialSpot));
      }
    }
    for (const bl of session.builderLegs || []) {
      const exch = String(bl.exchange || 'NFO').toUpperCase();
      if (bl.instrument_token) {
        this.exchangeByToken.set(Number(bl.instrument_token), exch);
        if (!this.ltpByToken.has(Number(bl.instrument_token)) && Number(bl.initial_ltp) > 0) {
          this.ltpByToken.set(Number(bl.instrument_token), Number(bl.initial_ltp));
        }
      }
    }
    this.syncSubscriptions();
    if (!this.ws && !this.reconnectTimer && !this.destroyed) {
      this.connect();
    }
  }

  detachSession(session) {
    this.sessions.delete(session);
    if (this.sessions.size === 0) {
      this.destroy();
    } else {
      this.syncSubscriptions();
    }
  }

  getDesiredTokens() {
    const tokens = new Set();
    for (const s of this.sessions) {
      for (const tok of s.tokens || []) {
        if (tok > 0) tokens.add(Number(tok));
      }
    }
    return tokens;
  }

  syncSubscriptions() {
    if (!this.ws || !this.isOpen) return;
    const desired = this.getDesiredTokens();

    const toAdd = [];
    for (const tok of desired) {
      if (!this.subscribedTokens.has(tok)) toAdd.push(tok);
    }

    const toRemove = [];
    for (const tok of this.subscribedTokens) {
      if (!desired.has(tok)) toRemove.push(tok);
    }

    if (toRemove.length > 0) {
      try {
        this.ws.send(JSON.stringify({ a: 'unsubscribe', v: toRemove }));
      } catch {}
      toRemove.forEach((t) => this.subscribedTokens.delete(t));
    }

    if (toAdd.length > 0) {
      try {
        this.ws.send(JSON.stringify({ a: 'subscribe', v: toAdd }));
        this.ws.send(JSON.stringify({ a: 'mode', v: ['ltp', toAdd] }));
      } catch {}
      toAdd.forEach((t) => this.subscribedTokens.add(t));
    }
  }

  connect() {
    if (this.destroyed || this.sessions.size === 0) return;

    const url = `${this.wsUrl}?api_key=${encodeURIComponent(this.apiKey)}&access_token=${encodeURIComponent(this.accessToken)}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    this.isOpen = false;
    this.subscribedTokens.clear();

    ws.addEventListener('open', () => {
      if (this.ws !== ws || this.destroyed) {
        try { ws.close(); } catch {}
        return;
      }
      this.isOpen = true;
      this.reconnectAttempts = 0;
      this.lastBinaryAt = Date.now();
      clearInterval(this.heartbeatWatchdogTimer);
      this.heartbeatWatchdogTimer = setInterval(() => {
        if (!this.isOpen || this.destroyed || this.sessions.size === 0) return;
        if (this.getDesiredTokens().size > 0 && Date.now() - this.lastBinaryAt > 8000) {
          this.notifyFallback('kite_ws_stalled');
          try { ws.close(); } catch {}
        }
      }, 4000);
      this.syncSubscriptions();
    });

    ws.addEventListener('message', async (ev) => {
      if (this.ws !== ws || this.destroyed) return;
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'error') {
            this.notifyFallback(`kite_ws_error: ${msg.data || 'error'}`);
          }
        } catch {}
        return;
      }

      try {
        const ab = await ev.data.arrayBuffer();
        const buf = Buffer.from(ab);
        this.lastBinaryAt = Date.now();
        if (buf.length < 2) return; // heartbeat

        const count = buf.readInt16BE(0);
        let offset = 2;
        const changedTokens = new Set();

        for (let i = 0; i < count && offset + 2 <= buf.length; i++) {
          const pktLen = buf.readInt16BE(offset);
          offset += 2;
          if (offset + pktLen > buf.length) break;

          if (pktLen >= 8) {
            const instToken = buf.readInt32BE(offset);
            const rawPrice = buf.readInt32BE(offset + 4);
            const exch = this.exchangeByToken.get(instToken) || 'NFO';
            const divisor = exch === 'CDS' ? 10000000 : exch === 'BCD' ? 10000 : 100;
            const ltp = round2(rawPrice / divisor);
            if (ltp > 0) {
              const prev = this.ltpByToken.get(instToken);
              this.ltpByToken.set(instToken, ltp);
              if (prev !== ltp) {
                changedTokens.add(instToken);
              }
            }
          }

          offset += pktLen;
        }

        if (changedTokens.size > 0) {
          for (const s of this.sessions) {
            if ((s.tokens || []).some((tok) => changedTokens.has(Number(tok)))) {
              s.scheduleBroadcast();
            }
          }
        }
      } catch (err) {
        // ignore malformed binary packet
      }
    });

    ws.addEventListener('error', () => {
      // handled cleanly by close handler
    });

    ws.addEventListener('close', () => {
      clearInterval(this.heartbeatWatchdogTimer);
      this.heartbeatWatchdogTimer = null;
      if (this.ws === ws) {
        this.ws = null;
        this.isOpen = false;
        this.subscribedTokens.clear();
      }
      if (this.destroyed || this.sessions.size === 0) return;

      // Immediately alert client sessions to run 5s HTTP fallback whenever WS drops
      this.notifyFallback('kite_ws_disconnected');

      const delay = Math.min(15000, 1000 * Math.pow(2, this.reconnectAttempts));
      this.reconnectAttempts = Math.min(4, this.reconnectAttempts + 1);
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.connect();
      }, delay);
    });
  }

  notifyFallback(reason) {
    for (const s of this.sessions) {
      sendWsJson(s.socket, { type: 'ws_fallback', reason });
    }
  }

  destroy() {
    this.destroyed = true;
    clearInterval(this.heartbeatWatchdogTimer);
    this.heartbeatWatchdogTimer = null;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
    this.isOpen = false;
    this.subscribedTokens.clear();
    upstreamPools.delete(this.poolKey);
  }
}

class ClientSession {
  constructor(socket) {
    this.socket = socket;
    this.bearerToken = null;
    this.params = {};
    this.trades = [];
    this.fallbackPositions = {};
    this.totalOpenCount = 0;
    this.tokens = [];
    this.localLtpMap = new Map();
    this.upstream = null;
    this.broadcastTimer = null;
    this.refreshTimer = null;
    this.recvBuffer = Buffer.alloc(0);
    this.closed = false;
  }

  scheduleBroadcast(immediate = false) {
    if (this.closed) return;
    if (immediate) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
      sendWsJson(this.socket, computeClientPayload(this));
      return;
    }
    if (this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      if (!this.closed) {
        sendWsJson(this.socket, computeClientPayload(this));
      }
    }, BROADCAST_THROTTLE_MS);
  }

  detachUpstream() {
    if (this.upstream) {
      this.upstream.detachSession(this);
      this.upstream = null;
    }
  }

  async syncConfig() {
    if (this.closed || !this.bearerToken) return;
    try {
      const cfg = this.mode === 'builder'
        ? await fetchBackendJson('/api/trades/live-stream-config', this.bearerToken, this.builderParams || { mode: 'builder', legs: [] })
        : await fetchBackendJson(buildStreamQuery(this.params), this.bearerToken);
      if (this.closed) return;

      if (this.mode === 'builder') {
        this.builderLegs = Array.isArray(cfg.builder_legs) ? cfg.builder_legs : [];
        this.spotToken = cfg.spot_token ? Number(cfg.spot_token) : null;
        this.spotExchange = cfg.spot_exchange || 'NSE';
        this.initialSpot = cfg.initial_spot != null ? Number(cfg.initial_spot) : null;
        this.spotChange = cfg.spot_change != null ? Number(cfg.spot_change) : null;
        this.spotChangePct = cfg.spot_change_pct != null ? Number(cfg.spot_change_pct) : null;
        this.trades = [];
        this.fallbackPositions = {};
        this.tokens = Array.isArray(cfg.tokens) ? cfg.tokens.map(Number) : [];
      } else {
        this.trades = Array.isArray(cfg.trades) ? cfg.trades : [];
        this.fallbackPositions =
          cfg.fallback_positions && typeof cfg.fallback_positions === 'object' && !Array.isArray(cfg.fallback_positions)
            ? cfg.fallback_positions
            : {};
        this.totalOpenCount = Number(
          cfg.total_open_count ?? (this.trades.length + Object.keys(this.fallbackPositions).length)
        );
        this.tokens = Array.isArray(cfg.tokens) ? cfg.tokens.map(Number) : [];
      }

      if (!cfg?.kite?.enabled || !cfg.kite.api_key || !cfg.kite.access_token || this.tokens.length === 0) {
        this.detachUpstream();
        sendWsJson(this.socket, {
          type: 'ws_fallback',
          reason: this.tokens.length === 0 ? 'no_kite_tokens' : 'kite_disabled',
        });
        return;
      }

      const poolKey = `${cfg.kite.api_key}:${cfg.kite.access_token}`;
      if (this.upstream && this.upstream.poolKey !== poolKey) {
        this.detachUpstream();
      }

      let pool = upstreamPools.get(poolKey);
      if (!pool) {
        pool = new UpstreamKitePool(poolKey, cfg.kite.api_key, cfg.kite.access_token, cfg.kite.ws_url);
        upstreamPools.set(poolKey, pool);
      }

      this.upstream = pool;
      pool.attachSession(this);
      this.scheduleBroadcast(true);
    } catch (err) {
      if (!this.closed) {
        sendWsJson(this.socket, {
          type: 'ws_fallback',
          reason: err.message || 'config_error',
        });
      }
    }
  }

  handleClientMessage(text) {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'subscribe') {
      this.mode = 'trades';
      this.bearerToken = msg.token || this.bearerToken;
      this.params = msg.params && typeof msg.params === 'object' ? msg.params : {};
      clearInterval(this.refreshTimer);
      this.refreshTimer = setInterval(() => this.syncConfig(), CONFIG_REFRESH_MS);
      this.syncConfig();
    } else if (msg.type === 'subscribe_builder') {
      this.mode = 'builder';
      this.bearerToken = msg.token || this.bearerToken;
      this.builderParams = {
        mode: 'builder',
        symbol: msg.symbol || 'NIFTY',
        expiry: msg.expiry || null,
        legs: Array.isArray(msg.legs) ? msg.legs : [],
      };
      clearInterval(this.refreshTimer);
      this.refreshTimer = setInterval(() => this.syncConfig(), CONFIG_REFRESH_MS);
      this.syncConfig();
    } else if (msg.type === 'refresh') {
      if (msg.params && typeof msg.params === 'object') {
        this.params = msg.params;
      }
      this.syncConfig();
    } else if (msg.type === 'refresh_builder') {
      this.builderParams = {
        mode: 'builder',
        symbol: msg.symbol || this.builderParams?.symbol || 'NIFTY',
        expiry: msg.expiry !== undefined ? msg.expiry : (this.builderParams?.expiry || null),
        legs: Array.isArray(msg.legs) ? msg.legs : (this.builderParams?.legs || []),
      };
      this.syncConfig();
    } else if (msg.type === 'ping') {
      sendWsJson(this.socket, { type: 'pong', ts: Date.now() });
    }
  }

  onSocketData(chunk) {
    this.recvBuffer = Buffer.concat([this.recvBuffer, chunk]);

    while (this.recvBuffer.length >= 2) {
      const b0 = this.recvBuffer[0];
      const b1 = this.recvBuffer[1];
      const opcode = b0 & 0x0f;
      const isMasked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.recvBuffer.length < 4) return;
        payloadLen = this.recvBuffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.recvBuffer.length < 10) return;
        payloadLen = Number(this.recvBuffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = isMasked ? 4 : 0;
      if (this.recvBuffer.length < offset + maskLen + payloadLen) return;

      const maskKey = isMasked ? this.recvBuffer.subarray(offset, offset + 4) : null;
      offset += maskLen;
      const payload = Buffer.from(this.recvBuffer.subarray(offset, offset + payloadLen));
      this.recvBuffer = this.recvBuffer.subarray(offset + payloadLen);

      if (maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i % 4];
        }
      }

      if (opcode === 0x8) {
        this.close();
        return;
      }
      if (opcode === 0x9) {
        sendWsPong(this.socket, payload);
        continue;
      }
      if (opcode === 0x1) {
        this.handleClientMessage(payload.toString('utf8'));
      }
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.broadcastTimer);
    clearInterval(this.refreshTimer);
    this.detachUpstream();
    clients.delete(this);
    if (!this.socket.destroyed) {
      try { this.socket.end(); } catch {}
    }
  }
}

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        status: 'ok',
        clients: clients.size,
        upstreams: upstreamPools.size,
      })
    );
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ status: 'not_found' }));
});

server.on('upgrade', (req, socket) => {
  const pathname = (req.url || '').split('?')[0];
  if (pathname !== '/ws/live-pnl' && pathname !== '/live-pnl') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }

  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }

  const accept = crypto
    .createHash('sha1')
    .update(`${key}${WS_MAGIC}`)
    .digest('base64');

  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n',
    ].join('\r\n')
  );

  const session = new ClientSession(socket);
  clients.add(session);

  socket.on('data', (chunk) => session.onSocketData(chunk));
  socket.on('close', () => session.close());
  socket.on('error', () => session.close());
});

server.listen(WS_PORT, '127.0.0.1', () => {
  console.log(`[Live WS] Zerodha ticker relay listening on ws://127.0.0.1:${WS_PORT}/ws/live-pnl`);
});
