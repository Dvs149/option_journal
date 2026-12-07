import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  X,
  RefreshCw,
  TrendingUp,
  TrendingDown,
  Layers,
  Sparkles,
  SlidersHorizontal,
  ChevronDown,
  ArrowUpDown,
  Search,
  Check,
  Flame,
  Info,
} from 'lucide-react';
import { formatINR } from '../../utils/formatters';
import { useTheme } from '../../context/ThemeContext';
import { useToast } from '../../context/ToastContext';
import { useEscapeKey } from '../../hooks/useEscapeKey';
import api from '../../api/client';

export default function OptionChainModal({
  isOpen,
  onClose,
  initialSymbol = 'NIFTY',
  initialStrike = null,
  initialOptionType = null,
  initialExpiry = null,
  onSelectOption, // callback: ({ index_name, strike_price, option_type, expiry_date, price, lot_size }) => void
  mode = 'trade', // 'trade' | 'builder'
  activeLegs = [],
  onAddLegFromChain,
  onRemoveLeg,
  onSymbolChange,
  onExpiryChange,
}) {
  const { isKite } = useTheme();
  const { showToast } = useToast();

  const [symbol, setSymbol] = useState(initialSymbol || 'NIFTY');
  const [selectedExpiry, setSelectedExpiry] = useState(initialExpiry || '');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState(null);
  const [openTrades, setOpenTrades] = useState([]);
  const [livePositionMap, setLivePositionMap] = useState({});
  const [searchStrike, setSearchStrike] = useState('');
  const [rangeFilter, setRangeFilter] = useState('15'); // '10' | '15' | '25' | 'all'
  const [viewMode, setViewMode] = useState('standard'); // 'standard' | 'compact' | 'greeks'

  const tableContainerRef = useRef(null);

  // Close modal on Escape key press
  useEscapeKey(onClose, isOpen);

  // Fetch active open / partially-closed positions so Option Chain highlights them like Zerodha
  const fetchOpenPositions = async () => {
    try {
      const [tradesRes, liveRes] = await Promise.all([
        api.get('/trades', { params: { status: 'OPEN_OR_PARTIAL', per_page: 100 } }),
        api.get('/trades/live-pnl', { params: { status: 'OPEN_OR_PARTIAL' } }).catch(() => ({ data: {} })),
      ]);
      const list = Array.isArray(tradesRes.data?.data) ? tradesRes.data.data : [];
      const liveMap = liveRes.data?.positions || {};
      const nowMs = Date.now();
      const istOffsetMs = 5.5 * 3600 * 1000;
      const toIstYmd = (ms) => new Date(ms + istOffsetMs).toISOString().slice(0, 10);
      const sevenDaysAgo = toIstYmd(nowMs - 7 * 86400 * 1000);
      const fourteenDaysAgo = toIstYmd(nowMs - 14 * 86400 * 1000);

      setOpenTrades(
        list.filter((t) => {
          if (t.status !== 'OPEN' && t.status !== 'PARTIALLY_CLOSED') return false;
          if (liveMap[t.id] || liveMap[String(t.id)]) return true;
          const expStr = t.expiry_date ? String(t.expiry_date).slice(0, 10) : '';
          const tradeDateStr = (t.effective_date || t.trade_date) ? String(t.effective_date || t.trade_date).slice(0, 10) : '';
          if (expStr && expStr < sevenDaysAgo && (!tradeDateStr || tradeDateStr < fourteenDaysAgo)) {
            return false;
          }
          return true;
        })
      );
      setLivePositionMap(liveMap);
    } catch (err) {
      console.error('Failed to load open positions for option chain:', err);
    }
  };

  // Sync initial symbol if modal opens with a specific trade's index
  useEffect(() => {
    if (isOpen) {
      if (initialSymbol) setSymbol(initialSymbol.toUpperCase());
      if (initialExpiry) setSelectedExpiry(initialExpiry);
      fetchOptionChain(initialSymbol || symbol, initialExpiry || selectedExpiry);
      fetchOpenPositions();
    }
  }, [isOpen, initialSymbol, initialExpiry]);

  // Fetch option chain data
  const fetchOptionChain = async (sym = symbol, exp = selectedExpiry) => {
    try {
      setLoading(true);
      const params = { symbol: sym };
      if (exp) params.expiry = exp;

      const res = await api.get('/option-chain', { params });
      if (res.data?.success) {
        setData(res.data);
        if (res.data.selected_expiry) {
          setSelectedExpiry(res.data.selected_expiry);
          onExpiryChange?.(res.data.selected_expiry);
        }
      } else {
        showToast('Failed to load Option Chain data', 'error');
      }
    } catch (err) {
      console.error('Failed to fetch option chain:', err);
      showToast('Error loading live Option Chain', 'error');
    } finally {
      setLoading(false);
    }
  };

  // Change Symbol
  const handleSymbolChange = (newSym) => {
    setSymbol(newSym);
    setSelectedExpiry('');
    fetchOptionChain(newSym, '');
    onSymbolChange?.(newSym);
  };

  // Change Expiry
  const handleExpiryChange = (newExp) => {
    setSelectedExpiry(newExp);
    fetchOptionChain(symbol, newExp);
    onExpiryChange?.(newExp);
  };

  // Helper to check if a specific leg is active in strategy builder
  const getLegStatus = (strike, optType, side) => {
    if (!Array.isArray(activeLegs)) return null;
    return activeLegs.find(
      (leg) =>
        Number(leg.strike) === Number(strike) &&
        String(leg.type).toUpperCase() === String(optType).toUpperCase() &&
        String(leg.side).toUpperCase() === String(side).toUpperCase() &&
        leg.isActive !== false
    );
  };

  // Get lots count for leg if active
  const getLegLots = (strike, optType, side) => {
    const leg = getLegStatus(strike, optType, side);
    return leg ? Number(leg.lots || 1) : 0;
  };

  // Toggle leg in builder mode
  const handleToggleLeg = (strike, optType, side, price, iv) => {
    const existing = getLegStatus(strike, optType, side);
    if (existing) {
      if (onRemoveLeg) {
        onRemoveLeg(existing.id);
        showToast(`Removed ${side} ${strike} ${optType}`, 'info');
      }
    } else {
      if (onAddLegFromChain) {
        const lot = data?.lot_size || (symbol === 'SENSEX' || symbol === 'BANKEX' ? 10 : (symbol === 'BANKNIFTY' ? 30 : 25));
        onAddLegFromChain({
          side,
          type: optType,
          strike: Number(strike),
          expiry: data?.selected_expiry || selectedExpiry,
          lots: 1,
          lotSize: lot,
          entryPrice: Number(price) || 0,
          ltp: Number(price) || 0,
          iv: Number(iv) || 14.5,
          bookedPnL: 0,
        });
        showToast(`Added ${side} ${strike} ${optType} @ ₹${Number(price).toFixed(2)}`, 'success');
      }
    }
  };

  // Toggle Straddle in builder mode
  const handleToggleStraddle = (strike, cePrice, pePrice, ceIv, peIv) => {
    const ceExisting = getLegStatus(strike, 'CE', 'BUY');
    const peExisting = getLegStatus(strike, 'PE', 'BUY');
    if (ceExisting && peExisting) {
      onRemoveLeg?.(ceExisting.id);
      onRemoveLeg?.(peExisting.id);
      showToast(`Removed ${strike} Straddle`, 'info');
    } else {
      const lot = data?.lot_size || (symbol === 'SENSEX' || symbol === 'BANKEX' ? 10 : (symbol === 'BANKNIFTY' ? 30 : 25));
      if (!ceExisting && onAddLegFromChain) {
        onAddLegFromChain({
          side: 'BUY',
          type: 'CE',
          strike: Number(strike),
          expiry: data?.selected_expiry || selectedExpiry,
          lots: 1,
          lotSize: lot,
          entryPrice: Number(cePrice) || 0,
          ltp: Number(cePrice) || 0,
          iv: Number(ceIv) || 14.5,
          bookedPnL: 0,
        });
      }
      if (!peExisting && onAddLegFromChain) {
        onAddLegFromChain({
          side: 'BUY',
          type: 'PE',
          strike: Number(strike),
          expiry: data?.selected_expiry || selectedExpiry,
          lots: 1,
          lotSize: lot,
          entryPrice: Number(pePrice) || 0,
          ltp: Number(pePrice) || 0,
          iv: Number(peIv) || 14.5,
          bookedPnL: 0,
        });
      }
      showToast(`Added ${strike} Straddle (CE + PE)`, 'success');
    }
  };

  // Filter strikes based on range and search
  const displayedRows = useMemo(() => {
    if (!data?.chain) return [];

    let rows = data.chain;

    // Strike search
    if (searchStrike.trim() !== '') {
      const q = searchStrike.trim();
      return rows.filter((r) => String(r.strike_price).includes(q));
    }

    // ATM Range filter
    if (rangeFilter !== 'all') {
      const count = parseInt(rangeFilter, 10) || 15;
      const atmIndex = rows.findIndex((r) => r.is_atm);
      if (atmIndex !== -1) {
        const start = Math.max(0, atmIndex - count);
        const end = Math.min(rows.length, atmIndex + count + 1);
        rows = rows.slice(start, end);
      }
    }

    return rows;
  }, [data, rangeFilter, searchStrike]);

  // Max OI for relative bar width
  const maxOi = useMemo(() => {
    if (!data?.chain) return 1;
    let m = 1;
    data.chain.forEach((r) => {
      if (r.call.oi > m) m = r.call.oi;
      if (r.put.oi > m) m = r.put.oi;
    });
    return m;
  }, [data]);

  // Count open positions per index across all open trades (for index tab badges)
  const openCountByIndex = useMemo(() => {
    const counts = {};
    openTrades.forEach((t) => {
      const idx = String(t.index_name || '').toUpperCase().replace(/\s+/g, '');
      if (!idx) return;
      counts[idx] = (counts[idx] || 0) + (String(t.option_type).toUpperCase() === 'BOTH' ? 2 : 1);
    });
    return counts;
  }, [openTrades]);

  // Map open positions matching current symbol & selected expiry by `${strike}_${CE|PE}`
  const { openPositionByKey, openLegList, openTotalMtm } = useMemo(() => {
    const byKey = {};
    const curSymbol = String(data?.symbol || symbol || '').toUpperCase().replace(/\s+/g, '');
    const activeExpiryDates = (data?.expiries || []).map((e) => e.date).filter(Boolean);
    const activeExp = selectedExpiry || data?.selected_expiry || activeExpiryDates[0] || '';
    const chainLookup = {};
    (data?.chain || []).forEach((r) => {
      chainLookup[Math.round(Number(r.strike_price))] = r;
    });

    openTrades.forEach((t) => {
      const tIdx = String(t.index_name || '').toUpperCase().replace(/\s+/g, '');
      if (tIdx !== curSymbol) return;

      const strike = Math.round(Number(t.strike_price || 0));
      if (!strike) return;

      const liveQ = livePositionMap[t.id] || livePositionMap[String(t.id)] || null;
      const tradeExp = t.expiry_date ? String(t.expiry_date).slice(0, 10) : '';
      const resolvedExp = liveQ?.expiry_used && activeExpiryDates.includes(liveQ.expiry_used)
        ? liveQ.expiry_used
        : tradeExp && activeExpiryDates.includes(tradeExp)
        ? tradeExp
        : activeExpiryDates[0] || '';

      if (activeExp && resolvedExp && resolvedExp !== activeExp) return;

      const qty = Number(t.open_quantity > 0 ? t.open_quantity : t.quantity) || 0;
      if (qty <= 0) return;

      const firstOrder = Array.isArray(t.orders) && t.orders.length > 0 ? t.orders[0] : null;
      const isShort = firstOrder ? String(firstOrder.order_type).toUpperCase() === 'SELL' : false;
      const signedQty = isShort ? -qty : qty;
      const lots = Number(t.lots || 1);
      const optType = String(t.option_type || 'CE').toUpperCase();
      const legTypes = optType === 'BOTH' ? ['CE', 'PE'] : [optType];

      legTypes.forEach((lt) => {
        if (lt !== 'CE' && lt !== 'PE') return;
        const entry = lt === 'CE'
          ? Number(optType === 'BOTH' ? (t.ce_entry_price ?? t.avg_entry_price ?? t.entry_premium) : (t.avg_entry_price ?? t.entry_premium)) || 0
          : Number(optType === 'BOTH' ? (t.pe_entry_price ?? t.avg_entry_price ?? t.entry_premium) : (t.avg_entry_price ?? t.entry_premium)) || 0;

        const liveLegLtp = liveQ
          ? Number(
              optType === 'BOTH'
                ? (lt === 'CE' ? liveQ.ce_ltp : liveQ.pe_ltp)
                : liveQ.ltp
            ) || 0
          : 0;

        const key = `${strike}_${lt}`;
        if (!byKey[key]) {
          byKey[key] = {
            strike,
            optType: lt,
            signedQty: 0,
            absQty: 0,
            lots: 0,
            weightedCost: 0,
            liveLtp: 0,
            avgEntry: 0,
            ltp: 0,
            mtm: 0,
          };
        }
        byKey[key].signedQty += signedQty;
        byKey[key].absQty += qty;
        byKey[key].lots += lots;
        byKey[key].weightedCost += entry * qty;
        if (liveLegLtp > 0) {
          byKey[key].liveLtp = liveLegLtp;
        }
      });
    });

    let totalMtm = 0;
    const legList = Object.values(byKey)
      .filter((pos) => pos.signedQty !== 0)
      .map((pos) => {
        const row = chainLookup[pos.strike];
        const chainLtp = row
          ? Number(pos.optType === 'CE' ? row.call?.ltp : row.put?.ltp) || 0
          : 0;
        const effectiveLtp = pos.liveLtp > 0 ? pos.liveLtp : chainLtp;
        const avgEntry = pos.absQty > 0 ? pos.weightedCost / pos.absQty : 0;
        const mtm = effectiveLtp > 0 ? (effectiveLtp - avgEntry) * pos.signedQty : 0;
        totalMtm += mtm;
        const enriched = {
          ...pos,
          avgEntry,
          ltp: effectiveLtp,
          mtm,
        };
        byKey[`${pos.strike}_${pos.optType}`] = enriched;
        return enriched;
      })
      .sort((a, b) => a.strike - b.strike || a.optType.localeCompare(b.optType));

    return {
      openPositionByKey: byKey,
      openLegList: legList,
      openTotalMtm: Math.round(totalMtm * 100) / 100,
    };
  }, [openTrades, livePositionMap, data, symbol, selectedExpiry]);

  const scrollToStrikeRow = (strike) => {
    if (!tableContainerRef.current) return;
    const rowEl = tableContainerRef.current.querySelector(`[data-strike="${strike}"]`);
    if (rowEl) {
      rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  // Scroll to ATM row when data arrives
  useEffect(() => {
    if (data?.chain && tableContainerRef.current) {
      const atmEl = tableContainerRef.current.querySelector('[data-atm="true"]');
      if (atmEl) {
        atmEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }, [data?.symbol, data?.selected_expiry, rangeFilter]);

  // Handle click on Call, Put, or Strike (Both) to select into trade form
  const handleSelectStrike = (strike, optType, price, extra = {}) => {
    if (!onSelectOption) return;
    const cePrice = extra.ce_price != null ? Number(extra.ce_price) : (optType === 'CE' ? Number(price) : null);
    const pePrice = extra.pe_price != null ? Number(extra.pe_price) : (optType === 'PE' ? Number(price) : null);

    onSelectOption({
      index_name: data?.symbol || symbol,
      strike_price: String(strike),
      option_type: optType,
      expiry_date: data?.selected_expiry || selectedExpiry,
      price: Number(price) || 0,
      ce_price: cePrice,
      pe_price: pePrice,
      lot_size: data?.lot_size || 50,
    });

    if (optType === 'Both') {
      showToast(`✓ Selected ${data?.symbol} ${strike} Straddle (Both CE @ ₹${cePrice} & PE @ ₹${pePrice})`, 'success');
    } else {
      showToast(`✓ Selected ${data?.symbol} ${strike} ${optType} @ ₹${price}`, 'success');
    }
    onClose();
  };

  if (!isOpen) return null;

  const indicesList = [
    { id: 'NIFTY', name: 'Nifty 50', exch: 'NSE' },
    { id: 'BANKNIFTY', name: 'Bank Nifty', exch: 'NSE' },
    { id: 'FINNIFTY', name: 'Fin Nifty', exch: 'NSE' },
    { id: 'MIDCPNIFTY', name: 'Midcap', exch: 'NSE' },
    { id: 'SENSEX', name: 'Sensex', exch: 'BSE' },
    { id: 'BANKEX', name: 'Bankex', exch: 'BSE' },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/85 backdrop-blur-md animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-7xl max-h-[94vh] flex flex-col rounded-3xl bg-[#0f172a] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b border-[#1e293b] light:border-slate-200 bg-[#121b2d]/90 light:bg-slate-50/90">
          <div className="flex items-center gap-3">
            <div
              className={`w-10 h-10 rounded-2xl flex items-center justify-center shadow-inner ${
                isKite
                  ? 'bg-[#ff5722]/15 text-[#ff5722] border border-[#ff5722]/30'
                  : 'bg-indigo-500/15 text-indigo-400 border border-indigo-500/30'
              }`}
            >
              <Layers className="w-5 h-5" />
            </div>

            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-white light:text-slate-900">
                  Live Option Chain
                </h2>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                  Real {data?.exchange || 'NSE'} Data
                </span>
                {data?.timestamp && (
                  <span className="text-[10px] text-slate-400 hidden sm:inline">
                    • {data.timestamp}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                {mode === 'builder' ? (
                  <>
                    Click <span className="text-blue-400 font-bold">B</span> (Buy) or <span className="text-rose-400 font-bold">S</span> (Sell) to add/remove legs to Builder, or click <span className="text-cyan-400 font-bold">Strike</span> for <span className="text-orange-400 font-bold">Straddle</span>
                  </>
                ) : (
                  <>
                    Click Call/Put LTP for single order, or click <span className="text-cyan-400 font-bold">Strike</span> for <span className="text-orange-400 font-bold">&quot;Both&quot;</span> (Straddle)
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                fetchOptionChain();
                fetchOpenPositions();
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#1e293b] light:bg-slate-200 text-slate-300 light:text-slate-700 hover:text-white transition-colors cursor-pointer"
              title="Refresh live option chain"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-cyan-400' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>

            <button
              onClick={onClose}
              className="p-2 rounded-xl text-slate-400 hover:text-white light:hover:text-slate-900 hover:bg-[#1e293b] light:hover:bg-slate-200 transition-colors cursor-pointer"
              title="Close popup"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Index Selector Tabs & Expiry Selector */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-3 border-b border-[#1e293b] light:border-slate-200 bg-[#0b101b]/60 light:bg-slate-100/60 text-xs">
          {/* Index Tabs */}
          <div className="flex flex-wrap items-center gap-1.5">
            {indicesList.map((idx) => {
              const active = symbol === idx.id;
              const openIdxCount = openCountByIndex[idx.id] || 0;
              return (
                <button
                  key={idx.id}
                  onClick={() => handleSymbolChange(idx.id)}
                  className={`px-3 py-1.5 rounded-xl font-bold transition-all cursor-pointer flex items-center gap-1.5 bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-300 ${
                    active
                      ? 'text-[#ff5722]'
                      : 'text-slate-400 hover:text-white light:hover:text-slate-900'
                  }`}
                >
                  <span>{idx.id}</span>
                  <span
                    className={`text-[9px] px-1.5 py-0.5 rounded font-semibold bg-[#1e293b] ${
                      active
                        ? 'text-[#ff5722]'
                        : 'text-slate-400'
                    }`}
                  >
                    {idx.exch}
                  </span>
                  {openIdxCount > 0 && (
                    <span
                      className="text-[9px] px-1.5 py-0.5 rounded-full font-extrabold bg-emerald-500/20 text-emerald-400 border border-emerald-500/40"
                      title={`${openIdxCount} open position${openIdxCount > 1 ? 's' : ''} in ${idx.id}`}
                    >
                      {openIdxCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Expiry Selector & Filter Controls */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Quick Expiry Pills (Sensibull Style) */}
            <div className="hidden sm:flex items-center gap-1.5">
              {data?.expiries?.slice(0, 4).map((exp) => {
                const isSel = selectedExpiry === exp.date || data?.selected_expiry === exp.date;
                return (
                  <button
                    key={exp.date || exp.raw}
                    type="button"
                    onClick={() => handleExpiryChange(exp.date)}
                    className={`px-2.5 py-1 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-300 ${
                      isSel
                        ? 'text-[#ff5722]'
                        : 'text-slate-400 hover:text-white light:hover:text-slate-900'
                    }`}
                  >
                    {exp.display}
                  </button>
                );
              })}
            </div>

            {/* Expiry Dropdown */}
            <div className="flex items-center gap-1.5">
              <select
                value={selectedExpiry}
                onChange={(e) => handleExpiryChange(e.target.value)}
                className="px-3 py-1.5 rounded-xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-300 text-white light:text-slate-900 font-bold text-xs focus:outline-none focus:border-[#ff5722] cursor-pointer"
                title="Select from all upcoming expiries"
              >
                {data?.expiries?.map((exp) => (
                  <option key={exp.date || exp.raw} value={exp.date}>
                    {exp.display}
                  </option>
                ))}
              </select>
            </div>

            {/* View Mode: OI vs Greeks */}
            <div className="flex items-center rounded-xl bg-[#121b2d] border border-[#1e293b] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('standard')}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all ${
                  viewMode === 'standard'
                    ? 'bg-[#1e293b] text-[#ff5722]'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                OI
              </button>
              <button
                type="button"
                onClick={() => setViewMode('greeks')}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all ${
                  viewMode === 'greeks'
                    ? 'bg-[#1e293b] text-[#ff5722]'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Greeks
              </button>
            </div>

            {/* Strikes Range Selector */}
            <select
              value={rangeFilter}
              onChange={(e) => setRangeFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-300 text-slate-300 light:text-slate-800 text-xs focus:outline-none cursor-pointer"
            >
              <option value="10">±10 Strikes</option>
              <option value="15">±15 Strikes</option>
              <option value="25">±25 Strikes</option>
              <option value="all">All Strikes</option>
            </select>

            {/* Search strike */}
            <div className="relative">
              <input
                type="text"
                placeholder="Search strike..."
                value={searchStrike}
                onChange={(e) => setSearchStrike(e.target.value)}
                className="w-24 sm:w-28 px-2.5 py-1.5 rounded-xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-300 text-xs text-white light:text-slate-900 font-mono-numbers focus:outline-none"
              />
            </div>
          </div>
        </div>

        {/* Live Market Bar (Spot, Change, PCR, Max Pain, VIX) */}
        {data && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 px-6 py-3 border-b border-[#1e293b] light:border-slate-200 bg-[#0e1626]/70 light:bg-slate-50/70 text-xs">
            {/* Spot Price */}
            <div className="space-y-0.5">
              <span className="text-[10px] text-slate-400 font-medium block">
                {data.index_name} Spot
              </span>
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-bold text-white light:text-slate-900 font-mono-numbers">
                  {formatINR(data.spot_price)}
                </span>
                <span
                  className={`text-[10px] font-bold flex items-center ${
                    data.spot_change >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {data.spot_change >= 0 ? (
                    <TrendingUp className="w-3 h-3 inline mr-0.5" />
                  ) : (
                    <TrendingDown className="w-3 h-3 inline mr-0.5" />
                  )}
                  {data.spot_change >= 0 ? '+' : ''}
                  {data.spot_change} ({data.spot_change_pct}%)
                </span>
              </div>
            </div>

            {/* ATM Strike */}
            <div className="space-y-0.5">
              <span className="text-[10px] text-slate-400 font-medium block">ATM Strike</span>
              <span className="text-sm font-bold text-cyan-400 font-mono-numbers block">
                {data.atm_strike}
              </span>
            </div>

            {/* Max Pain */}
            <div className="space-y-0.5">
              <span className="text-[10px] text-slate-400 font-medium block">Max Pain</span>
              <span className="text-sm font-bold text-amber-400 font-mono-numbers block">
                {data.max_pain}
              </span>
            </div>

            {/* PCR */}
            <div className="space-y-0.5">
              <span className="text-[10px] text-slate-400 font-medium block">PCR (Put/Call)</span>
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-bold text-white light:text-slate-900 font-mono-numbers">
                  {data.pcr}
                </span>
                <span
                  className={`text-[10px] font-bold px-1.5 py-0.2 rounded ${
                    data.pcr_sentiment === 'Bullish'
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : data.pcr_sentiment === 'Bearish'
                      ? 'bg-rose-500/15 text-rose-400'
                      : 'bg-slate-500/15 text-slate-400'
                  }`}
                >
                  {data.pcr_sentiment}
                </span>
              </div>
            </div>

            {/* India VIX */}
            <div className="space-y-0.5">
              <span className="text-[10px] text-slate-400 font-medium block">India VIX</span>
              <span className="text-sm font-bold text-purple-400 font-mono-numbers block">
                {data.vix}%
              </span>
            </div>

            {/* Total Call vs Put OI */}
            <div className="space-y-0.5">
              <span className="text-[10px] text-slate-400 font-medium block">Total Open Interest</span>
              <div className="text-[11px] font-mono-numbers flex items-center justify-between text-slate-300">
                <span className="text-blue-400 font-bold">{(data.total_call_oi / 100000).toFixed(1)}L C</span>
                <span className="text-orange-400 font-bold">{(data.total_put_oi / 100000).toFixed(1)}L P</span>
              </div>
            </div>
          </div>
        )}

        {/* Active Open Positions Strip (like Zerodha Option Chain) */}
        {openLegList.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-2 border-b border-[#1e293b] light:border-slate-200 bg-emerald-950/20 light:bg-emerald-50/70 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 light:text-emerald-700 text-[10px] font-bold uppercase tracking-wider">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                Open Positions ({openLegList.length})
              </span>
              {openLegList.map((pos) => {
                const isLong = pos.signedQty > 0;
                return (
                  <button
                    key={`${pos.strike}_${pos.optType}`}
                    type="button"
                    onClick={() => scrollToStrikeRow(pos.strike)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border text-[11px] font-mono-numbers transition-all hover:scale-[1.02] cursor-pointer ${
                      isLong
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-slate-200 light:text-slate-800 hover:border-emerald-400'
                        : 'bg-rose-500/10 border-rose-500/30 text-slate-200 light:text-slate-800 hover:border-rose-400'
                    }`}
                    title={`Jump to ${pos.strike} ${pos.optType} • Avg ₹${pos.avgEntry.toFixed(2)} • ${pos.lots} Lots`}
                  >
                    <span className="font-bold">{pos.strike} {pos.optType}</span>
                    <span className={`px-1 rounded text-[10px] font-extrabold ${isLong ? 'bg-emerald-500/20 text-emerald-300 light:text-emerald-700' : 'bg-rose-500/20 text-rose-300 light:text-rose-700'}`}>
                      {isLong ? `+${pos.signedQty}` : pos.signedQty}
                    </span>
                    <span className="text-slate-400 text-[10px]">
                      Avg ₹{pos.avgEntry.toFixed(2)}
                    </span>
                    {pos.ltp > 0 && (
                      <span className={`font-bold text-[10px] ${pos.mtm >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {pos.mtm >= 0 ? '+' : ''}{formatINR(pos.mtm, true)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="font-mono-numbers text-xs font-bold flex items-center gap-1.5">
              <span className="text-slate-400 text-[10px] font-medium">Open MTM:</span>
              <span className={openTotalMtm >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {openTotalMtm >= 0 ? '+' : ''}{formatINR(openTotalMtm, true)}
              </span>
            </div>
          </div>
        )}

        {/* Option Chain Table Area */}
        <div ref={tableContainerRef} className="flex-1 overflow-y-auto overflow-x-auto min-h-[380px]">
          {loading && !data ? (
            <div className="flex flex-col items-center justify-center p-20 space-y-3">
              <RefreshCw className="w-8 h-8 text-cyan-400 animate-spin" />
              <p className="text-xs text-slate-400 font-medium">Loading real-time option chain data...</p>
            </div>
          ) : (
            <table className="w-full text-xs text-left border-collapse">
              {/* Table Top Header: CALLS vs STRIKE vs PUTS */}
              <thead className="sticky top-0 z-20 bg-[#0e1626] light:bg-slate-100 border-b border-[#1e293b] light:border-slate-200">
                <tr className="border-b border-[#1e293b] light:border-slate-200 text-center font-bold">
                  <th
                    colSpan={5}
                    className="py-2 px-3 bg-blue-950/40 text-blue-400 uppercase tracking-wider border-r border-[#1e293b]"
                  >
                    CALLS (CE)
                  </th>
                  <th className="py-2 px-4 bg-[#121b2d] text-cyan-400 uppercase tracking-wider border-r border-[#1e293b]">
                    STRIKE
                  </th>
                  <th
                    colSpan={5}
                    className="py-2 px-3 bg-orange-950/40 text-orange-400 uppercase tracking-wider"
                  >
                    PUTS (PE)
                  </th>
                </tr>
                <tr className="text-[11px] text-slate-400 font-semibold border-b border-[#1e293b] light:border-slate-200 bg-[#0e1626]">
                  {/* CALLS COLUMNS */}
                  {viewMode === 'greeks' ? (
                    <>
                      <th className="py-2 px-3 text-right">Delta</th>
                      <th className="py-2 px-3 text-right">Theta</th>
                      <th className="py-2 px-3 text-right">Gamma</th>
                      <th className="py-2 px-3 text-right">Vega</th>
                    </>
                  ) : (
                    <>
                      <th className="py-2 px-3 text-right">OI</th>
                      <th className="py-2 px-3 text-right">Chg OI</th>
                      <th className="py-2 px-3 text-right">Volume</th>
                      <th className="py-2 px-3 text-right">IV%</th>
                    </>
                  )}
                  <th className="py-2 px-3 text-right border-r border-[#1e293b] bg-blue-950/20 text-white font-bold">
                    {mode === 'builder' ? 'ORDER / LTP (₹)' : 'LTP (₹)'}
                  </th>

                  {/* STRIKE COLUMN */}
                  <th
                    className="py-2 px-4 text-center font-bold text-cyan-400 bg-[#162033] border-r border-[#1e293b]"
                    title={mode === 'builder' ? 'Click any strike to toggle Straddle (Both CE + PE)' : 'Click any strike to create Both (Straddle) order'}
                  >
                    {mode === 'builder' ? 'Strike (Straddle)' : 'Strike (Both)'}
                  </th>

                  {/* PUTS COLUMNS */}
                  <th className="py-2 px-3 text-left border-r border-[#1e293b] bg-orange-950/20 text-white font-bold">
                    {mode === 'builder' ? 'LTP (₹) / ORDER' : 'LTP (₹)'}
                  </th>
                  {viewMode === 'greeks' ? (
                    <>
                      <th className="py-2 px-3 text-left">Vega</th>
                      <th className="py-2 px-3 text-left">Gamma</th>
                      <th className="py-2 px-3 text-left">Theta</th>
                      <th className="py-2 px-3 text-left">Delta</th>
                    </>
                  ) : (
                    <>
                      <th className="py-2 px-3 text-left">IV%</th>
                      <th className="py-2 px-3 text-left">Volume</th>
                      <th className="py-2 px-3 text-left">Chg OI</th>
                      <th className="py-2 px-3 text-left">OI</th>
                    </>
                  )}
                </tr>
              </thead>

              {/* Table Rows */}
              <tbody className="divide-y divide-[#1e293b] light:divide-slate-200 font-mono-numbers">
                {displayedRows.map((row) => {
                  const isAtm = row.is_atm;
                  const callItm = row.call.itm;
                  const putItm = row.put.itm;
                  const rowStrikeKey = Math.round(Number(row.strike_price));
                  const ceOpenPos = openPositionByKey[`${rowStrikeKey}_CE`] || null;
                  const peOpenPos = openPositionByKey[`${rowStrikeKey}_PE`] || null;
                  const hasAnyOpenPos = Boolean(ceOpenPos || peOpenPos);

                  return (
                    <tr
                      key={row.strike_price}
                      data-atm={isAtm}
                      data-strike={rowStrikeKey}
                      className={`transition-colors group ${
                        isAtm
                          ? 'bg-cyan-500/10 font-bold border-y-2 border-cyan-500/50'
                          : hasAnyOpenPos
                          ? 'bg-emerald-500/[0.04] hover:bg-slate-800/40'
                          : 'hover:bg-slate-800/40'
                      }`}
                    >
                      {/* CALL: Data Columns (OI vs Greeks) */}
                      {viewMode === 'greeks' ? (
                        <>
                          <td className={`py-2 px-3 text-right text-cyan-300 ${callItm ? 'bg-blue-950/15' : ''}`}>
                            {row.call.delta}
                          </td>
                          <td className={`py-2 px-3 text-right text-rose-300 ${callItm ? 'bg-blue-950/15' : ''}`}>
                            {row.call.theta}
                          </td>
                          <td className={`py-2 px-3 text-right text-slate-400 text-[10px] ${callItm ? 'bg-blue-950/15' : ''}`}>
                            {row.call.gamma}
                          </td>
                          <td className={`py-2 px-3 text-right text-purple-300 ${callItm ? 'bg-blue-950/15' : ''}`}>
                            {row.call.vega}
                          </td>
                        </>
                      ) : (
                        <>
                          {/* CALL: OI with relative bar */}
                          <td
                            className={`py-2 px-3 text-right relative ${
                              callItm ? 'bg-blue-950/15' : ''
                            }`}
                          >
                            <div
                              className="absolute inset-y-0 right-0 bg-blue-500/10 pointer-events-none"
                              style={{ width: `${Math.min(100, (row.call.oi / maxOi) * 100)}%` }}
                            />
                            <span className="relative z-10 text-slate-300">
                              {row.call.oi.toLocaleString('en-IN')}
                            </span>
                          </td>

                          {/* CALL: Chg OI */}
                          <td
                            className={`py-2 px-3 text-right ${
                              callItm ? 'bg-blue-950/15' : ''
                            } ${row.call.oi_change >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}
                          >
                            {row.call.oi_change >= 0 ? '+' : ''}
                            {row.call.oi_change.toLocaleString('en-IN')}
                          </td>

                          {/* CALL: Volume */}
                          <td className={`py-2 px-3 text-right text-slate-400 ${callItm ? 'bg-blue-950/15' : ''}`}>
                            {row.call.volume.toLocaleString('en-IN')}
                          </td>

                          {/* CALL: IV */}
                          <td className={`py-2 px-3 text-right text-purple-300 text-[11px] ${callItm ? 'bg-blue-950/15' : ''}`}>
                            {row.call.iv}%
                          </td>
                        </>
                      )}

                      {/* CALL: LTP (Clickable) */}
                      <td
                        className={`py-2 px-3 text-right font-bold text-white border-r border-[#1e293b] transition-colors ${
                          ceOpenPos
                            ? ceOpenPos.signedQty > 0
                              ? 'bg-emerald-500/15 ring-1 ring-inset ring-emerald-500/40'
                              : 'bg-rose-500/15 ring-1 ring-inset ring-rose-500/40'
                            : callItm
                            ? 'bg-blue-950/30 text-blue-200'
                            : 'bg-transparent'
                        }`}
                        title={
                          ceOpenPos
                            ? `Open Position: ${ceOpenPos.signedQty > 0 ? 'Long' : 'Short'} ${Math.abs(ceOpenPos.signedQty)} (${ceOpenPos.lots}L) • Avg ₹${ceOpenPos.avgEntry.toFixed(2)} • MTM ${ceOpenPos.mtm >= 0 ? '+' : ''}${formatINR(ceOpenPos.mtm, true)}`
                            : mode === 'builder'
                            ? `Buy or Sell ${row.strike_price} CE @ ₹${row.call.ltp}`
                            : `Click to select ${row.strike_price} CE @ ₹${row.call.ltp}`
                        }
                      >
                        <div className="flex items-center justify-end gap-2">
                          {ceOpenPos && (
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold font-mono-numbers leading-none border ${
                                ceOpenPos.signedQty > 0
                                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                  : 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                              }`}
                            >
                              {ceOpenPos.signedQty > 0 ? `+${ceOpenPos.signedQty}` : ceOpenPos.signedQty}
                            </span>
                          )}
                          {mode === 'builder' && (
                            <div className="flex items-center gap-1 mr-1">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleToggleLeg(row.strike_price, 'CE', 'BUY', row.call.ltp, row.call.iv);
                                }}
                                className={`w-5 h-5 rounded flex items-center justify-center text-[10px] font-extrabold transition-all cursor-pointer ${
                                  getLegStatus(row.strike_price, 'CE', 'BUY')
                                    ? 'bg-blue-500 text-white ring-2 ring-blue-300 shadow-sm'
                                    : 'bg-blue-500/20 text-blue-400 hover:bg-blue-600 hover:text-white border border-blue-500/30'
                                }`}
                                title={`Buy ${row.strike_price} CE`}
                              >
                                B
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleToggleLeg(row.strike_price, 'CE', 'SELL', row.call.ltp, row.call.iv);
                                }}
                                className={`w-5 h-5 rounded flex items-center justify-center text-[10px] font-extrabold transition-all cursor-pointer ${
                                  getLegStatus(row.strike_price, 'CE', 'SELL')
                                    ? 'bg-rose-500 text-white ring-2 ring-rose-300 shadow-sm'
                                    : 'bg-rose-500/20 text-rose-400 hover:bg-rose-600 hover:text-white border border-rose-500/30'
                                }`}
                                title={`Sell ${row.strike_price} CE`}
                              >
                                S
                              </button>
                            </div>
                          )}

                          <span
                            onClick={() => {
                              if (mode === 'builder') {
                                handleToggleLeg(row.strike_price, 'CE', 'BUY', row.call.ltp, row.call.iv);
                              } else {
                                handleSelectStrike(row.strike_price, 'CE', row.call.ltp);
                              }
                            }}
                            className="cursor-pointer hover:underline"
                            title={mode === 'builder' ? `Click to Buy ${row.strike_price} CE` : undefined}
                          >
                            ₹{row.call.ltp.toFixed(2)}
                          </span>

                          <span
                            className={`text-[9px] font-semibold ${
                              row.call.change >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {row.call.change >= 0 ? '+' : ''}
                            {row.call.change.toFixed(1)}
                          </span>
                        </div>
                      </td>

                      {/* STRIKE PRICE (Center) */}
                      <td
                        onClick={() => {
                          if (mode === 'builder') {
                            handleToggleStraddle(
                              row.strike_price,
                              row.call.ltp,
                              row.put.ltp,
                              row.call.iv,
                              row.put.iv
                            );
                          } else {
                            handleSelectStrike(
                              row.strike_price,
                              'Both',
                              (row.call.ltp + row.put.ltp).toFixed(2),
                              { ce_price: row.call.ltp, pe_price: row.put.ltp }
                            );
                          }
                        }}
                        className={`py-2 px-4 text-center font-bold border-r border-[#1e293b] whitespace-nowrap cursor-pointer transition-all hover:scale-105 select-none ${
                          isAtm
                            ? 'bg-cyan-500/25 text-cyan-300 ring-2 ring-cyan-400/80 hover:bg-cyan-500/40 shadow-sm'
                            : 'bg-[#121b2d] text-white hover:bg-cyan-950/60 hover:text-cyan-300'
                        }`}
                        title={
                          mode === 'builder'
                            ? `Click to toggle Straddle for strike ${row.strike_price} (CE @ ₹${row.call.ltp} + PE @ ₹${row.put.ltp})`
                            : `Click to create "Both" (Straddle) trade for strike ${row.strike_price} (CE @ ₹${row.call.ltp} + PE @ ₹${row.put.ltp})`
                        }
                      >
                        <div className="flex items-center justify-center gap-1.5">
                          {hasAnyOpenPos && (
                            <span
                              className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0"
                              title="You have an open position at this strike"
                            />
                          )}
                          <span className="text-xs">{row.strike_price}</span>
                          {isAtm ? (
                            <span className="px-1.5 py-0.2 rounded-full text-[9px] font-extrabold bg-cyan-400 text-slate-900 shadow-sm animate-pulse">
                              ATM
                            </span>
                          ) : (
                            <span className="opacity-0 group-hover:opacity-100 px-1 py-0.2 rounded text-[8px] font-bold bg-cyan-500/20 text-cyan-400 transition-opacity">
                              {mode === 'builder' ? 'STRADDLE' : 'BOTH'}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* PUT: LTP (Clickable) */}
                      <td
                        className={`py-2 px-3 text-left font-bold text-white border-r border-[#1e293b] transition-colors ${
                          peOpenPos
                            ? peOpenPos.signedQty > 0
                              ? 'bg-emerald-500/15 ring-1 ring-inset ring-emerald-500/40'
                              : 'bg-rose-500/15 ring-1 ring-inset ring-rose-500/40'
                            : putItm
                            ? 'bg-orange-950/30 text-orange-200'
                            : 'bg-transparent'
                        }`}
                        title={
                          peOpenPos
                            ? `Open Position: ${peOpenPos.signedQty > 0 ? 'Long' : 'Short'} ${Math.abs(peOpenPos.signedQty)} (${peOpenPos.lots}L) • Avg ₹${peOpenPos.avgEntry.toFixed(2)} • MTM ${peOpenPos.mtm >= 0 ? '+' : ''}${formatINR(peOpenPos.mtm, true)}`
                            : mode === 'builder'
                            ? `Buy or Sell ${row.strike_price} PE @ ₹${row.put.ltp}`
                            : `Click to select ${row.strike_price} PE @ ₹${row.put.ltp}`
                        }
                      >
                        <div className="flex items-center justify-start gap-2">
                          <span
                            onClick={() => {
                              if (mode === 'builder') {
                                handleToggleLeg(row.strike_price, 'PE', 'BUY', row.put.ltp, row.put.iv);
                              } else {
                                handleSelectStrike(row.strike_price, 'PE', row.put.ltp);
                              }
                            }}
                            className="cursor-pointer hover:underline"
                            title={mode === 'builder' ? `Click to Buy ${row.strike_price} PE` : undefined}
                          >
                            ₹{row.put.ltp.toFixed(2)}
                          </span>

                          <span
                            className={`text-[9px] font-semibold ${
                              row.put.change >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {row.put.change >= 0 ? '+' : ''}
                            {row.put.change.toFixed(1)}
                          </span>

                          {peOpenPos && (
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold font-mono-numbers leading-none border ${
                                peOpenPos.signedQty > 0
                                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                  : 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                              }`}
                            >
                              {peOpenPos.signedQty > 0 ? `+${peOpenPos.signedQty}` : peOpenPos.signedQty}
                            </span>
                          )}

                          {mode === 'builder' && (
                            <div className="flex items-center gap-1 ml-1">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleToggleLeg(row.strike_price, 'PE', 'BUY', row.put.ltp, row.put.iv);
                                }}
                                className={`w-5 h-5 rounded flex items-center justify-center text-[10px] font-extrabold transition-all cursor-pointer ${
                                  getLegStatus(row.strike_price, 'PE', 'BUY')
                                    ? 'bg-blue-500 text-white ring-2 ring-blue-300 shadow-sm'
                                    : 'bg-blue-500/20 text-blue-400 hover:bg-blue-600 hover:text-white border border-blue-500/30'
                                }`}
                                title={`Buy ${row.strike_price} PE`}
                              >
                                B
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleToggleLeg(row.strike_price, 'PE', 'SELL', row.put.ltp, row.put.iv);
                                }}
                                className={`w-5 h-5 rounded flex items-center justify-center text-[10px] font-extrabold transition-all cursor-pointer ${
                                  getLegStatus(row.strike_price, 'PE', 'SELL')
                                    ? 'bg-rose-500 text-white ring-2 ring-rose-300 shadow-sm'
                                    : 'bg-rose-500/20 text-rose-400 hover:bg-rose-600 hover:text-white border border-rose-500/30'
                                }`}
                                title={`Sell ${row.strike_price} PE`}
                              >
                                S
                              </button>
                            </div>
                          )}
                        </div>
                      </td>

                      {/* PUT: Data Columns (OI vs Greeks) */}
                      {viewMode === 'greeks' ? (
                        <>
                          <td className={`py-2 px-3 text-left text-purple-300 ${putItm ? 'bg-orange-950/15' : ''}`}>
                            {row.put.vega}
                          </td>
                          <td className={`py-2 px-3 text-left text-slate-400 text-[10px] ${putItm ? 'bg-orange-950/15' : ''}`}>
                            {row.put.gamma}
                          </td>
                          <td className={`py-2 px-3 text-left text-rose-300 ${putItm ? 'bg-orange-950/15' : ''}`}>
                            {row.put.theta}
                          </td>
                          <td className={`py-2 px-3 text-left text-cyan-300 ${putItm ? 'bg-orange-950/15' : ''}`}>
                            {row.put.delta}
                          </td>
                        </>
                      ) : (
                        <>
                          {/* PUT: IV */}
                          <td className={`py-2 px-3 text-left text-purple-300 text-[11px] ${putItm ? 'bg-orange-950/15' : ''}`}>
                            {row.put.iv}%
                          </td>

                          {/* PUT: Volume */}
                          <td className={`py-2 px-3 text-left text-slate-400 ${putItm ? 'bg-orange-950/15' : ''}`}>
                            {row.put.volume.toLocaleString('en-IN')}
                          </td>

                          {/* PUT: Chg OI */}
                          <td
                            className={`py-2 px-3 text-left ${
                              putItm ? 'bg-orange-950/15' : ''
                            } ${row.put.oi_change >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}
                          >
                            {row.put.oi_change >= 0 ? '+' : ''}
                            {row.put.oi_change.toLocaleString('en-IN')}
                          </td>

                          {/* PUT: OI with relative bar */}
                          <td
                            className={`py-2 px-3 text-left relative ${
                              putItm ? 'bg-orange-950/15' : ''
                            }`}
                          >
                            <div
                              className="absolute inset-y-0 left-0 bg-orange-500/10 pointer-events-none"
                              style={{ width: `${Math.min(100, (row.put.oi / maxOi) * 100)}%` }}
                            />
                            <span className="relative z-10 text-slate-300">
                              {row.put.oi.toLocaleString('en-IN')}
                            </span>
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Modal Bottom Bar / Instructions / Selected Builder Legs */}
        {mode === 'builder' ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-3 border-t border-[#1e293b] light:border-slate-200 bg-[#0e1626] light:bg-slate-50 text-xs">
            <div className="flex flex-wrap items-center gap-2 max-w-3xl">
              <span className="text-xs font-semibold text-slate-300">
                Selected in Builder ({activeLegs.length}):
              </span>
              {activeLegs.length === 0 ? (
                <span className="text-xs text-slate-500 italic">
                  Click B (Buy) or S (Sell) next to any strike to add legs
                </span>
              ) : (
                activeLegs.map((leg) => {
                  const isBuy = String(leg.side).toUpperCase() === 'BUY';
                  return (
                    <span
                      key={leg.id || `${leg.side}_${leg.strike}_${leg.type}`}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border transition-all ${
                        isBuy
                          ? 'bg-blue-500/20 text-blue-300 border-blue-500/40'
                          : 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                      }`}
                    >
                      <span>
                        {leg.side} {leg.lots || 1}L {leg.strike} {leg.type}
                      </span>
                      {onRemoveLeg && (
                        <button
                          type="button"
                          onClick={() => onRemoveLeg(leg.id)}
                          className="hover:text-white cursor-pointer ml-1 text-slate-400 hover:text-rose-400 font-extrabold"
                          title="Remove leg"
                        >
                          ×
                        </button>
                      )}
                    </span>
                  );
                })
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-5 py-2 rounded-xl text-xs font-bold bg-[#ff5722] hover:bg-[#f4511e] text-white shadow-lg shadow-[#ff5722]/20 transition-all cursor-pointer flex items-center gap-1.5"
              >
                <span>Done / View Payoff Graph</span>
                <span>→</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-3 border-t border-[#1e293b] light:border-slate-200 bg-[#121b2d]/80 light:bg-slate-50/80 text-xs">
            <div className="flex items-center gap-2 text-slate-400 text-[11px]">
              <Info className="w-3.5 h-3.5 text-cyan-400" />
              <span>
                Yellow/Blue highlighted rows represent <strong>In-The-Money (ITM)</strong> contracts. Click any LTP cell to insert contract.
              </span>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 rounded-xl text-xs font-semibold bg-[#1e293b] light:bg-slate-200 text-slate-300 light:text-slate-700 hover:text-white transition-colors cursor-pointer"
            >
              Close Option Chain
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
