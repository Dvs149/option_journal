import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronLeft,
  ChevronRight,
  TrendingUp,
  TrendingDown,
  Calendar as CalendarIcon,
  CheckCircle2,
  AlertCircle,
  Clock,
  Edit2,
  Trash2,
  Plus,
  ArrowRight,
  Layers,
  ChevronDown,
  ChevronUp,
  ArrowUpDown,
  SlidersHorizontal,
  AlertTriangle,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Cell,
  ReferenceLine,
} from 'recharts';
import api from '../api/client';
import { formatINR, formatCompactINR, formatDate, formatTime } from '../utils/formatters';
import { getHolidayMapForMonth, getMarketHoliday } from '../utils/holidays';
import { useToast } from '../context/ToastContext';
import { useFilter } from '../context/FilterContext';
import { useEscapeKey } from '../hooks/useEscapeKey';
import EditTradeModal from '../components/trades/EditTradeModal';
import EditOrderModal from '../components/trades/EditOrderModal';
import PartialExitModal from '../components/trades/PartialExitModal';
import { getPaginationPages } from '../utils/pagination';

// Helper to resolve individual CE and PE leg prices
const getLegPrices = (trade) => {
  if (!trade) return { ceEntry: null, peEntry: null, ceExit: null, peExit: null };
  let ceEntry = trade.ce_entry_price != null ? parseFloat(trade.ce_entry_price) : null;
  let peEntry = trade.pe_entry_price != null ? parseFloat(trade.pe_entry_price) : null;
  let ceExit = trade.ce_exit_price != null ? parseFloat(trade.ce_exit_price) : null;
  let peExit = trade.pe_exit_price != null ? parseFloat(trade.pe_exit_price) : null;
  return { ceEntry, peEntry, ceExit, peExit };
};

const getDayOfWeek = (dateStr) => {
  if (!dateStr) return '';
  try {
    const parts = String(dateStr).split('-');
    if (parts.length === 3) {
      const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
      return d.toLocaleDateString('en-US', { weekday: 'long' });
    }
  } catch (e) {
    return '';
  }
  return '';
};

// Extract year, month, day from active global filter date
const getTargetDateFromFilter = (filterType, from, customF) => {
  const dateStr = from || customF;
  if (dateStr) {
    const parts = String(dateStr).split('-');
    if (parts.length >= 2) {
      const year = parseInt(parts[0], 10);
      const month = parseInt(parts[1], 10);
      const day = parts.length >= 3 ? parseInt(parts[2], 10) : 1;
      if (!isNaN(year) && !isNaN(month)) {
        return { year, month, day: isNaN(day) ? 1 : day };
      }
    }
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
};

// Compact Indian numbering helper for calendar heatmap cells (e.g. +1.4K, +27.6K, +1.2L)
const formatCalendarCellPnl = (val) => {
  if (val === null || val === undefined || isNaN(val)) return '';
  const num = Number(val);
  const isNegative = num < 0;
  const abs = Math.abs(num);
  const sign = isNegative ? '-' : '+';
  if (abs >= 10000000) return `${sign}${(abs / 10000000).toFixed(1)}Cr`;
  if (abs >= 100000) return `${sign}${(abs / 100000).toFixed(1)}L`;
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(1)}K`;
  return `${sign}${abs.toFixed(0)}`;
};

// Axis tick formatter where chart values are stored in thousands (K)
const formatAxisThousands = (kVal) => {
  if (kVal === null || kVal === undefined || isNaN(kVal)) return '0';
  const num = Number(kVal);
  if (num === 0) return '0';
  const abs = Math.abs(num);
  if (abs >= 10000) return `${(num / 10000).toFixed(1)}Cr`;
  if (abs >= 100) return `${(num / 100).toFixed(1)}L`;
  return `${Math.round(num)}K`;
};

// Custom Tooltip for Performance Bar Chart (Daily / Monthly / Yearly)
function MonthlyBarTooltip({ active, payload, label }) {
  if (!active || !payload || !payload.length) return null;
  const data = payload[0].payload;
  const rawPnl = data.rawPnl != null ? data.rawPnl : payload[0].value * 1000;
  const isProfit = rawPnl > 0;
  const isLoss = rawPnl < 0;

  return (
    <div className="px-3.5 py-2.5 rounded-2xl bg-[#0b1322] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-2xl space-y-1.5 min-w-[165px]">
      <div className="flex items-center justify-between gap-3 border-b border-[#1e293b] light:border-slate-200 pb-1.5">
        <span className="text-xs font-bold text-slate-100 light:text-slate-900 tracking-tight">
          {data.fullDate || label}
        </span>
        {data.tradesCount > 0 && (
          <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[#162033] light:bg-slate-100 text-slate-300 light:text-slate-600 font-mono-numbers border border-[#1e293b]/70 light:border-slate-300">
            {data.tradesCount} {data.tradesCount === 1 ? 'trade' : 'trades'}
          </span>
        )}
      </div>
      <div className="flex items-center justify-between gap-3 pt-0.5">
        <span className="text-[11px] text-slate-400 font-medium">{data.pnlLabel || 'Daily P&L:'}</span>
        <span
          className={`text-xs font-bold font-mono-numbers ${
            isProfit
              ? 'text-emerald-400'
              : isLoss
              ? 'text-rose-400'
              : 'text-slate-300 light:text-slate-700'
          }`}
        >
          {isProfit ? '+' : ''}
          {formatINR(rawPnl, true)}
        </span>
      </div>
    </div>
  );
}

// Custom Tooltip for Daily P&L Trend (Equity Area Curve)
function DailyTrendTooltip({ active, payload, label }) {
  if (!active || !payload || !payload.length) return null;
  const data = payload[0].payload;
  const total = data.rawTotal != null ? data.rawTotal : payload[0].value * 1000;
  const isProfit = total > 0;
  const isLoss = total < 0;

  return (
    <div className="px-3.5 py-2.5 rounded-2xl bg-[#0b1322] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-2xl space-y-1.5 min-w-[165px]">
      <div className="text-xs font-bold text-slate-100 light:text-slate-900 border-b border-[#1e293b] light:border-slate-200 pb-1.5">
        {data.fullDate || label}
      </div>
      <div className="flex items-center justify-between gap-3 pt-0.5">
        <span className="text-[11px] text-slate-400 font-medium">Cumulative P&L:</span>
        <span
          className={`text-xs font-bold font-mono-numbers ${
            isProfit
              ? 'text-emerald-400'
              : isLoss
              ? 'text-rose-400'
              : 'text-slate-300 light:text-slate-700'
          }`}
        >
          {isProfit ? '+' : ''}
          {formatINR(total, true)}
        </span>
      </div>
    </div>
  );
}

// Custom Tooltip for Weekday Performance
function WeekdayTooltip({ active, payload, label }) {
  if (!active || !payload || !payload.length) return null;
  const data = payload[0].payload;
  const rawPnl = data.rawPnl != null ? data.rawPnl : payload[0].value * 1000;
  const isProfit = rawPnl > 0;
  const isLoss = rawPnl < 0;

  return (
    <div className="px-3.5 py-2.5 rounded-2xl bg-[#0b1322] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-2xl space-y-1.5 min-w-[145px]">
      <div className="text-xs font-bold text-slate-100 light:text-slate-900 border-b border-[#1e293b] light:border-slate-200 pb-1.5">
        {label}
      </div>
      <div className="flex items-center justify-between gap-3 pt-0.5">
        <span className="text-[11px] text-slate-400 font-medium">Net P&L:</span>
        <span
          className={`text-xs font-bold font-mono-numbers ${
            isProfit
              ? 'text-emerald-400'
              : isLoss
              ? 'text-rose-400'
              : 'text-slate-300 light:text-slate-700'
          }`}
        >
          {isProfit ? '+' : ''}
          {formatINR(rawPnl, true)}
        </span>
      </div>
    </div>
  );
}

export default function TradingCalendar() {
  const navigate = useNavigate();
  const { filter, fromDate, toDate, customFrom, customTo, updateFilter, setDateRangeDisplay } = useFilter();

  const today = new Date();
  const calendarCardRef = useRef(null);
  const fetchReqIdRef = useRef(0);

  const initialTarget = getTargetDateFromFilter(filter, fromDate, customFrom);
  const [viewMode, setViewMode] = useState('day'); // 'day' | 'month' | 'year'
  const [currentDate, setCurrentDate] = useState({
    year: initialTarget.year,
    month: initialTarget.month,
  });
  const [calendarData, setCalendarData] = useState(null);
  const [selectedDayNumber, setSelectedDayNumber] = useState(
    filter === 'today' || filter === 'yesterday' ? initialTarget.day : today.getDate()
  );
  const [selectedMonthNumber, setSelectedMonthNumber] = useState(initialTarget.month);
  const [selectedYearNumber, setSelectedYearNumber] = useState(initialTarget.year);
  const [hoveredDay, setHoveredDay] = useState(null);
  const [hoveredMonth, setHoveredMonth] = useState(null);
  const [hoveredYear, setHoveredYear] = useState(null);
  const [loading, setLoading] = useState(false);
  const [tradeToDelete, setTradeToDelete] = useState(null);
  const [tradeToEdit, setTradeToEdit] = useState(null);
  const [partialExitTrade, setPartialExitTrade] = useState(null);
  const [editingOrderData, setEditingOrderData] = useState(null);
  const [expandedTradeIds, setExpandedTradeIds] = useState(new Set());
  const [sortCol, setSortCol] = useState('trade_date');
  const [sortDir, setSortDir] = useState('desc');
  const [tradesPage, setTradesPage] = useState(1);
  const [tradesPerPage, setTradesPerPage] = useState(10);
  const { showToast } = useToast();

  // Reset trades pagination to page 1 when view or selected date/month/year changes
  useEffect(() => {
    setTradesPage(1);
  }, [viewMode, selectedDayNumber, selectedMonthNumber, selectedYearNumber, currentDate.year, currentDate.month]);

  // Clear hover tooltips on view/period switches
  useEffect(() => {
    setHoveredDay(null);
    setHoveredMonth(null);
    setHoveredYear(null);
  }, [viewMode, currentDate.year, currentDate.month]);

  // Close modals on Escape
  useEscapeKey(() => setTradeToDelete(null), !!tradeToDelete);
  useEscapeKey(() => setTradeToEdit(null), !!tradeToEdit);
  useEscapeKey(() => setPartialExitTrade(null), !!partialExitTrade);
  useEscapeKey(() => setEditingOrderData(null), !!editingOrderData);

  const toggleExpandTrade = (tradeId, e) => {
    if (e) e.stopPropagation();
    setExpandedTradeIds((prev) => {
      const next = new Set(prev);
      if (next.has(tradeId)) {
        next.delete(tradeId);
      } else {
        next.add(tradeId);
      }
      return next;
    });
  };

  const handleSort = (col) => {
    if (sortCol === col) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(col);
      setSortDir('desc');
    }
    setTradesPage(1);
  };

  const handleOpenEditOrder = (trade, order, e) => {
    if (e) e.stopPropagation();
    setEditingOrderData({ trade, order });
  };

  const handleDeleteOrder = async (trade, order, e) => {
    if (e) e.stopPropagation();
    if ((trade.orders?.length || 0) <= 1) {
      showToast('Cannot delete the initial order. You can delete the entire trade instead.', 'warning');
      return;
    }
    const confirmed = window.confirm(
      `Delete order #${order.id} (${order.order_type} ${order.quantity} Qty @ ₹${parseFloat(order.price).toFixed(2)})?\nAll trade quantities, average prices, and net P&L will recalculate.`
    );
    if (!confirmed) return;

    try {
      await api.delete(`/trades/${trade.id}/orders/${order.id}`);
      showToast('Order deleted successfully', 'success');
      fetchCalendar(viewMode, currentDate.year, currentDate.month);
      window.dispatchEvent(new CustomEvent('trades-updated'));
    } catch (err) {
      const msg = err.response?.data?.message || 'Failed to delete order';
      showToast(msg, 'error');
    }
  };
  const setFeedbackMessage = (msg, type = 'success') => {
    if (msg) showToast(msg, type);
  };

  // Sync calendar when the global Navbar filter changes (e.g. Last Month, This Month, Today, Custom)
  useEffect(() => {
    if (filter === 'all') return;
    const target = getTargetDateFromFilter(filter, fromDate, customFrom);
    setCurrentDate((prev) => {
      if (prev.year === target.year && prev.month === target.month) return prev;
      return { year: target.year, month: target.month };
    });
    if (filter === 'today' || filter === 'yesterday') {
      setSelectedDayNumber(target.day);
    }
    setSelectedMonthNumber(target.month);
    setSelectedYearNumber(target.year);
  }, [filter, fromDate, customFrom]);

  // Indian Stock Market (NSE & BSE) Holidays Map for current month
  const holidayMap = useMemo(() => {
    const local = getHolidayMapForMonth(currentDate.year, currentDate.month);
    if (calendarData?.holidays) {
      calendarData.holidays.forEach((h) => {
        local[h.day] = { ...h, isHoliday: true };
      });
    }
    return local;
  }, [currentDate.year, currentDate.month, calendarData]);

  // Auto-select relevant day / month / year with trades when calendar data loads
  useEffect(() => {
    if (!calendarData) return;

    if (viewMode === 'day' && calendarData.days && calendarData.days.length > 0) {
      const currentHasTrades = calendarData.days.some((d) => d.day === selectedDayNumber);
      if (!currentHasTrades) {
        const isThisMonth = currentDate.year === today.getFullYear() && currentDate.month === today.getMonth() + 1;
        if (isThisMonth) {
          setSelectedDayNumber(today.getDate());
        } else {
          setSelectedDayNumber(calendarData.days[0].day);
        }
      }
    } else if (viewMode === 'month' && calendarData.months && calendarData.months.length > 0) {
      const currentHasTrades = calendarData.months.some((m) => m.month === selectedMonthNumber && m.trade_count > 0);
      if (!currentHasTrades) {
        const withTrades = calendarData.months.filter((m) => m.trade_count > 0);
        if (withTrades.length > 0) {
          const isCurrentYr = currentDate.year === today.getFullYear();
          const curMonthItem = withTrades.find((m) => m.month === today.getMonth() + 1);
          setSelectedMonthNumber(isCurrentYr && curMonthItem ? curMonthItem.month : withTrades[withTrades.length - 1].month);
        }
      }
    } else if (viewMode === 'year' && calendarData.years && calendarData.years.length > 0) {
      const currentHasTrades = calendarData.years.some((y) => y.year === selectedYearNumber && y.trade_count > 0);
      if (!currentHasTrades) {
        const withTrades = calendarData.years.filter((y) => y.trade_count > 0);
        if (withTrades.length > 0) {
          const curYrItem = withTrades.find((y) => y.year === today.getFullYear());
          setSelectedYearNumber(curYrItem ? curYrItem.year : withTrades[withTrades.length - 1].year);
        }
      }
    }
  }, [calendarData, viewMode]);

  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  const currentMonthName = monthNames[currentDate.month - 1];

  // Available years for dropdowns (combines backend years + reasonable fallback window)
  const availableYears = useMemo(() => {
    const yrs = new Set(calendarData?.available_years || []);
    const curY = today.getFullYear();
    for (let y = curY - 4; y <= curY + 1; y++) {
      yrs.add(y);
    }
    yrs.add(currentDate.year);
    return Array.from(yrs).sort((a, b) => a - b);
  }, [calendarData?.available_years, currentDate.year]);

  // Top Statistics state computed dynamically from real calendarData across Day / Month / Year modes
  const stats = useMemo(() => {
    const empty = {
      period_pnl: 0,
      monthly_pnl: 0,
      period_pnl_pct: '0.0%',
      total_trades: 0,
      total_trades_pct: '0.0% Win Rate',
      profitable_count: 0,
      profitable_pct: '0.0%',
      losing_count: 0,
      losing_pct: '0.0%',
      no_trade_count: 0,
      no_trade_sub: '-',
      best_pnl: 0,
      best_sub: '-',
      worst_pnl: 0,
      worst_sub: '-',
      gross_profit: 0,
      gross_loss: 0,
      total_charges: 0,
      avg_period_pnl: 0,
    };

    if (!calendarData) return empty;

    const initialCapital = calendarData.initial_capital || 0;
    const formatRoiPct = (pnl) => {
      if (calendarData.roi !== undefined && calendarData.roi !== null) {
        return `${calendarData.roi >= 0 ? '+' : ''}${calendarData.roi}% ROI`;
      }
      if (initialCapital > 0) {
        const roi = ((pnl / initialCapital) * 100).toFixed(2);
        return `${roi >= 0 ? '+' : ''}${roi}% ROI`;
      }
      return pnl >= 0 ? 'Net Profit' : 'Net Loss';
    };

    if (viewMode === 'month') {
      const months = calendarData.months || [];
      const totalNet = calendarData.total_net_pnl || 0;
      const totalTrades = calendarData.total_trades || 0;
      const tradeWinRate = calendarData.trade_win_rate ?? '0.0';
      const activeMonths = calendarData.total_trading_months || 0;
      const winMonths = calendarData.winning_months || 0;
      const lossMonths = calendarData.losing_months || 0;
      const noTradeMonths = calendarData.no_trade_months ?? Math.max(0, 12 - activeMonths);

      let bestMonth = null;
      let worstMonth = null;
      months.forEach((m) => {
        if (m.trade_count > 0) {
          if (bestMonth === null || m.net_pnl > bestMonth.net_pnl) bestMonth = m;
          if (worstMonth === null || m.net_pnl < worstMonth.net_pnl) worstMonth = m;
        }
      });

      return {
        period_pnl: totalNet,
        monthly_pnl: totalNet,
        period_pnl_pct: formatRoiPct(totalNet),
        total_trades: totalTrades,
        total_trades_pct: `${tradeWinRate}% Win Rate`,
        profitable_count: winMonths,
        profitable_pct: `${activeMonths > 0 ? ((winMonths / activeMonths) * 100).toFixed(1) : '0.0'}%`,
        losing_count: lossMonths,
        losing_pct: `${activeMonths > 0 ? ((lossMonths / activeMonths) * 100).toFixed(1) : '0.0'}%`,
        no_trade_count: noTradeMonths,
        no_trade_sub: `${calendarData.total_trading_days || 0} active days`,
        best_pnl: bestMonth && bestMonth.net_pnl > 0 ? bestMonth.net_pnl : 0,
        best_sub: bestMonth && bestMonth.net_pnl > 0 ? `${bestMonth.short_name} ${currentDate.year}` : '-',
        worst_pnl: worstMonth && worstMonth.net_pnl < 0 ? worstMonth.net_pnl : 0,
        worst_sub: worstMonth && worstMonth.net_pnl < 0 ? `${worstMonth.short_name} ${currentDate.year}` : '-',
        gross_profit: calendarData.gross_profit ?? months.reduce((s, m) => s + (m.gross_profit || 0), 0),
        gross_loss: calendarData.gross_loss ?? months.reduce((s, m) => s + (m.gross_loss || 0), 0),
        total_charges: calendarData.total_charges ?? months.reduce((s, m) => s + (m.total_charges || 0), 0),
        avg_period_pnl: activeMonths > 0 ? totalNet / activeMonths : 0,
      };
    }

    if (viewMode === 'year') {
      const years = calendarData.years || [];
      const totalNet = calendarData.total_net_pnl || 0;
      const totalTrades = calendarData.total_trades || 0;
      const tradeWinRate = calendarData.trade_win_rate ?? '0.0';
      const activeYears = calendarData.total_trading_years || 0;
      const winYears = calendarData.winning_years || 0;
      const lossYears = calendarData.losing_years || 0;
      const activeMonths = calendarData.total_trading_months || 0;
      const winMonths = calendarData.winning_months || 0;
      const lossMonths = calendarData.losing_months || 0;

      let bestYear = null;
      let worstYear = null;
      years.forEach((y) => {
        if (y.trade_count > 0) {
          if (bestYear === null || y.net_pnl > bestYear.net_pnl) bestYear = y;
          if (worstYear === null || y.net_pnl < worstYear.net_pnl) worstYear = y;
        }
      });

      return {
        period_pnl: totalNet,
        monthly_pnl: totalNet,
        period_pnl_pct: formatRoiPct(totalNet),
        total_trades: totalTrades,
        total_trades_pct: `${tradeWinRate}% Win Rate`,
        profitable_count: winYears,
        profitable_pct: `${activeYears > 0 ? ((winYears / activeYears) * 100).toFixed(1) : '0.0'}%`,
        losing_count: lossYears,
        losing_pct: `${activeYears > 0 ? ((lossYears / activeYears) * 100).toFixed(1) : '0.0'}%`,
        no_trade_count: activeMonths,
        no_trade_sub: `${winMonths}W · ${lossMonths}L mos`,
        best_pnl: bestYear && bestYear.net_pnl > 0 ? bestYear.net_pnl : 0,
        best_sub: bestYear && bestYear.net_pnl > 0 ? `Year ${bestYear.year}` : '-',
        worst_pnl: worstYear && worstYear.net_pnl < 0 ? worstYear.net_pnl : 0,
        worst_sub: worstYear && worstYear.net_pnl < 0 ? `Year ${worstYear.year}` : '-',
        gross_profit: calendarData.gross_profit ?? years.reduce((s, y) => s + (y.gross_profit || 0), 0),
        gross_loss: calendarData.gross_loss ?? years.reduce((s, y) => s + (y.gross_loss || 0), 0),
        total_charges: calendarData.total_charges ?? years.reduce((s, y) => s + (y.total_charges || 0), 0),
        avg_period_pnl: activeYears > 0 ? totalNet / activeYears : 0,
      };
    }

    // Default: 'day' mode
    if (!calendarData.days) return empty;
    const days = calendarData.days || [];
    const monthly_pnl = calendarData.total_net_pnl || 0;
    const allTrades = days.flatMap((d) => d.trades || []);
    const total_trades = calendarData.total_trades ?? (allTrades.length || days.reduce((sum, d) => sum + (d.trade_count || 0), 0));
    const winTrades = calendarData.winning_trades ?? allTrades.filter((t) => (t.net_pnl || 0) > 0).length;
    const tradeWinRate = calendarData.trade_win_rate ?? (total_trades > 0 ? ((winTrades / total_trades) * 100).toFixed(1) : '0.0');

    const profitable_days = calendarData.winning_days || 0;
    const losing_days = calendarData.losing_days || 0;
    const total_trading_days = calendarData.total_trading_days || 0;
    const winRate = total_trading_days > 0 ? ((profitable_days / total_trading_days) * 100).toFixed(1) : '0.0';
    const lossRate = total_trading_days > 0 ? ((losing_days / total_trading_days) * 100).toFixed(1) : '0.0';
    const gross_profit = days.reduce((sum, d) => sum + (d.gross_profit || 0), 0);
    const gross_loss = days.reduce((sum, d) => sum + (d.gross_loss || 0), 0);
    const total_charges = days.reduce((sum, d) => sum + (d.total_charges || 0), 0);
    const avg_daily_pnl = total_trading_days > 0 ? monthly_pnl / total_trading_days : 0;

    const daysInMonth = new Date(currentDate.year, currentDate.month, 0).getDate();
    const no_trade_days = Math.max(0, daysInMonth - total_trading_days);
    const holidays_count = Object.keys(holidayMap).length;

    let bestDay = null;
    let worstDay = null;
    days.forEach((d) => {
      if (bestDay === null || d.net_pnl > bestDay.net_pnl) bestDay = d;
      if (worstDay === null || d.net_pnl < worstDay.net_pnl) worstDay = d;
    });

    return {
      period_pnl: monthly_pnl,
      monthly_pnl,
      period_pnl_pct: formatRoiPct(monthly_pnl),
      total_trades,
      total_trades_pct: `${tradeWinRate}% Win Rate`,
      profitable_count: profitable_days,
      profitable_pct: `${winRate}%`,
      losing_count: losing_days,
      losing_pct: `${lossRate}%`,
      no_trade_count: no_trade_days,
      no_trade_sub: holidays_count > 0 ? `${holidays_count} market ${holidays_count === 1 ? 'holiday' : 'holidays'}` : '-',
      best_pnl: bestDay && bestDay.net_pnl > 0 ? bestDay.net_pnl : 0,
      best_sub: bestDay && bestDay.net_pnl > 0 ? formatDate(bestDay.date) : '-',
      worst_pnl: worstDay && worstDay.net_pnl < 0 ? worstDay.net_pnl : 0,
      worst_sub: worstDay && worstDay.net_pnl < 0 ? formatDate(worstDay.date) : '-',
      gross_profit,
      gross_loss,
      total_charges,
      avg_period_pnl: avg_daily_pnl,
    };
  }, [calendarData, viewMode, currentDate, holidayMap]);

  useEffect(() => {
    fetchCalendar(viewMode, currentDate.year, currentDate.month);
  }, [viewMode, currentDate.year, currentDate.month]);

  const fetchCalendar = async (mode = viewMode, year = currentDate.year, month = currentDate.month) => {
    const reqId = ++fetchReqIdRef.current;
    try {
      setLoading(true);
      const res = await api.get('/calendar', {
        params: { view: mode, year, month },
      });
      if (reqId === fetchReqIdRef.current) {
        setCalendarData(res.data);
      }
    } catch (err) {
      console.warn('Backend calendar fetch failed', err);
    } finally {
      if (reqId === fetchReqIdRef.current) {
        setLoading(false);
      }
    }
  };

  const nextPeriod = () => {
    if (viewMode === 'month') {
      setCurrentDate((prev) => ({ ...prev, year: prev.year + 1 }));
    } else if (viewMode === 'day') {
      setCurrentDate((prev) => {
        const m = prev.month === 12 ? 1 : prev.month + 1;
        const y = prev.month === 12 ? prev.year + 1 : prev.year;
        return { year: y, month: m };
      });
    }
  };

  const prevPeriod = () => {
    if (viewMode === 'month') {
      setCurrentDate((prev) => ({ ...prev, year: prev.year - 1 }));
    } else if (viewMode === 'day') {
      setCurrentDate((prev) => {
        const m = prev.month === 1 ? 12 : prev.month - 1;
        const y = prev.month === 1 ? prev.year - 1 : prev.year;
        return { year: y, month: m };
      });
    }
  };

  const drillDownToMonth = (monthNum) => {
    setSelectedMonthNumber(monthNum);
    setCurrentDate((prev) => ({ ...prev, month: monthNum }));
    setViewMode('day');
  };

  const drillDownToYear = (yearNum) => {
    setSelectedYearNumber(yearNum);
    setCurrentDate((prev) => ({ ...prev, year: yearNum }));
    setViewMode('month');
  };

  // Calendar Day Map (for Day view)
  const dayMap = useMemo(() => {
    const map = {};
    if (calendarData?.days) {
      calendarData.days.forEach((d) => {
        map[d.day] = {
          ...d,
          trades: d.trades || [],
        };
      });
    }
    return map;
  }, [calendarData]);

  // Calendar Month Map (for Month view)
  const monthMap = useMemo(() => {
    const map = {};
    if (calendarData?.months) {
      calendarData.months.forEach((m) => {
        map[m.month] = {
          ...m,
          trades: m.trades || [],
        };
      });
    }
    return map;
  }, [calendarData]);

  // Calendar Year Map (for Year view)
  const yearMap = useMemo(() => {
    const map = {};
    if (calendarData?.years) {
      calendarData.years.forEach((y) => {
        map[y.year] = {
          ...y,
          trades: y.trades || [],
        };
      });
    }
    return map;
  }, [calendarData]);

  // Selected Period Data (Day / Month / Year) feeding the bottom Trades table
  const selectedPeriodData = useMemo(() => {
    if (viewMode === 'month') {
      return monthMap[selectedMonthNumber] || {
        month: selectedMonthNumber,
        month_name: monthNames[selectedMonthNumber - 1],
        net_pnl: 0,
        trade_count: 0,
        trades: [],
      };
    }
    if (viewMode === 'year') {
      return yearMap[selectedYearNumber] || {
        year: selectedYearNumber,
        net_pnl: 0,
        trade_count: 0,
        trades: [],
      };
    }
    return dayMap[selectedDayNumber] || {
      day: selectedDayNumber,
      net_pnl: 0,
      trade_count: 0,
      status: 'none',
      trades: [],
    };
  }, [viewMode, dayMap, monthMap, yearMap, selectedDayNumber, selectedMonthNumber, selectedYearNumber]);

  // Sort trades for selected period (default: newest trade_date/effective_date first, secondary id desc, matching AllTrades)
  const sortedPeriodTrades = useMemo(() => {
    const list = [...(selectedPeriodData.trades || [])];
    return list.sort((a, b) => {
      if (sortCol === 'strike_price') {
        const diff = (parseFloat(a.strike_price) || 0) - (parseFloat(b.strike_price) || 0);
        return sortDir === 'asc' ? diff : -diff;
      }
      if (sortCol === 'gross_profit') {
        const aGross = (parseFloat(a.gross_profit) || 0) - (parseFloat(a.gross_loss) || 0);
        const bGross = (parseFloat(b.gross_profit) || 0) - (parseFloat(b.gross_loss) || 0);
        return sortDir === 'asc' ? aGross - bGross : bGross - aGross;
      }
      if (sortCol === 'net_pnl') {
        const diff = (parseFloat(a.net_pnl) || 0) - (parseFloat(b.net_pnl) || 0);
        return sortDir === 'asc' ? diff : -diff;
      }
      // Default: effective_date / trade_date desc, id desc (matching AllTrades)
      const dateA = a.effective_date || a.trade_date || '';
      const dateB = b.effective_date || b.trade_date || '';
      if (dateA !== dateB) {
        return sortDir === 'asc' ? dateA.localeCompare(dateB) : dateB.localeCompare(dateA);
      }
      const idA = a.id || 0;
      const idB = b.id || 0;
      return sortDir === 'asc' ? idA - idB : idB - idA;
    });
  }, [selectedPeriodData.trades, sortCol, sortDir]);

  // Pagination for Selected Period's Trades
  const totalTradesCount = sortedPeriodTrades.length;
  const totalTradesPages = Math.max(1, Math.ceil(totalTradesCount / tradesPerPage));
  const validTradesPage = Math.min(Math.max(1, tradesPage), totalTradesPages);

  const paginatedPeriodTrades = useMemo(() => {
    const startIndex = (validTradesPage - 1) * tradesPerPage;
    return sortedPeriodTrades.slice(startIndex, startIndex + tradesPerPage);
  }, [sortedPeriodTrades, validTradesPage, tradesPerPage]);

  // Calendar Cells Calculation (Day View)
  const calendarCells = useMemo(() => {
    const { year, month } = currentDate;
    const firstDayIndex = new Date(year, month - 1, 1).getDay(); // 0 = Sun
    const totalDays = new Date(year, month, 0).getDate();
    const prevMonthTotalDays = new Date(year, month - 1, 0).getDate();

    const cells = [];
    for (let i = firstDayIndex - 1; i >= 0; i--) {
      cells.push({
        day: prevMonthTotalDays - i,
        isCurrentMonth: false,
      });
    }
    for (let d = 1; d <= totalDays; d++) {
      cells.push({
        day: d,
        isCurrentMonth: true,
        data: dayMap[d],
        holiday: holidayMap[d] || null,
      });
    }
    const remaining = 35 - cells.length > 0 ? 35 - cells.length : 42 - cells.length;
    for (let d = 1; d <= remaining; d++) {
      cells.push({
        day: d,
        isCurrentMonth: false,
      });
    }

    return cells;
  }, [currentDate, dayMap, holidayMap]);

  // Month Cards List (Month View - Jan to Dec of currentDate.year)
  const monthGridItems = useMemo(() => {
    return Array.from({ length: 12 }, (_, idx) => {
      const m = idx + 1;
      const fullName = monthNames[idx];
      const shortName = fullName.slice(0, 3);
      return (
        monthMap[m] || {
          year: currentDate.year,
          month: m,
          month_name: fullName,
          short_name: shortName,
          net_pnl: 0,
          gross_profit: 0,
          gross_loss: 0,
          total_charges: 0,
          trade_count: 0,
          trading_days: 0,
          winning_days: 0,
          losing_days: 0,
          trade_win_rate: 0,
          roi: 0,
          status: 'no_trades',
          trades: [],
        }
      );
    });
  }, [monthMap, currentDate.year]);

  // Year Cards List (Year View)
  const yearGridItems = useMemo(() => {
    if (calendarData?.view === 'year' && Array.isArray(calendarData.years) && calendarData.years.length > 0) {
      return calendarData.years;
    }
    const curY = today.getFullYear();
    return [curY - 3, curY - 2, curY - 1, curY].map((yr) => ({
      year: yr,
      net_pnl: 0,
      gross_profit: 0,
      gross_loss: 0,
      total_charges: 0,
      trade_count: 0,
      active_months: 0,
      winning_months: 0,
      losing_months: 0,
      trade_win_rate: 0,
      roi: 0,
      status: 'no_trades',
      trades: [],
    }));
  }, [calendarData]);

  // Performance Bar Chart Data (adapts to Day / Month / Year)
  const performanceChartData = useMemo(() => {
    if (viewMode === 'month') {
      return monthGridItems.map((m) => ({
        day: m.short_name,
        fullDate: `${m.month_name} ${currentDate.year}`,
        pnl: (m.net_pnl || 0) / 1000,
        rawPnl: m.net_pnl || 0,
        tradesCount: m.trade_count || 0,
        pnlLabel: 'Monthly P&L:',
      }));
    }
    if (viewMode === 'year') {
      return yearGridItems.map((y) => ({
        day: String(y.year),
        fullDate: `Year ${y.year}`,
        pnl: (y.net_pnl || 0) / 1000,
        rawPnl: y.net_pnl || 0,
        tradesCount: y.trade_count || 0,
        pnlLabel: 'Yearly P&L:',
      }));
    }
    const daysInMonth = new Date(currentDate.year, currentDate.month, 0).getDate();
    const shortMonth = currentMonthName.slice(0, 3);
    return Array.from({ length: daysInMonth }, (_, i) => {
      const d = i + 1;
      const dayInfo = dayMap[d];
      const netPnl = dayInfo ? dayInfo.net_pnl : 0;
      return {
        dayNumber: d,
        day: `${d} ${shortMonth}`,
        fullDate: `${String(d).padStart(2, '0')} ${currentMonthName} ${currentDate.year}`,
        pnl: netPnl / 1000,
        rawPnl: netPnl,
        tradesCount: dayInfo ? (dayInfo.trades_count || dayInfo.trade_count || dayInfo.trades?.length || 0) : 0,
        pnlLabel: 'Daily P&L:',
      };
    });
  }, [viewMode, currentDate, currentMonthName, dayMap, monthGridItems, yearGridItems]);

  // Max absolute value for dynamic Y-axis scaling with 15% headroom
  const maxPerfAbs = useMemo(() => {
    const vals = performanceChartData.map((d) => Math.abs(d.pnl));
    const maxVal = Math.max(10, ...vals);
    return Math.ceil(maxVal * 1.15);
  }, [performanceChartData]);

  // Cumulative P&L Trend (adapts to Day / Month / Year)
  const pnlTrendChartData = useMemo(() => {
    let runningTotal = 0;
    return performanceChartData.map((item) => {
      runningTotal += item.rawPnl || 0;
      return {
        day: item.day,
        fullDate: item.fullDate,
        total: Math.round((runningTotal / 1000) * 10) / 10,
        rawTotal: runningTotal,
      };
    });
  }, [performanceChartData]);

  // Weekday Performance Chart Data (uses backend analytics across Day / Month / Year)
  const weekdayData = useMemo(() => {
    if (calendarData?.weekday_analytics?.by_day?.length) {
      return calendarData.weekday_analytics.by_day.map((item) => ({
        day: item.day.slice(0, 3),
        pnl: Math.round(((item.net_pnl || 0) / 1000) * 10) / 10,
        rawPnl: item.net_pnl || 0,
        positive: (item.net_pnl || 0) >= 0,
      }));
    }

    const pnlByDay = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    Object.entries(dayMap).forEach(([dayNum, info]) => {
      const date = new Date(currentDate.year, currentDate.month - 1, parseInt(dayNum, 10));
      const dayOfWeek = date.getDay();
      if (dayOfWeek >= 1 && dayOfWeek <= 5) {
        pnlByDay[dayOfWeek] += info.net_pnl || 0;
      }
    });

    const dayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
    return dayLabels.map((lbl, idx) => {
      const pnl = pnlByDay[idx + 1] || 0;
      return {
        day: lbl,
        pnl: Math.round((pnl / 1000) * 10) / 10,
        rawPnl: pnl,
        positive: pnl >= 0,
      };
    });
  }, [calendarData, currentDate, dayMap]);

  // Delete trade with confirmation
  const [isDeleting, setIsDeleting] = useState(false);

  const handleDeleteTrade = async () => {
    if (!tradeToDelete) return;
    try {
      setIsDeleting(true);
      await api.delete(`/trades/${tradeToDelete.id}`);
      setFeedbackMessage('Trade deleted successfully.');
      setTradeToDelete(null);
      fetchCalendar(viewMode, currentDate.year, currentDate.month);
      window.dispatchEvent(new CustomEvent('trades-updated'));
    } catch (e) {
      console.error('Failed to delete trade', e);
      setFeedbackMessage(e.response?.data?.message || 'Failed to delete trade', 'error');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="space-y-6 pb-24 md:pb-12 text-slate-100 light:text-slate-800">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-white light:text-slate-900">
            Trading Calendar
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            {viewMode === 'day'
              ? 'View your daily P&L, trade details and performance heatmap'
              : viewMode === 'month'
              ? 'View your month-wise P&L breakdown and yearly performance heatmap'
              : 'View your year-wise P&L and multi-year performance heatmap'}
          </p>
        </div>

        {/* View Mode Switcher + Context Pill & Today button */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Day Wise / Month Wise / Year Wise Switcher */}
          <div className="inline-flex items-center p-1 rounded-xl bg-[#121b2d] light:bg-slate-100 border border-[#1e293b] light:border-slate-200 shadow-sm">
            {[
              { id: 'day', label: 'Day Wise' },
              { id: 'month', label: 'Month Wise' },
              { id: 'year', label: 'Year Wise' },
            ].map((tab) => {
              const active = viewMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setViewMode(tab.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    active
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-white light:text-slate-600 light:hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 text-xs font-semibold text-white light:text-slate-900">
            <CalendarIcon className="w-3.5 h-3.5 text-blue-400" />
            <span>
              {viewMode === 'day'
                ? `${currentMonthName} ${currentDate.year}`
                : viewMode === 'month'
                ? `Year ${currentDate.year}`
                : 'All Years'}
            </span>
            {stats.period_pnl !== 0 && (
              <span
                className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full font-mono-numbers ${
                  stats.period_pnl > 0
                    ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/25'
                    : 'bg-rose-500/15 text-rose-400 border border-rose-500/25'
                }`}
              >
                {stats.period_pnl > 0 ? `+${formatINR(stats.period_pnl)}` : formatINR(stats.period_pnl)}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              const now = new Date();
              setCurrentDate({ year: now.getFullYear(), month: now.getMonth() + 1 });
              setSelectedDayNumber(now.getDate());
              setSelectedMonthNumber(now.getMonth() + 1);
              setSelectedYearNumber(now.getFullYear());
              if (updateFilter) updateFilter('this_month');
            }}
            className="px-3.5 py-1.5 rounded-xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 text-xs font-medium text-slate-300 light:text-slate-700 hover:text-white light:hover:text-slate-900 cursor-pointer transition-colors"
          >
            {viewMode === 'year' ? 'Current' : 'Today'}
          </button>
        </div>
      </div>

      {/* 1. Top Statistics Row (7 Cards) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3">
        {/* Period P&L */}
        <div className="p-3.5 rounded-2xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-1">
          <span className="text-[10px] text-slate-400 font-medium block">
            {viewMode === 'day' ? 'Monthly P&L' : viewMode === 'month' ? 'Yearly P&L' : 'All-Time P&L'}
          </span>
          <span className="text-base font-bold text-white light:text-slate-900 font-mono-numbers block tracking-tight">
            {formatINR(stats.period_pnl)}
          </span>
          <span className={`text-[10px] font-semibold flex items-center gap-0.5 ${
            stats.period_pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
          }`}>
            {stats.period_pnl >= 0 ? (
              <TrendingUp className="w-3 h-3 inline" />
            ) : (
              <TrendingDown className="w-3 h-3 inline" />
            )} {stats.period_pnl_pct}
          </span>
        </div>

        {/* Total Trades */}
        <div className="p-3.5 rounded-2xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-1">
          <span className="text-[10px] text-slate-400 font-medium block">Total Trades</span>
          <span className="text-base font-bold text-white light:text-slate-900 font-mono-numbers block tracking-tight">
            {stats.total_trades}
          </span>
          <span className="text-[10px] font-semibold text-emerald-400 flex items-center gap-0.5">
            <TrendingUp className="w-3 h-3 inline" /> {stats.total_trades_pct}
          </span>
        </div>

        {/* Profitable Days / Months / Years */}
        <div className="p-3.5 rounded-2xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-1">
          <span className="text-[10px] text-slate-400 font-medium block">
            {viewMode === 'day' ? 'Profitable Days' : viewMode === 'month' ? 'Profitable Months' : 'Profitable Years'}
          </span>
          <span className="text-base font-bold text-emerald-400 font-mono-numbers block tracking-tight">
            {stats.profitable_count}
          </span>
          <span className="text-[10px] font-semibold text-emerald-400 block">
            {stats.profitable_pct}
          </span>
        </div>

        {/* Losing Days / Months / Years */}
        <div className="p-3.5 rounded-2xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-1">
          <span className="text-[10px] text-slate-400 font-medium block">
            {viewMode === 'day' ? 'Losing Days' : viewMode === 'month' ? 'Losing Months' : 'Losing Years'}
          </span>
          <span className="text-base font-bold text-rose-400 font-mono-numbers block tracking-tight">
            {stats.losing_count}
          </span>
          <span className="text-[10px] font-semibold text-rose-400 block">
            {stats.losing_pct}
          </span>
        </div>

        {/* No Trade Days / No Trade Months / Active Months */}
        <div className="p-3.5 rounded-2xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-1">
          <span className="text-[10px] text-slate-400 font-medium block">
            {viewMode === 'day' ? 'No Trade Days' : viewMode === 'month' ? 'No Trade Months' : 'Active Months'}
          </span>
          <span className="text-base font-bold text-white light:text-slate-900 font-mono-numbers block tracking-tight">
            {stats.no_trade_count}
          </span>
          <span className="text-[10px] text-amber-400/90 light:text-amber-600 block truncate">
            {stats.no_trade_sub}
          </span>
        </div>

        {/* Best Day / Month / Year */}
        <div className="p-3.5 rounded-2xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-1">
          <span className="text-[10px] text-slate-400 font-medium block">
            {viewMode === 'day' ? 'Best Day' : viewMode === 'month' ? 'Best Month' : 'Best Year'}
          </span>
          <span className="text-base font-bold text-emerald-400 font-mono-numbers block tracking-tight">
            +{formatINR(stats.best_pnl)}
          </span>
          <span className="text-[10px] text-slate-400 block truncate">
            {stats.best_sub}
          </span>
        </div>

        {/* Worst Day / Month / Year */}
        <div className="p-3.5 rounded-2xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-1">
          <span className="text-[10px] text-slate-400 font-medium block">
            {viewMode === 'day' ? 'Worst Day' : viewMode === 'month' ? 'Worst Month' : 'Worst Year'}
          </span>
          <span className="text-base font-bold text-rose-400 font-mono-numbers block tracking-tight">
            {formatINR(stats.worst_pnl)}
          </span>
          <span className="text-[10px] text-slate-400 block truncate">
            {stats.worst_sub}
          </span>
        </div>
      </div>

      {/* 2. Main Grid: Left Column (Calendar Heatmap + Trades) & Right Column (Analytics) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column (7 cols): Calendar Heatmap & Selected Period Trades */}
        <div className="lg:col-span-7 space-y-6">
          {/* Calendar Heatmap Card */}
          <div
            ref={calendarCardRef}
            onMouseLeave={() => {
              setHoveredDay(null);
              setHoveredMonth(null);
              setHoveredYear(null);
            }}
            className="p-3.5 sm:p-5 md:p-6 rounded-2xl sm:rounded-3xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-3 sm:space-y-4 relative"
          >
            {/* Calendar Controls */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                {viewMode !== 'year' && (
                  <button
                    type="button"
                    onClick={prevPeriod}
                    className="p-1.5 rounded-lg bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] light:border-slate-200 text-slate-400 hover:text-white light:hover:text-slate-900 transition-colors cursor-pointer"
                    title={viewMode === 'month' ? 'Previous Year' : 'Previous Month'}
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                )}

                <div className="min-w-[110px] sm:min-w-[155px] flex items-center justify-center text-center">
                  <h2 className="text-sm md:text-base font-bold text-white light:text-slate-900 tracking-tight whitespace-nowrap text-center select-none">
                    {viewMode === 'day'
                      ? `${currentMonthName} ${currentDate.year}`
                      : viewMode === 'month'
                      ? `Year ${currentDate.year}`
                      : `Yearly Overview (${yearGridItems[0]?.year || ''} – ${yearGridItems[yearGridItems.length - 1]?.year || ''})`}
                  </h2>
                </div>

                {viewMode !== 'year' && (
                  <button
                    type="button"
                    onClick={nextPeriod}
                    className="p-1.5 rounded-lg bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] light:border-slate-200 text-slate-400 hover:text-white light:hover:text-slate-900 transition-colors cursor-pointer"
                    title={viewMode === 'month' ? 'Next Year' : 'Next Month'}
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                )}

                {stats.period_pnl !== 0 && (
                  <span
                    className={`text-xs font-bold px-2 py-0.5 rounded-full font-mono-numbers transition-colors ${
                      stats.period_pnl > 0
                        ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                        : 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                    }`}
                    title={`Total Net P&L: ${stats.period_pnl > 0 ? '+' : ''}${formatINR(stats.period_pnl)}`}
                  >
                    {stats.period_pnl > 0 ? `+${formatINR(stats.period_pnl)}` : formatINR(stats.period_pnl)}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {/* Inline View Mode Pills for quick toggle inside the card */}
                <div className="inline-flex items-center p-0.5 rounded-xl bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] light:border-slate-200">
                  {[
                    { id: 'day', label: 'Day' },
                    { id: 'month', label: 'Month' },
                    { id: 'year', label: 'Year' },
                  ].map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setViewMode(item.id)}
                      className={`px-2 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ${
                        viewMode === item.id
                          ? 'bg-blue-600 text-white shadow-sm'
                          : 'text-slate-400 hover:text-white light:text-slate-600 light:hover:text-slate-900'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {/* {viewMode === 'day' && (
                  <select
                    value={`${currentDate.year}-${currentDate.month}`}
                    onChange={(e) => {
                      const [y, m] = e.target.value.split('-').map(Number);
                      setCurrentDate({ year: y, month: m });
                    }}
                    className="px-2.5 py-1 rounded-xl bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] light:border-slate-200 text-xs text-white light:text-slate-900 focus:outline-none cursor-pointer"
                  >
                    {[...availableYears].reverse().flatMap((y) =>
                      monthNames.map((mName, idx) => (
                        <option key={`${y}-${idx + 1}`} value={`${y}-${idx + 1}`}>
                          {mName} {y}
                        </option>
                      ))
                    )}
                  </select>
                )} */}

                {viewMode === 'month' && (
                  <select
                    value={currentDate.year}
                    onChange={(e) => setCurrentDate((prev) => ({ ...prev, year: Number(e.target.value) }))}
                    className="px-2.5 py-1 rounded-xl bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] light:border-slate-200 text-xs text-white light:text-slate-900 focus:outline-none cursor-pointer"
                  >
                    {availableYears.map((yr) => (
                      <option key={yr} value={yr}>
                        {yr}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            {/* VIEW 1: DAY-WISE GRID */}
            {viewMode === 'day' && (
              <>
                {/* Day of Week Header */}
                <div className="grid grid-cols-7 gap-1 text-center text-xs font-semibold text-slate-400 py-1">
                  {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                    <div key={d}>{d}</div>
                  ))}
                </div>

                {/* Calendar Days Heatmap Grid */}
                <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
                  {calendarCells.map((cell, idx) => {
                    const isSelected = cell.isCurrentMonth && cell.day === selectedDayNumber;
                    const data = cell.data;

                    if (!cell.isCurrentMonth) {
                      return (
                        <div
                          key={idx}
                          className="min-h-[58px] sm:min-h-[72px] p-1 sm:p-1.5 rounded-lg sm:rounded-xl bg-[#0e1626]/50 light:bg-slate-50 border border-[#1e293b]/30 text-slate-600 light:text-slate-300 text-xs font-medium flex flex-col justify-between select-none"
                        >
                          <span className="text-[10px] sm:text-xs leading-none">{cell.day}</span>
                        </div>
                      );
                    }

                    const isProfit = data && data.net_pnl > 0;
                    const isLoss = data && data.net_pnl < 0;
                    const hasTrades = Boolean(data && data.trade_count > 0);
                    const holiday = cell.holiday;
                    const isHoliday = Boolean(holiday);

                    let bgClass = 'bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] text-slate-400 hover:border-slate-500';
                    if (isProfit) {
                      bgClass = 'bg-[#065f46] hover:bg-[#059669] text-white border border-[#047857] shadow-sm';
                    } else if (isLoss) {
                      bgClass = 'bg-[#991b1b] hover:bg-[#b91c1c] text-white border border-[#7f1d1d] shadow-sm';
                    } else if (isHoliday) {
                      bgClass = 'bg-[#181813] light:bg-amber-50 hover:bg-[#222017] light:hover:bg-amber-100/90 text-amber-200 light:text-amber-900 border border-amber-500/40 light:border-amber-300 shadow-sm';
                    }

                    const colIndex = idx % 7;
                    const rowIndex = Math.floor(idx / 7);
                    const cellDate = new Date(currentDate.year, currentDate.month - 1, cell.day);
                    const monthName = cellDate.toLocaleString('default', { month: 'short' });
                    const weekdayName = data?.weekday ? data.weekday.slice(0, 3) : cellDate.toLocaleDateString('default', { weekday: 'short' });

                    return (
                      <div
                        key={idx}
                        role="button"
                        tabIndex={0}
                        aria-label={`${cell.day} ${monthName}, ${hasTrades ? (isProfit ? 'Profit ' : 'Loss ') + formatINR(data.net_pnl, true) : isHoliday ? `Holiday: ${holiday.name}` : 'No trades'}`}
                        onClick={() => setSelectedDayNumber(cell.day)}
                        onMouseEnter={(e) => {
                          if (!hasTrades && !isHoliday) return;
                          const parent = calendarCardRef.current;
                          if (!parent) return;
                          const targetRect = e.currentTarget.getBoundingClientRect();
                          const parentRect = parent.getBoundingClientRect();
                          setHoveredDay({
                            day: cell.day,
                            data,
                            holiday,
                            isHoliday,
                            colIndex,
                            rowIndex,
                            monthName,
                            weekdayName,
                            cellLeft: targetRect.left - parentRect.left,
                            cellRight: targetRect.right - parentRect.left,
                            cellWidth: targetRect.width,
                            cellTop: targetRect.top - parentRect.top,
                            cellBottom: targetRect.bottom - parentRect.top,
                          });
                        }}
                        onMouseLeave={() => setHoveredDay(null)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedDayNumber(cell.day);
                          }
                        }}
                        className={`min-h-[58px] sm:min-h-[72px] p-1 sm:p-1.5 rounded-lg sm:rounded-xl cursor-pointer transition-all flex flex-col justify-between ${bgClass} ${
                          isSelected ? 'ring-2 ring-blue-400 shadow-lg shadow-blue-500/30 transform scale-[1.02]' : ''
                        }`}
                      >
                        {/* Top Row: Day Number + Holiday Badge */}
                        <div className="flex items-center justify-between w-full">
                          <span className={`text-[10px] sm:text-[11px] font-bold select-none leading-none ${isHoliday && !hasTrades ? 'text-amber-400 light:text-amber-700' : 'opacity-90'}`}>
                            {cell.day}
                          </span>
                          {isHoliday && (
                            <span
                              className={`text-[8px] sm:text-[8.5px] font-bold px-1 py-0.5 rounded flex items-center gap-0.5 leading-none shrink-0 ${
                                hasTrades
                                  ? 'bg-black/40 text-amber-300 border border-amber-400/30'
                                  : 'bg-amber-500/20 text-amber-300 light:text-amber-800 border border-amber-500/30'
                              }`}
                              title={`Holiday: ${holiday.name}`}
                            >
                              <span className="text-[9px] leading-none">🇮🇳</span>
                              <span className="hidden sm:inline font-semibold">Holiday</span>
                            </span>
                          )}
                        </div>

                        {/* Middle: Net P&L or Holiday Name */}
                        {hasTrades ? (
                          <div className="text-center my-auto py-0.5 select-none overflow-hidden">
                            <span className="text-[10.5px] sm:text-xs md:text-sm font-bold font-mono-numbers block tracking-tight leading-tight truncate px-0.5">
                              {formatCalendarCellPnl(data.net_pnl)}
                            </span>
                            <span className="text-[7.5px] sm:text-[9px] opacity-85 block truncate max-w-full px-0.5 leading-tight whitespace-nowrap mt-0.5">
                              <span className="hidden sm:inline">{data.trade_count} {data.trade_count === 1 ? 'trade' : 'trades'}</span>
                              <span className="sm:hidden">{data.trade_count} tr</span>
                            </span>
                          </div>
                        ) : isHoliday ? (
                          <div className="text-center my-auto py-0.5 select-none overflow-hidden">
                            <span className="text-[9px] sm:text-[10.5px] font-bold text-amber-300 light:text-amber-800 block tracking-tight leading-tight truncate px-0.5" title={holiday.name}>
                              {holiday.name}
                            </span>
                            <span className="text-[7px] sm:text-[8px] text-amber-400/80 light:text-amber-700 block truncate max-w-full px-0.5 leading-tight whitespace-nowrap mt-0.5 font-medium">
                              Market Closed
                            </span>
                          </div>
                        ) : (
                          <div className="h-4 sm:h-6" />
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {/* VIEW 2: MONTH-WISE GRID (12 Months of Selected Year) */}
            {viewMode === 'month' && (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 sm:gap-3 pt-1">
                {monthGridItems.map((m, idx) => {
                  const isSelected = m.month === selectedMonthNumber;
                  const isCurrentMonth = currentDate.year === today.getFullYear() && m.month === today.getMonth() + 1;
                  const hasTrades = m.trade_count > 0;
                  const isProfit = hasTrades && m.net_pnl > 0;
                  const isLoss = hasTrades && m.net_pnl < 0;

                  let bgClass = 'bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] text-slate-400 hover:border-slate-500';
                  if (isProfit) {
                    bgClass = 'bg-[#065f46] hover:bg-[#059669] text-white border border-[#047857] shadow-sm';
                  } else if (isLoss) {
                    bgClass = 'bg-[#991b1b] hover:bg-[#b91c1c] text-white border border-[#7f1d1d] shadow-sm';
                  }

                  const colIndex = idx % 4;
                  const rowIndex = Math.floor(idx / 4);

                  return (
                    <div
                      key={m.month}
                      role="button"
                      tabIndex={0}
                      aria-label={`${m.month_name} ${currentDate.year}, ${hasTrades ? formatINR(m.net_pnl, true) : 'No trades'}`}
                      onClick={() => setSelectedMonthNumber(m.month)}
                      onDoubleClick={() => drillDownToMonth(m.month)}
                      onMouseEnter={(e) => {
                        if (!hasTrades) return;
                        const parent = calendarCardRef.current;
                        if (!parent) return;
                        const targetRect = e.currentTarget.getBoundingClientRect();
                        const parentRect = parent.getBoundingClientRect();
                        setHoveredMonth({
                          data: m,
                          colIndex,
                          rowIndex,
                          cellLeft: targetRect.left - parentRect.left,
                          cellRight: targetRect.right - parentRect.left,
                          cellWidth: targetRect.width,
                          cellTop: targetRect.top - parentRect.top,
                          cellBottom: targetRect.bottom - parentRect.top,
                        });
                      }}
                      onMouseLeave={() => setHoveredMonth(null)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedMonthNumber(m.month);
                        }
                      }}
                      className={`min-h-[104px] sm:min-h-[116px] p-2.5 sm:p-3 rounded-xl cursor-pointer transition-all flex flex-col justify-between group ${bgClass} ${
                        isSelected ? 'ring-2 ring-blue-400 shadow-lg shadow-blue-500/30 transform scale-[1.02]' : ''
                      }`}
                    >
                      {/* Top row: Month name + Drill-down button */}
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-xs font-bold tracking-tight truncate">
                            {m.short_name}
                          </span>
                          {isCurrentMonth && (
                            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-blue-500/25 text-blue-200 border border-blue-400/40 leading-none">
                              Now
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            drillDownToMonth(m.month);
                          }}
                          title={`Open ${m.month_name} daily calendar`}
                          className="p-1 rounded-md bg-black/20 hover:bg-black/40 text-white/80 hover:text-white opacity-70 group-hover:opacity-100 transition-opacity cursor-pointer"
                        >
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>

                      {/* Middle: Net P&L */}
                      {hasTrades ? (
                        <div className="my-auto py-1 text-center select-none overflow-hidden">
                          <span className="text-sm sm:text-base font-bold font-mono-numbers block tracking-tight truncate">
                            {formatCalendarCellPnl(m.net_pnl)}
                          </span>
                          <span className="text-[10px] opacity-85 block truncate mt-0.5">
                            {m.trade_count} {m.trade_count === 1 ? 'trade' : 'trades'} · {m.trading_days}d
                          </span>
                        </div>
                      ) : (
                        <div className="my-auto text-center select-none">
                          <span className="text-[11px] opacity-55">No trades</span>
                        </div>
                      )}

                      {/* Bottom row: W/L days + win rate */}
                      <div className="flex items-center justify-between text-[9.5px] opacity-80 pt-1 border-t border-white/10">
                        {hasTrades ? (
                          <>
                            <span className="font-mono-numbers">
                              {m.winning_days}W / {m.losing_days}L
                            </span>
                            <span className="font-semibold font-mono-numbers">
                              {m.trade_win_rate}% WR
                            </span>
                          </>
                        ) : (
                          <span className="mx-auto opacity-50">{m.month_name}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* VIEW 3: YEAR-WISE GRID (All Years Overview) */}
            {viewMode === 'year' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 pt-1">
                {yearGridItems.map((yr, idx) => {
                  const isSelected = yr.year === selectedYearNumber;
                  const isCurrentYear = yr.year === today.getFullYear();
                  const hasTrades = yr.trade_count > 0;
                  const isProfit = hasTrades && yr.net_pnl > 0;
                  const isLoss = hasTrades && yr.net_pnl < 0;

                  let bgClass = 'bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] text-slate-400 hover:border-slate-500';
                  if (isProfit) {
                    bgClass = 'bg-[#065f46] hover:bg-[#059669] text-white border border-[#047857] shadow-sm';
                  } else if (isLoss) {
                    bgClass = 'bg-[#991b1b] hover:bg-[#b91c1c] text-white border border-[#7f1d1d] shadow-sm';
                  }

                  const colIndex = idx % 3;
                  const rowIndex = Math.floor(idx / 3);

                  return (
                    <div
                      key={yr.year}
                      role="button"
                      tabIndex={0}
                      aria-label={`Year ${yr.year}, ${hasTrades ? formatINR(yr.net_pnl, true) : 'No trades'}`}
                      onClick={() => setSelectedYearNumber(yr.year)}
                      onDoubleClick={() => drillDownToYear(yr.year)}
                      onMouseEnter={(e) => {
                        if (!hasTrades) return;
                        const parent = calendarCardRef.current;
                        if (!parent) return;
                        const targetRect = e.currentTarget.getBoundingClientRect();
                        const parentRect = parent.getBoundingClientRect();
                        setHoveredYear({
                          data: yr,
                          colIndex,
                          rowIndex,
                          cellLeft: targetRect.left - parentRect.left,
                          cellRight: targetRect.right - parentRect.left,
                          cellWidth: targetRect.width,
                          cellTop: targetRect.top - parentRect.top,
                          cellBottom: targetRect.bottom - parentRect.top,
                        });
                      }}
                      onMouseLeave={() => setHoveredYear(null)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedYearNumber(yr.year);
                        }
                      }}
                      className={`min-h-[126px] sm:min-h-[138px] p-3 sm:p-3.5 rounded-xl cursor-pointer transition-all flex flex-col justify-between group ${bgClass} ${
                        isSelected ? 'ring-2 ring-blue-400 shadow-lg shadow-blue-500/30 transform scale-[1.02]' : ''
                      }`}
                    >
                      {/* Top row: Year + Monthly drill-down */}
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm font-bold tracking-tight font-mono-numbers">
                            {yr.year}
                          </span>
                          {isCurrentYear && (
                            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-blue-500/25 text-blue-200 border border-blue-400/40 leading-none">
                              Current
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            drillDownToYear(yr.year);
                          }}
                          title={`Open ${yr.year} month-wise calendar`}
                          className="px-1.5 py-0.5 rounded-md bg-black/20 hover:bg-black/40 text-white/85 hover:text-white text-[10px] font-medium flex items-center gap-1 opacity-80 group-hover:opacity-100 transition-opacity cursor-pointer"
                        >
                          <span>Months</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>

                      {/* Middle: Net P&L */}
                      {hasTrades ? (
                        <div className="my-auto py-1 text-center select-none overflow-hidden">
                          <span className="text-base sm:text-lg font-bold font-mono-numbers block tracking-tight truncate">
                            {formatCalendarCellPnl(yr.net_pnl)}
                          </span>
                          <span className="text-[10.5px] opacity-85 block truncate mt-0.5">
                            {yr.trade_count} {yr.trade_count === 1 ? 'trade' : 'trades'} · {yr.active_months} {yr.active_months === 1 ? 'mo' : 'mos'}
                          </span>
                        </div>
                      ) : (
                        <div className="my-auto text-center select-none">
                          <span className="text-xs opacity-55">No trades recorded</span>
                        </div>
                      )}

                      {/* Bottom row: Winning/Losing months + Win Rate */}
                      <div className="flex items-center justify-between text-[10px] opacity-80 pt-1.5 border-t border-white/10">
                        {hasTrades ? (
                          <>
                            <span className="font-mono-numbers">
                              {yr.winning_months}W / {yr.losing_months}L mos
                            </span>
                            <span className="font-semibold font-mono-numbers">
                              {yr.trade_win_rate}% WR
                            </span>
                          </>
                        ) : (
                          <span className="mx-auto opacity-50">0 trades</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Floating Tooltip for Day View */}
            {viewMode === 'day' && hoveredDay && (hoveredDay.data || hoveredDay.isHoliday) && (
              <div
                role="tooltip"
                className="absolute z-50 pointer-events-none w-56 p-2.5 rounded-xl bg-[#0b1322] light:bg-slate-900 text-white border border-slate-700/80 light:border-slate-800 shadow-2xl text-left select-none animate-fadeIn transition-all duration-75"
                style={{
                  ...(hoveredDay.rowIndex < 2
                    ? { top: `${hoveredDay.cellBottom + 8}px` }
                    : { bottom: `${(calendarCardRef.current?.offsetHeight || 0) - hoveredDay.cellTop + 8}px` }),
                  ...(hoveredDay.colIndex <= 1
                    ? { left: `${hoveredDay.cellLeft}px` }
                    : hoveredDay.colIndex >= 5
                    ? { left: `${hoveredDay.cellRight}px`, transform: 'translateX(-100%)' }
                    : { left: `${hoveredDay.cellLeft + hoveredDay.cellWidth / 2}px`, transform: 'translateX(-50%)' }),
                }}
              >
                <div className="flex items-center justify-between gap-1 pb-1.5 mb-1.5 border-b border-slate-700/60 light:border-slate-800">
                  <span className="text-[11px] font-semibold text-slate-200">
                    {hoveredDay.weekdayName}, {formatDate(`${currentDate.year}-${String(currentDate.month).padStart(2, '0')}-${String(hoveredDay.day).padStart(2, '0')}`)}
                  </span>
                  {hoveredDay.data && hoveredDay.data.trade_count > 0 ? (
                    <span
                      className={`text-[9.5px] font-bold px-1.5 py-0.5 rounded-full ${
                        hoveredDay.data.net_pnl > 0
                          ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40'
                          : 'bg-rose-500/20 text-rose-400 border border-rose-500/40'
                      }`}
                    >
                      {hoveredDay.data.trade_count} {hoveredDay.data.trade_count === 1 ? 'trade' : 'trades'}
                    </span>
                  ) : hoveredDay.isHoliday ? (
                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center gap-1">
                      <span>🇮🇳</span> Holiday
                    </span>
                  ) : null}
                </div>

                {hoveredDay.isHoliday && (
                  <div className="mb-2 p-1.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[10.5px]">
                    <div className="font-bold text-amber-300 flex items-center gap-1">
                      <span>🇮🇳</span> {hoveredDay.holiday.name}
                    </div>
                    <div className="text-[9px] text-amber-400/80 mt-0.5">NSE & BSE Market Closed</div>
                  </div>
                )}

                {hoveredDay.data && hoveredDay.data.trade_count > 0 ? (
                  <div className="space-y-1.5">
                    <div className="flex items-baseline justify-between">
                      <span className="text-[10px] text-slate-400">Net P&L:</span>
                      <span
                        className={`text-xs font-bold font-mono-numbers ${
                          hoveredDay.data.net_pnl > 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {hoveredDay.data.net_pnl > 0 ? '+' : ''}{formatINR(hoveredDay.data.net_pnl, true)}
                      </span>
                    </div>

                    {(hoveredDay.data.gross_profit > 0 || hoveredDay.data.gross_loss > 0 || hoveredDay.data.total_charges > 0) && (
                      <div className="pt-1.5 border-t border-slate-800/80 space-y-0.5 text-[10px] text-slate-400">
                        {hoveredDay.data.gross_profit > 0 && (
                          <div className="flex justify-between items-center">
                            <span>Gross Profit:</span>
                            <span className="text-emerald-400 font-mono-numbers">
                              +{formatINR(hoveredDay.data.gross_profit)}
                            </span>
                          </div>
                        )}
                        {hoveredDay.data.gross_loss > 0 && (
                          <div className="flex justify-between items-center">
                            <span>Gross Loss:</span>
                            <span className="text-rose-400 font-mono-numbers">
                              -{formatINR(hoveredDay.data.gross_loss)}
                            </span>
                          </div>
                        )}
                        {hoveredDay.data.total_charges > 0 && (
                          <div className="flex justify-between items-center">
                            <span>Charges:</span>
                            <span className="text-amber-400/90 font-mono-numbers">
                              {formatINR(hoveredDay.data.total_charges)}
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                    <div className="pt-1 text-[9px] text-blue-400/80 text-center font-medium">
                      {selectedDayNumber === hoveredDay.day ? 'Currently Selected' : 'Click to inspect day trades'}
                    </div>
                  </div>
                ) : (
                  <div className="pt-0.5 text-[9.5px] text-slate-400 text-center font-medium">
                    {selectedDayNumber === hoveredDay.day ? 'Currently Selected' : 'Click to select this date'}
                  </div>
                )}

                <div
                  className={`absolute w-2 h-2 bg-[#0b1322] light:bg-slate-900 rotate-45 pointer-events-none ${
                    hoveredDay.rowIndex < 2
                      ? '-top-1 border-t border-l border-slate-700/80'
                      : '-bottom-1 border-b border-r border-slate-700/80'
                  } ${
                    hoveredDay.colIndex <= 1 ? 'left-6' : hoveredDay.colIndex >= 5 ? 'right-6' : 'left-1/2 -translate-x-1/2'
                  }`}
                />
              </div>
            )}

            {/* Floating Tooltip for Month View */}
            {viewMode === 'month' && hoveredMonth && hoveredMonth.data && (
              <div
                role="tooltip"
                className="absolute z-50 pointer-events-none w-60 p-3 rounded-xl bg-[#0b1322] light:bg-slate-900 text-white border border-slate-700/80 light:border-slate-800 shadow-2xl text-left select-none animate-fadeIn transition-all duration-75"
                style={{
                  ...(hoveredMonth.rowIndex < 1
                    ? { top: `${hoveredMonth.cellBottom + 8}px` }
                    : { bottom: `${(calendarCardRef.current?.offsetHeight || 0) - hoveredMonth.cellTop + 8}px` }),
                  ...(hoveredMonth.colIndex === 0
                    ? { left: `${hoveredMonth.cellLeft}px` }
                    : hoveredMonth.colIndex === 3
                    ? { left: `${hoveredMonth.cellRight}px`, transform: 'translateX(-100%)' }
                    : { left: `${hoveredMonth.cellLeft + hoveredMonth.cellWidth / 2}px`, transform: 'translateX(-50%)' }),
                }}
              >
                <div className="flex items-center justify-between gap-1 pb-1.5 mb-1.5 border-b border-slate-700/60">
                  <span className="text-[11px] font-semibold text-slate-200">
                    {hoveredMonth.data.month_name} {currentDate.year}
                  </span>
                  <span
                    className={`text-[9.5px] font-bold px-1.5 py-0.5 rounded-full ${
                      hoveredMonth.data.net_pnl > 0
                        ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40'
                        : 'bg-rose-500/20 text-rose-400 border border-rose-500/40'
                    }`}
                  >
                    {hoveredMonth.data.trade_count} trades
                  </span>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-baseline justify-between">
                    <span className="text-[10px] text-slate-400">Monthly Net P&L:</span>
                    <span
                      className={`text-xs font-bold font-mono-numbers ${
                        hoveredMonth.data.net_pnl > 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {hoveredMonth.data.net_pnl > 0 ? '+' : ''}{formatINR(hoveredMonth.data.net_pnl, true)}
                    </span>
                  </div>

                  <div className="pt-1.5 border-t border-slate-800/80 space-y-0.5 text-[10px] text-slate-400">
                    <div className="flex justify-between items-center">
                      <span>Trading Days:</span>
                      <span className="text-slate-200 font-mono-numbers">
                        {hoveredMonth.data.trading_days} ({hoveredMonth.data.winning_days}W / {hoveredMonth.data.losing_days}L)
                      </span>
                    </div>
                    {hoveredMonth.data.gross_profit > 0 && (
                      <div className="flex justify-between items-center">
                        <span>Gross Profit:</span>
                        <span className="text-emerald-400 font-mono-numbers">+{formatINR(hoveredMonth.data.gross_profit)}</span>
                      </div>
                    )}
                    {hoveredMonth.data.gross_loss > 0 && (
                      <div className="flex justify-between items-center">
                        <span>Gross Loss:</span>
                        <span className="text-rose-400 font-mono-numbers">-{formatINR(hoveredMonth.data.gross_loss)}</span>
                      </div>
                    )}
                    {hoveredMonth.data.total_charges > 0 && (
                      <div className="flex justify-between items-center">
                        <span>Charges:</span>
                        <span className="text-amber-400/90 font-mono-numbers">{formatINR(hoveredMonth.data.total_charges)}</span>
                      </div>
                    )}
                  </div>

                  <div className="pt-1 text-[9px] text-blue-400/80 text-center font-medium">
                    Click to list trades · Double-click for daily grid
                  </div>
                </div>
              </div>
            )}

            {/* Floating Tooltip for Year View */}
            {viewMode === 'year' && hoveredYear && hoveredYear.data && (
              <div
                role="tooltip"
                className="absolute z-50 pointer-events-none w-60 p-3 rounded-xl bg-[#0b1322] light:bg-slate-900 text-white border border-slate-700/80 light:border-slate-800 shadow-2xl text-left select-none animate-fadeIn transition-all duration-75"
                style={{
                  ...(hoveredYear.rowIndex < 1
                    ? { top: `${hoveredYear.cellBottom + 8}px` }
                    : { bottom: `${(calendarCardRef.current?.offsetHeight || 0) - hoveredYear.cellTop + 8}px` }),
                  ...(hoveredYear.colIndex === 0
                    ? { left: `${hoveredYear.cellLeft}px` }
                    : hoveredYear.colIndex === 2
                    ? { left: `${hoveredYear.cellRight}px`, transform: 'translateX(-100%)' }
                    : { left: `${hoveredYear.cellLeft + hoveredYear.cellWidth / 2}px`, transform: 'translateX(-50%)' }),
                }}
              >
                <div className="flex items-center justify-between gap-1 pb-1.5 mb-1.5 border-b border-slate-700/60">
                  <span className="text-[11px] font-semibold text-slate-200">
                    Year {hoveredYear.data.year}
                  </span>
                  <span
                    className={`text-[9.5px] font-bold px-1.5 py-0.5 rounded-full ${
                      hoveredYear.data.net_pnl > 0
                        ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40'
                        : 'bg-rose-500/20 text-rose-400 border border-rose-500/40'
                    }`}
                  >
                    {hoveredYear.data.trade_count} trades
                  </span>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-baseline justify-between">
                    <span className="text-[10px] text-slate-400">Yearly Net P&L:</span>
                    <span
                      className={`text-xs font-bold font-mono-numbers ${
                        hoveredYear.data.net_pnl > 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {hoveredYear.data.net_pnl > 0 ? '+' : ''}{formatINR(hoveredYear.data.net_pnl, true)}
                    </span>
                  </div>

                  <div className="pt-1.5 border-t border-slate-800/80 space-y-0.5 text-[10px] text-slate-400">
                    <div className="flex justify-between items-center">
                      <span>Active Months:</span>
                      <span className="text-slate-200 font-mono-numbers">
                        {hoveredYear.data.active_months} ({hoveredYear.data.winning_months}W / {hoveredYear.data.losing_months}L)
                      </span>
                    </div>
                    {hoveredYear.data.best_month && (
                      <div className="flex justify-between items-center">
                        <span>Best Month:</span>
                        <span className="text-emerald-400 font-mono-numbers">
                          {hoveredYear.data.best_month.month_name} ({formatCalendarCellPnl(hoveredYear.data.best_month.net_pnl)})
                        </span>
                      </div>
                    )}
                    {hoveredYear.data.total_charges > 0 && (
                      <div className="flex justify-between items-center">
                        <span>Charges:</span>
                        <span className="text-amber-400/90 font-mono-numbers">{formatINR(hoveredYear.data.total_charges)}</span>
                      </div>
                    )}
                  </div>

                  <div className="pt-1 text-[9px] text-blue-400/80 text-center font-medium">
                    Click to list trades · Double-click for monthly grid
                  </div>
                </div>
              </div>
            )}

            {/* Heatmap Legend */}
            <div className="pt-2 flex items-center justify-between gap-4 text-xs text-slate-400 flex-wrap">
              <div className="flex items-center gap-5 flex-wrap">
                <div className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
                  <span className="text-slate-300 light:text-slate-700">
                    {viewMode === 'day' ? 'Profit Day' : viewMode === 'month' ? 'Profit Month' : 'Profit Year'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-600" />
                  <span className="text-slate-300 light:text-slate-700">
                    {viewMode === 'day' ? 'Loss Day' : viewMode === 'month' ? 'Loss Month' : 'Loss Year'}
                  </span>
                </div>
                {viewMode === 'day' && (
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-400 border border-amber-500/50" />
                    <span className="text-slate-300 light:text-slate-700">Market Holiday</span>
                  </div>
                )}
                <div className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#1e293b]" />
                  <span className="text-slate-300 light:text-slate-700">No Trade</span>
                </div>
              </div>

              {viewMode !== 'day' && (
                <span className="text-[11px] text-slate-500">
                  Tip: Click to inspect trades below, or click <ArrowRight className="w-3 h-3 inline" /> to drill down
                </span>
              )}
            </div>
          </div>

          {/* Trades on Selected Date / Month / Year Card */}
          <div className="p-5 md:p-6 rounded-3xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm md:text-base font-bold text-white light:text-slate-900">
                  {viewMode === 'day'
                    ? `Trades on ${formatDate(`${currentDate.year}-${String(currentDate.month).padStart(2, '0')}-${String(selectedDayNumber).padStart(2, '0')}`)}`
                    : viewMode === 'month'
                    ? `Trades in ${monthNames[selectedMonthNumber - 1]} ${currentDate.year}`
                    : `Trades in Year ${selectedYearNumber}`}
                </h2>
                {viewMode === 'day' && holidayMap[selectedDayNumber] && (
                  <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 light:text-amber-800 border border-amber-500/30 flex items-center gap-1">
                    <span>🇮🇳</span> {holidayMap[selectedDayNumber].name}
                  </span>
                )}
                {viewMode === 'month' && (
                  <button
                    type="button"
                    onClick={() => drillDownToMonth(selectedMonthNumber)}
                    className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 border border-blue-500/30 flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    <span>Open Daily Grid</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                )}
                {viewMode === 'year' && (
                  <button
                    type="button"
                    onClick={() => drillDownToYear(selectedYearNumber)}
                    className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 border border-blue-500/30 flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    <span>Open Monthly Grid</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                )}
              </div>
              {(selectedPeriodData.net_pnl !== 0 || (selectedPeriodData.trades?.length || 0) > 0) && (
                <span
                  className={`text-xs font-bold px-3 py-1 rounded-full font-mono-numbers ${
                    selectedPeriodData.net_pnl >= 0
                      ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
                      : 'bg-rose-500/10 text-rose-400 border border-rose-500/30'
                  }`}
                >
                  {selectedPeriodData.net_pnl >= 0 ? '+' : ''}
                  {formatINR(selectedPeriodData.net_pnl)} ({selectedPeriodData.trades?.length || selectedPeriodData.trade_count} trades)
                </span>
              )}
            </div>

            {/* Trades Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs whitespace-nowrap">
                <thead className="bg-[#0e1626]/60 light:bg-slate-50 border-b border-[#1e293b] light:border-slate-200 text-slate-400 uppercase text-[10px] tracking-wider font-semibold">
                  <tr>
                    <th
                      onClick={() => handleSort('trade_date')}
                      className="py-3 px-3 cursor-pointer select-none hover:text-white light:hover:text-slate-900 transition-colors"
                      title="Sort by Date"
                    >
                      <div className="flex items-center gap-1">
                        <span>Date</span>
                        {sortCol === 'trade_date' ? (
                          sortDir === 'asc' ? <ChevronUp className="w-3 h-3 text-blue-400" /> : <ChevronDown className="w-3 h-3 text-blue-400" />
                        ) : (
                          <ArrowUpDown className="w-2.5 h-2.5 text-slate-500 opacity-60" />
                        )}
                      </div>
                    </th>
                    <th className="py-3 px-3">Index</th>
                    <th className="py-3 px-2">Type</th>
                    <th className="py-3 px-2">Status</th>
                    <th className="py-3 px-2">CE/PE</th>
                    <th
                      onClick={() => handleSort('strike_price')}
                      className="py-3 px-2 cursor-pointer select-none hover:text-white light:hover:text-slate-900 transition-colors"
                      title="Sort by Strike"
                    >
                      <div className="flex items-center gap-1">
                        <span>Strike</span>
                        {sortCol === 'strike_price' && (
                          sortDir === 'asc' ? <ChevronUp className="w-3 h-3 text-blue-400" /> : <ChevronDown className="w-3 h-3 text-blue-400" />
                        )}
                      </div>
                    </th>
                    <th className="py-3 px-2">Expiry</th>
                    <th className="py-3 px-2 text-right">Lots</th>
                    <th className="py-3 px-2 text-right">Entry</th>
                    <th className="py-3 px-2 text-right">Exit</th>
                    <th
                      onClick={() => handleSort('gross_profit')}
                      className="py-3 px-3 text-right cursor-pointer select-none hover:text-white light:hover:text-slate-900 transition-colors"
                      title="Sort by Gross P/L"
                    >
                      <div className="flex items-center justify-end gap-1">
                        <span>Gross P/L</span>
                        {sortCol === 'gross_profit' && (
                          sortDir === 'asc' ? <ChevronUp className="w-3 h-3 text-blue-400" /> : <ChevronDown className="w-3 h-3 text-blue-400" />
                        )}
                      </div>
                    </th>
                    <th className="py-3 px-2 text-right">Charges</th>
                    <th
                      onClick={() => handleSort('net_pnl')}
                      className="py-3 px-3 text-right cursor-pointer select-none hover:text-white light:hover:text-slate-900 transition-colors"
                      title="Sort by Net P&L"
                    >
                      <div className="flex items-center justify-end gap-1">
                        <span>Net P&L</span>
                        {sortCol === 'net_pnl' ? (
                          sortDir === 'asc' ? <ChevronUp className="w-3 h-3 text-blue-400" /> : <ChevronDown className="w-3 h-3 text-blue-400" />
                        ) : (
                          <ArrowUpDown className="w-2.5 h-2.5 text-slate-500 opacity-60" />
                        )}
                      </div>
                    </th>
                    <th className="py-3 px-3">Strategy</th>
                    <th className="py-3 px-3 text-center">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1e293b]/60 light:divide-slate-100">
                  {paginatedPeriodTrades && paginatedPeriodTrades.length > 0 ? (
                    paginatedPeriodTrades.map((t) => {
                      const netVal = parseFloat(t.net_pnl);
                      const grossPnl = parseFloat(t.gross_profit || 0) - parseFloat(t.gross_loss || 0);
                      const tLegs = getLegPrices(t);
                      const isOpen = t.status === 'OPEN';
                      const isPartial = t.status === 'PARTIALLY_CLOSED';
                      const isExpanded = expandedTradeIds.has(t.id);
                      const hasMultipleOrders = t.orders && t.orders.length > 1;

                      return (
                        <React.Fragment key={t.id}>
                          <tr className="hover:bg-[#162033]/60 light:hover:bg-slate-50 transition-colors">
                            <td className="py-2.5 px-3 text-slate-300 light:text-slate-700 font-sans">
                              <div className="flex items-center gap-1.5">
                                {hasMultipleOrders ? (
                                  <button
                                    type="button"
                                    onClick={(e) => toggleExpandTrade(t.id, e)}
                                    className="p-0.5 rounded hover:bg-[#1e293b] light:hover:bg-slate-200 text-slate-400 hover:text-blue-400 transition-colors"
                                    title={isExpanded ? "Collapse executions" : "Expand partial orders"}
                                  >
                                    {isExpanded ? (
                                      <ChevronDown className="w-3.5 h-3.5 text-blue-400" />
                                    ) : (
                                      <ChevronRight className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                ) : null}
                                <span
                                  className="relative group/day inline-block cursor-help hover:text-blue-400 transition-colors"
                                  title={getDayOfWeek(t.trade_date)}
                                >
                                  <span>{formatDate(t.trade_date)}</span>
                                  {getDayOfWeek(t.trade_date) ? (
                                    <span className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1 px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-white text-[10px] font-semibold shadow-xl whitespace-nowrap opacity-0 group-hover/day:opacity-100 transition-opacity z-50">
                                      {getDayOfWeek(t.trade_date)}
                                    </span>
                                  ) : null}
                                </span>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 font-semibold text-white light:text-slate-900">
                              {t.index_name}
                            </td>
                            <td className="py-2.5 px-2 text-slate-400 text-[11px]">
                              <div>{t.trading_type || 'Intraday'}</div>
                              {t.trade_date && t.effective_date && t.trade_date !== t.effective_date && (
                                <div className="text-[10px] text-amber-400/80 light:text-amber-600 font-mono-numbers">
                                  Exit: {formatDate(t.effective_date)}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-2">
                              <div>
                                <span
                                  className={`text-[10px] font-bold px-1.5 py-0.5 rounded inline-block ${
                                    isOpen
                                      ? 'bg-blue-500/15 text-blue-400 border border-blue-500/30'
                                      : isPartial
                                      ? 'bg-amber-500/15 text-amber-400 border border-amber-500/30'
                                      : 'bg-slate-500/15 text-slate-400 border border-slate-500/20'
                                  }`}
                                >
                                  {isPartial
                                    ? `PARTIAL (${t.open_quantity})`
                                    : t.status || 'CLOSED'}
                                </span>
                                {hasMultipleOrders && (
                                  <button
                                    type="button"
                                    onClick={(e) => toggleExpandTrade(t.id, e)}
                                    className="text-[9px] font-mono-numbers px-1 py-0.5 rounded bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 border border-blue-500/20 flex items-center gap-0.5 mt-0.5 transition-colors"
                                    title="Click to view partial orders executed inline"
                                  >
                                    <span>{t.orders.length} Orders</span>
                                    {isExpanded ? (
                                      <ChevronUp className="w-2.5 h-2.5" />
                                    ) : (
                                      <ChevronDown className="w-2.5 h-2.5" />
                                    )}
                                  </button>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-2">
                              <span
                                className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                  t.option_type === 'CE'
                                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                    : t.option_type === 'PE'
                                    ? 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
                                    : 'bg-blue-500/10 text-blue-400 border border-blue-500/20'
                                }`}
                              >
                                {t.option_type}
                              </span>
                            </td>
                            <td className="py-2.5 px-2 font-mono-numbers text-slate-300 light:text-slate-700">
                              {t.strike_price ? Math.round(t.strike_price) : '-'}
                            </td>
                            <td className="py-2.5 px-2 text-slate-400 text-[11px]">
                              {t.expiry_date ? (
                                <span
                                  className="relative group/exp inline-block cursor-help hover:text-blue-400 transition-colors"
                                  title={getDayOfWeek(t.expiry_date)}
                                >
                                  <span>{formatDate(t.expiry_date)}</span>
                                  {getDayOfWeek(t.expiry_date) ? (
                                    <span className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1 px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-white text-[10px] font-semibold shadow-xl whitespace-nowrap opacity-0 group-hover/exp:opacity-100 transition-opacity z-50">
                                      {getDayOfWeek(t.expiry_date)}
                                    </span>
                                  ) : null}
                                </span>
                              ) : '-'}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono-numbers text-slate-300 light:text-slate-700">
                              {t.lots || 1}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono-numbers text-slate-300 light:text-slate-700">
                              <div>{t.entry_premium ? parseFloat(t.entry_premium).toFixed(2) : '-'}</div>
                              {t.option_type === 'Both' && (tLegs.ceEntry != null || tLegs.peEntry != null) && (
                                <div className="text-[9px] font-normal flex items-center justify-end gap-1 mt-0.5 whitespace-nowrap">
                                  <span className="text-emerald-400 font-semibold">C:{tLegs.ceEntry != null ? Math.round(tLegs.ceEntry * 100) / 100 : '-'}</span>
                                  <span className="text-rose-400 font-semibold">P:{tLegs.peEntry != null ? Math.round(tLegs.peEntry * 100) / 100 : '-'}</span>
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono-numbers text-slate-300 light:text-slate-700">
                              {isOpen ? (
                                <span className="text-amber-400 font-semibold text-[11px]">Open</span>
                              ) : (
                                <>
                                  <div>{t.exit_premium ? parseFloat(t.exit_premium).toFixed(2) : '-'}</div>
                                  {isPartial && (
                                    <div className="text-[9px] text-amber-400 font-normal">partial</div>
                                  )}
                                  {t.option_type === 'Both' && (tLegs.ceExit != null || tLegs.peExit != null) && (
                                    <div className="text-[9px] font-normal flex items-center justify-end gap-1 mt-0.5 whitespace-nowrap">
                                      <span className="text-emerald-400 font-semibold">C:{tLegs.ceExit != null ? Math.round(tLegs.ceExit * 100) / 100 : '-'}</span>
                                      <span className="text-rose-400 font-semibold">P:{tLegs.peExit != null ? Math.round(tLegs.peExit * 100) / 100 : '-'}</span>
                                    </div>
                                  )}
                                </>
                              )}
                            </td>
                            <td
                              className={`py-2.5 px-3 text-right font-mono-numbers font-semibold ${
                                isOpen
                                  ? 'text-slate-500'
                                  : grossPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {isOpen ? '₹0.00' : `${grossPnl >= 0 ? '+' : ''}${formatINR(grossPnl)}`}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono-numbers text-slate-400">
                              {formatINR(t.total_charges)}
                            </td>
                            <td
                              className={`py-2.5 px-3 text-right font-mono-numbers font-bold ${
                                isOpen
                                  ? 'text-amber-400'
                                  : netVal >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {isOpen
                                ? `Open (-${formatINR(t.total_charges)})`
                                : `${netVal >= 0 ? '+' : ''}${formatINR(netVal)}`}
                            </td>
                            <td className="py-2.5 px-3 text-slate-300 light:text-slate-700 text-[11px]">
                              {t.strategy_name || '-'}
                            </td>
                            <td className="py-2.5 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                              <div className="flex items-center justify-center gap-1">
                                {(isOpen || isPartial) && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setPartialExitTrade(t);
                                    }}
                                    className="p-1 rounded bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 border border-amber-500/30 transition-colors"
                                    title="Execute Exit / Partial Order"
                                  >
                                    <SlidersHorizontal className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setTradeToEdit(t);
                                  }}
                                  className="p-1 rounded hover:bg-[#1e293b] light:hover:bg-slate-200 text-slate-400 hover:text-blue-400 transition-colors"
                                  title="Edit Trade"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setTradeToDelete(t);
                                  }}
                                  className="p-1 rounded hover:bg-rose-500/10 text-slate-400 hover:text-rose-400 transition-colors"
                                  title="Delete Trade"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>

                          {/* Inline Expanded Orders Breakdown Row */}
                          {isExpanded && (
                            <tr className="bg-[#0b1322]/90 light:bg-slate-100/80 border-b border-[#1e293b]">
                              <td colSpan="15" className="py-3 px-5 sm:px-8">
                                <div className="space-y-2.5">
                                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                                    <div className="flex flex-wrap items-center gap-2.5">
                                      <span className="font-bold text-slate-200 light:text-slate-800 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
                                        <SlidersHorizontal className="w-3.5 h-3.5 text-blue-400" />
                                        Executed Orders Breakdown ({t.orders?.length || 0})
                                      </span>
                                      <span className="text-[11px] text-slate-400 font-mono-numbers">
                                        Avg Entry: ₹{t.avg_entry_price || t.entry_premium}
                                        {t.avg_exit_price ? ` • Avg Exit: ₹${t.avg_exit_price}` : ''}
                                        {t.open_quantity > 0 ? (
                                          <strong className="text-amber-400 ml-1">
                                            • Open: {t.open_quantity} Qty
                                          </strong>
                                        ) : (
                                          <span className="text-emerald-400 ml-1">• Position Closed</span>
                                        )}
                                      </span>
                                    </div>

                                    {(isOpen || isPartial) && (
                                      <button
                                        type="button"
                                        onClick={() => setPartialExitTrade(t)}
                                        className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[11px] flex items-center gap-1 shadow-sm transition-all self-start sm:self-auto"
                                      >
                                        <Plus className="w-3 h-3" />
                                        <span>Execute Partial Exit</span>
                                      </button>
                                    )}
                                  </div>

                                  {/* Sub-table of orders */}
                                  <div className="rounded-2xl border border-[#1e293b] light:border-slate-200 overflow-hidden bg-[#0e1626] light:bg-white shadow-inner">
                                    <table className="w-full text-left text-xs whitespace-nowrap">
                                      <thead className="bg-[#121b2d] light:bg-slate-50 border-b border-[#1e293b] light:border-slate-200 text-slate-400 text-[10px] uppercase font-semibold">
                                        <tr>
                                          <th className="py-2 px-3">#</th>
                                          <th className="py-2 px-3">Side</th>
                                          <th className="py-2 px-3">Date & Time</th>
                                          <th className="py-2 px-3 text-right">Quantity</th>
                                          <th className="py-2 px-3 text-right">Price</th>
                                          <th className="py-2 px-3 text-right">Turnover</th>
                                          <th className="py-2 px-3 text-right">Charges</th>
                                          <th className="py-2 px-3 text-right">Realized P&L</th>
                                          <th className="py-2 px-3">Notes</th>
                                          <th className="py-2 px-3 text-right">Actions</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-[#1e293b]/40 light:divide-slate-200 text-[11px]">
                                        {t.orders && t.orders.length > 0 ? (
                                          t.orders.map((ord, oIdx) => {
                                            const isSell = ord.order_type === 'SELL';
                                            const ordTurnover = parseFloat(ord.price || 0) * parseInt(ord.quantity || 0);
                                            const ordCharges = parseFloat(ord.total_charges || 0);
                                            const ordPnl = ord.realized_pnl != null ? parseFloat(ord.realized_pnl) : null;

                                            return (
                                              <tr key={ord.id || oIdx} className="hover:bg-[#162033]/40 light:hover:bg-slate-50/80 transition-colors">
                                                <td className="py-2 px-3 text-slate-500 font-mono-numbers">
                                                  #{oIdx + 1}
                                                </td>
                                                <td className="py-2 px-3">
                                                  <span
                                                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                                      isSell
                                                        ? 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                                                        : 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                                                    }`}
                                                  >
                                                    {ord.order_type}
                                                  </span>
                                                </td>
                                                <td className="py-2 px-3 text-slate-300 light:text-slate-700 font-mono-numbers">
                                                  {formatDate(ord.order_date || t.trade_date)} {formatTime(ord.order_time || '09:15')}
                                                </td>
                                                <td className="py-2 px-3 text-right font-mono-numbers font-semibold text-white light:text-slate-900">
                                                  {ord.quantity} <span className="text-[10px] text-slate-500 font-normal">Qty</span>
                                                </td>
                                                <td className="py-2 px-3 text-right font-mono-numbers text-slate-200 light:text-slate-800">
                                                  ₹{parseFloat(ord.price).toFixed(2)}
                                                </td>
                                                <td className="py-2 px-3 text-right font-mono-numbers text-slate-400">
                                                  ₹{Math.round(ordTurnover).toLocaleString('en-IN')}
                                                </td>
                                                <td className="py-2 px-3 text-right font-mono-numbers text-slate-400">
                                                  ₹{ordCharges.toFixed(2)}
                                                </td>
                                                <td className="py-2 px-3 text-right font-mono-numbers font-semibold">
                                                  {ordPnl != null && isSell ? (
                                                    <span className={ordPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                                      {ordPnl >= 0 ? '+' : ''}₹{Math.round(ordPnl).toLocaleString('en-IN')}
                                                    </span>
                                                  ) : (
                                                    <span className="text-slate-500">-</span>
                                                  )}
                                                </td>
                                                <td className="py-2 px-3 text-slate-400 text-[10px] max-w-[140px] truncate">
                                                  {ord.notes || '-'}
                                                </td>
                                                <td className="py-2 px-3 text-right" onClick={(e) => e.stopPropagation()}>
                                                  <div className="flex items-center justify-end gap-1">
                                                    <button
                                                      onClick={(e) => handleOpenEditOrder(t, ord, e)}
                                                      title="Edit Order"
                                                      className="p-1 rounded text-slate-400 hover:text-blue-400 hover:bg-blue-500/10 transition-colors"
                                                    >
                                                      <Edit2 className="w-3.5 h-3.5" />
                                                    </button>
                                                    <button
                                                      onClick={(e) => handleDeleteOrder(t, ord, e)}
                                                      title="Delete Order"
                                                      disabled={(t.orders?.length || 0) <= 1}
                                                      className="p-1 rounded text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition-colors disabled:opacity-25 disabled:cursor-not-allowed"
                                                    >
                                                      <Trash2 className="w-3.5 h-3.5" />
                                                    </button>
                                                  </div>
                                                </td>
                                              </tr>
                                            );
                                          })
                                        ) : (
                                          <tr>
                                            <td colSpan="10" className="py-3 px-3 text-center text-slate-500">
                                              No individual orders found.
                                            </td>
                                          </tr>
                                        )}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan="15" className="py-8 text-center text-slate-400">
                        {viewMode === 'day' && holidayMap[selectedDayNumber] ? (
                          <div className="flex flex-col items-center justify-center space-y-1.5 py-4">
                            <span className="text-2xl">🇮🇳</span>
                            <span className="text-sm font-bold text-amber-300 light:text-amber-800">
                              {holidayMap[selectedDayNumber].name}
                            </span>
                            <span className="text-xs text-slate-400 max-w-sm mx-auto">
                              Indian Stock Market (NSE & BSE) closed for trading holiday on {formatDate(`${currentDate.year}-${String(currentDate.month).padStart(2, '0')}-${String(selectedDayNumber).padStart(2, '0')}`)}.
                            </span>
                          </div>
                        ) : viewMode === 'month' ? (
                          `No trade activity recorded in ${monthNames[selectedMonthNumber - 1]} ${currentDate.year}.`
                        ) : viewMode === 'year' ? (
                          `No trade activity recorded in Year ${selectedYearNumber}.`
                        ) : (
                          'No trade activity recorded on this day.'
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            {totalTradesCount > 0 && (
              <div className="pt-3.5 border-t border-[#1e293b] light:border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs mt-auto">
                <span className="text-slate-400 text-[11px] font-mono-numbers">
                  Showing {(validTradesPage - 1) * tradesPerPage + 1} to{' '}
                  {Math.min(validTradesPage * tradesPerPage, totalTradesCount)} of {totalTradesCount} trades
                </span>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={validTradesPage <= 1}
                    onClick={() => setTradesPage((p) => Math.max(1, p - 1))}
                    className="p-1.5 rounded-lg bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] light:border-slate-200 text-slate-400 hover:text-white light:hover:text-slate-900 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors"
                    title="Previous page"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>

                  {getPaginationPages(validTradesPage, totalTradesPages).map((pg, idx) =>
                    pg === '...' ? (
                      <span key={`ellipsis-${idx}`} className="px-1 text-slate-500 select-none">
                        ...
                      </span>
                    ) : (
                      <button
                        key={`page-${pg}`}
                        type="button"
                        onClick={() => setTradesPage(pg)}
                        className={`w-7 h-7 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                          validTradesPage === pg
                            ? 'bg-blue-600 text-white shadow-sm'
                            : 'bg-[#0e1626] light:bg-slate-100 text-slate-400 hover:text-white light:hover:text-slate-900 border border-[#1e293b] light:border-slate-200'
                        }`}
                      >
                        {pg}
                      </button>
                    )
                  )}

                  <button
                    type="button"
                    disabled={validTradesPage >= totalTradesPages}
                    onClick={() => setTradesPage((p) => Math.min(totalTradesPages, p + 1))}
                    className="p-1.5 rounded-lg bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] light:border-slate-200 text-slate-400 hover:text-white light:hover:text-slate-900 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors"
                    title="Next page"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>

                  <select
                    value={tradesPerPage}
                    onChange={(e) => {
                      setTradesPerPage(Number(e.target.value));
                      setTradesPage(1);
                    }}
                    className="ml-2 px-2.5 py-1 rounded-lg bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] light:border-slate-300 text-slate-300 light:text-slate-700 text-xs cursor-pointer focus:outline-none"
                  >
                    <option value={10}>10 / page</option>
                    <option value={15}>15 / page</option>
                    <option value={25}>25 / page</option>
                    <option value={50}>50 / page</option>
                  </select>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Column (5 cols): Period Performance, P&L Trend, Weekday, Summary */}
        <div className="lg:col-span-5 space-y-6">
          {/* Card 1: Performance Bar Chart */}
          <div className="p-5 md:p-6 rounded-3xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-white light:text-slate-900">
                {viewMode === 'day'
                  ? 'Monthly Performance'
                  : viewMode === 'month'
                  ? 'Yearly Performance'
                  : 'Year-by-Year Performance'}
              </h2>
              <span className="text-[11px] text-slate-400">
                {viewMode === 'day'
                  ? `${currentMonthName} ${currentDate.year}`
                  : viewMode === 'month'
                  ? `Year ${currentDate.year}`
                  : 'All Years'}
              </span>
            </div>

            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={performanceChartData} margin={{ top: 10, right: 10, left: -18, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" opacity={0.5} vertical={false} />
                  <XAxis dataKey="day" stroke="#64748b" fontSize={10} tickLine={false} interval={viewMode === 'day' ? 5 : 0} />
                  <YAxis stroke="#64748b" fontSize={10} tickLine={false} tickFormatter={formatAxisThousands} domain={[-maxPerfAbs, maxPerfAbs]} />
                  <ReferenceLine y={0} stroke="#334155" />
                  <Tooltip
                    content={<MonthlyBarTooltip />}
                    cursor={{ fill: 'rgba(255, 255, 255, 0.05)', radius: 4 }}
                  />
                  <Bar dataKey="pnl" radius={[3, 3, 0, 0]} maxBarSize={viewMode === 'day' ? 14 : 28}>
                    {performanceChartData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.pnl >= 0 ? '#10b981' : '#f43f5e'} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Card 2: Cumulative P&L Trend (Equity Area Curve) */}
          <div className="p-5 md:p-6 rounded-3xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-white light:text-slate-900">
                {viewMode === 'day'
                  ? 'Daily P&L Trend'
                  : viewMode === 'month'
                  ? 'Monthly P&L Trend'
                  : 'Cumulative Yearly P&L'}
              </h2>
              <span className="text-[11px] text-slate-400">
                {viewMode === 'day'
                  ? `${currentMonthName} ${currentDate.year}`
                  : viewMode === 'month'
                  ? `Year ${currentDate.year}`
                  : 'All Years'}
              </span>
            </div>

            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={pnlTrendChartData} margin={{ top: 10, right: 10, left: -18, bottom: 0 }}>
                  <defs>
                    <linearGradient id="pnlTrendGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.4} />
                      <stop offset="95%" stopColor="#3b82f6" stopOpacity={0.0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" opacity={0.5} vertical={false} />
                  <XAxis dataKey="day" stroke="#64748b" fontSize={10} tickLine={false} interval={viewMode === 'day' ? 5 : 0} />
                  <YAxis stroke="#64748b" fontSize={10} tickLine={false} tickFormatter={formatAxisThousands} />
                  <Tooltip
                    content={<DailyTrendTooltip />}
                    cursor={{ stroke: '#3b82f6', strokeWidth: 1.5, strokeDasharray: '3 3' }}
                  />
                  <Area
                    type="monotone"
                    dataKey="total"
                    stroke="#3b82f6"
                    strokeWidth={2.5}
                    fillOpacity={1}
                    fill="url(#pnlTrendGradient)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Card 3: Weekday Performance */}
          <div className="p-5 md:p-6 rounded-3xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-white light:text-slate-900">
                Weekday Performance
              </h2>
              <span className="text-[11px] text-slate-400">
                {viewMode === 'day'
                  ? `${currentMonthName} ${currentDate.year}`
                  : viewMode === 'month'
                  ? `Year ${currentDate.year}`
                  : 'All Time'}
              </span>
            </div>

            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={weekdayData} margin={{ top: 15, right: 10, left: -18, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" opacity={0.5} vertical={false} />
                  <XAxis dataKey="day" stroke="#64748b" fontSize={11} tickLine={false} />
                  <YAxis stroke="#64748b" fontSize={10} tickLine={false} tickFormatter={formatAxisThousands} />
                  <ReferenceLine y={0} stroke="#334155" />
                  <Tooltip
                    content={<WeekdayTooltip />}
                    cursor={{ fill: 'rgba(255, 255, 255, 0.05)', radius: 4 }}
                  />
                  <Bar dataKey="pnl" radius={[4, 4, 0, 0]} barSize={26}>
                    {weekdayData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.positive ? '#10b981' : '#f43f5e'} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Card 4: Summary 2-Column Key Values */}
          <div className="p-5 md:p-6 rounded-3xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-3">
            <h2 className="text-sm font-bold text-white light:text-slate-900 border-b border-[#1e293b] light:border-slate-200 pb-2">
              {viewMode === 'day'
                ? 'Monthly Summary'
                : viewMode === 'month'
                ? `Yearly Summary (${currentDate.year})`
                : 'All-Time Summary'}
            </h2>

            <div className="grid grid-cols-2 gap-4 text-xs">
              {/* Left Column */}
              <div className="space-y-2.5">
                <div className="flex justify-between text-slate-400">
                  <span>Total Trades</span>
                  <span className="font-semibold text-white light:text-slate-900 font-mono-numbers">
                    {stats.total_trades}
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>
                    {viewMode === 'day' ? 'Profitable Days' : viewMode === 'month' ? 'Profitable Months' : 'Profitable Years'}
                  </span>
                  <span className="font-semibold text-emerald-400 font-mono-numbers">
                    {stats.profitable_count}
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>
                    {viewMode === 'day' ? 'Losing Days' : viewMode === 'month' ? 'Losing Months' : 'Losing Years'}
                  </span>
                  <span className="font-semibold text-rose-400 font-mono-numbers">
                    {stats.losing_count}
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>
                    {viewMode === 'day' ? 'No Trade Days' : viewMode === 'month' ? 'No Trade Months' : 'Active Months'}
                  </span>
                  <span className="font-semibold text-white light:text-slate-900 font-mono-numbers">
                    {stats.no_trade_count}
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Win Rate</span>
                  <span className="font-bold text-white light:text-slate-900 font-mono-numbers">
                    {stats.profitable_pct}
                  </span>
                </div>
              </div>

              {/* Right Column */}
              <div className="space-y-2.5">
                <div className="flex justify-between text-slate-400">
                  <span>Gross Profit</span>
                  <span className="font-semibold text-emerald-400 font-mono-numbers">
                    {formatINR(stats.gross_profit)}
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Gross Loss</span>
                  <span className="font-semibold text-rose-400 font-mono-numbers">
                    {stats.gross_loss > 0 ? `-${formatINR(stats.gross_loss)}` : formatINR(0)}
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Total Charges</span>
                  <span className="font-semibold text-slate-300 light:text-slate-700 font-mono-numbers">
                    {formatINR(stats.total_charges)}
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Net P&L</span>
                  <span className={`font-bold font-mono-numbers ${stats.period_pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {formatINR(stats.period_pnl)}
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>
                    {viewMode === 'day' ? 'Avg Daily P&L' : viewMode === 'month' ? 'Avg Monthly P&L' : 'Avg Yearly P&L'}
                  </span>
                  <span className={`font-semibold font-mono-numbers ${stats.avg_period_pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {formatINR(stats.avg_period_pnl)}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Edit Trade Modal */}
      {tradeToEdit && (
        <EditTradeModal
          trade={tradeToEdit}
          isOpen={!!tradeToEdit}
          onClose={() => setTradeToEdit(null)}
          onSaved={() => {
            fetchCalendar(viewMode, currentDate.year, currentDate.month);
            window.dispatchEvent(new CustomEvent('trades-updated'));
            setTradeToEdit(null);
          }}
        />
      )}

      {/* Delete Confirmation Modal */}
      {tradeToDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-fadeIn"
          onClick={() => !isDeleting && setTradeToDelete(null)}
        >
          <div
            className="bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 rounded-3xl p-6 max-w-sm w-full shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 text-rose-400">
              <div className="p-2 rounded-2xl bg-rose-500/10">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <h3 className="text-base font-bold text-white light:text-slate-900">
                Delete Trade Record?
              </h3>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Are you sure you want to permanently delete this trade record for{' '}
              <strong className="text-white light:text-slate-900">
                {tradeToDelete.index_name} {tradeToDelete.option_type} ({formatDate(tradeToDelete.trade_date)})
              </strong>
              ? This action cannot be undone.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setTradeToDelete(null)}
                disabled={isDeleting}
                className="px-4 py-2 rounded-xl bg-[#0e1626] light:bg-slate-100 text-xs font-semibold text-slate-300 light:text-slate-700 hover:text-white transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteTrade}
                disabled={isDeleting}
                className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs shadow-md shadow-rose-600/30 transition-all disabled:opacity-50 flex items-center gap-1.5"
              >
                {isDeleting ? 'Deleting...' : 'Yes, Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Executed Order Modal */}
      <EditOrderModal
        trade={editingOrderData?.trade}
        order={editingOrderData?.order}
        isOpen={Boolean(editingOrderData)}
        onClose={() => setEditingOrderData(null)}
        onSuccess={() => {
          fetchCalendar(viewMode, currentDate.year, currentDate.month);
          window.dispatchEvent(new CustomEvent('trades-updated'));
          setEditingOrderData(null);
        }}
      />

      {/* Partial Exit Modal */}
      <PartialExitModal
        trade={partialExitTrade}
        isOpen={Boolean(partialExitTrade)}
        onClose={() => setPartialExitTrade(null)}
        onSuccess={() => {
          fetchCalendar(viewMode, currentDate.year, currentDate.month);
          window.dispatchEvent(new CustomEvent('trades-updated'));
          setPartialExitTrade(null);
        }}
      />
    </div>
  );
}
