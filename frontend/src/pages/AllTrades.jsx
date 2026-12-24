import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Plus,
  Search,
  Filter,
  Download,
  Copy,
  Edit2,
  Trash2,
  Eye,
  ChevronLeft,
  ChevronRight,
  ArrowUpDown,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  X,
  FileText,
  Calendar,
  IndianRupee,
  TrendingUp,
  TrendingDown,
  Database,
  Trophy,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  ArrowLeft,
  Receipt,
  BookOpen,
  Image as ImageIcon,
  RotateCw,
  Upload,
  Camera,
  Layers,
  Activity,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Cell,
} from 'recharts';
import api from '../api/client';
import { formatINR, formatDate, formatTime, formatDateTime, getDayOfWeek } from '../utils/formatters';
import { useLotSizes } from '../context/LotSizeContext';
import { useToast } from '../context/ToastContext';
import { useFilter, getMonthWeekRanges } from '../context/FilterContext';
import { useBrokerage } from '../context/BrokerageContext';
import { useDropdown } from '../context/DropdownContext';
import { useTheme } from '../context/ThemeContext';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { useLivePnl } from '../hooks/useLivePnl';
import BulkImportModal from '../components/trades/BulkImportModal';
import ImageOrderImportModal from '../components/trades/ImageOrderImportModal';
import ExportModal from '../components/trades/ExportModal';
import PartialExitModal from '../components/trades/PartialExitModal';
import EditOrderModal from '../components/trades/EditOrderModal';
import OptionChainModal from '../components/trades/OptionChainModal';
import { KiteIcon } from './Zerodha';
import { getPaginationPages } from '../utils/pagination';
import { startZerodhaLoginForSync } from '../utils/zerodhaSync';
import * as XLSX from 'xlsx';

// Helper to resolve individual CE and PE leg prices
const getLegPrices = (trade) => {
  if (!trade) return { ceEntry: null, peEntry: null, ceExit: null, peExit: null };
  let ceEntry = trade.ce_entry_price != null ? parseFloat(trade.ce_entry_price) : null;
  let peEntry = trade.pe_entry_price != null ? parseFloat(trade.pe_entry_price) : null;
  let ceExit = trade.ce_exit_price != null ? parseFloat(trade.ce_exit_price) : null;
  let peExit = trade.pe_exit_price != null ? parseFloat(trade.pe_exit_price) : null;

  // Fallback to parsing from trade_setup or notes if not populated on columns directly
  if (ceEntry === null && peEntry === null) {
    const raw = (trade.journal?.trade_setup || '') + ' ' + (trade.notes || '');
    const m = raw.match(/CE Entry:\s*₹?([0-9.]+),\s*Exit:\s*₹?([0-9.]+).*PE Entry:\s*₹?([0-9.]+),\s*Exit:\s*₹?([0-9.]+)/i);
    if (m) {
      ceEntry = parseFloat(m[1]);
      ceExit = parseFloat(m[2]);
      peEntry = parseFloat(m[3]);
      peExit = parseFloat(m[4]);
    }
  }

  return { ceEntry, peEntry, ceExit, peExit };
};

export default function AllTrades() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { isKite } = useTheme();
  const { lotSizes = {}, getLotSize } = useLotSizes();
  const { calculateCharges } = useBrokerage();

  // Primary state
  const [trades, setTrades] = useState([]);
  const [stats, setStats] = useState({
    total_trades: 0,
    net_pnl: 0,
    gross_profit: 0,
    gross_loss: 0,
    total_charges: 0,
    win_rate: 0,
  });
  const [loading, setLoading] = useState(true);
  const [pagination, setPagination] = useState({
    current_page: 1,
    last_page: 1,
    total: 0,
    per_page: 10,
  });

  // Filters
  const { filter, updateFilter, fromDate, toDate, customFrom, customTo, updateCustomDates, dateRangeDisplay } = useFilter();
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [localFrom, setLocalFrom] = useState(customFrom || '');
  const [localTo, setLocalTo] = useState(customTo || '');
  const datePickerRef = useRef(null);

  const { getActiveOptions } = useDropdown();
  const tradeIndices = useMemo(() => getActiveOptions('trades', 'index_name'), [getActiveOptions]);
  const tradeTradingTypes = useMemo(() => getActiveOptions('trades', 'trading_type'), [getActiveOptions]);
  const tradeOptionTypes = useMemo(() => getActiveOptions('trades', 'option_type'), [getActiveOptions]);
  const tradeStrategies = useMemo(() => getActiveOptions('trades', 'strategy_name'), [getActiveOptions]);

  const [selectedIndex, setSelectedIndex] = useState('ALL');
  const [selectedTradingType, setSelectedTradingType] = useState('ALL');
  const [selectedOption, setSelectedOption] = useState('ALL');
  const [selectedStrategy, setSelectedStrategy] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL'); // 'ALL' | 'OPEN_OR_PARTIAL' | 'CLOSED'
  const [partialExitTrade, setPartialExitTrade] = useState(null);
  const [editingOrderData, setEditingOrderData] = useState(null); // { trade, order }
  const [expandedTradeIds, setExpandedTradeIds] = useState(new Set());
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(10);
  const [selectedRowIds, setSelectedRowIds] = useState(new Set());
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);
  const [showBulkImportModal, setShowBulkImportModal] = useState(false);
  const [showImageOrderModal, setShowImageOrderModal] = useState(false);
  const [showOptionChainModal, setShowOptionChainModal] = useState(false);
  const [deletingBulk, setDeletingBulk] = useState(false);
  const selectAllRef = useRef(null);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);

  // Selected trade for side drawer
  const [selectedTrade, setSelectedTrade] = useState(null);
  const [drawerTab, setDrawerTab] = useState('details'); // 'details' | 'charges' | 'journal'
  const selLegs = useMemo(() => getLegPrices(selectedTrade), [selectedTrade]);

  // Live LTP & real-time MTM / Net P&L polling for OPEN and PARTIALLY_CLOSED trades
  const liveFilterParams = useMemo(() => ({
    filter: filter || 'this_month',
    from_date: filter === 'custom' ? customFrom : (fromDate || undefined),
    to_date: filter === 'custom' ? customTo : (toDate || undefined),
    index_name: selectedIndex === 'ALL' ? undefined : selectedIndex,
    trading_type: selectedTradingType === 'ALL' ? undefined : selectedTradingType,
    option_type: selectedOption === 'ALL' ? undefined : selectedOption,
    strategy_name: selectedStrategy === 'ALL' ? undefined : selectedStrategy,
    status: statusFilter === 'ALL' ? undefined : statusFilter,
    search: search || undefined,
  }), [filter, fromDate, toDate, customFrom, customTo, selectedIndex, selectedTradingType, selectedOption, selectedStrategy, statusFilter, search]);

  const {
    livePositions,
    liveSummary,
    liveSource,
    liveUpdatedAt,
    liveLoading,
    liveMode,
    setLiveMode,
    autoRefresh,
    isMarketOpen,
    marketStatusReason,
    streamMode,
    refreshLivePnl,
  } = useLivePnl({
    enabled: statusFilter !== 'CLOSED',
    params: liveFilterParams,
    autoRefreshMs: 5000,
  });

  const hasLiveMtm = (liveSummary?.resolved_count || 0) > 0;
  const liveStats = useMemo(() => {
    const netDelta = hasLiveMtm ? (liveSummary.net_pnl_delta || 0) : 0;
    const gpDelta = hasLiveMtm ? (liveSummary.gross_profit_delta || 0) : 0;
    const glDelta = hasLiveMtm ? (liveSummary.gross_loss_delta || 0) : 0;
    return {
      ...stats,
      net_pnl: Math.round(((stats.net_pnl || 0) + netDelta) * 100) / 100,
      gross_profit: Math.max(0, Math.round(((stats.gross_profit || 0) + gpDelta) * 100) / 100),
      gross_loss: Math.max(0, Math.round(((stats.gross_loss || 0) + glDelta) * 100) / 100),
    };
  }, [stats, liveSummary, hasLiveMtm]);

  const selectedLiveQuote = selectedTrade ? (livePositions[selectedTrade.id] || livePositions[String(selectedTrade.id)] || null) : null;

  // Total Investment & Exit Value for selected trade
  const tradeInvestment = useMemo(() => {
    if (!selectedTrade) return 0;
    const buyOrdersSum = selectedTrade.orders?.length
      ? selectedTrade.orders
          .filter((o) => o.order_type === 'BUY')
          .reduce((sum, o) => sum + (parseFloat(o.price) || 0) * (parseInt(o.quantity, 10) || 0), 0)
      : 0;
    if (buyOrdersSum > 0) return buyOrdersSum;
    const entryPrice = parseFloat(selectedTrade.avg_entry_price || selectedTrade.entry_premium) || 0;
    const qty = parseInt(selectedTrade.quantity, 10) || 0;
    return entryPrice * qty;
  }, [selectedTrade]);

  const tradeExitValue = useMemo(() => {
    if (!selectedTrade) return 0;
    const sellOrdersSum = selectedTrade.orders?.length
      ? selectedTrade.orders
          .filter((o) => o.order_type === 'SELL')
          .reduce((sum, o) => sum + (parseFloat(o.price) || 0) * (parseInt(o.quantity, 10) || 0), 0)
      : 0;
    if (sellOrdersSum > 0) return sellOrdersSum;
    const exitPrice = parseFloat(selectedTrade.avg_exit_price || selectedTrade.exit_premium) || 0;
    const qty = parseInt(selectedTrade.quantity, 10) || 0;
    return exitPrice * qty;
  }, [selectedTrade]);

  // Performance Breakdown chart tab
  const [breakdownTab, setBreakdownTab] = useState('Index'); // 'Index' | 'Option Type' | 'Trading Type' | 'Strategy'

  // Edit / Delete modals
  const [showEditModal, setShowEditModal] = useState(false);
  const [editModalTab, setEditModalTab] = useState('details'); // 'details' | 'charges' | 'journal'
  const [tradeToDelete, setTradeToDelete] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [savingEdit, setSavingEdit] = useState(false);
  const [editExistingScreenshots, setEditExistingScreenshots] = useState([]);
  const [editDeletedScreenshotIds, setEditDeletedScreenshotIds] = useState([]);
  const [editStagedNewFiles, setEditStagedNewFiles] = useState([]);
  const [lightboxState, setLightboxState] = useState({ isOpen: false, images: [], currentIndex: 0 });
  const [uploadingDrawerScreenshot, setUploadingDrawerScreenshot] = useState(false);
  const editFileInputRef = useRef(null);
  const drawerFileInputRef = useRef(null);
  const [sortBy, setSortBy] = useState('trade_date');
  const [sortOrder, setSortOrder] = useState('desc');
  const [syncingZerodha, setSyncingZerodha] = useState(false);
  const { showToast } = useToast();
  const setFeedbackMessage = (msg, type = 'success') => {
    if (msg) showToast(msg, type);
  };

  // 1-Click Auto-sync today's executed Zerodha orders to All Trades
  const handleAutoSyncZerodha = async () => {
    try {
      setSyncingZerodha(true);
      const res = await api.post('/zerodha/sync-today-orders');
      if (res.data?.status === 'needs_auth') {
        startZerodhaLoginForSync({ loginUrl: res.data.login_url, showToast, navigate });
        return;
      }
      if (res.data?.status === 'success') {
        const count = res.data.synced_count ?? 0;
        showToast(res.data.message || 'Orders synced successfully', count > 0 ? 'success' : 'info');
        if (count > 0) {
          fetchTrades();
          window.dispatchEvent(new Event('trades-updated'));
        }
      } else {
        showToast(res.data?.message || 'Failed to sync Zerodha orders', 'error');
      }
    } catch (err) {
      console.error('Zerodha auto-sync error:', err);
      const msg = err.response?.data?.message || err.message || 'Failed to sync Zerodha orders';
      showToast(msg, 'error');
    } finally {
      setSyncingZerodha(false);
    }
  };

  const handleSort = (field) => {
    if (sortBy === field) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      setSortOrder('desc');
    }
    setPage(1);
  };

  // Fetch Trades and summary stats whenever date filters or category filters change
  useEffect(() => {
    fetchTrades();
  }, [filter, fromDate, toDate, customFrom, customTo, selectedIndex, selectedTradingType, selectedOption, selectedStrategy, statusFilter, page, perPage, sortBy, sortOrder]);

  // Refresh trades immediately when post-login auto-sync completes
  useEffect(() => {
    const handleSynced = (ev) => {
      if ((ev?.detail?.synced_count ?? 0) > 0) {
        fetchTrades();
      }
    };
    window.addEventListener('zerodha-orders-synced', handleSynced);
    return () => window.removeEventListener('zerodha-orders-synced', handleSynced);
  }, [filter, fromDate, toDate, customFrom, customTo, selectedIndex, selectedTradingType, selectedOption, selectedStrategy, statusFilter, page, perPage, sortBy, sortOrder]);

  const fetchStats = async () => {
    return fetchTrades();
  };

  const fetchTrades = async () => {
    try {
      setLoading(true);
      const res = await api.get('/trades', {
        params: {
          filter: filter || 'this_month',
          from_date: filter === 'custom' ? customFrom : (fromDate || undefined),
          to_date: filter === 'custom' ? customTo : (toDate || undefined),
          index_name: selectedIndex === 'ALL' ? undefined : selectedIndex,
          trading_type: selectedTradingType === 'ALL' ? undefined : selectedTradingType,
          option_type: selectedOption === 'ALL' ? undefined : selectedOption,
          strategy_name: selectedStrategy === 'ALL' ? undefined : selectedStrategy,
          status: statusFilter === 'ALL' ? undefined : statusFilter,
          search: search || undefined,
          sort_by: sortBy,
          sort_order: sortOrder,
          page,
          per_page: perPage,
        },
      });

      const list = res.data?.data || [];
      setTrades(list);

      if (res.data?.summary || res.data?.stats) {
        const s = res.data.summary || res.data.stats;
        setStats({
          total_trades: s.total_trades ?? 0,
          net_pnl: s.net_pnl ?? 0,
          gross_profit: s.gross_profit ?? 0,
          gross_loss: s.gross_loss ?? 0,
          total_charges: s.total_charges ?? 0,
          win_rate: s.win_rate ?? 0,
        });
      }

      setPagination({
        current_page: res.data?.current_page || 1,
        last_page: res.data?.last_page || 1,
        total: res.data?.total || list.length,
        per_page: res.data?.per_page || perPage,
      });

      // If URL contains editTradeId, automatically trigger edit modal
      const editId = searchParams.get('editTradeId');
      if (editId) {
        const found = list.find((t) => t.id.toString() === editId.toString());
        if (found) {
          handleOpenEdit(found);
          setSelectedTrade(found);
        }
      } else if (list.length > 0 && !selectedTrade) {
        // Default select the first trade for the drawer on wide screens
        setSelectedTrade(list[0]);
      }
    } catch (err) {
      console.error('Failed to load trades', err);
    } finally {
      setLoading(false);
    }
  };

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    setPage(1);
    fetchTrades();
  };

  // Reset selection when primary search/filters change (preserves across page changes)
  useEffect(() => {
    setSelectedRowIds(new Set());
    setAllPagesTotalNetPnl(null);
    setAllPagesTotalInvestment(null);
    setAllPagesTotalPremium(null);
  }, [filter, fromDate, toDate, customFrom, customTo, selectedIndex, selectedTradingType, selectedOption, selectedStrategy, statusFilter, search]);

  // Cache known trades to compute P&L even when switching pages
  const [knownTradesMap, setKnownTradesMap] = useState(new Map());
  const [allPagesTotalNetPnl, setAllPagesTotalNetPnl] = useState(null);
  const [allPagesTotalInvestment, setAllPagesTotalInvestment] = useState(null);
  const [allPagesTotalPremium, setAllPagesTotalPremium] = useState(null);

  useEffect(() => {
    if (!trades || trades.length === 0) return;
    setKnownTradesMap((prev) => {
      const next = new Map(prev);
      trades.forEach((t) => next.set(t.id, t));
      return next;
    });
  }, [trades]);

  useEffect(() => {
    if (selectedRowIds.size === 0) {
      setAllPagesTotalNetPnl(null);
      setAllPagesTotalInvestment(null);
      setAllPagesTotalPremium(null);
    }
  }, [selectedRowIds.size]);

  // Total Net P&L of currently selected trades (includes real-time live MTM for open/partial trades)
  const selectedTotalNetPnl = useMemo(() => {
    if (!selectedRowIds || selectedRowIds.size === 0) return 0;
    if (allPagesTotalNetPnl !== null && selectedRowIds.size >= pagination.total) {
      return Math.round((allPagesTotalNetPnl + (hasLiveMtm ? (liveSummary.net_pnl_delta || 0) : 0)) * 100) / 100;
    }
    let sum = 0;
    selectedRowIds.forEach((id) => {
      const t = knownTradesMap.get(id) || trades.find((x) => x.id === id);
      if (t) {
        const lq = livePositions[t.id] || livePositions[String(t.id)];
        if ((t.status === 'OPEN' || t.status === 'PARTIALLY_CLOSED') && lq) {
          sum += parseFloat(lq.live_net_pnl) || 0;
        } else if (t.status === 'OPEN') {
          const net = parseFloat(t.net_pnl);
          if (!isNaN(net) && net !== 0) {
            sum += net;
          } else {
            sum -= Math.abs(parseFloat(t.total_charges) || 0);
          }
        } else {
          sum += parseFloat(t.net_pnl) || 0;
        }
      }
    });
    return Math.round(sum * 100) / 100;
  }, [selectedRowIds, knownTradesMap, trades, allPagesTotalNetPnl, pagination.total, livePositions, liveSummary, hasLiveMtm]);

  // Total Investment of currently selected trades
  const selectedTotalInvestment = useMemo(() => {
    if (!selectedRowIds || selectedRowIds.size === 0) return 0;
    if (allPagesTotalInvestment !== null && selectedRowIds.size >= pagination.total) {
      return allPagesTotalInvestment;
    }
    let sum = 0;
    selectedRowIds.forEach((id) => {
      const t = knownTradesMap.get(id) || trades.find((x) => x.id === id);
      if (t) {
        const buyOrdersSum = t.orders?.length
          ? t.orders
              .filter((o) => o.order_type === 'BUY')
              .reduce((acc, o) => acc + (parseFloat(o.price) || 0) * (parseInt(o.quantity, 10) || 0), 0)
          : 0;
        if (buyOrdersSum > 0) {
          sum += buyOrdersSum;
        } else {
          const entryPrice = parseFloat(t.avg_entry_price || t.entry_premium) || 0;
          const qty = parseInt(t.quantity, 10) || 0;
          sum += entryPrice * qty;
        }
      }
    });
    return Math.round(sum * 100) / 100;
  }, [selectedRowIds, knownTradesMap, trades, allPagesTotalInvestment, pagination.total]);

  // Total Premium of currently selected trades
  const selectedTotalPremium = useMemo(() => {
    if (!selectedRowIds || selectedRowIds.size === 0) return 0;
    if (allPagesTotalPremium !== null && selectedRowIds.size >= pagination.total) {
      return allPagesTotalPremium;
    }
    let sum = 0;
    selectedRowIds.forEach((id) => {
      const t = knownTradesMap.get(id) || trades.find((x) => x.id === id);
      if (t) {
        const prem = parseFloat(t.avg_entry_price || t.entry_premium) || 0;
        sum += prem;
      }
    });
    return Math.round(sum * 100) / 100;
  }, [selectedRowIds, knownTradesMap, trades, allPagesTotalPremium, pagination.total]);

  // Selected IDs specifically on the current page
  const selectedOnCurrentPageCount = useMemo(() => {
    if (!trades || trades.length === 0) return 0;
    return trades.filter((t) => selectedRowIds.has(t.id)).length;
  }, [trades, selectedRowIds]);

  const isAllOnPageSelected = useMemo(() => {
    return trades.length > 0 && selectedOnCurrentPageCount === trades.length;
  }, [trades.length, selectedOnCurrentPageCount]);

  const isSomeOnPageSelected = useMemo(() => {
    return selectedOnCurrentPageCount > 0 && selectedOnCurrentPageCount < trades.length;
  }, [selectedOnCurrentPageCount, trades.length]);

  // Sync indeterminate state on header checkbox
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = isSomeOnPageSelected;
    }
  }, [isSomeOnPageSelected]);

  // Toggle selection for all trades on CURRENT page
  const toggleSelectAllCurrentPage = () => {
    const next = new Set(selectedRowIds);
    if (isAllOnPageSelected) {
      // Uncheck only current page trades; preserve selections on other pages
      trades.forEach((t) => next.delete(t.id));
    } else {
      // Check all trades on this page and merge with existing selections
      trades.forEach((t) => next.add(t.id));
    }
    setSelectedRowIds(next);
  };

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
      const res = await api.delete(`/trades/${trade.id}/orders/${order.id}`);
      showToast('Order deleted successfully', 'success');
      fetchTrades();
      if (selectedTrade?.id === trade.id) {
        setSelectedTrade(res.data?.trade || null);
      }
    } catch (err) {
      const msg = err.response?.data?.message || 'Failed to delete order';
      showToast(msg, 'error');
    }
  };

  const toggleSelectRow = (id, e) => {
    e.stopPropagation();
    const next = new Set(selectedRowIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedRowIds(next);
  };

  // Select all trades across all pages
  const [loadingAllIds, setLoadingAllIds] = useState(false);
  const handleSelectAllAcrossPages = async () => {
    try {
      setLoadingAllIds(true);
      const res = await api.get('/trades/all-ids', {
        params: {
          filter: filter || 'this_month',
          from_date: filter === 'custom' ? customFrom : (fromDate || undefined),
          to_date: filter === 'custom' ? customTo : (toDate || undefined),
          index_name: selectedIndex === 'ALL' ? undefined : selectedIndex,
          trading_type: selectedTradingType === 'ALL' ? undefined : selectedTradingType,
          option_type: selectedOption === 'ALL' ? undefined : selectedOption,
          strategy_name: selectedStrategy === 'ALL' ? undefined : selectedStrategy,
          status: statusFilter === 'ALL' ? undefined : statusFilter,
          search: search || undefined,
        },
      });
      const ids = res.data?.ids || [];
      if (res.data?.total_net_pnl !== undefined) {
        setAllPagesTotalNetPnl(parseFloat(res.data.total_net_pnl) || 0);
      }
      if (res.data?.total_investment !== undefined) {
        setAllPagesTotalInvestment(parseFloat(res.data.total_investment) || 0);
      }
      if (res.data?.total_premium !== undefined) {
        setAllPagesTotalPremium(parseFloat(res.data.total_premium) || 0);
      }
      if (res.data?.trades && Array.isArray(res.data.trades)) {
        setKnownTradesMap((prev) => {
          const next = new Map(prev);
          res.data.trades.forEach((t) => next.set(t.id, t));
          return next;
        });
      }
      setSelectedRowIds(new Set(ids));
      setFeedbackMessage(`Selected all ${ids.length} trade(s) across all pages.`);
    } catch (err) {
      console.error('Failed to select all trades across pages', err);
    } finally {
      setLoadingAllIds(false);
    }
  };

  // Bulk delete trades
  const handleBulkDelete = async () => {
    if (selectedRowIds.size === 0) return;
    setDeletingBulk(true);
    try {
      const ids = Array.from(selectedRowIds);
      const res = await api.post('/trades/bulk-delete', { trade_ids: ids });
      setFeedbackMessage(res.data?.message || `Successfully deleted ${ids.length} trade(s).`);

      if (selectedTrade && selectedRowIds.has(selectedTrade.id)) {
        setSelectedTrade(null);
      }

      setSelectedRowIds(new Set());
      setShowBulkDeleteModal(false);

      window.dispatchEvent(new CustomEvent('trades-updated'));

      if (selectedOnCurrentPageCount === trades.length && page > 1) {
        setPage((p) => p - 1);
      } else {
        fetchTrades();
      }
      fetchStats();
    } catch (err) {
      console.error('Failed to bulk delete trades', err);
      showToast(err.response?.data?.message || 'Failed to delete selected trades', 'error');
    } finally {
      setDeletingBulk(false);
    }
  };

  // Open selected trades (or a single trade) in Strategy Builder
  const handleOpenInStrategyBuilder = (tradesToOpen = null) => {
    let targetTrades = [];
    if (tradesToOpen) {
      targetTrades = Array.isArray(tradesToOpen) ? tradesToOpen : [tradesToOpen];
    } else {
      if (!selectedRowIds || selectedRowIds.size === 0) return;
      selectedRowIds.forEach((id) => {
        const t = knownTradesMap.get(id) || trades.find((x) => x.id === id);
        if (t) targetTrades.push(t);
      });
    }

    if (targetTrades.length === 0) return;

    // Dominant underlying symbol
    const dominantSymbol = (targetTrades[0].index_name || 'NIFTY').toUpperCase();
    const legs = [];

    targetTrades.forEach((t, tradeIdx) => {
      // Determine side (BUY or SELL)
      let side = 'BUY';
      if (t.orders && t.orders.length > 0) {
        if (t.status === 'OPEN' || t.status === 'PARTIALLY_CLOSED') {
          const netQty = t.orders.reduce((sum, o) => {
            const q = Number(o.quantity) || 0;
            return sum + (String(o.order_type).toUpperCase() === 'BUY' ? q : -q);
          }, 0);
          if (netQty < 0) side = 'SELL';
          else if (netQty > 0) side = 'BUY';
          else side = String(t.orders[0].order_type).toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        } else {
          side = String(t.orders[0].order_type).toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        }
      } else {
        if (Number(t.open_quantity) < 0) {
          side = 'SELL';
        } else {
          const strat = String(t.strategy_name || '').toLowerCase();
          const typ = String(t.trading_type || '').toLowerCase();
          if (strat.includes('sell') || strat.includes('short') || typ.includes('sell') || typ.includes('short')) {
            side = 'SELL';
          }
        }
      }

      const lots = Math.max(1, Number(t.lots) || 1);
      const lotSize = Math.max(1, Math.round(Number(t.quantity) / lots) || 25);
      const expiry = t.expiry_date ? String(t.expiry_date).split('T')[0] : '';
      const bookedPnL = Number(t.net_pnl) || 0;

      if (t.option_type === 'Both') {
        const ceEntry = Number(t.ce_entry_price) || (Number(t.entry_premium || t.avg_entry_price) / 2) || 0;
        const peEntry = Number(t.pe_entry_price) || (Number(t.entry_premium || t.avg_entry_price) / 2) || 0;
        legs.push({
          id: `leg_${t.id}_ce_${tradeIdx}`,
          isActive: true,
          side,
          type: 'CE',
          strike: Number(t.strike_price) || 0,
          expiry,
          lots,
          lotSize,
          entryPrice: ceEntry,
          ltp: Number(t.ce_exit_price || ceEntry) || ceEntry,
          iv: 14.5,
          bookedPnL: bookedPnL / 2,
          tradeId: t.id,
        });
        legs.push({
          id: `leg_${t.id}_pe_${tradeIdx}`,
          isActive: true,
          side,
          type: 'PE',
          strike: Number(t.strike_price) || 0,
          expiry,
          lots,
          lotSize,
          entryPrice: peEntry,
          ltp: Number(t.pe_exit_price || peEntry) || peEntry,
          iv: 14.5,
          bookedPnL: bookedPnL / 2,
          tradeId: t.id,
        });
      } else {
        const entryPrice = Number(t.avg_entry_price || t.entry_premium) || 0;
        const ltp = Number(t.avg_exit_price || entryPrice) || entryPrice;
        legs.push({
          id: `leg_${t.id}_${tradeIdx}`,
          isActive: true,
          side,
          type: t.option_type === 'FUT' ? 'FUT' : (t.option_type === 'PE' ? 'PE' : 'CE'),
          strike: Number(t.strike_price) || 0,
          expiry,
          lots,
          lotSize,
          entryPrice,
          ltp,
          iv: 14.5,
          bookedPnL,
          tradeId: t.id,
        });
      }
    });

    const payload = {
      symbol: dominantSymbol,
      strategyName: `${dominantSymbol} ${targetTrades.length > 1 ? `${targetTrades.length} Selected Trades` : 'Selected Trade'}`,
      legs,
      timestamp: Date.now(),
    };

    try {
      sessionStorage.setItem('strategy_builder_import', JSON.stringify(payload));
    } catch (e) {
      console.warn('sessionStorage set failed', e);
    }

    navigate('/strategy-builder', { state: payload });
  };

  // Export handlers
  const [exporting, setExporting] = useState(false);

  const handleExport = async (type) => {
    setShowExportMenu(false);
    if (exporting) return;

    if (type === 'excel') {
      await handleExportExcel();
    } else if (type === 'csv') {
      await handleExportCsv();
    } else if (type === 'pdf') {
      await handleExportPdf();
    }
  };

  const handleExportExcel = async () => {
    setExporting(true);
    showToast('Generating Excel (.xlsx) file...', 'info');
    try {
      // Fetch all trades matching the current filter without pagination limits
      const res = await api.get('/trades', {
        params: {
          filter,
          from_date: filter === 'custom' ? customFrom : undefined,
          to_date: filter === 'custom' ? customTo : undefined,
          index_name: selectedIndex === 'ALL' ? undefined : selectedIndex,
          trading_type: selectedTradingType === 'ALL' ? undefined : selectedTradingType,
          option_type: selectedOption === 'ALL' ? undefined : selectedOption,
          strategy_name: selectedStrategy === 'ALL' ? undefined : selectedStrategy,
          status: statusFilter === 'ALL' ? undefined : statusFilter,
          search: search || undefined,
          sort_by: sortBy,
          sort_order: sortOrder,
          all: true,
          per_page: -1,
        },
      });

      const list = res.data?.data || trades;
      if (!list || list.length === 0) {
        showToast('No trades found to export.', 'warning');
        return;
      }

      const rows = list.map((t, idx) => ({
        '#': idx + 1,
        'Date': formatDate(t.trade_date),
        'Index / Symbol': t.index_name,
        'Trading Type': t.trading_type || 'Intraday',
        'Option Type': t.option_type,
        'Strike Price': t.strike_price || '',
        'Expiry Date': t.expiry_date ? formatDate(t.expiry_date) : '',
        'Lots': t.lots || 1,
        'Quantity': t.quantity || '',
        'Entry Premium (₹)': Number(t.entry_premium || 0),
        'Exit Premium (₹)': Number(t.exit_premium || 0),
        'Gross Profit (₹)': Number(t.gross_profit || 0),
        'Gross Loss (₹)': Number(t.gross_loss || 0),
        'Brokerage (₹)': Number(t.brokerage || 0),
        'STT (₹)': Number(t.stt || 0),
        'Exchange Charges (₹)': Number(t.exchange_charges || 0),
        'GST (₹)': Number(t.gst || 0),
        'SEBI Charges (₹)': Number(t.sebi_charges || 0),
        'Stamp Duty (₹)': Number(t.stamp_duty || 0),
        'Total Charges (₹)': Number(t.total_charges || 0),
        'Net P&L (₹)': Number(t.net_pnl || 0),
        'Strategy': t.strategy_name || '',
        'Entry Reason': t.entry_reason || '',
        'Exit Reason': t.exit_reason || '',
        'Notes': t.notes || '',
      }));

      const worksheet = XLSX.utils.json_to_sheet(rows);
      worksheet['!cols'] = [
        { wch: 4 }, { wch: 12 }, { wch: 14 }, { wch: 12 }, { wch: 10 },
        { wch: 12 }, { wch: 12 }, { wch: 8 }, { wch: 10 }, { wch: 16 },
        { wch: 16 }, { wch: 16 }, { wch: 14 }, { wch: 14 }, { wch: 10 },
        { wch: 18 }, { wch: 10 }, { wch: 14 }, { wch: 14 }, { wch: 16 },
        { wch: 14 }, { wch: 18 }, { wch: 20 }, { wch: 20 }, { wch: 30 }
      ];

      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Trades');
      const fileName = `trades_export_${new Date().toISOString().split('T')[0]}.xlsx`;
      XLSX.writeFile(workbook, fileName);
      showToast(`✓ Exported ${list.length} trades to Excel (${fileName})!`, 'success');
    } catch (err) {
      console.error('Excel export error:', err);
      showToast(`Failed to export Excel: ${err.message}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleExportCsv = async () => {
    setExporting(true);
    showToast('Downloading CSV...', 'info');
    try {
      const res = await api.get('/export/csv', {
        params: {
          filter: filter || 'all',
          from_date: filter === 'custom' ? customFrom : undefined,
          to_date: filter === 'custom' ? customTo : undefined,
          index_name: selectedIndex === 'ALL' ? undefined : selectedIndex,
          trading_type: selectedTradingType === 'ALL' ? undefined : selectedTradingType,
          option_type: selectedOption === 'ALL' ? undefined : selectedOption,
          strategy_name: selectedStrategy === 'ALL' ? undefined : selectedStrategy,
        },
        responseType: 'blob',
      });
      const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8;' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `trades_export_${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
      showToast('✓ CSV file downloaded successfully!', 'success');
    } catch (err) {
      console.error('CSV export error:', err);
      showToast(`Failed to export CSV: ${err.message}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleExportPdf = async () => {
    setExporting(true);
    showToast('Generating PDF Report with all trades...', 'info');
    try {
      const res = await api.get('/export/pdf', {
        params: {
          filter: filter || 'this_month',
          from_date: filter === 'custom' ? customFrom : undefined,
          to_date: filter === 'custom' ? customTo : undefined,
          index_name: selectedIndex === 'ALL' ? undefined : selectedIndex,
          trading_type: selectedTradingType === 'ALL' ? undefined : selectedTradingType,
          option_type: selectedOption === 'ALL' ? undefined : selectedOption,
          strategy_name: selectedStrategy === 'ALL' ? undefined : selectedStrategy,
          status: statusFilter === 'ALL' ? undefined : statusFilter,
          search: search || undefined,
          sort_by: sortBy,
          sort_order: sortOrder,
        },
        responseType: 'blob',
      });
      const blob = new Blob([res.data], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `TradeJournal_Report_${new Date().toISOString().split('T')[0]}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
      showToast('✓ PDF report downloaded successfully!', 'success');
    } catch (err) {
      console.error('PDF export error:', err);
      showToast(`Failed to export PDF: ${err.message}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  // Delete trade
  const handleDeleteTrade = async () => {
    if (!tradeToDelete) return;
    try {
      await api.delete(`/trades/${tradeToDelete.id}`);
      setFeedbackMessage('Trade successfully deleted.');
      setTradeToDelete(null);
      if (selectedTrade?.id === tradeToDelete.id) {
        setSelectedTrade(null);
      }
      window.dispatchEvent(new CustomEvent('trades-updated'));
      fetchTrades();
      fetchStats();
      setTimeout(() => setFeedbackMessage(''), 3000);
    } catch (e) {
      console.error('Failed to delete trade', e);
    }
  };

  // Duplicate trade
  const handleDuplicateTrade = async (id, e) => {
    e?.stopPropagation();
    try {
      await api.post(`/trades/${id}/duplicate`);
      setFeedbackMessage('Trade duplicated successfully!');
      fetchTrades();
      fetchStats();
      setTimeout(() => setFeedbackMessage(''), 3000);
    } catch (e) {
      console.error('Failed to duplicate trade', e);
    }
  };

  const blockNegativeKeys = (e) => {
    if (e.key === '-' || e.key === 'Minus' || e.key === 'e' || e.key === 'E' || e.key === '+') {
      e.preventDefault();
    }
  };

  const handleAllTradesEditFieldChange = (name, value) => {
    let cleanVal = value;
    const nonNegNumeric = [
      'strike_price', 'entry_premium', 'exit_premium', 'gross_profit', 'gross_loss',
      'brokerage', 'stt', 'exchange_charges', 'gst', 'sebi_charges', 'stamp_duty',
      'other_charges', 'ce_entry_price', 'pe_entry_price', 'ce_exit_price', 'pe_exit_price'
    ];
    if (nonNegNumeric.includes(name)) {
      cleanVal = value.replace(/-/g, '').replace(/[^0-9.]/g, '');
      const parts = cleanVal.split('.');
      if (parts.length > 2) cleanVal = parts[0] + '.' + parts.slice(1).join('');
    }
    setEditForm((prev) => ({ ...prev, [name]: cleanVal }));
  };

  const handleAllTradesEditLotsChange = (value) => {
    let raw = value.replace(/[^0-9]/g, '');
    if (raw === '') {
      setEditForm((prev) => ({ ...prev, lots: '', quantity: '0' }));
      return;
    }
    const numLots = Math.max(1, Math.abs(parseInt(raw, 10) || 1));
    const lotSize = getLotSize(editForm.index_name || 'NIFTY');
    setEditForm((prev) => ({
      ...prev,
      lots: numLots.toString(),
      quantity: (numLots * lotSize).toString(),
    }));
  };

  const handleAllTradesEditQuantityChange = (value) => {
    let raw = value.replace(/[^0-9]/g, '');
    if (raw === '') {
      setEditForm((prev) => ({ ...prev, quantity: '', lots: '1' }));
      return;
    }
    const numQty = Math.max(1, Math.abs(parseInt(raw, 10) || 1));
    const lotSize = getLotSize(editForm.index_name || 'NIFTY');
    const calcLots = Math.max(1, Math.round(numQty / lotSize));
    setEditForm((prev) => ({
      ...prev,
      quantity: numQty.toString(),
      lots: calcLots.toString(),
    }));
  };

  const handleAllTradesEditQuantityKeyDown = (e) => {
    blockNegativeKeys(e);
    const ls = getLotSize(editForm.index_name || 'NIFTY') || 50;
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const current = parseInt(editForm.quantity, 10) || 0;
      const nextLots = Math.floor(current / ls) + 1;
      const nextQty = nextLots * ls;
      setEditForm((prev) => ({
        ...prev,
        quantity: nextQty.toString(),
        lots: nextLots.toString(),
      }));
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const current = parseInt(editForm.quantity, 10) || 0;
      const prevLots = Math.max(1, Math.ceil(current / ls) - 1);
      const prevQty = prevLots * ls;
      setEditForm((prev) => ({
        ...prev,
        quantity: prevQty.toString(),
        lots: prevLots.toString(),
      }));
    }
  };

  // Computed fields for edit modal
  const editComputedTotalCharges = useMemo(() => {
    const b = Math.max(0, parseFloat(editForm.brokerage) || 0);
    const s = Math.max(0, parseFloat(editForm.stt) || 0);
    const ex = Math.max(0, parseFloat(editForm.exchange_charges) || 0);
    const g = Math.max(0, parseFloat(editForm.gst) || 0);
    const seb = Math.max(0, parseFloat(editForm.sebi_charges) || 0);
    const st = Math.max(0, parseFloat(editForm.stamp_duty) || 0);
    const o = Math.max(0, parseFloat(editForm.other_charges) || 0);
    return (b + s + ex + g + seb + st + o).toFixed(2);
  }, [
    editForm.brokerage,
    editForm.stt,
    editForm.exchange_charges,
    editForm.gst,
    editForm.sebi_charges,
    editForm.stamp_duty,
    editForm.other_charges,
  ]);

  const editComputedGrossProfit = useMemo(() => {
    if (editForm.status === 'OPEN' || !editForm.exit_premium) return '0.00';
    const entry = Math.max(0, parseFloat(editForm.entry_premium) || 0);
    const exit = Math.max(0, parseFloat(editForm.exit_premium) || 0);
    const qty = Math.max(0, parseFloat(editForm.quantity) || 0);
    if (entry > 0 && exit > 0 && qty > 0) {
      const diff = (exit - entry) * qty;
      return diff > 0 ? diff.toFixed(2) : '0.00';
    }
    return Math.max(0, parseFloat(editForm.gross_profit || 0)).toFixed(2);
  }, [editForm.status, editForm.entry_premium, editForm.exit_premium, editForm.quantity, editForm.gross_profit]);

  const editComputedGrossLoss = useMemo(() => {
    if (editForm.status === 'OPEN' || !editForm.exit_premium) return '0.00';
    const entry = Math.max(0, parseFloat(editForm.entry_premium) || 0);
    const exit = Math.max(0, parseFloat(editForm.exit_premium) || 0);
    const qty = Math.max(0, parseFloat(editForm.quantity) || 0);
    if (entry > 0 && exit > 0 && qty > 0) {
      const diff = (exit - entry) * qty;
      return diff < 0 ? Math.abs(diff).toFixed(2) : '0.00';
    }
    return Math.max(0, parseFloat(editForm.gross_loss || 0)).toFixed(2);
  }, [editForm.status, editForm.entry_premium, editForm.exit_premium, editForm.quantity, editForm.gross_loss]);

  const editComputedNetPnl = useMemo(() => {
    if (editForm.status === 'OPEN' || !editForm.exit_premium) {
      const ch = parseFloat(editComputedTotalCharges) || 0;
      return (-ch).toFixed(2);
    }
    const gp = parseFloat(editComputedGrossProfit) || 0;
    const gl = parseFloat(editComputedGrossLoss) || 0;
    const ch = parseFloat(editComputedTotalCharges) || 0;
    return (gp - gl - ch).toFixed(2);
  }, [editForm.status, editForm.exit_premium, editComputedGrossProfit, editComputedGrossLoss, editComputedTotalCharges]);

  // Automatically calculate P&L and charges in real-time whenever trade fields change
  useEffect(() => {
    let entry = parseFloat(editForm.entry_premium) || 0;
    let exit = parseFloat(editForm.exit_premium) || 0;

    if (editForm.option_type === 'Both') {
      const ceEn = parseFloat(editForm.ce_entry_price) || 0;
      const peEn = parseFloat(editForm.pe_entry_price) || 0;
      const ceEx = parseFloat(editForm.ce_exit_price) || 0;
      const peEx = parseFloat(editForm.pe_exit_price) || 0;
      if (ceEn > 0 || peEn > 0) entry = ceEn + peEn;
      if (ceEx > 0 || peEx > 0) exit = ceEx + peEx;
    }

    const qty = parseInt(editForm.quantity, 10) || 0;

    if (qty > 0 && (entry > 0 || exit > 0)) {
      const est = calculateCharges({
        entry,
        exit,
        quantity: qty,
        optionType: editForm.option_type,
        indexName: editForm.index_name,
        isOpen: editForm.status === 'OPEN' || !exit,
        status: editForm.status,
        ceEntry: editForm.ce_entry_price,
        peEntry: editForm.pe_entry_price,
        ceExit: editForm.ce_exit_price,
        peExit: editForm.pe_exit_price,
      });

      setEditForm((prev) => {
        const other = parseFloat(prev.other_charges) || 0;
        const total = (est.total_charges + other).toFixed(2);
        const isOpenTrade = prev.status === 'OPEN' || !exit;
        const grossP = isOpenTrade ? '0.00' : (est.gross_profit > 0 ? est.gross_profit.toFixed(2) : '0.00');
        const grossL = isOpenTrade ? '0.00' : (est.gross_loss > 0 ? est.gross_loss.toFixed(2) : '0.00');

        if (
          prev.brokerage === est.brokerage.toFixed(2) &&
          prev.stt === est.stt.toFixed(2) &&
          prev.exchange_charges === est.exchange_charges.toFixed(2) &&
          prev.gst === est.gst.toFixed(2) &&
          prev.sebi_charges === est.sebi_charges.toFixed(2) &&
          prev.stamp_duty === est.stamp_duty.toFixed(2) &&
          prev.total_charges === total &&
          prev.gross_profit === grossP &&
          prev.gross_loss === grossL
        ) {
          return prev;
        }

        return {
          ...prev,
          brokerage: est.brokerage.toFixed(2),
          stt: est.stt.toFixed(2),
          exchange_charges: est.exchange_charges.toFixed(2),
          gst: est.gst.toFixed(2),
          sebi_charges: est.sebi_charges.toFixed(2),
          stamp_duty: est.stamp_duty.toFixed(2),
          total_charges: total,
          gross_profit: grossP,
          gross_loss: grossL,
        };
      });
    }
  }, [
    editForm.status,
    editForm.entry_premium,
    editForm.exit_premium,
    editForm.quantity,
    editForm.lots,
    editForm.option_type,
    editForm.index_name,
    editForm.ce_entry_price,
    editForm.pe_entry_price,
    editForm.ce_exit_price,
    editForm.pe_exit_price,
    calculateCharges,
  ]);

  const handleEditAutoCalculate = async () => {
    const isOpen = editForm.status === 'OPEN' || !editForm.exit_premium;
    const entry = parseFloat(editForm.entry_premium) || 0;
    const exit = isOpen ? 0 : (parseFloat(editForm.exit_premium) || 0);
    const qty = parseInt(editForm.quantity, 10) || 0;
    const numOrders = isOpen ? (editForm.option_type === 'Both' ? 2 : 1) : (editForm.option_type === 'Both' ? 4 : 2);

    let gp = '0.00';
    let gl = '0.00';
    if (!isOpen && entry > 0 && exit > 0 && qty > 0) {
      const diff = (exit - entry) * qty;
      if (diff >= 0) {
        gp = diff.toFixed(2);
        gl = '0.00';
      } else {
        gp = '0.00';
        gl = Math.abs(diff).toFixed(2);
      }
    }

    try {
      const res = await api.post('/trades/estimate-charges', {
        entry_premium: entry,
        exit_premium: exit,
        quantity: qty,
        option_type: editForm.option_type,
        index_name: editForm.index_name,
        isOpen,
        status: editForm.status,
        executed_orders: numOrders,
        ce_entry_price: editForm.ce_entry_price,
        pe_entry_price: editForm.pe_entry_price,
        ce_exit_price: isOpen ? undefined : editForm.ce_exit_price,
        pe_exit_price: isOpen ? undefined : editForm.pe_exit_price,
      });

      if (res.data) {
        const est = res.data;
        setEditForm((prev) => ({
          ...prev,
          gross_profit: gp,
          gross_loss: gl,
          brokerage: Number(est.brokerage).toFixed(2),
          stt: Number(est.stt).toFixed(2),
          exchange_charges: Number(est.exchange_charges).toFixed(2),
          gst: Number(est.gst).toFixed(2),
          sebi_charges: Number(est.sebi_charges).toFixed(2),
          stamp_duty: Number(est.stamp_duty).toFixed(2),
          other_charges: Number(est.other_charges || 0).toFixed(2),
          total_charges: Number(est.total_charges).toFixed(2),
        }));
      }
    } catch {
      const localEst = calculateCharges({
        entry,
        exit,
        quantity: qty,
        optionType: editForm.option_type,
        indexName: editForm.index_name,
        isOpen,
        status: editForm.status,
        executedOrders: numOrders,
        ceEntry: editForm.ce_entry_price,
        peEntry: editForm.pe_entry_price,
        ceExit: isOpen ? undefined : editForm.ce_exit_price,
        peExit: isOpen ? undefined : editForm.pe_exit_price,
      });

      setEditForm((prev) => ({
        ...prev,
        gross_profit: gp,
        gross_loss: gl,
        brokerage: localEst.brokerage.toFixed(2),
        stt: localEst.stt.toFixed(2),
        exchange_charges: localEst.exchange_charges.toFixed(2),
        gst: localEst.gst.toFixed(2),
        sebi_charges: localEst.sebi_charges.toFixed(2),
        stamp_duty: localEst.stamp_duty.toFixed(2),
        other_charges: '0.00',
        total_charges: localEst.total_charges.toFixed(2),
      }));
    }
  };

  const resolveScreenshot = (tradeOrUrl) => {
    if (!tradeOrUrl) return null;
    let url = typeof tradeOrUrl === 'string' ? tradeOrUrl : (tradeOrUrl.screenshot_url || tradeOrUrl.screenshot_path);
    if (!url) return null;
    if (url.startsWith('data:') || url.startsWith('blob:')) return url;
    if (url.startsWith('http://') || url.startsWith('https://')) {
      try {
        const parsed = new URL(url);
        if (typeof window !== 'undefined' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
          const clientHost = window.location.hostname || '127.0.0.1';
          parsed.hostname = (clientHost === 'localhost') ? '127.0.0.1' : clientHost;
          return parsed.toString();
        }
      } catch (e) {
        // ignore
      }
      return url;
    }
    const clean = url.replace(/^\/?(storage\/)?/, '');
    return `/storage/${clean}`;
  };

  const getTradeScreenshots = (trade) => {
    if (!trade) return [];
    if (trade.screenshots_list && Array.isArray(trade.screenshots_list) && trade.screenshots_list.length > 0) {
      return trade.screenshots_list.map((s) => ({
        id: s.id,
        url: resolveScreenshot(s.url || s.path),
        path: s.path,
        filename: s.filename || 'Screenshot',
        caption: s.caption || '',
      }));
    }
    if (trade.screenshots && Array.isArray(trade.screenshots) && trade.screenshots.length > 0) {
      return trade.screenshots.map((s) => ({
        id: s.id,
        url: resolveScreenshot(s.url || s.path),
        path: s.path,
        filename: s.filename || (s.path ? s.path.split('/').pop() : 'Screenshot'),
        caption: s.caption || '',
      }));
    }
    const single = resolveScreenshot(trade);
    if (single) {
      return [{
        id: null,
        url: single,
        path: trade.screenshot_path,
        filename: 'Chart Screenshot',
        caption: '',
      }];
    }
    return [];
  };

  const openLightbox = (images, index = 0) => {
    const list = Array.isArray(images) ? images : [images];
    const formatted = list.map((item) => {
      if (typeof item === 'string') return { url: resolveScreenshot(item), filename: 'Screenshot' };
      return { ...item, url: resolveScreenshot(item.url || item.path) };
    });
    setLightboxState({
      isOpen: true,
      images: formatted,
      currentIndex: Math.max(0, Math.min(index, formatted.length - 1)),
    });
  };

  const closeLightbox = () => {
    setLightboxState({ isOpen: false, images: [], currentIndex: 0 });
  };

  const prevLightboxImage = () => {
    setLightboxState((prev) => ({
      ...prev,
      currentIndex: (prev.currentIndex - 1 + prev.images.length) % prev.images.length,
    }));
  };

  const nextLightboxImage = () => {
    setLightboxState((prev) => ({
      ...prev,
      currentIndex: (prev.currentIndex + 1) % prev.images.length,
    }));
  };

  const setViewingScreenshotUrl = (url) => {
    if (url) {
      openLightbox([url], 0);
    } else {
      closeLightbox();
    }
  };

  // Escape key handlers for popups and drawers in AllTrades
  useEscapeKey(closeLightbox, lightboxState.isOpen);
  useEscapeKey(() => setTradeToDelete(null), !!tradeToDelete);
  useEscapeKey(() => setShowBulkDeleteModal(false), showBulkDeleteModal);
  useEscapeKey(() => setShowEditModal(false), showEditModal);
  useEscapeKey(() => setShowDatePicker(false), showDatePicker);
  useEscapeKey(() => setShowExportMenu(false), showExportMenu);
  useEscapeKey(
    () => setSelectedTrade(null),
    !!selectedTrade &&
      !partialExitTrade &&
      !editingOrderData &&
      !showEditModal &&
      !tradeToDelete &&
      !showBulkDeleteModal &&
      !lightboxState.isOpen
  );

  const handleEditAddFiles = (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    const newStaged = [];
    for (const file of files) {
      if (file.size > 10 * 1024 * 1024) {
        setFeedbackMessage(`"${file.name}" exceeds 10MB limit.`, 'error');
        continue;
      }
      newStaged.push({
        id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        file,
        preview: URL.createObjectURL(file),
        name: file.name,
        size: (file.size / 1024).toFixed(1) + ' KB',
      });
    }

    if (newStaged.length > 0) {
      setEditStagedNewFiles((prev) => [...prev, ...newStaged]);
    }

    if (editFileInputRef.current) {
      editFileInputRef.current.value = '';
    }
  };

  const handleRemoveExistingScreenshot = (screenshotId, index) => {
    setEditExistingScreenshots((prev) => prev.filter((_, i) => i !== index));
    if (screenshotId) {
      setEditDeletedScreenshotIds((prev) => [...prev, screenshotId]);
    }
  };

  const handleRemoveStagedNewFile = (tempId) => {
    setEditStagedNewFiles((prev) => {
      const item = prev.find((it) => it.id === tempId);
      if (item?.preview?.startsWith('blob:')) {
        URL.revokeObjectURL(item.preview);
      }
      return prev.filter((it) => it.id !== tempId);
    });
  };

  const handleDrawerScreenshotUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length || !selectedTrade) return;

    try {
      setUploadingDrawerScreenshot(true);
      const formData = new FormData();
      files.forEach((file) => {
        formData.append('screenshots[]', file);
      });
      const res = await api.post(`/trades/${selectedTrade.id}/screenshots`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      if (res.data?.trade) {
        setSelectedTrade(res.data.trade);
      }
      fetchTrades();
      setFeedbackMessage(`${files.length} screenshot(s) uploaded successfully!`);
    } catch (err) {
      console.error('Drawer screenshot upload failed', err);
      setFeedbackMessage('Failed to upload screenshots.', 'error');
    } finally {
      setUploadingDrawerScreenshot(false);
      if (drawerFileInputRef.current) {
        drawerFileInputRef.current.value = '';
      }
    }
  };

  const handleDrawerDeleteSingleScreenshot = async (screenshotId) => {
    if (!selectedTrade) return;
    if (!window.confirm('Are you sure you want to permanently remove this screenshot?')) return;
    try {
      setUploadingDrawerScreenshot(true);
      let res;
      if (screenshotId) {
        res = await api.delete(`/trades/${selectedTrade.id}/screenshots/${screenshotId}`);
      } else {
        res = await api.delete(`/trades/${selectedTrade.id}/screenshot`);
      }
      if (res.data?.trade) {
        setSelectedTrade(res.data.trade);
      }
      fetchTrades();
      setFeedbackMessage('Screenshot removed successfully!');
    } catch (err) {
      console.error('Failed to delete screenshot', err);
      setFeedbackMessage('Failed to remove screenshot.', 'error');
    } finally {
      setUploadingDrawerScreenshot(false);
    }
  };

  // Open Edit Modal with all trade details
  const handleOpenEdit = (trade, e) => {
    e?.stopPropagation();
    const legs = getLegPrices(trade);
    const knownStrategies = [
      'Long Straddle', 'Long Strangle', 'Directional CE', 'Directional PE',
      'Bull Call Spread', 'Bear Put Spread', 'Iron Condor', 'Short Straddle',
      'Short Strangle', 'BTST', 'Intraday Options'
    ];
    const isCustomStrategy = trade.strategy_name && !knownStrategies.includes(trade.strategy_name);

    setEditExistingScreenshots(getTradeScreenshots(trade));
    setEditDeletedScreenshotIds([]);
    setEditStagedNewFiles([]);
    setEditModalTab('details');
    setEditForm({
      id: trade.id,
      trade_date: trade.trade_date ? trade.trade_date.split('T')[0] : '',
      index_name: trade.index_name || 'NIFTY',
      trading_type: trade.trading_type || 'Intraday',
      option_type: trade.option_type || 'CE',
      strike_price: trade.strike_price != null ? trade.strike_price.toString() : '',
      expiry_date: trade.expiry_date ? trade.expiry_date.split('T')[0] : '',
      ce_entry_price: trade.ce_entry_price != null ? trade.ce_entry_price.toString() : (legs.ceEntry != null ? legs.ceEntry.toString() : ''),
      pe_entry_price: trade.pe_entry_price != null ? trade.pe_entry_price.toString() : (legs.peEntry != null ? legs.peEntry.toString() : ''),
      ce_exit_price: trade.ce_exit_price != null ? trade.ce_exit_price.toString() : (legs.ceExit != null ? legs.ceExit.toString() : ''),
      pe_exit_price: trade.pe_exit_price != null ? trade.pe_exit_price.toString() : (legs.peExit != null ? legs.peExit.toString() : ''),
      entry_premium: trade.entry_premium != null ? trade.entry_premium.toString() : '',
      exit_premium: trade.exit_premium != null ? trade.exit_premium.toString() : '',
      quantity: trade.quantity != null ? trade.quantity.toString() : '50',
      lots: trade.lots != null ? trade.lots.toString() : '1',
      strategy_name: isCustomStrategy ? 'CUSTOM' : (trade.strategy_name || 'Long Straddle'),
      custom_strategy: isCustomStrategy ? trade.strategy_name : '',
      market_conditions: trade.journal?.market_conditions || trade.market_conditions || 'Rangebound',
      // P&L & Charges
      gross_profit: trade.gross_profit != null ? trade.gross_profit.toString() : '0.00',
      gross_loss: trade.gross_loss != null ? trade.gross_loss.toString() : '0.00',
      brokerage: trade.brokerage != null ? trade.brokerage.toString() : '40.00',
      stt: trade.stt != null ? trade.stt.toString() : '0.00',
      exchange_charges: trade.exchange_charges != null ? trade.exchange_charges.toString() : '0.00',
      gst: trade.gst != null ? trade.gst.toString() : '0.00',
      sebi_charges: trade.sebi_charges != null ? trade.sebi_charges.toString() : '0.00',
      stamp_duty: trade.stamp_duty != null ? trade.stamp_duty.toString() : '0.00',
      other_charges: trade.other_charges != null ? trade.other_charges.toString() : '0.00',
      total_charges: trade.total_charges != null ? trade.total_charges.toString() : '0.00',
      net_pnl: trade.net_pnl != null ? trade.net_pnl.toString() : '0.00',
      // Strategy & Journal
      entry_reason: trade.entry_reason || '',
      exit_reason: trade.exit_reason || '',
      trade_setup: trade.journal?.trade_setup || '',
      what_went_right: trade.journal?.what_went_right || '',
      what_went_wrong: trade.journal?.what_went_wrong || '',
      mistakes_made: trade.journal?.mistakes_made || '',
      lessons_learned: trade.journal?.lessons_learned || '',
      personal_notes: trade.journal?.personal_notes || trade.notes || '',
      screenshot_url: trade.screenshot_url,
    });
    setShowEditModal(true);
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    try {
      setSavingEdit(true);
      const strategyFinal = editForm.strategy_name === 'CUSTOM' ? editForm.custom_strategy : editForm.strategy_name;
      const payload = {
        ...editForm,
        strategy_name: strategyFinal,
        gross_profit: parseFloat(editComputedGrossProfit) || 0,
        gross_loss: parseFloat(editComputedGrossLoss) || 0,
        brokerage: parseFloat(editForm.brokerage) || 0,
        stt: parseFloat(editForm.stt) || 0,
        exchange_charges: parseFloat(editForm.exchange_charges) || 0,
        gst: parseFloat(editForm.gst) || 0,
        sebi_charges: parseFloat(editForm.sebi_charges) || 0,
        stamp_duty: parseFloat(editForm.stamp_duty) || 0,
        other_charges: parseFloat(editForm.other_charges) || 0,
        total_charges: parseFloat(editComputedTotalCharges) || 0,
        ce_entry_price: editForm.option_type === 'Both' && editForm.ce_entry_price ? parseFloat(editForm.ce_entry_price) : null,
        pe_entry_price: editForm.option_type === 'Both' && editForm.pe_entry_price ? parseFloat(editForm.pe_entry_price) : null,
        ce_exit_price: editForm.option_type === 'Both' && editForm.ce_exit_price ? parseFloat(editForm.ce_exit_price) : null,
        pe_exit_price: editForm.option_type === 'Both' && editForm.pe_exit_price ? parseFloat(editForm.pe_exit_price) : null,
      };
      const res = await api.put(`/trades/${editForm.id}`, payload);
      let updatedTrade = res.data?.trade || { ...selectedTrade, ...payload };

      // 1. Delete screenshots marked for removal
      for (const delId of editDeletedScreenshotIds) {
        try {
          if (delId) {
            await api.delete(`/trades/${editForm.id}/screenshots/${delId}`);
          }
        } catch (delErr) {
          console.error('Error deleting screenshot on edit', delErr);
        }
      }

      // 2. Upload newly staged screenshots
      if (editStagedNewFiles.length > 0) {
        try {
          const formData = new FormData();
          editStagedNewFiles.forEach((item) => {
            formData.append('screenshots[]', item.file);
          });
          const uploadRes = await api.post(`/trades/${editForm.id}/screenshots`, formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
          });
          if (uploadRes.data?.trade) {
            updatedTrade = uploadRes.data.trade;
          }
        } catch (upErr) {
          console.error('Screenshot upload on edit failed', upErr);
        }
      }

      setShowEditModal(false);
      setFeedbackMessage('Trade updated successfully!');
      fetchTrades();
      fetchStats();
      if (selectedTrade?.id === editForm.id) {
        setSelectedTrade(updatedTrade);
      }
      setTimeout(() => setFeedbackMessage(''), 3000);
    } catch (err) {
      console.error('Failed to update trade', err);
      setFeedbackMessage('Failed to update trade. Please check all fields.', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  // Performance Breakdown data
  const breakdownData = useMemo(() => {
    if (breakdownTab === 'Index') {
      return [
        { name: 'NIFTY', profit: 48.2, loss: 24.3 },
        { name: 'BANKNIFTY', profit: 41.6, loss: 38.2 },
        { name: 'SENSEX', profit: 18.6, loss: 22.4 },
        { name: 'BANKEX', profit: 8.9, loss: 12.3 },
        { name: 'STOCKS', profit: 4.5, loss: 9.1 },
      ];
    }
    if (breakdownTab === 'Option Type') {
      return [
        { name: 'CE (Calls)', profit: 68.4, loss: 32.1 },
        { name: 'PE (Puts)', profit: 54.2, loss: 48.6 },
        { name: 'Both (Spreads)', profit: 21.0, loss: 8.4 },
      ];
    }
    if (breakdownTab === 'Trading Type') {
      return [
        { name: 'Intraday', profit: 84.5, loss: 56.2 },
        { name: 'BTST', profit: 34.0, loss: 18.4 },
        { name: 'Overnight', profit: 12.5, loss: 9.2 },
      ];
    }
    // Strategy
    return [
      { name: 'Long Straddle', profit: 52.0, loss: 16.5 },
      { name: 'Directional CE', profit: 38.4, loss: 24.0 },
      { name: 'Directional PE', profit: 28.1, loss: 31.2 },
      { name: 'Short Strangle', profit: 22.5, loss: 9.8 },
      { name: 'Rangebound', profit: 14.2, loss: 11.0 },
    ];
  }, [breakdownTab]);

  return (
    <div className="space-y-6 pb-24 md:pb-12 text-slate-100 light:text-slate-800">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-white light:text-slate-900">
            All Trades
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            View, edit, delete and analyze all your trading records
          </p>
        </div>

        {/* Live LTP & MTM Control Strip */}
        {(liveSummary?.open_count || 0) > 0 && statusFilter !== 'CLOSED' && (
          <div className="flex items-center gap-2 flex-wrap">
            <div
              className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-semibold shadow-sm ${
                hasLiveMtm
                  ? (liveSummary.total_unrealized_pnl || 0) >= 0
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 light:text-emerald-700'
                    : 'bg-rose-500/10 border-rose-500/30 text-rose-300 light:text-rose-700'
                  : 'bg-[#121b2d] light:bg-slate-100 border-[#1e293b] light:border-slate-200 text-slate-300 light:text-slate-700'
              }`}
              title={
                liveUpdatedAt
                  ? `Last LTP update: ${new Date(liveUpdatedAt).toLocaleTimeString()}`
                  : 'Live MTM unrealized P&L across open positions'
              }
            >
              <span className={`w-2 h-2 rounded-full ${hasLiveMtm ? (isMarketOpen && autoRefresh ? 'bg-emerald-400 animate-pulse' : 'bg-emerald-400') : 'bg-amber-400'}`} />
              <Activity className="w-3.5 h-3.5 opacity-80" />
              <span>
                Live MTM:{' '}
                <strong className="font-mono-numbers">
                  {hasLiveMtm
                    ? `${liveSummary.total_unrealized_pnl >= 0 ? '+' : ''}${formatINR(liveSummary.total_unrealized_pnl, true)}`
                    : 'Fetching LTP...'}
                </strong>
              </span>
              {liveSource && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/25 light:bg-white/70 text-slate-300 light:text-slate-700 font-medium">
                  {liveSource === 'zerodha_ws'
                    ? 'Zerodha WS'
                    : liveSource === 'zerodha_kite'
                    ? 'Zerodha Live'
                    : 'NSE Live'}
                </span>
              )}
            </div>

            {!isMarketOpen ? (
              <span
                className="px-2.5 py-1.5 rounded-xl border bg-amber-500/10 border-amber-500/30 text-amber-400 text-xs font-semibold"
                title={`${marketStatusReason} — Live updates paused until market opens (Saved mode: ${liveMode === 'ws' ? 'Live WS' : liveMode === 'polling' ? 'Auto 5s' : 'Paused'})`}
              >
                Market Closed
              </span>
            ) : (
              <div
                className="inline-flex items-center p-0.5 rounded-xl bg-[#121b2d] light:bg-slate-100 border border-[#1e293b] light:border-slate-200 text-[11px] font-semibold"
                role="group"
                aria-label="Live price update mode"
              >
                <button
                  type="button"
                  onClick={() => setLiveMode('ws')}
                  className={`px-2 py-1 rounded-lg transition-colors cursor-pointer ${
                    liveMode === 'ws' && streamMode === 'ws'
                      ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                      : liveMode === 'ws'
                      ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                      : 'text-slate-400 hover:text-white light:hover:text-slate-900 border border-transparent'
                  }`}
                  title={
                    liveMode === 'ws' && streamMode === 'polling'
                      ? 'WebSocket unavailable right now — automatically using Auto 5s fallback'
                      : 'Stream real-time ticks via WebSocket (auto-falls back to Auto 5s if unavailable)'
                  }
                >
                  {liveMode === 'ws' && streamMode === 'polling' ? 'WS → 5s' : 'Live WS'}
                </button>
                <button
                  type="button"
                  onClick={() => setLiveMode('polling')}
                  className={`px-2 py-1 rounded-lg transition-colors cursor-pointer ${
                    liveMode === 'polling'
                      ? 'bg-blue-600/20 text-blue-400 border border-blue-500/40'
                      : 'text-slate-400 hover:text-white light:hover:text-slate-900 border border-transparent'
                  }`}
                  title="Pause WebSocket and refresh live LTP every 5 seconds via API"
                >
                  Auto 5s
                </button>
                <button
                  type="button"
                  onClick={() => setLiveMode('paused')}
                  className={`px-2 py-1 rounded-lg transition-colors cursor-pointer ${
                    liveMode === 'paused'
                      ? 'bg-slate-700/60 light:bg-slate-200 text-slate-200 light:text-slate-900 border border-slate-600/50'
                      : 'text-slate-400 hover:text-white light:hover:text-slate-900 border border-transparent'
                  }`}
                  title="Pause automatic live price updates"
                >
                  Pause
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={refreshLivePnl}
              disabled={liveLoading}
              className="p-2 rounded-xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 text-slate-300 light:text-slate-700 hover:text-white light:hover:text-slate-900 hover:border-blue-500/40 transition-colors cursor-pointer disabled:opacity-50"
              title="Refresh Live LTP now"
            >
              <RotateCw className={`w-3.5 h-3.5 ${liveLoading ? 'animate-spin text-blue-400' : ''}`} />
            </button>
          </div>
        )}
      </div>

      {/* 1. Main Statistics Cards (6 Horizontal Cards) */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        {/* Card 1: Total Trades */}
        <div className="p-4 rounded-2xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-slate-400 font-medium">Total Trades</span>
            <div className="w-7 h-7 rounded-lg bg-blue-500/10 text-blue-400 flex items-center justify-center">
              <FileText className="w-4 h-4" />
            </div>
          </div>
          <div>
            <span className="text-xl font-bold text-white light:text-slate-900 font-mono-numbers block">
              {stats.total_trades}
            </span>
            <span className="text-[10px] text-slate-500 font-medium block mt-0.5">
              All logged trades
            </span>
          </div>
        </div>

        {/* Card 2: Net P&L */}
        <div className="p-4 rounded-2xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-slate-400 font-medium flex items-center gap-1.5">
              <span>Net P&L</span>
              {hasLiveMtm && (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" title="Live real-time Net P&L" />
              )}
            </span>
            <div
              className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors ${
                stats.total_trades > 0
                  ? liveStats.net_pnl >= 0
                    ? 'bg-emerald-500/10 text-emerald-400'
                    : 'bg-rose-500/10 text-rose-400'
                  : 'bg-slate-500/10 text-slate-400'
              }`}
            >
              <IndianRupee className="w-4 h-4" />
            </div>
          </div>
          <div>
            <span
              className={`text-xl font-black font-mono-numbers block transition-colors ${
                stats.total_trades > 0
                  ? liveStats.net_pnl >= 0
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                  : 'text-white light:text-slate-900'
              }`}
              title={hasLiveMtm ? `Exact Live Net P&L: ${liveStats.net_pnl >= 0 ? '+' : ''}${formatINR(liveStats.net_pnl, true)}` : undefined}
            >
              {stats.total_trades > 0 && liveStats.net_pnl > 0 ? '+' : ''}
              {formatINR(liveStats.net_pnl)}
            </span>
            <span className={`text-[10px] font-semibold flex items-center gap-0.5 mt-0.5 ${stats.total_trades > 0 ? (liveStats.net_pnl >= 0 ? 'text-emerald-400' : 'text-rose-400') : 'text-slate-500 font-normal'}`}>
              {stats.total_trades > 0 ? (
                hasLiveMtm ? (
                  <span className="truncate">
                    Live MTM: {liveSummary.total_unrealized_pnl >= 0 ? '+' : ''}{formatINR(liveSummary.total_unrealized_pnl)}
                  </span>
                ) : (
                  <>
                    {liveStats.net_pnl >= 0 ? <TrendingUp className="w-3 h-3 inline" /> : <TrendingDown className="w-3 h-3 inline" />}
                    {liveStats.net_pnl >= 0 ? 'Net Profit' : 'Net Loss'}
                  </>
                )
              ) : (
                'No trades yet'
              )}
            </span>
          </div>
        </div>

        {/* Card 3: Gross Profit */}
        <div className="p-4 rounded-2xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-slate-400 font-medium">Gross Profit</span>
            <div
              className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors ${
                stats.total_trades > 0 && liveStats.gross_profit > 0
                  ? 'bg-emerald-500/10 text-emerald-400'
                  : 'bg-slate-500/10 text-slate-400'
              }`}
            >
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          <div>
            <span
              className={`text-xl font-black font-mono-numbers block transition-colors ${
                stats.total_trades > 0 && liveStats.gross_profit > 0
                  ? 'text-emerald-400'
                  : 'text-white light:text-slate-900'
              }`}
              title={hasLiveMtm ? `Exact Gross Profit: +${formatINR(liveStats.gross_profit, true)}` : undefined}
            >
              {stats.total_trades > 0 && liveStats.gross_profit > 0 ? '+' : ''}
              {formatINR(liveStats.gross_profit)}
            </span>
            <span className={`text-[10px] font-medium block mt-0.5 ${stats.total_trades > 0 && liveStats.gross_profit > 0 ? 'text-emerald-400' : 'text-slate-500'}`}>
              {stats.total_trades > 0 && liveStats.gross_profit > 0 ? (hasLiveMtm ? 'Incl. live MTM' : 'Gross earnings') : 'No profit yet'}
            </span>
          </div>
        </div>

        {/* Card 4: Gross Loss */}
        <div className="p-4 rounded-2xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-slate-400 font-medium">Gross Loss</span>
            <div
              className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors ${
                stats.total_trades > 0 && liveStats.gross_loss > 0
                  ? 'bg-rose-500/10 text-rose-400'
                  : 'bg-slate-500/10 text-slate-400'
              }`}
            >
              <TrendingDown className="w-4 h-4" />
            </div>
          </div>
          <div>
            <span
              className={`text-xl font-black font-mono-numbers block transition-colors ${
                stats.total_trades > 0 && liveStats.gross_loss > 0
                  ? 'text-rose-400'
                  : 'text-white light:text-slate-900'
              }`}
            >
              {stats.total_trades > 0 && liveStats.gross_loss > 0 ? `-${formatINR(Math.abs(liveStats.gross_loss))}` : formatINR(liveStats.gross_loss)}
            </span>
            <span className={`text-[10px] font-medium block mt-0.5 ${stats.total_trades > 0 && liveStats.gross_loss > 0 ? 'text-rose-400' : 'text-slate-500'}`}>
              {stats.total_trades > 0 && liveStats.gross_loss > 0 ? (hasLiveMtm ? 'Incl. live MTM' : 'Gross losses') : 'No losses yet'}
            </span>
          </div>
        </div>

        {/* Card 5: Total Charges */}
        <div className="p-4 rounded-2xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-slate-400 font-medium">Total Charges</span>
            <div className="w-7 h-7 rounded-lg bg-cyan-500/10 text-cyan-400 flex items-center justify-center">
              <Database className="w-4 h-4" />
            </div>
          </div>
          <div>
            <span
              className="text-xl font-bold text-white light:text-slate-900 font-mono-numbers block"
              title={`Exact Total Charges: ${formatINR(stats.total_charges, true)}`}
            >
              {formatINR(stats.total_charges)}
            </span>
            <span className="text-[10px] text-slate-500 font-medium block mt-0.5">
              Brokerage & taxes
            </span>
          </div>
        </div>

        {/* Card 6: Win Rate */}
        <div className="p-4 rounded-2xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-slate-400 font-medium">Win Rate</span>
            <div className="w-7 h-7 rounded-lg bg-amber-500/10 text-amber-400 flex items-center justify-center">
              <Trophy className="w-4 h-4" />
            </div>
          </div>
          <div>
            <span className="text-xl font-bold text-white light:text-slate-900 font-mono-numbers block">
              {stats.win_rate}%
            </span>
            <span className="text-[10px] font-semibold text-slate-400 block mt-0.5">
              Performance Index
            </span>
          </div>
        </div>
      </div>

      {/* 2. Filters & Action Toolbar Card */}
      <div className="p-4 rounded-3xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm space-y-3.5">
        {/* Row 1: Filter Dropdowns */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
          {/* Date Range Selector (Interactive Popover) */}
          <div className="relative" ref={datePickerRef}>
            <label className="block text-slate-400 text-[11px] mb-1 font-medium">Date Range</label>
            <button
              type="button"
              onClick={() => {
                setLocalFrom(customFrom || fromDate || '');
                setLocalTo(customTo || toDate || '');
                setShowDatePicker(!showDatePicker);
              }}
              className="w-full px-3 py-2 h-[38px] rounded-xl bg-[#0e1626] light:bg-slate-50 border border-[#1e293b] light:border-slate-200 hover:border-blue-500 light:hover:border-blue-500 text-xs text-white light:text-slate-900 cursor-pointer focus:outline-none flex items-center justify-between gap-2 transition-colors shadow-sm text-left"
            >
              <span className="truncate font-medium">{dateRangeDisplay || 'All Time'}</span>
              <Calendar className="w-3.5 h-3.5 text-blue-400 shrink-0" />
            </button>

            {/* Date Picker Popover */}
            {showDatePicker && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setShowDatePicker(false)}
                />
                <div className="absolute left-0 top-full mt-1.5 w-72 sm:w-80 p-3.5 rounded-2xl bg-[#0e1626] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-2xl z-50 animate-fadeIn space-y-3">
                  <div className="flex items-center justify-between border-b border-[#1e293b] light:border-slate-200 pb-2">
                    <span className="text-xs font-bold text-white light:text-slate-900">Select Date Range</span>
                    <button
                      type="button"
                      onClick={() => setShowDatePicker(false)}
                      className="p-1 rounded-lg text-slate-400 hover:text-white light:hover:text-slate-900"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Presets */}
                  <div className="grid grid-cols-2 gap-1.5">
                    {[
                      { key: 'this_month', label: 'This Month' },
                      { key: 'last_month', label: 'Last Month' },
                      { key: 'today', label: 'Today' },
                      { key: 'yesterday', label: 'Yesterday' },
                      { key: 'tomorrow', label: 'Next Working Day' },
                      { key: 'this_week', label: 'This Week' },
                      ...getMonthWeekRanges().map((w, idx) => ({
                        key: w.key,
                        label: `${idx + 1}w (${w.label})`,
                      })),
                      { key: 'this_year', label: 'This Year' },
                      { key: 'all', label: 'All Time' },
                    ].map((preset) => (
                      <button
                        key={preset.key}
                        type="button"
                        onClick={() => {
                          updateFilter(preset.key);
                          setShowDatePicker(false);
                          setPage(1);
                        }}
                        className={`px-2.5 py-1.5 rounded-lg text-left text-xs font-medium transition-colors cursor-pointer ${
                          filter === preset.key
                            ? 'bg-blue-600 text-white font-semibold shadow-sm'
                            : 'bg-[#162033] light:bg-slate-100 text-slate-300 light:text-slate-700 hover:bg-[#1f2d47] light:hover:bg-slate-200'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  {/* Custom Range Picker */}
                  <div className="pt-2 border-t border-[#1e293b] light:border-slate-200 space-y-2">
                    <span className="text-[11px] font-semibold text-slate-400 block">Custom Date Range</span>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] text-slate-400 block mb-0.5">From</label>
                        <input
                          type="date"
                          value={localFrom}
                          onChange={(e) => setLocalFrom(e.target.value)}
                          onClick={(e) => { try { e.target.showPicker?.(); } catch {} }}
                          className="w-full px-2 py-1 rounded-lg bg-[#162033] light:bg-slate-100 border border-[#1e293b] light:border-slate-300 text-[11px] text-white light:text-slate-900 focus:outline-none focus:border-blue-500 cursor-pointer"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-400 block mb-0.5">To</label>
                        <input
                          type="date"
                          value={localTo}
                          onChange={(e) => setLocalTo(e.target.value)}
                          onClick={(e) => { try { e.target.showPicker?.(); } catch {} }}
                          className="w-full px-2 py-1 rounded-lg bg-[#162033] light:bg-slate-100 border border-[#1e293b] light:border-slate-300 text-[11px] text-white light:text-slate-900 focus:outline-none focus:border-blue-500 cursor-pointer"
                        />
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!localFrom || !localTo}
                      onClick={() => {
                        if (localFrom && localTo) {
                          updateCustomDates(localFrom, localTo);
                          setShowDatePicker(false);
                          setPage(1);
                        }
                      }}
                      className="w-full py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      Apply Custom Range
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Index Selector */}
          <div>
            <label className="block text-slate-400 text-[11px] mb-1">Index</label>
            <select
              value={selectedIndex}
              onChange={(e) => {
                setSelectedIndex(e.target.value);
                setPage(1);
              }}
              className="w-full px-3 py-2 rounded-xl bg-[#0e1626] light:bg-slate-50 border border-[#1e293b] light:border-slate-200 text-xs text-white light:text-slate-900 focus:outline-none"
            >
              <option value="ALL">All Indices</option>
              {Object.keys(lotSizes)
                .filter((idx) => {
                  if (idx === 'BANK NIFTY') return false;
                  if (tradeIndices && tradeIndices.length > 0) {
                    return tradeIndices.some((opt) => opt.option_value === idx);
                  }
                  return true;
                })
                .map((idx) => (
                  <option key={idx} value={idx}>
                    {idx === 'BANKNIFTY' ? 'BANK NIFTY' : idx}
                  </option>
                ))}
            </select>
          </div>

          {/* Trading Type Selector */}
          <div>
            <label className="block text-slate-400 text-[11px] mb-1">Trading Type</label>
            <select
              value={selectedTradingType}
              onChange={(e) => {
                setSelectedTradingType(e.target.value);
                setPage(1);
              }}
              className="w-full px-3 py-2 rounded-xl bg-[#0e1626] light:bg-slate-50 border border-[#1e293b] light:border-slate-200 text-xs text-white light:text-slate-900 focus:outline-none"
            >
              <option value="ALL">All Types</option>
              {tradeTradingTypes && tradeTradingTypes.length > 0 ? (
                tradeTradingTypes.map((opt) => (
                  <option key={opt.option_value} value={opt.option_value}>
                    {opt.option_label}
                  </option>
                ))
              ) : (
                <>
                  <option value="Intraday">Intraday</option>
                  <option value="BTST">BTST</option>
                  <option value="Overnight">Overnight</option>
                </>
              )}
            </select>
          </div>

          {/* Option Type Selector */}
          <div>
            <label className="block text-slate-400 text-[11px] mb-1">Option Type</label>
            <select
              value={selectedOption}
              onChange={(e) => {
                setSelectedOption(e.target.value);
                setPage(1);
              }}
              className="w-full px-3 py-2 rounded-xl bg-[#0e1626] light:bg-slate-50 border border-[#1e293b] light:border-slate-200 text-xs text-white light:text-slate-900 focus:outline-none"
            >
              <option value="ALL">All Options</option>
              {tradeOptionTypes && tradeOptionTypes.length > 0 ? (
                tradeOptionTypes.map((opt) => (
                  <option key={opt.option_value} value={opt.option_value}>
                    {opt.option_label}
                  </option>
                ))
              ) : (
                <>
                  <option value="CE">CE (Calls)</option>
                  <option value="PE">PE (Puts)</option>
                  <option value="Both">Both (Spreads)</option>
                </>
              )}
            </select>
          </div>

          {/* Strategy Selector */}
          <div>
            <label className="block text-slate-400 text-[11px] mb-1">Strategy</label>
            <select
              value={selectedStrategy}
              onChange={(e) => {
                setSelectedStrategy(e.target.value);
                setPage(1);
              }}
              className="w-full px-3 py-2 rounded-xl bg-[#0e1626] light:bg-slate-50 border border-[#1e293b] light:border-slate-200 text-xs text-white light:text-slate-900 focus:outline-none"
            >
              <option value="ALL">All Strategies</option>
              {tradeStrategies && tradeStrategies.length > 0 ? (
                tradeStrategies.map((opt) => (
                  <option key={opt.option_value} value={opt.option_value}>
                    {opt.option_label}
                  </option>
                ))
              ) : (
                <>
                  <option value="Long Straddle">Long Straddle</option>
                  <option value="Long Strangle">Long Strangle</option>
                  <option value="Directional CE">Directional CE</option>
                  <option value="Directional PE">Directional PE</option>
                  <option value="Bull Call Spread">Bull Call Spread</option>
                  <option value="Bear Put Spread">Bear Put Spread</option>
                  <option value="Iron Condor">Iron Condor</option>
                  <option value="Short Straddle">Short Straddle</option>
                  <option value="Short Strangle">Short Strangle</option>
                </>
              )}
            </select>
          </div>
        </div>

        {/* Row 2: Search Input, Sort Selector & Action Buttons */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-1">
          {/* Search Box & Sort */}
          <div className="flex items-center gap-2 w-full sm:w-auto flex-1">
            <form onSubmit={handleSearchSubmit} className="relative w-full sm:max-w-xs">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search trades..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-[#0e1626] light:bg-slate-50 border border-[#1e293b] light:border-slate-200 text-xs text-white light:text-slate-900 focus:outline-none focus:border-blue-500 transition-colors"
              />
            </form>

            <select
              value={`${sortBy}_${sortOrder}`}
              onChange={(e) => {
                const [sb, so] = e.target.value.split('_');
                setSortBy(sb);
                setSortOrder(so);
                setPage(1);
              }}
              className="px-3 py-2 rounded-xl bg-[#0e1626] light:bg-slate-50 border border-[#1e293b] light:border-slate-200 text-xs text-white light:text-slate-900 focus:outline-none shrink-0"
              title="Sort Order"
            >
              <option value="trade_date_desc">Date (Newest to Oldest)</option>
              <option value="trade_date_asc">Date (Oldest to Newest)</option>
              <option value="id_desc">Entry Time (Newest First)</option>
              <option value="net_pnl_desc">Net P&L (Highest First)</option>
              <option value="net_pnl_asc">Net P&L (Lowest First)</option>
            </select>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
            <button
              onClick={() => navigate('/add-trade')}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs flex items-center gap-1.5 shadow-md shadow-blue-600/30 transition-all whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Trade</span>
            </button>

            <button
              type="button"
              onClick={handleAutoSyncZerodha}
              disabled={syncingZerodha}
              className="px-3.5 py-2 rounded-xl bg-orange-600/15 hover:bg-orange-600/25 border border-orange-500/30 text-orange-400 hover:text-orange-300 text-xs font-semibold flex items-center gap-1.5 transition-all whitespace-nowrap cursor-pointer shadow-sm shadow-orange-500/10 disabled:opacity-50"
              title="Auto-fetch today's executed orders from Zerodha Kite and import unadded orders into All Trades"
            >
              <KiteIcon className={`w-3.5 h-3.5 ${syncingZerodha ? 'animate-spin' : ''}`} />
              <span>{syncingZerodha ? 'Syncing...' : 'Sync Zerodha'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowImageOrderModal(true)}
              className="px-3.5 py-2 rounded-xl bg-[#0e1626] light:bg-slate-100 border border-cyan-500/30 text-cyan-400 hover:text-cyan-300 hover:bg-cyan-600/10 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer shadow-sm"
              title="Import executed orders from order book screenshot (Zerodha Kite, Groww, etc.)"
            >
              <Camera className="w-3.5 h-3.5 text-cyan-400" />
              <span>Image Orders</span>
            </button>

            <button
              type="button"
              onClick={() => setShowOptionChainModal(true)}
              className="px-3.5 py-2 rounded-xl bg-[#0e1626] light:bg-slate-100 border border-indigo-500/30 text-indigo-400 hover:text-indigo-300 hover:bg-indigo-600/10 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer shadow-sm"
              title="Live NSE & BSE Option Chain"
            >
              <Layers className="w-3.5 h-3.5 text-indigo-400" />
              <span>Option Chain</span>
            </button>

            <button
              type="button"
              onClick={() => setShowBulkImportModal(true)}
              className="px-3.5 py-2 rounded-xl bg-[#0e1626] light:bg-slate-100 border border-blue-500/30 text-blue-400 hover:text-blue-300 hover:bg-blue-600/10 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
              title="Bulk Import trades from Zerodha, Kotak Neo, or Custom Excel"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Bulk Import</span>
            </button>

            {/* Export Button - Opens Export Modal */}
            <button
              type="button"
              onClick={() => setShowExportModal(true)}
              className="px-3.5 py-2 rounded-xl bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] light:border-slate-200 text-slate-300 light:text-slate-700 hover:text-white light:hover:text-slate-900 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-blue-400" />
              <span>Export</span>
            </button>

            
          </div>
        </div>
      </div>

      {/* 3. Main Trades Table with Drawer (Grid 12-col) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Table Container (takes 8 cols if drawer is active, or full 12 cols) */}
        <div className={selectedTrade ? 'lg:col-span-8 space-y-4' : 'lg:col-span-12 space-y-4'}>
          {/* Status Filter Tabs */}
          <div className="flex items-center gap-2 border-b border-[#1e293b] light:border-slate-200 pb-2">
            {[
              { id: 'ALL', label: 'All Trades' },
              { id: 'OPEN_OR_PARTIAL', label: 'Open Positions' },
              { id: 'CLOSED', label: 'Closed Trades' },
            ].map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setStatusFilter(tab.id);
                    setPage(1);
                  }}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-all flex items-center gap-2 ${
                    active
                      ? tab.id === 'OPEN_OR_PARTIAL'
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-sm'
                        : 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-white light:hover:text-slate-900 hover:bg-[#121b2d] light:hover:bg-slate-100'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.id === 'OPEN_OR_PARTIAL' && (
                    <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                  )}
                </button>
              );
            })}
          </div>

          {/* Bulk Selection Action Bar */}
          {selectedRowIds.size > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 bg-[#121b2d] light:bg-slate-100 border border-blue-500/30 light:border-blue-200 rounded-2xl shadow-sm animate-fadeIn">
              {/* Left: Count, Net P&L Badge, and Pagination Links */}
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex items-center gap-2">
                  <span className="flex items-center justify-center min-w-[22px] h-[22px] px-1.5 rounded-lg bg-blue-600 text-white font-bold text-xs shadow-sm">
                    {selectedRowIds.size}
                  </span>
                  <span className="text-xs font-bold text-white light:text-slate-900 whitespace-nowrap">
                    {selectedRowIds.size === 1 ? '1 trade selected' : `${selectedRowIds.size} trades selected`}
                  </span>
                </div>

                {/* Total Premium Pill */}
                <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-mono font-bold border border-purple-500/30 bg-purple-500/10 text-purple-400 light:bg-purple-50 light:text-purple-700 light:border-purple-200 transition-colors">
                  <span className="text-[10px] font-sans font-medium text-slate-400 light:text-slate-500 uppercase tracking-wider">
                    Total Prem:
                  </span>
                  <span>
                    {formatINR(selectedTotalPremium, Math.abs(selectedTotalPremium % 1) > 0.001)}
                  </span>
                </div>

                {/* Total Investment Pill */}
                <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-mono font-bold border border-cyan-500/30 bg-cyan-500/10 text-cyan-400 light:bg-cyan-50 light:text-cyan-700 light:border-cyan-200 transition-colors">
                  <span className="text-[10px] font-sans font-medium text-slate-400 light:text-slate-500 uppercase tracking-wider">
                    Total Inv:
                  </span>
                  <span>
                    {formatINR(selectedTotalInvestment, Math.abs(selectedTotalInvestment % 1) > 0.001)}
                  </span>
                </div>

                {/* Net P&L Pill */}
                <div
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-mono font-bold border transition-colors ${
                    selectedTotalNetPnl > 0
                      ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                      : selectedTotalNetPnl < 0
                      ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                      : 'bg-slate-800/50 text-slate-300 border-slate-700'
                  }`}
                >
                  <span className="text-[10px] font-sans font-medium text-slate-400 uppercase tracking-wider">
                    Net P&L:
                  </span>
                  <span>
                    {selectedTotalNetPnl > 0 ? '+' : ''}
                    {formatINR(selectedTotalNetPnl, Math.abs(selectedTotalNetPnl % 1) > 0.001)}
                  </span>
                </div>

                {/* Secondary pagination context & links */}
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 light:text-slate-500">
                  <span>
                    (Page {pagination.current_page || page}: {selectedOnCurrentPageCount} of {trades.length})
                  </span>
                  {!isAllOnPageSelected && trades.length > 0 && (
                    <>
                      <span className="text-slate-600">•</span>
                      <button
                        type="button"
                        onClick={toggleSelectAllCurrentPage}
                        className="text-blue-400 hover:text-blue-300 light:text-blue-600 hover:underline cursor-pointer font-medium"
                      >
                        Select all {trades.length} on page
                      </button>
                    </>
                  )}
                  {selectedRowIds.size < pagination.total && (
                    <>
                      <span className="text-slate-600">•</span>
                      <button
                        type="button"
                        disabled={loadingAllIds}
                        onClick={handleSelectAllAcrossPages}
                        className="text-blue-400 hover:text-blue-300 light:text-blue-600 hover:underline cursor-pointer flex items-center gap-1 font-medium disabled:opacity-50"
                      >
                        {loadingAllIds && <RotateCw className="w-2.5 h-2.5 animate-spin inline" />}
                        Select all {pagination.total} across all pages
                      </button>
                    </>
                  )}
                  {selectedRowIds.size >= pagination.total && pagination.total > trades.length && (
                    <>
                      <span className="text-slate-600">•</span>
                      <span className="text-emerald-400 light:text-emerald-600 font-medium">
                        All {pagination.total} across all pages selected
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* Right: Actions */}
              <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                <button
                  type="button"
                  onClick={() => setSelectedRowIds(new Set())}
                  className="px-3 py-1.5 rounded-xl text-xs font-medium text-slate-400 hover:text-white light:text-slate-600 hover:bg-[#18233a] light:hover:bg-slate-200 transition-colors cursor-pointer whitespace-nowrap"
                >
                  Clear Selection
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenInStrategyBuilder()}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white shadow-md shadow-blue-600/30 transition-all hover:scale-[1.02] active:scale-95 cursor-pointer whitespace-nowrap"
                  title="Analyze selected trades in Strategy Builder"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Strategy Builder ({selectedRowIds.size})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowBulkDeleteModal(true)}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white shadow-md shadow-rose-600/25 transition-all hover:scale-[1.02] active:scale-95 cursor-pointer whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete ({selectedRowIds.size})</span>
                </button>
              </div>
            </div>
          )}

          <div
            className="rounded-3xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-sm overflow-hidden flex flex-col justify-between"
            style={{ minHeight: `${Math.max(635, (perPage <= 10 ? 10 : perPage) * 65 + 75)}px` }}
          >
            <div className="overflow-x-auto flex-1 flex flex-col">
              <table className="w-full text-left text-xs whitespace-nowrap">
                <thead className="bg-[#0e1626]/60 light:bg-slate-50 border-b border-[#1e293b] light:border-slate-200 text-slate-400 uppercase text-[10px] tracking-wider font-semibold">
                  <tr>
                    <th className="py-3 px-3.5 w-6">
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        checked={isAllOnPageSelected}
                        onChange={toggleSelectAllCurrentPage}
                        className="rounded bg-[#0e1626] border-[#1e293b] text-blue-600 focus:ring-0 cursor-pointer"
                        title={isAllOnPageSelected ? "Deselect all on this page" : "Select all on this page"}
                      />
                    </th>
                    <th
                      onClick={() => handleSort('trade_date')}
                      className="py-3 px-3 cursor-pointer select-none hover:text-white light:hover:text-slate-900 transition-colors"
                      title="Sort by Date"
                    >
                      <div className="flex items-center gap-1">
                        <span>Date</span>
                        {sortBy === 'trade_date' ? (
                          sortOrder === 'asc' ? <ChevronUp className="w-3 h-3 text-blue-400" /> : <ChevronDown className="w-3 h-3 text-blue-400" />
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
                        {sortBy === 'strike_price' && (
                          sortOrder === 'asc' ? <ChevronUp className="w-3 h-3 text-blue-400" /> : <ChevronDown className="w-3 h-3 text-blue-400" />
                        )}
                      </div>
                    </th>
                    <th className="py-3 px-2">Expiry</th>
                    <th className="py-3 px-2 text-right">Lots</th>
                    <th className="py-3 px-2 text-right">Entry</th>
                    <th className="py-3 px-2 text-right">Exit / LTP</th>
                    <th
                      onClick={() => handleSort('gross_profit')}
                      className="py-3 px-3 text-right cursor-pointer select-none hover:text-white light:hover:text-slate-900 transition-colors"
                      title="Sort by Gross P/L"
                    >
                      <div className="flex items-center justify-end gap-1">
                        <span>Gross P/L</span>
                        {sortBy === 'gross_profit' && (
                          sortOrder === 'asc' ? <ChevronUp className="w-3 h-3 text-blue-400" /> : <ChevronDown className="w-3 h-3 text-blue-400" />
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
                        {sortBy === 'net_pnl' ? (
                          sortOrder === 'asc' ? <ChevronUp className="w-3 h-3 text-blue-400" /> : <ChevronDown className="w-3 h-3 text-blue-400" />
                        ) : (
                          <ArrowUpDown className="w-2.5 h-2.5 text-slate-500 opacity-60" />
                        )}
                      </div>
                    </th>
                    <th className="py-3 px-3">Strategy</th>
                    <th className="py-3 px-3 text-center">
                      {selectedRowIds.size > 0 ? (
                        <button
                          type="button"
                          onClick={() => setShowBulkDeleteModal(true)}
                          title={`Delete ${selectedRowIds.size} selected trades`}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/20 text-rose-400 hover:bg-rose-500/30 border border-rose-500/40 text-[10px] font-semibold transition-colors"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Delete ({selectedRowIds.size})</span>
                        </button>
                      ) : (
                        <span>Actions</span>
                      )}
                    </th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-[#1e293b]/60 light:divide-slate-100">
                  {loading ? (
                    <tr>
                      <td colSpan="16" className="py-24 text-center text-slate-400">
                        <div className="flex items-center justify-center gap-2">
                          <span className="w-4 h-4 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
                          <span>Loading trades...</span>
                        </div>
                      </td>
                    </tr>
                  ) : trades.length === 0 ? (
                    <tr>
                      <td colSpan="16" className="py-24 text-center text-slate-400">
                        No trades found matching current filters.
                      </td>
                    </tr>
                  ) : (
                    trades.map((trade) => {
                      const netVal = parseFloat(trade.net_pnl);
                      const grossPnl = parseFloat(trade.gross_profit) - parseFloat(trade.gross_loss);
                      const isSelected = selectedTrade?.id === trade.id;
                      const tLegs = getLegPrices(trade);
                      const isOpen = trade.status === 'OPEN';
                      const isPartial = trade.status === 'PARTIALLY_CLOSED';
                      const isExpanded = expandedTradeIds.has(trade.id);
                      const hasMultipleOrders = trade.orders && trade.orders.length > 1;
                      const liveQuote = (isOpen || isPartial)
                        ? (livePositions[trade.id] || livePositions[String(trade.id)] || null)
                        : null;
                      const displayGrossPnl = liveQuote ? parseFloat(liveQuote.live_gross_pnl) : grossPnl;
                      const displayNetPnl = liveQuote ? parseFloat(liveQuote.live_net_pnl) : netVal;
                      const chargesVal = parseFloat(trade.total_charges) || 0;
                      const useLiveDecimals = Boolean(liveQuote) && (
                        Math.abs(displayGrossPnl % 1) > 0.001 ||
                        Math.abs(chargesVal % 1) > 0.001 ||
                        Math.abs(displayNetPnl % 1) > 0.001
                      );
                      const displayNetPct = liveQuote ? (liveQuote.net_pnl_pct ?? liveQuote.pnl_pct) : null;

                      return (
                        <React.Fragment key={trade.id}>
                          <tr
                            onClick={() => setSelectedTrade(trade)}
                            className={`cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-blue-600/10 light:bg-blue-50/60'
                                : 'hover:bg-[#162033]/60 light:hover:bg-slate-50'
                            }`}
                          >
                            <td className="py-2.5 px-3.5" onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                checked={selectedRowIds.has(trade.id)}
                                onChange={(e) => toggleSelectRow(trade.id, e)}
                                className="rounded bg-[#0e1626] border-[#1e293b] text-blue-600 focus:ring-0 cursor-pointer"
                              />
                            </td>
                            <td className="py-2.5 px-3 text-slate-300 light:text-slate-700 font-sans">
                              <div className="flex items-center gap-1.5">
                                {hasMultipleOrders ? (
                                  <button
                                    type="button"
                                    onClick={(e) => toggleExpandTrade(trade.id, e)}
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
                                  title={getDayOfWeek(trade.trade_date)}
                                >
                                  <span>{formatDate(trade.trade_date)}</span>
                                  {getDayOfWeek(trade.trade_date) ? (
                                    <span className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1 px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-white text-[10px] font-semibold shadow-xl whitespace-nowrap opacity-0 group-hover/day:opacity-100 transition-opacity z-50">
                                      {getDayOfWeek(trade.trade_date)}
                                    </span>
                                  ) : null}
                                </span>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 font-semibold text-white light:text-slate-900">
                              {trade.index_name}
                            </td>
                            <td className="py-2.5 px-2 text-slate-400 text-[11px]">
                              {trade.trading_type}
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
                                    ? `PARTIAL (${trade.open_quantity})`
                                    : trade.status || 'CLOSED'}
                                </span>
                                {hasMultipleOrders && (
                                  <button
                                    type="button"
                                    onClick={(e) => toggleExpandTrade(trade.id, e)}
                                    className="text-[9px] font-mono-numbers px-1 py-0.5 rounded bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 border border-blue-500/20 flex items-center gap-0.5 mt-0.5 transition-colors"
                                    title="Click to view partial orders executed inline"
                                  >
                                    <span>{trade.orders.length} Orders</span>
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
                                  trade.option_type === 'CE'
                                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                    : trade.option_type === 'PE'
                                    ? 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
                                    : 'bg-blue-500/10 text-blue-400 border border-blue-500/20'
                                }`}
                              >
                                {trade.option_type}
                              </span>
                            </td>
                            <td className="py-2.5 px-2 font-mono-numbers text-slate-300 light:text-slate-700">
                              {trade.strike_price ? Math.round(trade.strike_price) : '-'}
                            </td>
                            <td className="py-2.5 px-2 text-slate-400 text-[11px]">
                              {trade.expiry_date ? (
                                <span
                                  className="relative group/exp inline-block cursor-help hover:text-blue-400 transition-colors"
                                  title={getDayOfWeek(trade.expiry_date)}
                                >
                                  <span>{formatDate(trade.expiry_date)}</span>
                                  {getDayOfWeek(trade.expiry_date) ? (
                                    <span className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1 px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-white text-[10px] font-semibold shadow-xl whitespace-nowrap opacity-0 group-hover/exp:opacity-100 transition-opacity z-50">
                                      {getDayOfWeek(trade.expiry_date)}
                                    </span>
                                  ) : null}
                                </span>
                              ) : '-'}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono-numbers text-slate-300 light:text-slate-700">
                              {trade.lots}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono-numbers text-slate-300 light:text-slate-700">
                              <div>{trade.entry_premium ? parseFloat(trade.entry_premium).toFixed(2) : '-'}</div>
                              {trade.option_type === 'Both' && (tLegs.ceEntry != null || tLegs.peEntry != null) && (
                                <div className="text-[9px] font-normal flex items-center justify-end gap-1 mt-0.5 whitespace-nowrap">
                                  <span className="text-emerald-400 font-semibold">C:{tLegs.ceEntry != null ? Math.round(tLegs.ceEntry * 100) / 100 : '-'}</span>
                                  <span className="text-rose-400 font-semibold">P:{tLegs.peEntry != null ? Math.round(tLegs.peEntry * 100) / 100 : '-'}</span>
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono-numbers text-slate-300 light:text-slate-700">
                              {isOpen ? (
                                liveQuote ? (
                                  <div title={`Live LTP (${liveQuote.source === 'zerodha_ws' ? 'Zerodha WebSocket' : liveQuote.source === 'zerodha_kite' ? 'Zerodha Kite' : 'NSE Option Chain'})`}>
                                    <div className="flex items-center justify-end gap-1">
                                      <span className="font-semibold text-white light:text-slate-900">
                                        {parseFloat(liveQuote.ltp).toFixed(2)}
                                      </span>
                                      <span className="text-[8.5px] font-bold px-1 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 leading-none">
                                        LTP
                                      </span>
                                    </div>
                                    {trade.option_type === 'Both' && (liveQuote.ce_ltp != null || liveQuote.pe_ltp != null) && (
                                      <div className="text-[9px] font-normal flex items-center justify-end gap-1 mt-0.5 whitespace-nowrap">
                                        <span className="text-emerald-400 font-semibold">C:{liveQuote.ce_ltp ?? '-'}</span>
                                        <span className="text-rose-400 font-semibold">P:{liveQuote.pe_ltp ?? '-'}</span>
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-amber-400 font-semibold text-[11px]">Open</span>
                                )
                              ) : (
                                <>
                                  <div>{trade.exit_premium ? parseFloat(trade.exit_premium).toFixed(2) : '-'}</div>
                                  {isPartial && (
                                    liveQuote ? (
                                      <div className="text-[9px] text-emerald-400 font-semibold">
                                        LTP: {parseFloat(liveQuote.ltp).toFixed(2)}
                                      </div>
                                    ) : (
                                      <div className="text-[9px] text-amber-400 font-normal">partial</div>
                                    )
                                  )}
                                  {trade.option_type === 'Both' && (tLegs.ceExit != null || tLegs.peExit != null) && (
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
                                isOpen && !liveQuote
                                  ? 'text-slate-500'
                                  : displayGrossPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                              title={liveQuote ? `Live Gross MTM: ${displayGrossPnl >= 0 ? '+' : ''}${formatINR(displayGrossPnl, true)}` : undefined}
                            >
                              {isOpen && !liveQuote ? (
                                '₹0.00'
                              ) : (
                                <div>
                                  <span>{displayGrossPnl >= 0 ? '+' : ''}{formatINR(displayGrossPnl, useLiveDecimals)}</span>
                                  {liveQuote && (
                                    <div className="text-[9px] text-slate-400 font-normal leading-tight">
                                      {isOpen ? 'MTM' : 'Realized+MTM'}
                                    </div>
                                  )}
                                </div>
                              )}
                            </td>
                            <td
                              className="py-2.5 px-2 text-right font-mono-numbers text-slate-400"
                              title={`Exact Charges: ${formatINR(chargesVal, true)}`}
                            >
                              {formatINR(chargesVal, useLiveDecimals)}
                            </td>
                            <td
                              className={`py-2.5 px-3 text-right font-mono-numbers font-bold ${
                                isOpen && !liveQuote
                                  ? 'text-amber-400'
                                  : displayNetPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                              title={liveQuote ? `Live Net P&L: ${displayNetPnl >= 0 ? '+' : ''}${formatINR(displayNetPnl, true)} | LTP move: ${liveQuote.pnl_pct >= 0 ? '+' : ''}${liveQuote.pnl_pct}%` : undefined}
                            >
                              {isOpen && !liveQuote ? (
                                `Open (-${formatINR(chargesVal)})`
                              ) : (
                                <div>
                                  <span>
                                    {displayNetPnl >= 0 ? '+' : ''}
                                    {formatINR(displayNetPnl, useLiveDecimals)}
                                  </span>
                                  {liveQuote && displayNetPct != null && (
                                    <div className="flex items-center justify-end gap-1 text-[9px] font-medium text-slate-400 leading-tight">
                                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                                      <span>{displayNetPct >= 0 ? '+' : ''}{displayNetPct}%</span>
                                    </div>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-slate-300 light:text-slate-700 text-[11px]">
                              {trade.strategy_name}
                            </td>
                            <td className="py-2.5 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                              <div className="flex items-center justify-center gap-1">
                                {(isOpen || isPartial) && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setPartialExitTrade(trade);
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
                                    handleOpenInStrategyBuilder(trade);
                                  }}
                                  className="p-1 rounded hover:bg-[#1e293b] light:hover:bg-slate-200 text-slate-400 hover:text-blue-400 transition-colors"
                                  title="Analyse in Strategy Builder"
                                >
                                  <Layers className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => handleOpenEdit(trade, e)}
                                  className="p-1 rounded hover:bg-[#1e293b] light:hover:bg-slate-200 text-slate-400 hover:text-blue-400 transition-colors"
                                  title="Edit Trade"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setTradeToDelete(trade);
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
                              <td colSpan="16" className="py-3 px-5 sm:px-8">
                                <div className="space-y-2.5">
                                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                                    <div className="flex flex-wrap items-center gap-2.5">
                                      <span className="font-bold text-slate-200 light:text-slate-800 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
                                        <SlidersHorizontal className="w-3.5 h-3.5 text-blue-400" />
                                        Executed Orders Breakdown ({trade.orders?.length || 0})
                                      </span>
                                      <span className="text-[11px] text-slate-400 font-mono-numbers">
                                        Avg Entry: ₹{trade.avg_entry_price || trade.entry_premium}
                                        {trade.avg_exit_price ? ` • Avg Exit: ₹${trade.avg_exit_price}` : ''}
                                        {trade.open_quantity > 0 ? (
                                          <strong className="text-amber-400 ml-1">
                                            • Open: {trade.open_quantity} Qty
                                          </strong>
                                        ) : ''}
                                      </span>
                                    </div>
                                    {(isOpen || isPartial) && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setPartialExitTrade(trade);
                                        }}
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
                                      <tbody className="divide-y divide-[#1e293b]/50 light:divide-slate-100">
                                        {trade.orders && trade.orders.length > 0 ? (
                                          trade.orders.map((ord, oIdx) => {
                                            const isBuy = ord.order_type === 'BUY';
                                            const turnover = parseFloat(ord.price) * parseInt(ord.quantity, 10);
                                            const pnl = parseFloat(ord.realized_pnl || 0);

                                            return (
                                              <tr key={ord.id || oIdx} className="hover:bg-[#162033]/40 light:hover:bg-slate-50 transition-colors">
                                                <td className="py-2 px-3 text-slate-500 font-mono-numbers">
                                                  #{oIdx + 1}
                                                </td>
                                                <td className="py-2 px-3">
                                                  <button
                                                    type="button"
                                                    onClick={(e) => {
                                                      e.stopPropagation();
                                                      setEditOrderModal({ isOpen: true, trade, order: ord });
                                                    }}
                                                    className={`px-2 py-0.5 rounded text-[10px] font-bold transition-all cursor-pointer hover:scale-105 ${
                                                      isBuy
                                                        ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/25'
                                                        : 'bg-rose-500/15 text-rose-400 border border-rose-500/30 hover:bg-rose-500/25'
                                                    }`}
                                                    title="Click to change order side (BUY/SELL) or edit order"
                                                  >
                                                    {ord.order_type}
                                                  </button>
                                                </td>
                                                <td className="py-2 px-3 text-slate-300 light:text-slate-700">
                                                  <span title={getDayOfWeek(ord.order_date || ord.order_time)} className="cursor-help hover:text-blue-400 transition-colors">{formatDateTime(ord.order_date, ord.order_time)}</span>
                                                </td>
                                                <td className="py-2 px-3 text-right font-mono-numbers font-semibold text-white light:text-slate-900">
                                                  {ord.quantity} Qty
                                                </td>
                                                <td className="py-2 px-3 text-right font-mono-numbers text-slate-200 light:text-slate-800">
                                                  ₹{parseFloat(ord.price).toFixed(2)}
                                                </td>
                                                <td className="py-2 px-3 text-right font-mono-numbers text-slate-400">
                                                  ₹{formatINR(turnover)}
                                                </td>
                                                <td className="py-2 px-3 text-right font-mono-numbers text-slate-400">
                                                  ₹{parseFloat(ord.total_charges || 0).toFixed(2)}
                                                </td>
                                                <td className="py-2 px-3 text-right font-mono-numbers font-bold">
                                                  {isBuy ? (
                                                    <span className="text-slate-500">-</span>
                                                  ) : (
                                                    <span className={pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                                      {pnl >= 0 ? '+' : ''}₹{formatINR(pnl)}
                                                    </span>
                                                  )}
                                                </td>
                                                <td className="py-2 px-3 text-slate-400 text-[11px] truncate max-w-[200px]">
                                                  {ord.notes || '-'}
                                                </td>
                                                <td className="py-2 px-3 text-right" onClick={(e) => e.stopPropagation()}>
                                                  <div className="flex items-center justify-end gap-1">
                                                    <button
                                                      onClick={(e) => handleOpenEditOrder(trade, ord, e)}
                                                      title="Edit Order"
                                                      className="p-1 rounded text-slate-400 hover:text-blue-400 hover:bg-blue-500/10 transition-colors"
                                                    >
                                                      <Edit2 className="w-3.5 h-3.5" />
                                                    </button>
                                                    <button
                                                      onClick={(e) => handleDeleteOrder(trade, ord, e)}
                                                      title="Delete Order"
                                                      disabled={(trade.orders?.length || 0) <= 1}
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
                                            <td colSpan="10" className="py-3 px-4 text-center text-slate-500">
                                              No individual executions found.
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
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination & Results info */}
            <div className="p-3.5 border-t border-[#1e293b] light:border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs mt-auto">
              <span className="text-slate-400 text-[11px]">
                Showing {trades.length > 0 ? (pagination.current_page - 1) * perPage + 1 : 0} to{' '}
                {Math.min(pagination.current_page * perPage, pagination.total)} of {pagination.total} trades
              </span>

              <div className="flex items-center gap-2">
                <button
                  disabled={pagination.current_page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="p-1.5 rounded-lg bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] light:border-slate-200 text-slate-400 hover:text-white disabled:opacity-40"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>

                {getPaginationPages(pagination.current_page, pagination.last_page).map((pg, idx) =>
                  pg === '...' ? (
                    <span key={`ellipsis-${idx}`} className="px-1 text-slate-500 select-none">
                      ...
                    </span>
                  ) : (
                    <button
                      key={`page-${pg}`}
                      onClick={() => setPage(pg)}
                      className={`w-7 h-7 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                        pagination.current_page === pg
                          ? 'bg-blue-600 text-white shadow-sm'
                          : 'bg-[#0e1626] light:bg-slate-100 text-slate-400 hover:text-white border border-[#1e293b]'
                      }`}
                    >
                      {pg}
                    </button>
                  )
                )}

                <button
                  disabled={pagination.current_page >= pagination.last_page}
                  onClick={() => setPage((p) => p + 1)}
                  className="p-1.5 rounded-lg bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] light:border-slate-200 text-slate-400 hover:text-white disabled:opacity-40"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>

                <select
                  value={perPage}
                  onChange={(e) => {
                    setPerPage(Number(e.target.value));
                    setPage(1);
                  }}
                  className="ml-2 px-2.5 py-1 rounded-lg bg-[#0e1626] light:bg-slate-100 border border-[#1e293b] text-slate-300 light:text-slate-700 text-xs"
                >
                  <option value={10}>10 / page</option>
                  <option value={15}>15 / page</option>
                  <option value={25}>25 / page</option>
                  <option value={50}>50 / page</option>
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* 4. Trade Details Side Drawer (4 cols when open) */}
        {selectedTrade && (
          <div className="lg:col-span-4 rounded-3xl bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 shadow-xl p-5 space-y-4 lg:sticky lg:top-20">
            {/* Drawer Header */}
            <div className="flex items-center justify-between pb-2 border-b border-[#1e293b] light:border-slate-200">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedTrade(null)}
                  className="p-1 rounded-lg hover:bg-[#162033] light:hover:bg-slate-100 text-slate-400 hover:text-white light:hover:text-slate-900 transition-colors"
                  title="Back"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <h3 className="text-sm font-bold text-white light:text-slate-900">
                  Trade Details
                </h3>
              </div>

              {/* Action Icons: Builder, Edit, Delete, Close */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => handleOpenInStrategyBuilder(selectedTrade)}
                  className="p-1.5 rounded-lg hover:bg-blue-500/10 text-slate-400 hover:text-blue-400 transition-colors"
                  title="Analyse in Strategy Builder"
                >
                  <Layers className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={(e) => handleOpenEdit(selectedTrade, e)}
                  className="p-1.5 rounded-lg hover:bg-[#162033] light:hover:bg-slate-100 text-slate-400 hover:text-blue-400 transition-colors"
                  title="Edit Trade"
                >
                  <Edit2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setTradeToDelete(selectedTrade)}
                  className="p-1.5 rounded-lg hover:bg-rose-500/10 text-slate-400 hover:text-rose-400 transition-colors"
                  title="Delete Trade"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedTrade(null)}
                  className="p-1.5 rounded-lg hover:bg-[#162033] light:hover:bg-slate-100 text-slate-400 hover:text-white light:hover:text-slate-900 transition-colors ml-0.5"
                  title="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Open Position Banner */}
            {(selectedTrade.status === 'OPEN' || selectedTrade.status === 'PARTIALLY_CLOSED') && (
              <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 flex items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                    <span className="text-xs font-bold text-amber-400">
                      {selectedTrade.status === 'OPEN' ? 'OPEN POSITION' : 'PARTIALLY CLOSED'}
                    </span>
                    {selectedLiveQuote && (
                      <span
                        className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full font-mono-numbers border ${
                          selectedLiveQuote.live_gross_pnl >= 0
                            ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                            : 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                        }`}
                      >
                        {selectedLiveQuote.live_gross_pnl >= 0 ? '+' : ''}
                        {formatINR(selectedLiveQuote.live_gross_pnl, true)} MTM
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-300 mt-0.5 font-mono-numbers">
                    Open: <strong className="text-amber-300">{selectedTrade.open_quantity ?? selectedTrade.quantity} Qty</strong> (Avg: ₹{selectedTrade.avg_entry_price || selectedTrade.entry_premium}
                    {selectedLiveQuote ? ` • LTP: ₹${parseFloat(selectedLiveQuote.ltp).toFixed(2)}` : ''})
                    {tradeInvestment > 0 && (
                      <>
                        <span className="mx-1 text-slate-500">•</span>
                        Inv: <strong className="text-cyan-300">{formatINR(tradeInvestment)}</strong>
                      </>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleOpenInStrategyBuilder(selectedTrade)}
                    className="px-2.5 py-1.5 rounded-xl bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 border border-blue-500/30 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                    title="Analyse in Strategy Builder"
                  >
                    <Layers className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Builder</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPartialExitTrade(selectedTrade)}
                    className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow-md transition-all flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span>Execute Exit</span>
                  </button>
                </div>
              </div>
            )}

            {/* 4 Drawer Tabs: Details / Orders / Charges / Journal */}
            <div className="grid grid-cols-4 gap-1 p-1 bg-[#0e1626] light:bg-slate-100 rounded-xl border border-[#1e293b] text-xs">
              <button
                onClick={() => setDrawerTab('details')}
                className={`py-1.5 rounded-lg transition-all cursor-pointer ${
                  drawerTab === 'details'
                    ? isKite
                      ? 'text-[#ff5722] font-semibold bg-transparent shadow-none hover:bg-transparent'
                      : 'bg-blue-600 text-white shadow-sm font-semibold'
                    : isKite
                      ? 'text-[#9b9b9b] hover:text-white font-medium'
                      : 'text-slate-400 hover:text-white font-medium'
                }`}
              >
                Details
              </button>
              <button
                onClick={() => setDrawerTab('orders')}
                className={`py-1.5 rounded-lg transition-all cursor-pointer ${
                  drawerTab === 'orders'
                    ? isKite
                      ? 'text-[#ff5722] font-semibold bg-transparent shadow-none hover:bg-transparent'
                      : 'bg-blue-600 text-white shadow-sm font-semibold'
                    : isKite
                      ? 'text-[#9b9b9b] hover:text-white font-medium'
                      : 'text-slate-400 hover:text-white font-medium'
                }`}
              >
                Orders ({selectedTrade.orders?.length || 0})
              </button>
              <button
                onClick={() => setDrawerTab('charges')}
                className={`py-1.5 rounded-lg transition-all cursor-pointer ${
                  drawerTab === 'charges'
                    ? isKite
                      ? 'text-[#ff5722] font-semibold bg-transparent shadow-none hover:bg-transparent'
                      : 'bg-blue-600 text-white shadow-sm font-semibold'
                    : isKite
                      ? 'text-[#9b9b9b] hover:text-white font-medium'
                      : 'text-slate-400 hover:text-white font-medium'
                }`}
              >
                Charges
              </button>
              <button
                onClick={() => setDrawerTab('journal')}
                className={`py-1.5 rounded-lg transition-all cursor-pointer ${
                  drawerTab === 'journal'
                    ? isKite
                      ? 'text-[#ff5722] font-semibold bg-transparent shadow-none hover:bg-transparent'
                      : 'bg-blue-600 text-white shadow-sm font-semibold'
                    : isKite
                      ? 'text-[#9b9b9b] hover:text-white font-medium'
                      : 'text-slate-400 hover:text-white font-medium'
                }`}
              >
                Journal
              </button>
            </div>

            {/* Tab 1: Details */}
            {drawerTab === 'details' && (
              <div className="space-y-4 text-xs">
                {/* 2-column key/value grid */}
                <div className="grid grid-cols-2 gap-y-2.5 gap-x-3 text-slate-400 pt-1">
                  <div>
                    <span className="text-[10px] text-slate-500 block">Trade Date</span>
                    <span className="text-white light:text-slate-900 font-semibold">
                      <span title={getDayOfWeek(selectedTrade.trade_date)} className="cursor-help hover:text-blue-400 transition-colors">{formatDate(selectedTrade.trade_date)}</span>
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">Index</span>
                    <span className="text-white light:text-slate-900 font-semibold">
                      {selectedTrade.index_name}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">Trading Type</span>
                    <span className="text-white light:text-slate-900 font-semibold">
                      {selectedTrade.trading_type}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">Option Type</span>
                    <span className="text-blue-400 font-bold">
                      {selectedTrade.option_type}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">Strike Price</span>
                    <span className="text-white light:text-slate-900 font-mono-numbers font-semibold">
                      {selectedTrade.strike_price ? Math.round(selectedTrade.strike_price) : '-'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">Expiry Date</span>
                    <span className="text-white light:text-slate-900 font-semibold">
                      {selectedTrade.expiry_date ? <span title={getDayOfWeek(selectedTrade.expiry_date)} className="cursor-help hover:text-blue-400 transition-colors">{formatDate(selectedTrade.expiry_date)}</span> : '-'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">Lots</span>
                    <span className="text-white light:text-slate-900 font-mono-numbers font-semibold">
                      {selectedTrade.lots} ({selectedTrade.quantity} Qty)
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">Strategy</span>
                    <span className="text-white light:text-slate-900 font-semibold">
                      {selectedTrade.strategy_name}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">Entry Premium</span>
                    <span className="text-white light:text-slate-900 font-mono-numbers font-semibold">
                      {selectedTrade.entry_premium ? formatINR(selectedTrade.entry_premium) : '-'}
                    </span>
                    {selectedTrade.option_type === 'Both' && (selLegs.ceEntry != null || selLegs.peEntry != null) && (
                      <div className="flex items-center gap-1.5 mt-1 text-[10px] font-mono-numbers">
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-semibold">
                          CE: ₹{selLegs.ceEntry != null ? selLegs.ceEntry : 0}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-400 border border-rose-500/20 font-semibold">
                          PE: ₹{selLegs.peEntry != null ? selLegs.peEntry : 0}
                        </span>
                      </div>
                    )}
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">
                      {selectedTrade.status === 'OPEN' && selectedLiveQuote ? 'Current LTP (Live)' : 'Exit Premium'}
                    </span>
                    <span className="text-white light:text-slate-900 font-mono-numbers font-semibold flex items-center gap-1.5">
                      {selectedTrade.status === 'OPEN' && selectedLiveQuote ? (
                        <>
                          <span>₹{parseFloat(selectedLiveQuote.ltp).toFixed(2)}</span>
                          <span className={`text-[10px] font-bold ${selectedLiveQuote.pnl_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            ({selectedLiveQuote.pnl_pct >= 0 ? '+' : ''}{selectedLiveQuote.pnl_pct}%)
                          </span>
                        </>
                      ) : selectedTrade.exit_premium ? (
                        formatINR(selectedTrade.exit_premium)
                      ) : (
                        '-'
                      )}
                    </span>
                    {selectedTrade.option_type === 'Both' && (selLegs.ceExit != null || selLegs.peExit != null) && (
                      <div className="flex items-center gap-1.5 mt-1 text-[10px] font-mono-numbers">
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-semibold">
                          CE: ₹{selLegs.ceExit != null ? selLegs.ceExit : 0}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-400 border border-rose-500/20 font-semibold">
                          PE: ₹{selLegs.peExit != null ? selLegs.peExit : 0}
                        </span>
                      </div>
                    )}
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">Total Investment</span>
                    <span className="text-cyan-400 font-mono-numbers font-semibold text-sm">
                      {tradeInvestment > 0 ? formatINR(tradeInvestment) : '-'}
                    </span>
                    {selectedTrade.option_type === 'Both' && (selLegs.ceEntry != null || selLegs.peEntry != null) && (
                      <div className="flex items-center gap-1.5 mt-1 text-[10px] font-mono-numbers">
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-semibold">
                          CE: {formatINR((selLegs.ceEntry || 0) * (selectedTrade.quantity || 0))}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-400 border border-rose-500/20 font-semibold">
                          PE: {formatINR((selLegs.peEntry || 0) * (selectedTrade.quantity || 0))}
                        </span>
                      </div>
                    )}
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">
                      {selectedTrade.status === 'OPEN'
                        ? selectedLiveQuote
                          ? 'Current Value (Live)'
                          : 'Exit Value (Open)'
                        : 'Exit Value'}
                    </span>
                    <span className="text-white light:text-slate-900 font-mono-numbers font-semibold text-sm">
                      {selectedTrade.status === 'OPEN' ? (
                        selectedLiveQuote ? (
                          formatINR(selectedLiveQuote.ltp * selectedLiveQuote.open_quantity)
                        ) : (
                          <span className="text-slate-500 text-xs italic">Position Open</span>
                        )
                      ) : tradeExitValue > 0 ? (
                        formatINR(tradeExitValue)
                      ) : (
                        '-'
                      )}
                    </span>
                    {selectedTrade.status !== 'OPEN' && selectedTrade.option_type === 'Both' && (selLegs.ceExit != null || selLegs.peExit != null) && (
                      <div className="flex items-center gap-1.5 mt-1 text-[10px] font-mono-numbers">
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-semibold">
                          CE: {formatINR((selLegs.ceExit || 0) * (selectedTrade.quantity || 0))}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-400 border border-rose-500/20 font-semibold">
                          PE: {formatINR((selLegs.peExit || 0) * (selectedTrade.quantity || 0))}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Dedicated Option Leg Breakdown Box for Both (Straddle / Strangle) */}
                {selectedTrade.option_type === 'Both' && (selLegs.ceEntry != null || selLegs.peEntry != null) && (
                  <div className="p-3.5 rounded-2xl bg-[#0e1626] light:bg-slate-50 border border-[#1e293b] light:border-slate-200 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-slate-200 light:text-slate-800 flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
                        Option Leg Breakdown
                      </span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-400 border border-blue-500/20 font-bold uppercase tracking-wider">
                        CE & PE Legs
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs">
                      {/* CALL CE Box */}
                      <div className="p-2.5 rounded-xl bg-[#121b2d] light:bg-white border border-emerald-500/30 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold text-emerald-400 flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                            CALL (CE)
                          </span>
                          {selLegs.ceEntry != null && selLegs.ceExit != null && (
                            <span
                              className={`text-[10px] font-mono-numbers font-bold ${
                                selLegs.ceExit >= selLegs.ceEntry ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {selLegs.ceExit >= selLegs.ceEntry ? '+' : ''}
                              {(selLegs.ceExit - selLegs.ceEntry).toFixed(2)} pts
                            </span>
                          )}
                        </div>
                        <div className="space-y-1 text-[11px] font-mono-numbers">
                          <div className="flex items-center justify-between text-slate-400">
                            <span>Entry</span>
                            <span className="text-white light:text-slate-900 font-semibold">
                              ₹{selLegs.ceEntry != null ? selLegs.ceEntry.toFixed(2) : '-'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-slate-400">
                            <span>Exit</span>
                            <span className="text-white light:text-slate-900 font-semibold">
                              ₹{selLegs.ceExit != null ? selLegs.ceExit.toFixed(2) : '-'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-slate-400 pt-1 border-t border-[#1e293b]/60 light:border-slate-200">
                            <span>Investment</span>
                            <span className="text-cyan-400 font-semibold">
                              {selLegs.ceEntry != null ? formatINR(selLegs.ceEntry * (selectedTrade.quantity || 0)) : '-'}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* PUT PE Box */}
                      <div className="p-2.5 rounded-xl bg-[#121b2d] light:bg-white border border-rose-500/30 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold text-rose-400 flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-rose-400" />
                            PUT (PE)
                          </span>
                          {selLegs.peEntry != null && selLegs.peExit != null && (
                            <span
                              className={`text-[10px] font-mono-numbers font-bold ${
                                selLegs.peExit >= selLegs.peEntry ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {selLegs.peExit >= selLegs.peEntry ? '+' : ''}
                              {(selLegs.peExit - selLegs.peEntry).toFixed(2)} pts
                            </span>
                          )}
                        </div>
                        <div className="space-y-1 text-[11px] font-mono-numbers">
                          <div className="flex items-center justify-between text-slate-400">
                            <span>Entry</span>
                            <span className="text-white light:text-slate-900 font-semibold">
                              ₹{selLegs.peEntry != null ? selLegs.peEntry.toFixed(2) : '-'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-slate-400">
                            <span>Exit</span>
                            <span className="text-white light:text-slate-900 font-semibold">
                              ₹{selLegs.peExit != null ? selLegs.peExit.toFixed(2) : '-'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-slate-400 pt-1 border-t border-[#1e293b]/60 light:border-slate-200">
                            <span>Investment</span>
                            <span className="text-cyan-400 font-semibold">
                              {selLegs.peEntry != null ? formatINR(selLegs.peEntry * (selectedTrade.quantity || 0)) : '-'}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Financial Summary Box */}
                <div className="p-3.5 rounded-2xl bg-[#0e1626] light:bg-slate-50 border border-[#1e293b] light:border-slate-200 space-y-2">
                  <div className="flex items-center justify-between text-slate-400 pb-2 border-b border-[#1e293b] light:border-slate-200">
                    <span className="font-semibold text-slate-300 light:text-slate-700">Total Investment</span>
                    <span className="font-bold text-cyan-400 font-mono-numbers text-sm">
                      {tradeInvestment > 0 ? formatINR(tradeInvestment) : '₹0'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-slate-400">
                    <span>{selectedLiveQuote ? 'Gross Profit (MTM)' : 'Gross Profit'}</span>
                    <span className="font-bold text-emerald-400 font-mono-numbers">
                      {selectedLiveQuote
                        ? selectedLiveQuote.live_gross_pnl > 0
                          ? `+${formatINR(selectedLiveQuote.live_gross_pnl, true)}`
                          : '₹0'
                        : selectedTrade.status === 'OPEN'
                        ? '₹0'
                        : selectedTrade.gross_profit > 0
                        ? `+${formatINR(selectedTrade.gross_profit)}`
                        : formatINR(selectedTrade.gross_profit)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-slate-400">
                    <span>{selectedLiveQuote ? 'Gross Loss (MTM)' : 'Gross Loss'}</span>
                    <span className="font-bold text-rose-400 font-mono-numbers">
                      {selectedLiveQuote
                        ? selectedLiveQuote.live_gross_pnl < 0
                          ? `-${formatINR(Math.abs(selectedLiveQuote.live_gross_pnl), true)}`
                          : '₹0'
                        : selectedTrade.status === 'OPEN'
                        ? '₹0'
                        : selectedTrade.gross_loss > 0
                        ? `-${formatINR(Math.abs(selectedTrade.gross_loss))}`
                        : formatINR(selectedTrade.gross_loss)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-slate-400">
                    <span>{selectedTrade.status === 'OPEN' ? 'Entry Charges' : 'Total Charges'}</span>
                    <span className="font-semibold text-slate-300 light:text-slate-700 font-mono-numbers">
                      {formatINR(selectedTrade.total_charges)}
                    </span>
                  </div>
                  <div className="pt-2 border-t border-[#1e293b] light:border-slate-200 flex items-center justify-between">
                    <span className="font-bold text-slate-200 light:text-slate-800 flex items-center gap-1.5">
                      <span>{selectedLiveQuote ? 'Live Net P&L' : selectedTrade.status === 'OPEN' ? 'Position P&L' : 'Net P&L'}</span>
                      {selectedLiveQuote && (
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                      )}
                    </span>
                    {selectedLiveQuote ? (
                      <span
                        className={`text-lg font-black font-mono-numbers ${
                          parseFloat(selectedLiveQuote.live_net_pnl) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {parseFloat(selectedLiveQuote.live_net_pnl) >= 0 ? '+' : ''}
                        {formatINR(selectedLiveQuote.live_net_pnl, true)}
                      </span>
                    ) : selectedTrade.status === 'OPEN' ? (
                      <span className="text-lg font-bold font-mono-numbers text-amber-400">
                        Open (-{formatINR(selectedTrade.total_charges)})
                      </span>
                    ) : (
                      <span
                        className={`text-lg font-black font-mono-numbers ${
                          parseFloat(selectedTrade.net_pnl) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {parseFloat(selectedTrade.net_pnl) >= 0 ? '+' : ''}
                        {formatINR(selectedTrade.net_pnl)}
                      </span>
                    )}
                  </div>
                </div>

                {/* Reasons & Notes */}
                <div className="space-y-2">
                  <div>
                    <span className="text-[10px] text-slate-500 block">Entry Reason</span>
                    <p className="text-slate-300 light:text-slate-700 font-medium">
                      {selectedTrade.entry_reason || 'Breakout above range'}
                    </p>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">Exit Reason</span>
                    <p className="text-slate-300 light:text-slate-700 font-medium">
                      {selectedTrade.exit_reason || 'Booked profit at target'}
                    </p>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">Notes</span>
                    <p className="text-slate-300 light:text-slate-700 text-[11px]">
                      {selectedTrade.notes || 'Good entry timing. Exited at planned target.'}
                    </p>
                  </div>
                </div>

                {/* Multiple Screenshots Gallery in Drawer */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider block">
                        Chart Screenshots
                      </span>
                      {getTradeScreenshots(selectedTrade).length > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full bg-blue-500/20 text-blue-400 text-[9px] font-bold">
                          {getTradeScreenshots(selectedTrade).length}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={uploadingDrawerScreenshot}
                      onClick={() => drawerFileInputRef.current?.click()}
                      className="text-[10px] text-blue-400 hover:text-blue-300 flex items-center gap-1 font-semibold disabled:opacity-50"
                    >
                      <Plus className="w-3 h-3" />
                      <span>{uploadingDrawerScreenshot ? 'Uploading...' : 'Add Images'}</span>
                    </button>
                  </div>

                  <input
                    type="file"
                    ref={drawerFileInputRef}
                    multiple
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleDrawerScreenshotUpload}
                    className="hidden"
                  />

                  {getTradeScreenshots(selectedTrade).length > 0 ? (
                    <div className="grid grid-cols-2 gap-2">
                      {getTradeScreenshots(selectedTrade).map((shot, idx, arr) => (
                        <div
                          key={shot.id || idx}
                          className="group relative h-24 rounded-2xl bg-[#0e1626] border border-[#1e293b] overflow-hidden hover:border-blue-500/50 transition-colors shadow-sm"
                        >
                          <img
                            src={shot.url}
                            alt={shot.filename || `Screenshot ${idx + 1}`}
                            onClick={() => openLightbox(arr, idx)}
                            className="w-full h-full object-cover cursor-pointer group-hover:scale-105 transition-transform duration-200"
                          />
                          <div
                            onClick={() => openLightbox(arr, idx)}
                            className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-1 text-white text-[11px] font-medium cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Enlarge</span>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDrawerDeleteSingleScreenshot(shot.id);
                            }}
                            className="absolute top-1 right-1 w-5 h-5 rounded-full bg-rose-600/90 hover:bg-rose-600 text-white flex items-center justify-center text-[10px] font-bold shadow-md opacity-0 group-hover:opacity-100 transition-opacity"
                            title="Remove image"
                          >
                            ✕
                          </button>
                          <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-black/70 backdrop-blur-sm text-[8px] font-bold text-slate-300">
                            #{idx + 1}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div
                      onClick={() => drawerFileInputRef.current?.click()}
                      className="h-24 w-full rounded-2xl bg-[#0e1626] border border-dashed border-[#1e293b] hover:border-blue-500/50 flex flex-col items-center justify-center gap-1.5 text-slate-400 hover:text-blue-400 cursor-pointer transition-colors p-2 text-center"
                    >
                      <Upload className="w-5 h-5 text-slate-500" />
                      <span className="text-[11px] font-medium">
                        {uploadingDrawerScreenshot ? 'Uploading...' : 'Click to upload chart screenshots (multiple)'}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Tab: Orders (Execution History) */}
            {drawerTab === 'orders' && (
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                    Executions Timeline
                  </span>
                  {(selectedTrade.status === 'OPEN' || selectedTrade.status === 'PARTIALLY_CLOSED') && (
                    <button
                      type="button"
                      onClick={() => setPartialExitTrade(selectedTrade)}
                      className="px-2.5 py-1 rounded-lg bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 border border-amber-500/40 text-[10px] font-bold flex items-center gap-1 transition-colors"
                    >
                      <Plus className="w-3 h-3" />
                      <span>New Exit Order</span>
                    </button>
                  )}
                </div>

                <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                  {selectedTrade.orders && selectedTrade.orders.length > 0 ? (
                    selectedTrade.orders.map((ord, idx) => (
                      <div
                        key={ord.id || idx}
                        className="p-3 rounded-2xl bg-[#0e1626] light:bg-slate-50 border border-[#1e293b] light:border-slate-200 space-y-1.5"
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                ord.order_type === 'BUY'
                                  ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                                  : 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                              }`}
                            >
                              #{idx + 1} {ord.order_type}
                            </span>
                            <span className="font-bold text-white light:text-slate-900 font-mono-numbers text-xs">
                              {ord.quantity} Qty @ ₹{parseFloat(ord.price).toFixed(2)}
                              <span className="text-slate-400 font-normal ml-1 text-[11px]">
                                ({formatINR(parseFloat(ord.price) * parseInt(ord.quantity, 10))})
                              </span>
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            {ord.order_type === 'SELL' && (
                              <span
                                className={`font-mono-numbers font-bold text-xs ${
                                  parseFloat(ord.realized_pnl) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {parseFloat(ord.realized_pnl) >= 0 ? '+' : ''}₹{parseFloat(ord.realized_pnl).toFixed(2)}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={(e) => handleOpenEditOrder(selectedTrade, ord, e)}
                              title="Edit Order"
                              className="p-1 rounded text-slate-400 hover:text-blue-400 hover:bg-blue-500/10 transition-colors ml-1"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => handleDeleteOrder(selectedTrade, ord, e)}
                              title="Delete Order"
                              disabled={(selectedTrade.orders?.length || 0) <= 1}
                              className="p-1 rounded text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition-colors disabled:opacity-25 disabled:cursor-not-allowed"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-slate-400">
                          <span>
                            {formatDateTime(ord.order_date, ord.order_time)}
                          </span>
                          <span className="font-mono-numbers">
                            Charges: ₹{parseFloat(ord.total_charges || 0).toFixed(2)}
                          </span>
                        </div>

                        {ord.notes && (
                          <div className="text-[10px] text-slate-500 italic pt-1 border-t border-[#1e293b]/60 light:border-slate-200">
                            {ord.notes}
                          </div>
                        )}
                      </div>
                    ))
                  ) : (
                    <div className="p-4 text-center text-slate-500 bg-[#0e1626] rounded-xl border border-[#1e293b]">
                      No individual orders found for this trade.
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Tab 2: Charges */}
            {drawerTab === 'charges' && (
              <div className="space-y-3 text-xs divide-y divide-[#1e293b]/60">
                <div className="py-2 flex justify-between text-slate-400">
                  <span>Brokerage</span>
                  <span className="text-white font-mono-numbers">{formatINR(selectedTrade.brokerage || 40)}</span>
                </div>
                <div className="py-2 flex justify-between text-slate-400">
                  <span>STT / CTT</span>
                  <span className="text-white font-mono-numbers">{formatINR(selectedTrade.stt || 15)}</span>
                </div>
                <div className="py-2 flex justify-between text-slate-400">
                  <span>Exchange Txn Charges</span>
                  <span className="text-white font-mono-numbers">{formatINR(selectedTrade.exchange_charges || 12)}</span>
                </div>
                <div className="py-2 flex justify-between text-slate-400">
                  <span>GST (18%)</span>
                  <span className="text-white font-mono-numbers">{formatINR(selectedTrade.gst || 9.5)}</span>
                </div>
                <div className="py-2 flex justify-between text-slate-400">
                  <span>SEBI Charges</span>
                  <span className="text-white font-mono-numbers">{formatINR(selectedTrade.sebi_charges || 0.5)}</span>
                </div>
                <div className="py-2 flex justify-between text-slate-400">
                  <span>Stamp Duty</span>
                  <span className="text-white font-mono-numbers">{formatINR(selectedTrade.stamp_duty || 0)}</span>
                </div>
                <div className="py-2 flex justify-between text-slate-400">
                  <span>Other Charges</span>
                  <span className="text-white font-mono-numbers">{formatINR(selectedTrade.other_charges || 0)}</span>
                </div>
                <div className="py-2.5 flex justify-between font-bold text-white pt-2 border-t border-[#1e293b]">
                  <span>Total Charges</span>
                  <span className="text-cyan-400 font-mono-numbers">{formatINR(selectedTrade.total_charges)}</span>
                </div>
              </div>
            )}

            {/* Tab 3: Journal */}
            {drawerTab === 'journal' && (
              <div className="space-y-3 text-xs">
                <div className="p-3 rounded-xl bg-[#0e1626] border border-[#1e293b]">
                  <span className="text-[10px] text-slate-500 block mb-0.5">Market Conditions</span>
                  <span className="text-slate-300 font-medium">
                    {selectedTrade.journal?.market_conditions || selectedTrade.market_conditions || 'Rangebound with low IV'}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-[#0e1626] border border-[#1e293b]">
                  <span className="text-[10px] text-slate-500 block mb-0.5">Trade Setup</span>
                  <span className="text-slate-300 font-medium">
                    {selectedTrade.journal?.trade_setup || 'Long Straddle before expiry event'}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-[#0e1626] border border-[#1e293b]">
                  <span className="text-[10px] text-emerald-400 block mb-0.5">What Went Right?</span>
                  <span className="text-slate-300">
                    {selectedTrade.journal?.what_went_right || 'Perfect timing on premium expansion'}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-[#0e1626] border border-[#1e293b]">
                  <span className="text-[10px] text-rose-400 block mb-0.5">What Went Wrong / Mistakes</span>
                  <span className="text-slate-300">
                    {selectedTrade.journal?.what_went_wrong || selectedTrade.journal?.mistakes_made || 'Exited 15 minutes before peak target'}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      

      {/* Delete Confirmation Modal */}
      {tradeToDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-fadeIn"
          onClick={() => setTradeToDelete(null)}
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
                className="px-4 py-2 rounded-xl bg-[#0e1626] light:bg-slate-100 text-xs font-semibold text-slate-300 light:text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteTrade}
                className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs shadow-md shadow-rose-600/30"
              >
                Yes, Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Delete Confirmation Modal */}
      {showBulkDeleteModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fadeIn"
          onClick={() => !deletingBulk && setShowBulkDeleteModal(false)}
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
                Delete {selectedRowIds.size} Trades?
              </h3>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Are you sure you want to permanently delete{' '}
              <strong className="text-white light:text-slate-900">
                {selectedRowIds.size} selected trade record{selectedRowIds.size > 1 ? 's' : ''}
              </strong>
              ? All associated screenshots and journal reflections will also be permanently deleted from the database. This action cannot be undone.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={deletingBulk}
                onClick={() => setShowBulkDeleteModal(false)}
                className="px-4 py-2 rounded-xl bg-[#0e1626] light:bg-slate-100 text-xs font-semibold text-slate-300 light:text-slate-700 hover:bg-slate-800 transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingBulk}
                onClick={handleBulkDelete}
                className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs shadow-md shadow-rose-600/30 transition-all disabled:opacity-50"
              >
                {deletingBulk ? (
                  <>
                    <RotateCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Yes, Delete All</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Bottom Action Bar for Bulk Selection */}
      {selectedRowIds.size > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 px-4 py-2 bg-[#121b2d]/95 light:bg-white/95 backdrop-blur-md border border-blue-500/40 light:border-blue-300 rounded-full shadow-2xl shadow-black/60 text-xs animate-fadeIn">
          <div className="flex items-center gap-2 pr-2.5 border-r border-[#1e293b] light:border-slate-300">
            <span className="flex items-center justify-center w-5 h-5 rounded-full bg-blue-600 text-white font-bold text-[11px] shadow-sm">
              {selectedRowIds.size}
            </span>
            <span className="text-white light:text-slate-900 font-semibold whitespace-nowrap">
              Selected
            </span>
          </div>

          {/* Total Premium Badge */}
          <div className="flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono font-bold border border-purple-500/30 bg-purple-500/10 text-purple-400 light:bg-purple-50 light:text-purple-700 light:border-purple-200 transition-colors">
            <span className="text-[10px] font-sans font-medium text-slate-400 light:text-slate-500">Total Prem:</span>
            <span className="whitespace-nowrap">
              {formatINR(selectedTotalPremium, Math.abs(selectedTotalPremium % 1) > 0.001)}
            </span>
          </div>

          {/* Total Investment Badge */}
          <div className="flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono font-bold border border-cyan-500/30 bg-cyan-500/10 text-cyan-400 light:bg-cyan-50 light:text-cyan-700 light:border-cyan-200 transition-colors">
            <span className="text-[10px] font-sans font-medium text-slate-400 light:text-slate-500">Total Inv:</span>
            <span className="whitespace-nowrap">
              {formatINR(selectedTotalInvestment, Math.abs(selectedTotalInvestment % 1) > 0.001)}
            </span>
          </div>

          {/* Total Net P&L Badge */}
          <div
            className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono font-bold border transition-colors ${
              selectedTotalNetPnl > 0
                ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                : selectedTotalNetPnl < 0
                ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                : 'bg-[#0e1626] text-slate-300 border-slate-700'
            }`}
          >
            <span className="text-[10px] font-sans font-medium text-slate-400">Net P&L:</span>
            <span className="whitespace-nowrap">
              {selectedTotalNetPnl > 0 ? '+' : ''}
              {formatINR(selectedTotalNetPnl, Math.abs(selectedTotalNetPnl % 1) > 0.001)}
            </span>
          </div>

          <div className="h-4 w-px bg-[#1e293b] light:bg-slate-300 mx-0.5" />

          <button
            type="button"
            onClick={() => setSelectedRowIds(new Set())}
            className="text-slate-400 hover:text-white light:text-slate-600 light:hover:text-slate-900 text-xs font-medium px-2 py-1 transition-colors cursor-pointer whitespace-nowrap"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => handleOpenInStrategyBuilder()}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs transition-all shadow-md shadow-blue-600/30 hover:scale-105 active:scale-95 cursor-pointer whitespace-nowrap"
            title="Analyze selected trades in Strategy Builder"
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Strategy Builder ({selectedRowIds.size})</span>
          </button>
          <button
            type="button"
            onClick={() => setShowBulkDeleteModal(true)}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs transition-all shadow-md shadow-rose-600/30 hover:scale-105 active:scale-95 cursor-pointer whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete ({selectedRowIds.size})</span>
          </button>
        </div>
      )}

      {/* Edit Trade Modal - Comprehensive with all tabs */}
      {showEditModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fadeIn"
          onClick={() => setShowEditModal(false)}
        >
          <div
            className="bg-[#121b2d] light:bg-white border border-[#1e293b] light:border-slate-200 rounded-3xl p-5 md:p-6 max-w-3xl w-full shadow-2xl space-y-4 max-h-[92vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-[#1e293b] pb-3">
              <div>
                <h3 className="text-base md:text-lg font-bold text-white light:text-slate-900 flex items-center gap-2">
                  <span>Edit Trade Record</span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-400 border border-blue-500/20 font-mono-numbers">
                    #{editForm.id}
                  </span>
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Update trade parameters, P&L charges, and journal reflections
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                className="p-1 rounded-lg hover:bg-[#162033] text-slate-400 hover:text-white transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 3 Navigation Tabs */}
            <div className="grid grid-cols-3 gap-1 p-1 bg-[#0e1626] light:bg-slate-100 rounded-2xl border border-[#1e293b] text-xs">
              <button
                type="button"
                onClick={() => setEditModalTab('details')}
                className={`flex items-center justify-center gap-1.5 py-2 rounded-xl transition-all cursor-pointer ${
                  editModalTab === 'details'
                    ? isKite
                      ? 'text-[#ff5722] font-semibold bg-transparent shadow-none hover:bg-transparent'
                      : 'bg-blue-600 text-white shadow-md shadow-blue-600/30 font-semibold'
                    : isKite
                      ? 'text-[#9b9b9b] hover:text-white font-medium'
                      : 'text-slate-400 hover:text-white font-medium'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Trade Details</span>
              </button>
              <button
                type="button"
                onClick={() => setEditModalTab('charges')}
                className={`flex items-center justify-center gap-1.5 py-2 rounded-xl transition-all cursor-pointer ${
                  editModalTab === 'charges'
                    ? isKite
                      ? 'text-[#ff5722] font-semibold bg-transparent shadow-none hover:bg-transparent'
                      : 'bg-blue-600 text-white shadow-md shadow-blue-600/30 font-semibold'
                    : isKite
                      ? 'text-[#9b9b9b] hover:text-white font-medium'
                      : 'text-slate-400 hover:text-white font-medium'
                }`}
              >
                <Receipt className="w-3.5 h-3.5" />
                <span>P&L & Charges</span>
              </button>
              <button
                type="button"
                onClick={() => setEditModalTab('journal')}
                className={`flex items-center justify-center gap-1.5 py-2 rounded-xl transition-all cursor-pointer ${
                  editModalTab === 'journal'
                    ? isKite
                      ? 'text-[#ff5722] font-semibold bg-transparent shadow-none hover:bg-transparent'
                      : 'bg-blue-600 text-white shadow-md shadow-blue-600/30 font-semibold'
                    : isKite
                      ? 'text-[#9b9b9b] hover:text-white font-medium'
                      : 'text-slate-400 hover:text-white font-medium'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Strategy & Journal</span>
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4 text-xs">
              {/* TAB 1: TRADE DETAILS */}
              {editModalTab === 'details' && (
                <div className="space-y-3.5">
                  {/* Row 1: Trade Date, Index, Trading Type */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Trade Date *</label>
                      <input
                        type="date"
                        required
                        value={editForm.trade_date || ''}
                        onChange={(e) => setEditForm({ ...editForm, trade_date: e.target.value })}
                        onClick={(e) => { try { e.target.showPicker?.(); } catch {} }}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500 cursor-pointer"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Index *</label>
                      <select
                        value={editForm.index_name || 'NIFTY'}
                        onChange={(e) => {
                          const newIndex = e.target.value;
                          const ls = getLotSize(newIndex);
                          const currentLots = parseInt(editForm.lots, 10) || 1;
                          setEditForm({
                            ...editForm,
                            index_name: newIndex,
                            quantity: (currentLots * ls).toString(),
                          });
                        }}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500"
                      >
                        {Object.keys(lotSizes)
                          .filter((idx) => idx !== 'BANK NIFTY')
                          .map((idx) => (
                            <option key={idx} value={idx}>
                              {idx === 'STOCK' ? 'Individual Stock' : idx} (Lot: {lotSizes[idx]})
                            </option>
                          ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Trading Type *</label>
                      <select
                        value={editForm.trading_type || 'Intraday'}
                        onChange={(e) => setEditForm({ ...editForm, trading_type: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500"
                      >
                        <option value="Intraday">Intraday</option>
                        <option value="BTST">BTST</option>
                        <option value="Overnight">Overnight</option>
                      </select>
                    </div>
                  </div>

                  {/* Row 2: Option Type, Strike Price, Expiry Date */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Option Type *</label>
                      <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#0e1626] border border-[#1e293b]">
                        {['CE', 'PE', 'Both'].map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => {
                              setEditForm((prev) => {
                                const next = { ...prev, option_type: opt };
                                if (opt === 'Both') {
                                  if (!next.ce_entry_price && !next.pe_entry_price && parseFloat(next.entry_premium) > 0) {
                                    const total = parseFloat(next.entry_premium);
                                    const half = Math.floor(total / 2);
                                    next.ce_entry_price = half.toString();
                                    next.pe_entry_price = (total - half).toFixed(2);
                                  }
                                  if (!next.ce_exit_price && !next.pe_exit_price && parseFloat(next.exit_premium) > 0) {
                                    const total = parseFloat(next.exit_premium);
                                    const half = Math.floor(total / 2);
                                    next.ce_exit_price = half.toString();
                                    next.pe_exit_price = (total - half).toFixed(2);
                                  }
                                }
                                return next;
                              });
                            }}
                            className={`py-1 text-xs font-semibold rounded-lg transition-all ${
                              editForm.option_type === opt
                                ? 'bg-blue-600 text-white shadow-sm'
                                : 'text-slate-400 hover:text-white'
                            }`}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Strike Price</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        placeholder="ATM Strike"
                        value={editForm.strike_price || ''}
                        onChange={(e) => handleAllTradesEditFieldChange('strike_price', e.target.value)}
                        onKeyDown={blockNegativeKeys}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Expiry Date</label>
                      <input
                        type="date"
                        value={editForm.expiry_date || ''}
                        onChange={(e) => setEditForm({ ...editForm, expiry_date: e.target.value })}
                        onClick={(e) => { try { e.target.showPicker?.(); } catch {} }}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500 cursor-pointer"
                      />
                    </div>
                  </div>

                  {/* Row 3: Entry Premium, Exit Premium, Quantity */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {editForm.option_type === 'Both' ? (
                      <>
                        {/* Both: CE & PE Entry Prices */}
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="block text-slate-400 font-medium">Entry Premium</label>
                            <span className="text-[10px] text-blue-400 font-mono-numbers font-semibold">
                              Total: ₹{editForm.entry_premium || '0.00'}
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <div className="relative">
                              <input
                                type="number"
                                step="any"
                                min="0"
                                placeholder="CE Entry"
                                value={editForm.ce_entry_price || ''}
                                onChange={(e) => {
                                  const cleanVal = e.target.value.replace(/-/g, '').replace(/[^0-9.]/g, '');
                                  const ce = Math.max(0, parseFloat(cleanVal) || 0);
                                  const pe = Math.max(0, parseFloat(editForm.pe_entry_price) || 0);
                                  setEditForm((prev) => ({
                                    ...prev,
                                    ce_entry_price: cleanVal,
                                    entry_premium: (ce + pe).toFixed(2),
                                  }));
                                }}
                                onKeyDown={blockNegativeKeys}
                                className="w-full pl-2.5 pr-7 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers text-xs"
                              />
                              <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-emerald-400 pointer-events-none">
                                CE
                              </span>
                            </div>
                            <div className="relative">
                              <input
                                type="number"
                                step="any"
                                min="0"
                                placeholder="PE Entry"
                                value={editForm.pe_entry_price || ''}
                                onChange={(e) => {
                                  const cleanVal = e.target.value.replace(/-/g, '').replace(/[^0-9.]/g, '');
                                  const ce = Math.max(0, parseFloat(editForm.ce_entry_price) || 0);
                                  const pe = Math.max(0, parseFloat(cleanVal) || 0);
                                  setEditForm((prev) => ({
                                    ...prev,
                                    pe_entry_price: cleanVal,
                                    entry_premium: (ce + pe).toFixed(2),
                                  }));
                                }}
                                onKeyDown={blockNegativeKeys}
                                className="w-full pl-2.5 pr-7 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers text-xs"
                              />
                              <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-rose-400 pointer-events-none">
                                PE
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Both: CE & PE Exit Prices */}
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="block text-slate-400 font-medium">Exit Premium</label>
                            <span className="text-[10px] text-blue-400 font-mono-numbers font-semibold">
                              Total: ₹{editForm.exit_premium || '0.00'}
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <div className="relative">
                              <input
                                type="number"
                                step="any"
                                min="0"
                                placeholder="CE Exit"
                                value={editForm.ce_exit_price || ''}
                                onChange={(e) => {
                                  const cleanVal = e.target.value.replace(/-/g, '').replace(/[^0-9.]/g, '');
                                  const ce = Math.max(0, parseFloat(cleanVal) || 0);
                                  const pe = Math.max(0, parseFloat(editForm.pe_exit_price) || 0);
                                  setEditForm((prev) => ({
                                    ...prev,
                                    ce_exit_price: cleanVal,
                                    exit_premium: (ce + pe).toFixed(2),
                                  }));
                                }}
                                onKeyDown={blockNegativeKeys}
                                className="w-full pl-2.5 pr-7 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers text-xs"
                              />
                              <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-emerald-400 pointer-events-none">
                                CE
                              </span>
                            </div>
                            <div className="relative">
                              <input
                                type="number"
                                step="any"
                                min="0"
                                placeholder="PE Exit"
                                value={editForm.pe_exit_price || ''}
                                onChange={(e) => {
                                  const cleanVal = e.target.value.replace(/-/g, '').replace(/[^0-9.]/g, '');
                                  const ce = Math.max(0, parseFloat(editForm.ce_exit_price) || 0);
                                  const pe = Math.max(0, parseFloat(cleanVal) || 0);
                                  setEditForm((prev) => ({
                                    ...prev,
                                    pe_exit_price: cleanVal,
                                    exit_premium: (ce + pe).toFixed(2),
                                  }));
                                }}
                                onKeyDown={blockNegativeKeys}
                                className="w-full pl-2.5 pr-7 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers text-xs"
                              />
                              <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-rose-400 pointer-events-none">
                                PE
                              </span>
                            </div>
                          </div>
                        </div>
                      </>
                    ) : (
                      <>
                        <div>
                          <label className="block text-slate-400 mb-1 font-medium">Entry Premium</label>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            placeholder="123.00"
                            value={editForm.entry_premium || ''}
                            onChange={(e) => handleAllTradesEditFieldChange('entry_premium', e.target.value)}
                            onKeyDown={blockNegativeKeys}
                            className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers focus:outline-none focus:border-blue-500"
                          />
                        </div>
                        <div>
                          <label className="block text-slate-400 mb-1 font-medium">Exit Premium</label>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            placeholder="156.00"
                            value={editForm.exit_premium || ''}
                            onChange={(e) => handleAllTradesEditFieldChange('exit_premium', e.target.value)}
                            onKeyDown={blockNegativeKeys}
                            className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers focus:outline-none focus:border-blue-500"
                          />
                        </div>
                      </>
                    )}

                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Quantity (Shares)</label>
                      <input
                        type="number"
                        step={getLotSize(editForm.index_name || 'NIFTY') || 50}
                        min={getLotSize(editForm.index_name || 'NIFTY') || 50}
                        placeholder={`e.g. ${getLotSize(editForm.index_name || 'NIFTY') || 50}`}
                        value={editForm.quantity || ''}
                        onChange={(e) => handleAllTradesEditQuantityChange(e.target.value)}
                        onKeyDown={handleAllTradesEditQuantityKeyDown}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers focus:outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>

                  {/* Row 4: Lots, Strategy Name, Market Condition */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block text-slate-400 font-medium">Number of Lots</label>
                        <span className="text-[10px] text-slate-500 font-mono-numbers">
                          Lot size: {getLotSize(editForm.index_name || 'NIFTY')}
                        </span>
                      </div>
                      <input
                        type="number"
                        min="1"
                        value={editForm.lots || 1}
                        onChange={(e) => handleAllTradesEditLotsChange(e.target.value)}
                        onKeyDown={blockNegativeKeys}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers focus:outline-none focus:border-blue-500"
                      />
                    </div>

                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Strategy Name</label>
                      <select
                        value={editForm.strategy_name || 'Long Straddle'}
                        onChange={(e) => setEditForm({ ...editForm, strategy_name: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500"
                      >
                        <option value="Long Straddle">Long Straddle</option>
                        <option value="Long Strangle">Long Strangle</option>
                        <option value="Directional CE">Directional CE</option>
                        <option value="Directional PE">Directional PE</option>
                        <option value="Bull Call Spread">Bull Call Spread</option>
                        <option value="Bear Put Spread">Bear Put Spread</option>
                        <option value="Iron Condor">Iron Condor</option>
                        <option value="Short Straddle">Short Straddle</option>
                        <option value="Short Strangle">Short Strangle</option>
                        <option value="BTST">BTST</option>
                        <option value="Intraday Options">Intraday Options</option>
                        <option value="CUSTOM">Custom Strategy...</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Market Condition</label>
                      <select
                        value={editForm.market_conditions || 'Rangebound'}
                        onChange={(e) => setEditForm({ ...editForm, market_conditions: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500"
                      >
                        <option value="Rangebound">Rangebound</option>
                        <option value="Bullish Trend">Bullish Trend</option>
                        <option value="Bearish Trend">Bearish Trend</option>
                        <option value="High Volatility">High Volatility</option>
                        <option value="Consolidation">Consolidation</option>
                        <option value="Expiry Day Volatility">Expiry Day Volatility</option>
                      </select>
                    </div>
                  </div>

                  {editForm.strategy_name === 'CUSTOM' && (
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Custom Strategy Name</label>
                      <input
                        type="text"
                        placeholder="Enter custom strategy name"
                        value={editForm.custom_strategy || ''}
                        onChange={(e) => setEditForm({ ...editForm, custom_strategy: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: P&L & CHARGES */}
              {editModalTab === 'charges' && (
                <div className="space-y-3.5">
                  {/* Row 1: Gross Profit, Gross Loss, Total Charges, Auto Calculate */}
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                    <div className="sm:col-span-3">
                      <label className="block text-slate-400 mb-1 font-medium">Gross Profit</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={editComputedGrossProfit}
                        onChange={(e) => handleAllTradesEditFieldChange('gross_profit', e.target.value)}
                        onKeyDown={blockNegativeKeys}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-emerald-500/40 text-emerald-400 font-mono-numbers font-semibold focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-slate-400 mb-1 font-medium">Gross Loss</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={editComputedGrossLoss}
                        onChange={(e) => handleAllTradesEditFieldChange('gross_loss', e.target.value)}
                        onKeyDown={blockNegativeKeys}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-rose-400 font-mono-numbers focus:outline-none focus:border-rose-500"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-slate-400 mb-1 font-medium">Total Charges</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        readOnly
                        value={editComputedTotalCharges}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-slate-300 font-mono-numbers focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <button
                        type="button"
                        onClick={handleEditAutoCalculate}
                        className="w-full px-3 py-2 rounded-xl border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors shadow-sm"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                        <span>Auto Calculate</span>
                      </button>
                    </div>
                  </div>

                  {/* Charges Breakdown 4-col */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                    <div>
                      <label className="block text-slate-400 mb-1 text-[11px]">Brokerage</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={editForm.brokerage ?? '40.00'}
                        onChange={(e) => handleAllTradesEditFieldChange('brokerage', e.target.value)}
                        onKeyDown={blockNegativeKeys}
                        className="w-full px-2.5 py-1.5 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1 text-[11px]">STT / CTT</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={editForm.stt ?? '0.00'}
                        onChange={(e) => handleAllTradesEditFieldChange('stt', e.target.value)}
                        onKeyDown={blockNegativeKeys}
                        className="w-full px-2.5 py-1.5 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1 text-[11px]">Exchange Charges</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={editForm.exchange_charges ?? '0.00'}
                        onChange={(e) => handleAllTradesEditFieldChange('exchange_charges', e.target.value)}
                        onKeyDown={blockNegativeKeys}
                        className="w-full px-2.5 py-1.5 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1 text-[11px]">GST (18%)</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={editForm.gst ?? '0.00'}
                        onChange={(e) => handleAllTradesEditFieldChange('gst', e.target.value)}
                        onKeyDown={blockNegativeKeys}
                        className="w-full px-2.5 py-1.5 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers text-xs"
                      />
                    </div>
                  </div>

                  {/* Charges Breakdown 3-col */}
                  <div className="grid grid-cols-3 gap-2.5">
                    <div>
                      <label className="block text-slate-400 mb-1 text-[11px]">SEBI Charges</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={editForm.sebi_charges ?? '0.00'}
                        onChange={(e) => handleAllTradesEditFieldChange('sebi_charges', e.target.value)}
                        onKeyDown={blockNegativeKeys}
                        className="w-full px-2.5 py-1.5 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1 text-[11px]">Stamp Duty</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={editForm.stamp_duty ?? '0.00'}
                        onChange={(e) => handleAllTradesEditFieldChange('stamp_duty', e.target.value)}
                        onKeyDown={blockNegativeKeys}
                        className="w-full px-2.5 py-1.5 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1 text-[11px]">Other Charges</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={editForm.other_charges ?? '0.00'}
                        onChange={(e) => handleAllTradesEditFieldChange('other_charges', e.target.value)}
                        onKeyDown={blockNegativeKeys}
                        className="w-full px-2.5 py-1.5 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white font-mono-numbers text-xs"
                      />
                    </div>
                  </div>

                  {/* Net P&L Box */}
                  <div className="p-3.5 rounded-2xl bg-[#0e1626] border border-[#1e293b] flex items-center justify-between">
                    <div>
                      <span className="text-xs font-bold text-white block">Net P&L</span>
                      <span className="text-[10px] text-slate-400">Gross Profit - Gross Loss - Total Charges</span>
                    </div>
                    <span
                      className={`text-xl font-black font-mono-numbers ${
                        parseFloat(editComputedNetPnl) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {parseFloat(editComputedNetPnl) >= 0 ? '+' : ''}
                      {formatINR(editComputedNetPnl)}
                    </span>
                  </div>
                </div>
              )}

              {/* TAB 3: STRATEGY & JOURNAL */}
              {editModalTab === 'journal' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Entry Reason</label>
                      <input
                        type="text"
                        placeholder="Breakout above resistance"
                        value={editForm.entry_reason || ''}
                        onChange={(e) => setEditForm({ ...editForm, entry_reason: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Exit Reason</label>
                      <input
                        type="text"
                        placeholder="Booked profit at target"
                        value={editForm.exit_reason || ''}
                        onChange={(e) => setEditForm({ ...editForm, exit_reason: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Trade Setup</label>
                      <input
                        type="text"
                        placeholder="Long Straddle before event"
                        value={editForm.trade_setup || ''}
                        onChange={(e) => setEditForm({ ...editForm, trade_setup: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">What Went Right?</label>
                      <input
                        type="text"
                        placeholder="Good entry timing"
                        value={editForm.what_went_right || ''}
                        onChange={(e) => setEditForm({ ...editForm, what_went_right: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">What Went Wrong?</label>
                      <input
                        type="text"
                        placeholder="Exited early"
                        value={editForm.what_went_wrong || ''}
                        onChange={(e) => setEditForm({ ...editForm, what_went_wrong: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Mistakes Made</label>
                      <input
                        type="text"
                        placeholder="Could have held longer"
                        value={editForm.mistakes_made || ''}
                        onChange={(e) => setEditForm({ ...editForm, mistakes_made: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Lessons Learned</label>
                      <input
                        type="text"
                        placeholder="Be patient with targets"
                        value={editForm.lessons_learned || ''}
                        onChange={(e) => setEditForm({ ...editForm, lessons_learned: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1 font-medium">Personal Notes</label>
                      <input
                        type="text"
                        placeholder="Any personal reflections..."
                        value={editForm.personal_notes || ''}
                        onChange={(e) => setEditForm({ ...editForm, personal_notes: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl bg-[#0e1626] border border-[#1e293b] text-white focus:outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>

                  {/* Multiple Screenshots Section in Edit Modal */}
                  <div className="pt-2 border-t border-[#1e293b]/60 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5">
                        <label className="text-slate-400 font-semibold block text-xs">
                          Chart Screenshots
                        </label>
                        {(editExistingScreenshots.length + editStagedNewFiles.length) > 0 && (
                          <span className="px-1.5 py-0.5 rounded-full bg-blue-500/20 text-blue-400 text-[9px] font-bold">
                            {editExistingScreenshots.length + editStagedNewFiles.length}
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] text-slate-500">PNG, JPG, WebP up to 10MB each</span>
                    </div>

                    <input
                      type="file"
                      ref={editFileInputRef}
                      multiple
                      accept="image/png,image/jpeg,image/webp"
                      onChange={handleEditAddFiles}
                      className="hidden"
                    />

                    {/* Add More Bar */}
                    <div
                      onClick={() => editFileInputRef.current?.click()}
                      className="p-3.5 rounded-2xl border-2 border-dashed border-[#1e293b] hover:border-blue-500/50 bg-[#0e1626]/50 flex flex-col sm:flex-row items-center justify-between gap-3 cursor-pointer transition-colors text-center sm:text-left"
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-xl bg-blue-600/10 text-blue-400 flex items-center justify-center flex-shrink-0">
                          <Upload className="w-4 h-4" />
                        </div>
                        <div>
                          <span className="text-xs font-semibold text-white block">
                            {(editExistingScreenshots.length + editStagedNewFiles.length) > 0
                              ? 'Add More Chart Screenshots'
                              : 'Upload Trade Screenshots'}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            Select one or multiple images
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          editFileInputRef.current?.click();
                        }}
                        className="px-3 py-1.5 rounded-xl bg-[#162033] hover:bg-blue-600 text-slate-300 hover:text-white text-xs font-medium transition-colors"
                      >
                        + Browse Images
                      </button>
                    </div>

                    {/* Grid of Screenshots (Existing + Staged New) */}
                    {(editExistingScreenshots.length > 0 || editStagedNewFiles.length > 0) && (
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
                        {/* Existing Saved Screenshots */}
                        {editExistingScreenshots.map((shot, idx) => (
                          <div
                            key={`existing-${shot.id || idx}`}
                            className="group relative rounded-xl border border-[#1e293b] bg-[#0e1626] overflow-hidden shadow-sm hover:border-blue-500/40 transition-colors"
                          >
                            <div
                              className="h-24 w-full cursor-pointer overflow-hidden"
                              onClick={() => openLightbox(editExistingScreenshots, idx)}
                            >
                              <img
                                src={shot.url}
                                alt={shot.filename}
                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                              />
                            </div>
                            <div className="p-1.5 bg-[#0a0f1d] border-t border-[#1e293b] flex items-center justify-between text-[10px]">
                              <span className="text-slate-400 truncate max-w-[90px]" title={shot.filename}>
                                {shot.filename}
                              </span>
                              <span className="px-1 py-0.2 rounded text-[8px] bg-slate-800 text-slate-400 font-medium">
                                Saved
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleRemoveExistingScreenshot(shot.id, idx)}
                              className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-rose-600 hover:bg-rose-500 text-white flex items-center justify-center text-[10px] font-bold shadow-md transition-transform hover:scale-110"
                              title="Delete screenshot"
                            >
                              ✕
                            </button>
                          </div>
                        ))}

                        {/* Staged New Screenshots */}
                        {editStagedNewFiles.map((staged) => (
                          <div
                            key={`new-${staged.id}`}
                            className="group relative rounded-xl border border-emerald-500/40 bg-[#0e1626] overflow-hidden shadow-sm"
                          >
                            <div
                              className="h-24 w-full cursor-pointer overflow-hidden"
                              onClick={() => openLightbox([staged.preview], 0)}
                            >
                              <img
                                src={staged.preview}
                                alt={staged.name}
                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                              />
                            </div>
                            <div className="p-1.5 bg-[#0a0f1d] border-t border-[#1e293b] flex items-center justify-between text-[10px]">
                              <span className="text-slate-300 truncate max-w-[80px]" title={staged.name}>
                                {staged.name}
                              </span>
                              <span className="px-1 py-0.2 rounded text-[8px] bg-emerald-500/20 text-emerald-400 font-bold">
                                New
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleRemoveStagedNewFile(staged.id)}
                              className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-rose-600 hover:bg-rose-500 text-white flex items-center justify-center text-[10px] font-bold shadow-md transition-transform hover:scale-110"
                              title="Remove new file"
                            >
                              ✕
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex items-center justify-between pt-3 border-t border-[#1e293b]">
                <div className="flex items-center gap-2">
                  {editModalTab !== 'details' && (
                    <button
                      type="button"
                      onClick={() => setEditModalTab(editModalTab === 'journal' ? 'charges' : 'details')}
                      className="px-3.5 py-2 rounded-xl bg-[#0e1626] hover:bg-[#162033] text-slate-300 transition-colors font-medium text-xs"
                    >
                      ← Previous
                    </button>
                  )}
                  {editModalTab !== 'journal' && (
                    <button
                      type="button"
                      onClick={() => setEditModalTab(editModalTab === 'details' ? 'charges' : 'journal')}
                      className="px-3.5 py-2 rounded-xl bg-[#0e1626] hover:bg-[#162033] text-slate-300 transition-colors font-medium text-xs"
                    >
                      Next →
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowEditModal(false)}
                    className="px-4 py-2 rounded-xl bg-[#0e1626] hover:bg-[#162033] text-slate-400 hover:text-white transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingEdit}
                    className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold transition-all shadow-md shadow-blue-600/30 disabled:opacity-50"
                  >
                    {savingEdit ? 'Saving Changes...' : 'Save Changes'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Full Size Screenshot Modal (Multi-Image Lightbox) */}
      {lightboxState.isOpen && lightboxState.images.length > 0 && (
        <div
          onClick={closeLightbox}
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/90 backdrop-blur-md animate-fadeIn cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-5xl w-full max-h-[92vh] bg-[#121b2d] border border-[#1e293b] rounded-3xl p-3 sm:p-4 shadow-2xl overflow-hidden flex flex-col items-center"
          >
            {/* Header */}
            <div className="w-full flex items-center justify-between px-3 py-2 border-b border-[#1e293b] text-slate-300 text-xs">
              <div className="flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-blue-400" />
                <span className="font-semibold text-white">
                  {lightboxState.images[lightboxState.currentIndex]?.filename || 'Trade Chart Screenshot'}
                </span>
                {lightboxState.images.length > 1 && (
                  <span className="px-2 py-0.5 rounded-full bg-blue-600/20 text-blue-400 text-[10px] font-bold">
                    {lightboxState.currentIndex + 1} of {lightboxState.images.length}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={closeLightbox}
                className="p-1.5 rounded-xl hover:bg-[#1e293b] text-slate-400 hover:text-white transition-colors"
                title="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Main Image with Navigation Arrows */}
            <div className="relative w-full flex-1 min-h-[300px] max-h-[70vh] flex items-center justify-center p-2 overflow-hidden">
              <img
                src={lightboxState.images[lightboxState.currentIndex]?.url}
                alt={lightboxState.images[lightboxState.currentIndex]?.filename || 'Enlarged chart'}
                className="max-h-[68vh] max-w-full rounded-2xl object-contain shadow-xl"
              />

              {/* Prev Button */}
              {lightboxState.images.length > 1 && (
                <button
                  type="button"
                  onClick={prevLightboxImage}
                  className="absolute left-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/60 hover:bg-blue-600 text-white flex items-center justify-center shadow-lg transition-colors border border-white/10"
                  title="Previous image (←)"
                >
                  <ChevronLeft className="w-6 h-6" />
                </button>
              )}

              {/* Next Button */}
              {lightboxState.images.length > 1 && (
                <button
                  type="button"
                  onClick={nextLightboxImage}
                  className="absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/60 hover:bg-blue-600 text-white flex items-center justify-center shadow-lg transition-colors border border-white/10"
                  title="Next image (→)"
                >
                  <ChevronRight className="w-6 h-6" />
                </button>
              )}
            </div>

            {/* Filmstrip of Thumbnails (if multiple images) */}
            {lightboxState.images.length > 1 && (
              <div className="w-full flex items-center justify-center gap-2 pt-2 border-t border-[#1e293b] overflow-x-auto px-2">
                {lightboxState.images.map((item, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setLightboxState((prev) => ({ ...prev, currentIndex: idx }))}
                    className={`relative w-14 h-11 rounded-lg overflow-hidden border-2 transition-all flex-shrink-0 ${
                      idx === lightboxState.currentIndex
                        ? 'border-blue-500 scale-105 shadow-md shadow-blue-500/30'
                        : 'border-[#1e293b] opacity-60 hover:opacity-100'
                    }`}
                  >
                    <img src={item.url} alt="" className="w-full h-full object-cover" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Partial Exit Modal */}
      <PartialExitModal
        trade={partialExitTrade}
        isOpen={Boolean(partialExitTrade)}
        onClose={() => setPartialExitTrade(null)}
        onSuccess={(updated) => {
          fetchTrades();
          if (selectedTrade?.id === updated?.id) {
            setSelectedTrade(updated);
          }
        }}
      />

      {/* Edit Executed Order Modal */}
      <EditOrderModal
        trade={editingOrderData?.trade}
        order={editingOrderData?.order}
        isOpen={Boolean(editingOrderData)}
        onClose={() => setEditingOrderData(null)}
        onSuccess={(updated) => {
          fetchTrades();
          if (selectedTrade?.id === updated?.id) {
            setSelectedTrade(updated);
          }
        }}
      />

      {/* Bulk Import Modal */}
      <BulkImportModal
        isOpen={showBulkImportModal}
        onClose={() => setShowBulkImportModal(false)}
        onImportSuccess={() => {
          fetchTrades();
          fetchStats();
        }}
      />

      {/* Image Order Import Modal */}
      <ImageOrderImportModal
        isOpen={showImageOrderModal}
        onClose={() => setShowImageOrderModal(false)}
        onImportSuccess={() => {
          fetchTrades();
          fetchStats();
        }}
      />

      {/* Export Modal */}
      <ExportModal
        isOpen={showExportModal}
        onClose={() => setShowExportModal(false)}
        initialFilter={filter}
        initialFromDate={customFrom}
        initialToDate={customTo}
        initialIndex={selectedIndex}
        initialTradingType={selectedTradingType}
        initialOptionType={selectedOption}
        initialStrategy={selectedStrategy}
        lotSizes={lotSizes}
        tradeIndices={tradeIndices}
        tradeTradingTypes={tradeTradingTypes}
        tradeOptionTypes={tradeOptionTypes}
        tradeStrategies={tradeStrategies}
      />
      {/* Option Chain Modal */}
      <OptionChainModal
        isOpen={showOptionChainModal}
        onClose={() => setShowOptionChainModal(false)}
      />
    </div>
  );
}
