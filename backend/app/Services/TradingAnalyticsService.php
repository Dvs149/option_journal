<?php

namespace App\Services;

use App\Models\CapitalTransaction;
use App\Models\Trade;
use App\Models\TradingAccount;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Support\Collection;

class TradingAnalyticsService
{
    /**
     * Parse date range from filter string or custom dates.
     */
    public function resolveDateRange(?string $filter = 'this_month', ?string $fromDate = null, ?string $toDate = null): array
    {
        $today = Carbon::today('Asia/Kolkata');
        $cleanFilter = strtolower(trim((string) $filter));

        // If filter is explicitly 'custom' or empty, use explicit fromDate and toDate
        if (($cleanFilter === 'custom' || empty($cleanFilter)) && $fromDate && $toDate) {
            return [$fromDate, $toDate];
        }

        switch ($cleanFilter) {
            case 'today':
                return [$today->toDateString(), $today->toDateString()];
            case 'yesterday':
                $yesterday = $today->copy()->subDay();
                return [$yesterday->toDateString(), $yesterday->toDateString()];
            case 'tomorrow':
            case 'next_working_day': {
                $dayOfWeek = $today->dayOfWeek; // 0 = Sunday, 1 = Monday, ..., 5 = Friday, 6 = Saturday
                if ($dayOfWeek === Carbon::FRIDAY) {
                    $nextDay = $today->copy()->addDays(3);
                } elseif ($dayOfWeek === Carbon::SATURDAY) {
                    $nextDay = $today->copy()->addDays(2);
                } elseif ($dayOfWeek === Carbon::SUNDAY) {
                    $nextDay = $today->copy()->addDays(1);
                } else {
                    $nextDay = $today->copy()->addDay();
                }
                return [$nextDay->toDateString(), $nextDay->toDateString()];
            }
            case 'this_week':
                return [
                    $today->copy()->startOfWeek()->toDateString(),
                    $today->copy()->endOfWeek()->toDateString(),
                ];
            case 'week_1':
            case '1st_week': {
                $daysInMonth = $today->daysInMonth;
                $start = $today->copy()->startOfMonth();
                $end = $today->copy()->day(min(7, $daysInMonth));
                return [$start->toDateString(), $end->toDateString()];
            }
            case 'week_2':
            case '2nd_week': {
                $daysInMonth = $today->daysInMonth;
                $start = $today->copy()->day(min(8, $daysInMonth));
                $end = $today->copy()->day(min(14, $daysInMonth));
                return [$start->toDateString(), $end->toDateString()];
            }
            case 'week_3':
            case '3rd_week': {
                $daysInMonth = $today->daysInMonth;
                $start = $today->copy()->day(min(15, $daysInMonth));
                $end = $today->copy()->day(min(21, $daysInMonth));
                return [$start->toDateString(), $end->toDateString()];
            }
            case 'week_4':
            case '4th_week': {
                $daysInMonth = $today->daysInMonth;
                $start = $today->copy()->day(min(22, $daysInMonth));
                $end = $today->copy()->day(min(28, $daysInMonth));
                return [$start->toDateString(), $end->toDateString()];
            }
            case 'week_5':
            case '5th_week': {
                $daysInMonth = $today->daysInMonth;
                $start = $today->copy()->day(min(29, $daysInMonth));
                $end = $today->copy()->endOfMonth();
                return [$start->toDateString(), $end->toDateString()];
            }
            case '7d':
                return [
                    $today->copy()->subDays(6)->toDateString(),
                    $today->toDateString(),
                ];
            case '1m':
            case 'this_month':
                return [
                    $today->copy()->startOfMonth()->toDateString(),
                    $today->copy()->endOfMonth()->toDateString(),
                ];
            case 'last_month':
                $lastMonth = $today->copy()->subMonth();
                return [
                    $lastMonth->copy()->startOfMonth()->toDateString(),
                    $lastMonth->copy()->endOfMonth()->toDateString(),
                ];
            case '3m':
                return [
                    $today->copy()->subMonths(2)->startOfMonth()->toDateString(),
                    $today->copy()->endOfMonth()->toDateString(),
                ];
            case '6m':
                return [
                    $today->copy()->subMonths(5)->startOfMonth()->toDateString(),
                    $today->copy()->endOfMonth()->toDateString(),
                ];
            case 'ytd':
            case 'this_year':
                return [
                    $today->copy()->startOfYear()->toDateString(),
                    $today->copy()->endOfYear()->toDateString(),
                ];
            case '1y':
                return [
                    $today->copy()->subYear()->toDateString(),
                    $today->toDateString(),
                ];
            case 'custom':
                $start = $fromDate ?: $today->copy()->startOfMonth()->toDateString();
                $end = $toDate ?: $today->toDateString();
                return [$start, $end];
            case 'all':
            default:
                return [null, null];
        }
    }

    /**
     * Compute complete dashboard statistics and charts.
     */
    public function getDashboardData(User $user, ?int $accountId = null, string $filter = 'this_month', ?string $fromDate = null, ?string $toDate = null): array
    {
        $account = $accountId 
            ? $user->tradingAccounts()->find($accountId) 
            : ($user->defaultAccount ?: $user->tradingAccounts()->first());

        if (!$account) {
            // Create default account if none exists
            $account = TradingAccount::create([
                'user_id' => $user->id,
                'account_name' => 'Primary Trading Account',
                'broker_name' => 'Zerodha',
                'initial_capital' => 500000.00,
                'daily_profit_target' => 20000.00,
                'daily_max_loss' => 25000.00,
                'monthly_profit_target' => 150000.00,
                'monthly_max_loss' => 100000.00,
                'is_default' => true,
            ]);
        }

        [$startDate, $endDate] = $this->resolveDateRange($filter, $fromDate, $toDate);

        // All trades for equity curve and total capital calculation
        $allTradesQuery = Trade::with('orders')
            ->where('user_id', $user->id)
            ->where('trading_account_id', $account->id)
            ->orderBy('trade_date', 'asc')
            ->orderBy('id', 'asc');

        $allTrades = $allTradesQuery->get();

        // Filtered trades for current view
        $filteredTrades = $allTrades->filter(function ($trade) use ($startDate, $endDate) {
            $tDate = $trade->effective_date;
            if ($startDate && $tDate < $startDate) return false;
            if ($endDate && $tDate > $endDate) return false;
            return true;
        })->values();

        // Capital transactions
        $capitalTransactions = CapitalTransaction::where('user_id', $user->id)
            ->where('trading_account_id', $account->id)
            ->orderBy('transaction_date', 'asc')
            ->get();

        $totalDeposits = (float) $capitalTransactions->where('transaction_type', 'deposit')->sum('amount');
        $totalWithdrawals = (float) $capitalTransactions->where('transaction_type', 'withdrawal')->sum('amount');
        $netCapitalInflow = $totalDeposits - $totalWithdrawals;

        $allLifetimeNetPnl = (float) $allTrades->sum('net_pnl');
        $currentCapital = (float) $account->initial_capital + $netCapitalInflow + $allLifetimeNetPnl;

        // Lifetime Peak and Drawdown calculation
        $drawdownStats = $this->calculateDrawdown($account->initial_capital, $capitalTransactions, $allTrades);

        // Core aggregate stats on filtered trades (only realized profit/loss from closed trades or closed positions)
        $closedTrades = $filteredTrades->filter(fn($t) => $t->status !== 'OPEN');
        $totalGrossProfit = (float) $closedTrades->sum('gross_profit');
        $totalGrossLoss = (float) $closedTrades->sum('gross_loss');
        $totalCharges = (float) $filteredTrades->sum('total_charges');
        $totalNetProfit = (float) $filteredTrades->sum('net_pnl');

        $profitFactor = $totalGrossLoss > 0 
            ? round($totalGrossProfit / $totalGrossLoss, 2) 
            : ($totalGrossProfit > 0 ? 99.99 : 0.00);

        // Today's, Week's, Month's P&L
        $todayStr = Carbon::today('Asia/Kolkata')->toDateString();
        $todaysTrades = $allTrades->filter(fn($t) => $t->effective_date === $todayStr);
        $todayPnl = (float) $todaysTrades->sum('net_pnl');

        $weekStart = Carbon::today('Asia/Kolkata')->startOfWeek()->toDateString();
        $weekEnd = Carbon::today('Asia/Kolkata')->endOfWeek()->toDateString();
        $thisWeekPnl = (float) $allTrades->filter(function ($t) use ($weekStart, $weekEnd) {
            $d = $t->effective_date;
            return $d >= $weekStart && $d <= $weekEnd;
        })->sum('net_pnl');

        $monthStart = Carbon::today('Asia/Kolkata')->startOfMonth()->toDateString();
        $monthEnd = Carbon::today('Asia/Kolkata')->endOfMonth()->toDateString();
        $thisMonthPnl = (float) $allTrades->filter(function ($t) use ($monthStart, $monthEnd) {
            $d = $t->effective_date;
            return $d >= $monthStart && $d <= $monthEnd;
        })->sum('net_pnl');

        // Daily grouping for win rate and daily stats
        $dailyGrouped = $filteredTrades->groupBy(fn($t) => $t->effective_date)->map(function ($trades, $date) {
            $closed = $trades->filter(fn($t) => $t->status !== 'OPEN');
            $hasClosed = $closed->isNotEmpty();
            $net = (float) $trades->sum('net_pnl');
            $grossP = (float) $closed->sum('gross_profit');
            $grossL = (float) $closed->sum('gross_loss');
            $charges = (float) $trades->sum('total_charges');

            $status = 'breakeven';
            if ($hasClosed) {
                $status = $net > 0 ? 'win' : ($net < 0 ? 'loss' : 'breakeven');
            }

            return [
                'date' => $date,
                'net_pnl' => round($net, 2),
                'gross_profit' => round($grossP, 2),
                'gross_loss' => round($grossL, 2),
                'total_charges' => round($charges, 2),
                'trades_count' => $trades->count(),
                'status' => $status,
            ];
        })->sortBy('date')->values();

        $totalTradingDays = $dailyGrouped->count();
        $winningDays = $dailyGrouped->where('status', 'win')->count();
        $losingDays = $dailyGrouped->where('status', 'loss')->count();
        $breakevenDays = $dailyGrouped->where('status', 'breakeven')->count();

        $winRate = $totalTradingDays > 0 ? round(($winningDays / $totalTradingDays) * 100, 1) : 0.0;

        $winningDaysCollection = $dailyGrouped->where('status', 'win');
        $losingDaysCollection = $dailyGrouped->where('status', 'loss');

        $avgDailyProfit = $winningDays > 0 ? round($winningDaysCollection->sum('net_pnl') / $winningDays, 2) : 0.00;
        $avgDailyLoss = $losingDays > 0 ? round(abs($losingDaysCollection->sum('net_pnl')) / $losingDays, 2) : 0.00;

        // Trade-level win rate (only counting closed or partially-closed trades)
        $closedTrades = $filteredTrades->where('status', '!=', 'OPEN');
        $totalClosedTrades = $closedTrades->count();
        $winningTrades = $closedTrades->where('net_pnl', '>', 0)->count();
        $losingTrades = $closedTrades->where('net_pnl', '<', 0)->count();
        $tradeWinRate = $totalClosedTrades > 0 ? round(($winningTrades / $totalClosedTrades) * 100, 1) : 0.0;

        // Daily P&L Series for Chart
        $dailyChartData = $dailyGrouped->map(function ($day) {
            $dateClean = Carbon::parse($day['date'])->format('Y-m-d');
            return [
                'date' => $dateClean,
                'displayDate' => Carbon::parse($day['date'])->format('d M'),
                'pnl' => (float) $day['net_pnl'],
                'net_pnl' => (float) $day['net_pnl'],
                'grossProfit' => (float) $day['gross_profit'],
                'grossLoss' => (float) $day['gross_loss'],
                'trades' => (int) $day['trades_count'],
            ];
        })->values();

        // Cumulative P&L / Equity Curve Series
        $equityCurveData = $this->buildEquityCurveSeries($account->initial_capital, $allTrades, $startDate, $endDate);

        // Monthly P&L Chart Data (current year by default)
        $monthlyChartData = $this->buildMonthlyPnlSeries($allTrades);

        // Index-wise Performance
        $indexPerformance = $this->buildIndexPerformance($filteredTrades, $totalNetProfit);

        // CE vs PE Performance
        $cePePerformance = $this->buildCePePerformance($filteredTrades, $totalNetProfit);

        // Strategy Performance
        $strategyPerformance = $this->buildStrategyPerformance($filteredTrades);

        // Recent 5 Trades
        $recentTrades = $allTrades->sortByDesc('trade_date')->sortByDesc('id')->take(5)->map(function ($trade) {
            $formattedDate = Carbon::parse($trade->trade_date)->format('Y-m-d');
            return [
                'id' => $trade->id,
                'trade_date' => $formattedDate,
                'display_date' => Carbon::parse($trade->trade_date)->format('d M Y'),
                'index_name' => $trade->index_name,
                'trading_type' => $trade->trading_type,
                'option_type' => $trade->option_type,
                'strategy_name' => $trade->strategy_name,
                'strike_price' => $trade->strike_price,
                'lots' => $trade->lots,
                'net_pnl' => (float) $trade->net_pnl,
            ];
        })->values();

        // Risk & Streaks summary
        $riskSummary = $this->calculateRiskSummary($account, $todaysTrades, $allTrades, $drawdownStats['max_drawdown']);

        // ROI calculation
        $investedCapital = (float) $account->initial_capital + max(0, $netCapitalInflow);
        $overallRoi = $investedCapital > 0 ? round(($allLifetimeNetPnl / $investedCapital) * 100, 2) : 0.0;
        $periodRoi = $investedCapital > 0 ? round(($totalNetProfit / $investedCapital) * 100, 2) : 0.0;
        $grossProfitPct = $investedCapital > 0 ? round(($totalGrossProfit / $investedCapital) * 100, 2) : 0.0;
        $grossLossPct = $investedCapital > 0 ? round(($totalGrossLoss / $investedCapital) * 100, 2) : 0.0;
        $todayPnlPct = $investedCapital > 0 ? round(($todayPnl / $investedCapital) * 100, 2) : 0.0;
        $thisMonthPnlPct = $investedCapital > 0 ? round(($thisMonthPnl / $investedCapital) * 100, 2) : 0.0;

        return [
            'account' => [
                'id' => $account->id,
                'account_name' => $account->account_name,
                'broker_name' => $account->broker_name,
                'initial_capital' => (float) $account->initial_capital,
                'daily_profit_target' => (float) $account->daily_profit_target,
                'daily_max_loss' => (float) $account->daily_max_loss,
                'monthly_profit_target' => (float) $account->monthly_profit_target,
                'monthly_max_loss' => (float) $account->monthly_max_loss,
            ],
            'date_range' => [
                'filter' => $filter,
                'start_date' => $startDate,
                'end_date' => $endDate,
                'display' => $startDate && $endDate
                    ? ($startDate === $endDate
                        ? Carbon::parse($startDate)->format('d M Y')
                        : Carbon::parse($startDate)->format('d M Y') . ' - ' . Carbon::parse($endDate)->format('d M Y'))
                    : 'All Time',
            ],
            'stats' => [
                'total_net_profit' => round($totalNetProfit, 2),
                'total_gross_profit' => round($totalGrossProfit, 2),
                'total_gross_loss' => round($totalGrossLoss, 2),
                'total_charges' => round($totalCharges, 2),
                'today_pnl' => round($todayPnl, 2),
                'this_week_pnl' => round($thisWeekPnl, 2),
                'this_month_pnl' => round($thisMonthPnl, 2),
                'current_capital' => round($currentCapital, 2),
                'total_trading_days' => $totalTradingDays,
                'winning_days' => $winningDays,
                'losing_days' => $losingDays,
                'breakeven_days' => $breakevenDays,
                'win_rate' => $winRate,
                'trade_win_rate' => $tradeWinRate,
                'total_trades' => $totalClosedTrades,
                'avg_daily_profit' => round($avgDailyProfit, 2),
                'avg_daily_loss' => round($avgDailyLoss, 2),
                'max_drawdown' => round($drawdownStats['max_drawdown'], 2),
                'max_drawdown_pct' => round($drawdownStats['max_drawdown_pct'], 2),
                'current_drawdown' => round($drawdownStats['current_drawdown'], 2),
                'profit_factor' => $profitFactor,
                'overall_roi' => $overallRoi,
                'period_roi' => $periodRoi,
                'gross_profit_pct' => $grossProfitPct,
                'gross_loss_pct' => $grossLossPct,
                'today_pnl_pct' => $todayPnlPct,
                'this_month_pnl_pct' => $thisMonthPnlPct,
                'invested_capital' => round($investedCapital, 2),
                'initial_capital' => round((float) $account->initial_capital, 2),
                'highest_capital' => round($drawdownStats['highest_capital'], 2),
            ],
            'charts' => [
                'daily_pnl' => $dailyChartData,
                'equity_curve' => $equityCurveData,
                'drawdown_curve' => $equityCurveData,
                'monthly_pnl' => $monthlyChartData,
                'index_performance' => $indexPerformance,
                'ce_pe_performance' => $cePePerformance,
            ],
            'strategy_performance' => $strategyPerformance,
            'recent_trades' => $recentTrades,
            'risk_management' => $riskSummary,
        ];
    }

    /**
     * Build Equity Curve series.
     */
    public function buildEquityCurveSeries(float $initialCapital, Collection $trades, ?string $startDate = null, ?string $endDate = null): array
    {
        $daily = $trades->groupBy(fn($t) => $t->effective_date ?? Carbon::parse($t->trade_date)->toDateString())->sortKeys();
        
        $cumulativePnl = 0.0;
        $runningCapital = $initialCapital;
        $peakCapital = $initialCapital;
        $series = [];

        foreach ($daily as $date => $dayTrades) {
            $dayPnl = (float) $dayTrades->sum('net_pnl');
            $cumulativePnl += $dayPnl;
            $runningCapital += $dayPnl;

            if ($runningCapital > $peakCapital) {
                $peakCapital = $runningCapital;
            }

            $drawdown = $peakCapital - $runningCapital;

            if ((!$startDate || $date >= $startDate) && (!$endDate || $date <= $endDate)) {
                $series[] = [
                    'date' => $date,
                    'displayDate' => Carbon::parse($date)->format('d M'),
                    'pnl' => round($dayPnl, 2),
                    'cumulative_pnl' => round($cumulativePnl, 2),
                    'capital' => round($runningCapital, 2),
                    'drawdown' => round($drawdown, 2),
                    'peak' => round($peakCapital, 2),
                ];
            }
        }

        return $series;
    }

    /**
     * Calculate peak, max drawdown, and current drawdown.
     */
    public function calculateDrawdown(float $initialCapital, Collection $capitalTransactions, Collection $trades): array
    {
        $runningCapital = $initialCapital;
        $peakCapital = $initialCapital;
        $maxDrawdown = 0.0;
        $maxDrawdownPct = 0.0;

        $dailyTrades = $trades->groupBy(fn($t) => $t->effective_date ?? Carbon::parse($t->trade_date)->toDateString())->sortKeys();

        foreach ($dailyTrades as $date => $dayTrades) {
            $dayPnl = (float) $dayTrades->sum('net_pnl');
            $runningCapital += $dayPnl;

            if ($runningCapital > $peakCapital) {
                $peakCapital = $runningCapital;
            }

            $currentDd = $peakCapital - $runningCapital;
            if ($currentDd > $maxDrawdown) {
                $maxDrawdown = $currentDd;
                $maxDrawdownPct = $peakCapital > 0 ? ($maxDrawdown / $peakCapital) * 100 : 0.0;
            }
        }

        $currentDrawdown = max(0, $peakCapital - $runningCapital);

        return [
            'highest_capital' => $peakCapital,
            'max_drawdown' => $maxDrawdown,
            'max_drawdown_pct' => $maxDrawdownPct,
            'current_drawdown' => $currentDrawdown,
        ];
    }

    /**
     * Monthly P&L grouped by year and month.
     */
    public function buildMonthlyPnlSeries(Collection $trades, ?int $year = null): array
    {
        $year = $year ?: Carbon::today('Asia/Kolkata')->year;
        $months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        
        $result = [];
        for ($m = 1; $m <= 12; $m++) {
            $monthNum = str_pad($m, 2, '0', STR_PAD_LEFT);
            $prefix = "{$year}-{$monthNum}";
            $monthTrades = $trades->filter(fn($t) => str_starts_with(Carbon::parse($t->trade_date)->toDateString(), $prefix));
            $net = (float) $monthTrades->sum('net_pnl');
            $grossP = (float) $monthTrades->sum('gross_profit');
            $grossL = (float) $monthTrades->sum('gross_loss');

            $result[] = [
                'month' => $months[$m - 1],
                'month_num' => $m,
                'year' => $year,
                'pnl' => round($net, 2),
                'gross_profit' => round($grossP, 2),
                'gross_loss' => round($grossL, 2),
                'trades_count' => $monthTrades->count(),
            ];
        }

        return $result;
    }

    /**
     * Index-wise performance aggregation.
     */
    public function buildIndexPerformance(Collection $trades, float $totalNetProfit): array
    {
        $grouped = $trades->groupBy('index_name');
        $result = [];

        $colors = [
            'NIFTY' => '#3b82f6',
            'BANKNIFTY' => '#06b6d4',
            'SENSEX' => '#8b5cf6',
            'BANKEX' => '#f97316',
            'STOCKS' => '#ec4899',
            'FINNIFTY' => '#10b981',
            'MIDCPNIFTY' => '#eab308',
        ];

        $totalAbsPnl = (float) $trades->sum(fn($t) => abs((float) $t->net_pnl));

        foreach ($grouped as $index => $idxTrades) {
            $net = (float) $idxTrades->sum('net_pnl');
            $absNet = abs($net);
            $pct = $totalAbsPnl > 0 ? round(($absNet / $totalAbsPnl) * 100, 1) : 0.0;
            $wins = $idxTrades->where('net_pnl', '>', 0)->count();

            $result[] = [
                'name' => $index,
                'net_pnl' => round($net, 2),
                'trades' => $idxTrades->count(),
                'win_rate' => $idxTrades->count() > 0 ? round(($wins / $idxTrades->count()) * 100, 1) : 0,
                'percentage' => $pct,
                'color' => $colors[$index] ?? '#64748b',
            ];
        }

        usort($result, fn($a, $b) => $b['net_pnl'] <=> $a['net_pnl']);

        return [
            'total_net_pnl' => round($totalNetProfit, 2),
            'items' => $result,
        ];
    }

    /**
     * CE vs PE performance aggregation.
     */
    public function buildCePePerformance(Collection $trades, float $totalNetProfit): array
    {
        $grouped = $trades->groupBy('option_type');
        $result = [];

        $colors = [
            'CE' => '#3b82f6',
            'PE' => '#ef4444',
            'Both' => '#f97316',
        ];

        $totalAbsPnl = (float) $trades->sum(fn($t) => abs((float) $t->net_pnl));

        foreach (['CE', 'PE', 'Both'] as $type) {
            $typeTrades = $grouped->get($type, collect());
            $net = (float) $typeTrades->sum('net_pnl');
            $pct = $totalAbsPnl > 0 ? round((abs($net) / $totalAbsPnl) * 100, 1) : 0.0;
            $wins = $typeTrades->where('net_pnl', '>', 0)->count();

            $result[] = [
                'name' => $type,
                'net_pnl' => round($net, 2),
                'trades' => $typeTrades->count(),
                'win_rate' => $typeTrades->count() > 0 ? round(($wins / $typeTrades->count()) * 100, 1) : 0,
                'percentage' => $pct,
                'color' => $colors[$type] ?? '#94a3b8',
            ];
        }

        return [
            'total_net_pnl' => round($totalNetProfit, 2),
            'items' => $result,
        ];
    }

    /**
     * Strategy performance table.
     */
    public function buildStrategyPerformance(Collection $trades): array
    {
        $grouped = $trades->groupBy('strategy_name');
        $result = [];

        foreach ($grouped as $strategy => $stTrades) {
            $net = (float) $stTrades->sum('net_pnl');
            $totalCount = $stTrades->count();
            $wins = $stTrades->where('net_pnl', '>', 0)->count();
            $losses = $stTrades->where('net_pnl', '<', 0)->count();
            $winTrades = $stTrades->where('net_pnl', '>', 0);
            $lossTrades = $stTrades->where('net_pnl', '<', 0);

            $result[] = [
                'strategy' => $strategy,
                'total_trades' => $totalCount,
                'winning_trades' => $wins,
                'losing_trades' => $losses,
                'win_rate' => $totalCount > 0 ? round(($wins / $totalCount) * 100, 1) : 0.0,
                'net_pnl' => round($net, 2),
                'avg_profit' => $wins > 0 ? round($winTrades->sum('net_pnl') / $wins, 2) : 0.00,
                'avg_loss' => $losses > 0 ? round(abs($lossTrades->sum('net_pnl')) / $losses, 2) : 0.00,
            ];
        }

        usort($result, fn($a, $b) => $b['net_pnl'] <=> $a['net_pnl']);

        return $result;
    }

    /**
     * Risk Management & alert summaries.
     */
    public function calculateRiskSummary(TradingAccount $account, Collection $todaysTrades, Collection $allTrades, float $maxDrawdown): array
    {
        $todayNet = (float) $todaysTrades->sum('net_pnl');
        $todayGrossLoss = (float) $todaysTrades->sum('gross_loss') + (float) $todaysTrades->sum('total_charges');
        $todayCurrentLoss = $todayNet < 0 ? abs($todayNet) : 0.0;
        $todayCurrentProfit = $todayNet > 0 ? $todayNet : 0.0;

        // Consecutive winning / losing streaks
        $daily = $allTrades->groupBy(fn($t) => $t->effective_date)->sortKeysDesc();
        $consecutiveWins = 0;
        $consecutiveLosses = 0;

        $streakType = null;
        foreach ($daily as $date => $dayTrades) {
            $net = (float) $dayTrades->sum('net_pnl');
            if ($net > 0) {
                if ($streakType === null || $streakType === 'win') {
                    $streakType = 'win';
                    $consecutiveWins++;
                } else {
                    break;
                }
            } elseif ($net < 0) {
                if ($streakType === null || $streakType === 'loss') {
                    $streakType = 'loss';
                    $consecutiveLosses++;
                } else {
                    break;
                }
            }
        }

        $dailyLossLimit = (float) $account->daily_max_loss;
        $dailyProfitTarget = (float) $account->daily_profit_target;
        $maxDrawdownLimit = (float) $account->monthly_max_loss; // or custom limit

        $alerts = [];
        if ($dailyLossLimit > 0 && $todayCurrentLoss >= $dailyLossLimit) {
            $alerts[] = [
                'type' => 'danger',
                'message' => 'Daily Maximum Loss limit reached! Consider halting further trading today.',
            ];
        } elseif ($dailyLossLimit > 0 && $todayCurrentLoss >= ($dailyLossLimit * 0.8)) {
            $alerts[] = [
                'type' => 'warning',
                'message' => 'Approaching Daily Maximum Loss limit (80% reached).',
            ];
        }

        if ($dailyProfitTarget > 0 && $todayCurrentProfit >= $dailyProfitTarget) {
            $alerts[] = [
                'type' => 'success',
                'message' => 'Daily Profit Target achieved! Protect your capital.',
            ];
        }

        if ($consecutiveLosses >= 3) {
            $alerts[] = [
                'type' => 'warning',
                'message' => "Caution: {$consecutiveLosses} consecutive losing days recorded. Review strategy and risk parameters.",
            ];
        }

        return [
            'daily_loss_limit' => $dailyLossLimit,
            'daily_current_loss' => round($todayCurrentLoss, 2),
            'daily_profit_target' => $dailyProfitTarget,
            'daily_current_profit' => round($todayCurrentProfit, 2),
            'max_drawdown_limit' => $maxDrawdownLimit,
            'current_drawdown' => round($maxDrawdown, 2),
            'consecutive_loss_days' => $consecutiveLosses,
            'consecutive_win_days' => $consecutiveWins,
            'alerts' => $alerts,
        ];
    }

    /**
     * Resolve target trading account or default account for user.
     */
    protected function resolveCalendarAccount(User $user, ?int $accountId): ?TradingAccount
    {
        return $accountId
            ? $user->tradingAccounts()->find($accountId)
            : ($user->defaultAccount ?: $user->tradingAccounts()->first());
    }

    /**
     * Effective net P&L for a single trade (handles open trades with charges).
     */
    protected function computeEffectiveTradeNetPnl(Trade $trade): float
    {
        if ($trade->status === 'OPEN' && (float) $trade->net_pnl === 0.0) {
            return -abs((float) ($trade->total_charges ?? 0));
        }
        return (float) ($trade->net_pnl ?? 0);
    }

    /**
     * Sum effective net P&L across a collection of trades.
     */
    protected function computeEffectiveTradesNetPnl(Collection $trades): float
    {
        return (float) $trades->sum(fn($t) => $this->computeEffectiveTradeNetPnl($t));
    }

    /**
     * Serialize trade consistently for calendar day/month/year inspection tables.
     */
    protected function formatTradeForCalendar(Trade $t): array
    {
        $arr = $t->toArray();
        $arr['time'] = $t->effective_time;
        $arr['trade_date'] = $t->trade_date instanceof \DateTimeInterface ? $t->trade_date->format('Y-m-d') : (string) $t->trade_date;
        $arr['exit_date'] = $t->exit_date ? ($t->exit_date instanceof \DateTimeInterface ? $t->exit_date->format('Y-m-d') : (string) $t->exit_date) : null;
        $arr['expiry_date'] = $t->expiry_date ? ($t->expiry_date instanceof \DateTimeInterface ? $t->expiry_date->format('Y-m-d') : (string) $t->expiry_date) : null;
        $arr['effective_date'] = $t->effective_date;
        $arr['gross_profit'] = (float) $t->gross_profit;
        $arr['gross_loss'] = (float) $t->gross_loss;
        $arr['total_charges'] = (float) $t->total_charges;
        $arr['net_pnl'] = (float) $t->net_pnl;
        $arr['lots'] = (int) ($t->lots ?? 1);
        return $arr;
    }

    /**
     * Collect all distinct years containing trades (plus current year), sorted ascending.
     */
    protected function getAvailableYearsForAccount(User $user, ?TradingAccount $account): array
    {
        $currentYear = Carbon::today('Asia/Kolkata')->year;
        $dates = Trade::with('orders')
            ->where('user_id', $user->id)
            ->when($account, fn($q) => $q->where('trading_account_id', $account->id))
            ->get()
            ->map(fn($t) => (int) substr($t->effective_date, 0, 4))
            ->filter(fn($y) => $y >= 2000 && $y <= 2100)
            ->unique()
            ->values()
            ->all();

        if (!in_array($currentYear, $dates, true)) {
            $dates[] = $currentYear;
        }
        sort($dates);
        return array_values($dates);
    }

    /**
     * Heatmap and Calendar month data (Day-wise view).
     */
    public function getTradingCalendar(User $user, ?int $accountId, int $year, int $month): array
    {
        $account = $this->resolveCalendarAccount($user, $accountId);

        $monthStr = str_pad($month, 2, '0', STR_PAD_LEFT);
        $prefix = "{$year}-{$monthStr}";

        $startOfMonth = Carbon::createFromDate($year, $month, 1)->startOfMonth()->toDateString();
        $endOfMonth = Carbon::createFromDate($year, $month, 1)->endOfMonth()->toDateString();

        $trades = Trade::with('orders')
            ->where('user_id', $user->id)
            ->when($account, fn($q) => $q->where('trading_account_id', $account->id))
            ->where(function ($query) use ($startOfMonth, $endOfMonth) {
                $query->whereBetween('trade_date', [$startOfMonth, $endOfMonth])
                    ->orWhereBetween('exit_date', [$startOfMonth, $endOfMonth])
                    ->orWhereHas('orders', function ($q) use ($startOfMonth, $endOfMonth) {
                        $q->whereBetween('order_date', [$startOfMonth, $endOfMonth]);
                    });
            })
            ->get();

        $trades = $trades->filter(function ($t) use ($prefix) {
            return str_starts_with($t->effective_date, $prefix);
        })->sortBy(fn($t) => $t->effective_date)->values();

        $daily = $trades->groupBy(fn($t) => $t->effective_date)->map(function ($dayTrades, $date) {
            $net = $this->computeEffectiveTradesNetPnl($dayTrades);
            $grossP = (float) $dayTrades->sum('gross_profit');
            $grossL = (float) $dayTrades->sum('gross_loss');
            $charges = (float) $dayTrades->sum('total_charges');

            $sortedTrades = $dayTrades->sortByDesc('id')->values();

            return [
                'date' => $date,
                'day' => (int) Carbon::parse($date)->format('j'),
                'weekday' => Carbon::parse($date)->format('l'),
                'net_pnl' => round($net, 2),
                'gross_profit' => round($grossP, 2),
                'gross_loss' => round($grossL, 2),
                'total_charges' => round($charges, 2),
                'trade_count' => $dayTrades->count(),
                'status' => $net > 0 ? 'profit' : ($net < 0 ? 'loss' : 'breakeven'),
                'trades' => $sortedTrades->map(fn($t) => $this->formatTradeForCalendar($t))->values(),
            ];
        });

        // Weekday analytics (Monday - Friday)
        $weekdayStats = $this->calculateWeekdayAnalytics($trades);

        $totalNet = $this->computeEffectiveTradesNetPnl($trades);
        $tradingDays = $daily->count();
        $winDays = $daily->where('status', 'profit')->count();
        $lossDays = $daily->where('status', 'loss')->count();
        $initialCapital = $account ? (float) $account->initial_capital : 0.0;
        $totalTrades = $trades->count();
        $winTrades = $trades->filter(fn($t) => $this->computeEffectiveTradeNetPnl($t) > 0)->count();
        $lossTrades = $trades->filter(fn($t) => $this->computeEffectiveTradeNetPnl($t) < 0)->count();
        $tradeWinRate = $totalTrades > 0 ? round(($winTrades / $totalTrades) * 100, 1) : 0.0;
        $roi = $initialCapital > 0 ? round(($totalNet / $initialCapital) * 100, 2) : 0.0;

        $holidays = self::getMarketHolidays($year, $month);

        return [
            'view' => 'day',
            'year' => $year,
            'month' => $month,
            'month_name' => Carbon::createFromDate($year, $month, 1)->format('F'),
            'total_net_pnl' => round($totalNet, 2),
            'initial_capital' => $initialCapital,
            'roi' => $roi,
            'total_trades' => $totalTrades,
            'winning_trades' => $winTrades,
            'losing_trades' => $lossTrades,
            'trade_win_rate' => $tradeWinRate,
            'total_trading_days' => $tradingDays,
            'winning_days' => $winDays,
            'losing_days' => $lossDays,
            'win_rate' => $tradingDays > 0 ? round(($winDays / $tradingDays) * 100, 1) : 0,
            'holidays' => $holidays,
            'days' => $daily->values(),
            'weekday_analytics' => $weekdayStats,
            'month_weeks' => $this->getMonthWeeksPnl($user, $accountId, $year, $month),
            'available_years' => $this->getAvailableYearsForAccount($user, $account),
        ];
    }

    /**
     * Month-wise Calendar breakdown for a given year (Jan - Dec).
     */
    public function getMonthWiseCalendar(User $user, ?int $accountId, int $year): array
    {
        $account = $this->resolveCalendarAccount($user, $accountId);
        $prefix = "{$year}-";

        $startOfYear = Carbon::createFromDate($year, 1, 1)->startOfYear()->toDateString();
        $endOfYear = Carbon::createFromDate($year, 12, 31)->endOfYear()->toDateString();

        $trades = Trade::with('orders')
            ->where('user_id', $user->id)
            ->when($account, fn($q) => $q->where('trading_account_id', $account->id))
            ->where(function ($query) use ($startOfYear, $endOfYear) {
                $query->whereBetween('trade_date', [$startOfYear, $endOfYear])
                    ->orWhereBetween('exit_date', [$startOfYear, $endOfYear])
                    ->orWhereHas('orders', function ($q) use ($startOfYear, $endOfYear) {
                        $q->whereBetween('order_date', [$startOfYear, $endOfYear]);
                    });
            })
            ->get();

        $yearTrades = $trades->filter(fn($t) => str_starts_with($t->effective_date, $prefix))
            ->sortBy(fn($t) => $t->effective_date)
            ->values();

        $initialCapital = $account ? (float) $account->initial_capital : 0.0;
        $tradesByMonth = $yearTrades->groupBy(fn($t) => (int) substr($t->effective_date, 5, 2));

        $months = [];
        $activeMonths = 0;
        $winMonths = 0;
        $lossMonths = 0;
        $totalTradingDays = 0;
        $totalWinDays = 0;
        $totalLossDays = 0;

        for ($m = 1; $m <= 12; $m++) {
            $cDate = Carbon::createFromDate($year, $m, 1);
            $mTrades = $tradesByMonth->get($m, collect());
            $count = $mTrades->count();
            $net = $this->computeEffectiveTradesNetPnl($mTrades);
            $grossP = (float) $mTrades->sum('gross_profit');
            $grossL = (float) $mTrades->sum('gross_loss');
            $charges = (float) $mTrades->sum('total_charges');

            $dailyGroups = $mTrades->groupBy(fn($t) => $t->effective_date);
            $mDays = $dailyGroups->count();
            $mWinDays = $dailyGroups->filter(fn($dg) => $this->computeEffectiveTradesNetPnl($dg) > 0)->count();
            $mLossDays = $dailyGroups->filter(fn($dg) => $this->computeEffectiveTradesNetPnl($dg) < 0)->count();

            $totalTradingDays += $mDays;
            $totalWinDays += $mWinDays;
            $totalLossDays += $mLossDays;

            $mWinTrades = $mTrades->filter(fn($t) => $this->computeEffectiveTradeNetPnl($t) > 0)->count();
            $mLossTrades = $mTrades->filter(fn($t) => $this->computeEffectiveTradeNetPnl($t) < 0)->count();
            $mTradeWinRate = $count > 0 ? round(($mWinTrades / $count) * 100, 1) : 0.0;
            $mRoi = $initialCapital > 0 ? round(($net / $initialCapital) * 100, 2) : 0.0;

            $status = 'no_trades';
            if ($count > 0) {
                $activeMonths++;
                if ($net > 0) {
                    $status = 'profit';
                    $winMonths++;
                } elseif ($net < 0) {
                    $status = 'loss';
                    $lossMonths++;
                } else {
                    $status = 'breakeven';
                }
            }

            $sortedTrades = $mTrades->sortByDesc(fn($t) => $t->effective_date . '-' . str_pad((string) $t->id, 10, '0', STR_PAD_LEFT))->values();

            $months[] = [
                'year' => $year,
                'month' => $m,
                'month_name' => $cDate->format('F'),
                'short_name' => $cDate->format('M'),
                'net_pnl' => round($net, 2),
                'gross_profit' => round($grossP, 2),
                'gross_loss' => round($grossL, 2),
                'total_charges' => round($charges, 2),
                'trade_count' => $count,
                'winning_trades' => $mWinTrades,
                'losing_trades' => $mLossTrades,
                'trade_win_rate' => $mTradeWinRate,
                'trading_days' => $mDays,
                'winning_days' => $mWinDays,
                'losing_days' => $mLossDays,
                'roi' => $mRoi,
                'status' => $status,
                'trades' => $sortedTrades->map(fn($t) => $this->formatTradeForCalendar($t))->values(),
            ];
        }

        $totalNet = $this->computeEffectiveTradesNetPnl($yearTrades);
        $totalTrades = $yearTrades->count();
        $winTrades = $yearTrades->filter(fn($t) => $this->computeEffectiveTradeNetPnl($t) > 0)->count();
        $lossTrades = $yearTrades->filter(fn($t) => $this->computeEffectiveTradeNetPnl($t) < 0)->count();
        $tradeWinRate = $totalTrades > 0 ? round(($winTrades / $totalTrades) * 100, 1) : 0.0;
        $roi = $initialCapital > 0 ? round(($totalNet / $initialCapital) * 100, 2) : 0.0;

        return [
            'view' => 'month',
            'year' => $year,
            'total_net_pnl' => round($totalNet, 2),
            'gross_profit' => round((float) $yearTrades->sum('gross_profit'), 2),
            'gross_loss' => round((float) $yearTrades->sum('gross_loss'), 2),
            'total_charges' => round((float) $yearTrades->sum('total_charges'), 2),
            'initial_capital' => $initialCapital,
            'roi' => $roi,
            'total_trades' => $totalTrades,
            'winning_trades' => $winTrades,
            'losing_trades' => $lossTrades,
            'trade_win_rate' => $tradeWinRate,
            'total_trading_months' => $activeMonths,
            'winning_months' => $winMonths,
            'losing_months' => $lossMonths,
            'no_trade_months' => 12 - $activeMonths,
            'win_rate' => $activeMonths > 0 ? round(($winMonths / $activeMonths) * 100, 1) : 0.0,
            'total_trading_days' => $totalTradingDays,
            'winning_days' => $totalWinDays,
            'losing_days' => $totalLossDays,
            'months' => $months,
            'weekday_analytics' => $this->calculateWeekdayAnalytics($yearTrades),
            'available_years' => $this->getAvailableYearsForAccount($user, $account),
        ];
    }

    /**
     * Year-wise Calendar breakdown across all years.
     */
    public function getYearWiseCalendar(User $user, ?int $accountId): array
    {
        $account = $this->resolveCalendarAccount($user, $accountId);
        $initialCapital = $account ? (float) $account->initial_capital : 0.0;

        $allTrades = Trade::with('orders')
            ->where('user_id', $user->id)
            ->when($account, fn($q) => $q->where('trading_account_id', $account->id))
            ->get()
            ->sortBy(fn($t) => $t->effective_date)
            ->values();

        $tradesByYear = $allTrades->groupBy(fn($t) => (int) substr($t->effective_date, 0, 4));
        $currentYear = Carbon::today('Asia/Kolkata')->year;

        $tradeYears = $tradesByYear->keys()->filter(fn($y) => $y >= 2000 && $y <= 2100)->all();
        $minYear = !empty($tradeYears) ? min(min($tradeYears), $currentYear - 3) : ($currentYear - 3);
        $maxYear = !empty($tradeYears) ? max(max($tradeYears), $currentYear) : $currentYear;

        $yearList = range($minYear, $maxYear);

        $years = [];
        $activeYears = 0;
        $winYears = 0;
        $lossYears = 0;
        $totalActiveMonths = 0;
        $totalWinMonths = 0;
        $totalLossMonths = 0;

        foreach ($yearList as $yr) {
            $yTrades = $tradesByYear->get($yr, collect());
            $count = $yTrades->count();
            $net = $this->computeEffectiveTradesNetPnl($yTrades);
            $grossP = (float) $yTrades->sum('gross_profit');
            $grossL = (float) $yTrades->sum('gross_loss');
            $charges = (float) $yTrades->sum('total_charges');

            $monthlyGroups = $yTrades->groupBy(fn($t) => (int) substr($t->effective_date, 5, 2));
            $yMonthsCount = $monthlyGroups->count();
            $yWinMonths = 0;
            $yLossMonths = 0;
            $bestMonth = null;
            $worstMonth = null;

            foreach ($monthlyGroups as $mNum => $mGroup) {
                $mNet = $this->computeEffectiveTradesNetPnl($mGroup);
                if ($mNet > 0) $yWinMonths++;
                elseif ($mNet < 0) $yLossMonths++;

                $mName = Carbon::createFromDate($yr, (int) $mNum, 1)->format('M Y');
                if ($bestMonth === null || $mNet > $bestMonth['net_pnl']) {
                    $bestMonth = ['month' => (int) $mNum, 'month_name' => $mName, 'net_pnl' => round($mNet, 2)];
                }
                if ($worstMonth === null || $mNet < $worstMonth['net_pnl']) {
                    $worstMonth = ['month' => (int) $mNum, 'month_name' => $mName, 'net_pnl' => round($mNet, 2)];
                }
            }

            $totalActiveMonths += $yMonthsCount;
            $totalWinMonths += $yWinMonths;
            $totalLossMonths += $yLossMonths;

            $dailyGroups = $yTrades->groupBy(fn($t) => $t->effective_date);
            $yDaysCount = $dailyGroups->count();
            $yWinDays = $dailyGroups->filter(fn($dg) => $this->computeEffectiveTradesNetPnl($dg) > 0)->count();
            $yLossDays = $dailyGroups->filter(fn($dg) => $this->computeEffectiveTradesNetPnl($dg) < 0)->count();

            $yWinTrades = $yTrades->filter(fn($t) => $this->computeEffectiveTradeNetPnl($t) > 0)->count();
            $yLossTrades = $yTrades->filter(fn($t) => $this->computeEffectiveTradeNetPnl($t) < 0)->count();
            $yTradeWinRate = $count > 0 ? round(($yWinTrades / $count) * 100, 1) : 0.0;
            $yRoi = $initialCapital > 0 ? round(($net / $initialCapital) * 100, 2) : 0.0;

            $status = 'no_trades';
            if ($count > 0) {
                $activeYears++;
                if ($net > 0) {
                    $status = 'profit';
                    $winYears++;
                } elseif ($net < 0) {
                    $status = 'loss';
                    $lossYears++;
                } else {
                    $status = 'breakeven';
                }
            }

            $sortedTrades = $yTrades->sortByDesc(fn($t) => $t->effective_date . '-' . str_pad((string) $t->id, 10, '0', STR_PAD_LEFT))->values();

            $years[] = [
                'year' => $yr,
                'net_pnl' => round($net, 2),
                'gross_profit' => round($grossP, 2),
                'gross_loss' => round($grossL, 2),
                'total_charges' => round($charges, 2),
                'trade_count' => $count,
                'winning_trades' => $yWinTrades,
                'losing_trades' => $yLossTrades,
                'trade_win_rate' => $yTradeWinRate,
                'active_months' => $yMonthsCount,
                'winning_months' => $yWinMonths,
                'losing_months' => $yLossMonths,
                'trading_days' => $yDaysCount,
                'winning_days' => $yWinDays,
                'losing_days' => $yLossDays,
                'roi' => $yRoi,
                'status' => $status,
                'best_month' => $bestMonth,
                'worst_month' => $worstMonth,
                'trades' => $sortedTrades->map(fn($t) => $this->formatTradeForCalendar($t))->values(),
            ];
        }

        $totalNet = $this->computeEffectiveTradesNetPnl($allTrades);
        $totalTrades = $allTrades->count();
        $winTrades = $allTrades->filter(fn($t) => $this->computeEffectiveTradeNetPnl($t) > 0)->count();
        $lossTrades = $allTrades->filter(fn($t) => $this->computeEffectiveTradeNetPnl($t) < 0)->count();
        $tradeWinRate = $totalTrades > 0 ? round(($winTrades / $totalTrades) * 100, 1) : 0.0;
        $roi = $initialCapital > 0 ? round(($totalNet / $initialCapital) * 100, 2) : 0.0;

        return [
            'view' => 'year',
            'start_year' => $minYear,
            'end_year' => $maxYear,
            'total_net_pnl' => round($totalNet, 2),
            'gross_profit' => round((float) $allTrades->sum('gross_profit'), 2),
            'gross_loss' => round((float) $allTrades->sum('gross_loss'), 2),
            'total_charges' => round((float) $allTrades->sum('total_charges'), 2),
            'initial_capital' => $initialCapital,
            'roi' => $roi,
            'total_trades' => $totalTrades,
            'winning_trades' => $winTrades,
            'losing_trades' => $lossTrades,
            'trade_win_rate' => $tradeWinRate,
            'total_trading_years' => $activeYears,
            'winning_years' => $winYears,
            'losing_years' => $lossYears,
            'no_trade_years' => count($yearList) - $activeYears,
            'win_rate' => $activeYears > 0 ? round(($winYears / $activeYears) * 100, 1) : 0.0,
            'total_trading_months' => $totalActiveMonths,
            'winning_months' => $totalWinMonths,
            'losing_months' => $totalLossMonths,
            'years' => $years,
            'weekday_analytics' => $this->calculateWeekdayAnalytics($allTrades),
            'available_years' => $yearList,
        ];
    }

    /**
     * Compute P&L, trade counts, and profitability status for each week of the given month.
     */
    public function getMonthWeeksPnl(User $user, ?int $accountId, int $year, int $month): array
    {
        $account = $accountId 
            ? $user->tradingAccounts()->find($accountId) 
            : ($user->defaultAccount ?: $user->tradingAccounts()->first());

        $monthStr = str_pad($month, 2, '0', STR_PAD_LEFT);
        $prefix = "{$year}-{$monthStr}";

        $startOfMonth = Carbon::createFromDate($year, $month, 1)->startOfMonth()->toDateString();
        $endOfMonth = Carbon::createFromDate($year, $month, 1)->endOfMonth()->toDateString();

        $trades = Trade::with('orders')
            ->where('user_id', $user->id)
            ->when($account, fn($q) => $q->where('trading_account_id', $account->id))
            ->where(function ($query) use ($startOfMonth, $endOfMonth) {
                $query->whereBetween('trade_date', [$startOfMonth, $endOfMonth])
                    ->orWhereBetween('exit_date', [$startOfMonth, $endOfMonth])
                    ->orWhereHas('orders', function ($q) use ($startOfMonth, $endOfMonth) {
                        $q->whereBetween('order_date', [$startOfMonth, $endOfMonth]);
                    });
            })
            ->get();

        $trades = $trades->filter(function ($t) use ($prefix) {
            return str_starts_with($t->effective_date, $prefix);
        })->values();

        $daysInMonth = Carbon::createFromDate($year, $month, 1)->daysInMonth;
        $weekDefs = [
            ['key' => 'week_1', 'week_num' => 1, 'start_day' => 1, 'end_day' => min(7, $daysInMonth)],
            ['key' => 'week_2', 'week_num' => 2, 'start_day' => min(8, $daysInMonth), 'end_day' => min(14, $daysInMonth)],
            ['key' => 'week_3', 'week_num' => 3, 'start_day' => min(15, $daysInMonth), 'end_day' => min(21, $daysInMonth)],
            ['key' => 'week_4', 'week_num' => 4, 'start_day' => min(22, $daysInMonth), 'end_day' => min(28, $daysInMonth)],
        ];
        if ($daysInMonth > 28) {
            $weekDefs[] = [
                'key' => 'week_5',
                'week_num' => 5,
                'start_day' => min(29, $daysInMonth),
                'end_day' => $daysInMonth,
            ];
        }

        $result = [];
        foreach ($weekDefs as $w) {
            $wTrades = $trades->filter(function ($t) use ($w) {
                $day = (int) Carbon::parse($t->effective_date)->format('j');
                return $day >= $w['start_day'] && $day <= $w['end_day'];
            });
            $count = $wTrades->count();
            $net = (float) $wTrades->sum(function ($t) {
                if ($t->status === 'OPEN' && (float) $t->net_pnl === 0.0) {
                    return -abs((float) ($t->total_charges ?? 0));
                }
                return (float) ($t->net_pnl ?? 0);
            });

            $status = 'no_trades';
            if ($count > 0) {
                if ($net > 0) {
                    $status = 'profit';
                } elseif ($net < 0) {
                    $status = 'loss';
                } else {
                    $status = 'breakeven';
                }
            }

            $result[] = [
                'key' => $w['key'],
                'week_num' => $w['week_num'],
                'start_day' => $w['start_day'],
                'end_day' => $w['end_day'],
                'trade_count' => $count,
                'net_pnl' => round($net, 2),
                'status' => $status,
            ];
        }

        return $result;
    }

    /**
     * Official Indian Stock Market (NSE & BSE) Trading Holidays schedule.
     */
    public static function getMarketHolidays(int $year, ?int $month = null): array
    {
        $all2026 = [
            ['date' => '2026-01-26', 'day' => 26, 'month' => 1, 'year' => 2026, 'weekday' => 'Monday', 'name' => 'Republic Day'],
            ['date' => '2026-03-03', 'day' => 3, 'month' => 3, 'year' => 2026, 'weekday' => 'Tuesday', 'name' => 'Holi'],
            ['date' => '2026-03-26', 'day' => 26, 'month' => 3, 'year' => 2026, 'weekday' => 'Thursday', 'name' => 'Shri Ram Navami'],
            ['date' => '2026-03-31', 'day' => 31, 'month' => 3, 'year' => 2026, 'weekday' => 'Tuesday', 'name' => 'Shri Mahavir Jayanti'],
            ['date' => '2026-04-03', 'day' => 3, 'month' => 4, 'year' => 2026, 'weekday' => 'Friday', 'name' => 'Good Friday'],
            ['date' => '2026-04-14', 'day' => 14, 'month' => 4, 'year' => 2026, 'weekday' => 'Tuesday', 'name' => 'Dr. Baba Saheb Ambedkar Jayanti'],
            ['date' => '2026-05-01', 'day' => 1, 'month' => 5, 'year' => 2026, 'weekday' => 'Friday', 'name' => 'Maharashtra Day'],
            ['date' => '2026-05-28', 'day' => 28, 'month' => 5, 'year' => 2026, 'weekday' => 'Thursday', 'name' => 'Bakri Id'],
            ['date' => '2026-06-26', 'day' => 26, 'month' => 6, 'year' => 2026, 'weekday' => 'Friday', 'name' => 'Muharram'],
            ['date' => '2026-09-14', 'day' => 14, 'month' => 9, 'year' => 2026, 'weekday' => 'Monday', 'name' => 'Ganesh Chaturthi'],
            ['date' => '2026-10-02', 'day' => 2, 'month' => 10, 'year' => 2026, 'weekday' => 'Friday', 'name' => 'Mahatma Gandhi Jayanti'],
            ['date' => '2026-10-20', 'day' => 20, 'month' => 10, 'year' => 2026, 'weekday' => 'Tuesday', 'name' => 'Dussehra'],
            ['date' => '2026-11-10', 'day' => 10, 'month' => 11, 'year' => 2026, 'weekday' => 'Tuesday', 'name' => 'Diwali-Balipratipada'],
            ['date' => '2026-11-24', 'day' => 24, 'month' => 11, 'year' => 2026, 'weekday' => 'Tuesday', 'name' => 'Prakash Gurpurb Sri Guru Nanak Dev'],
            ['date' => '2026-12-25', 'day' => 25, 'month' => 12, 'year' => 2026, 'weekday' => 'Friday', 'name' => 'Christmas'],
            ['date' => '2027-01-26', 'day' => 26, 'month' => 1, 'year' => 2027, 'weekday' => 'Tuesday', 'name' => 'Republic Day'],
            ['date' => '2027-03-06', 'day' => 6, 'month' => 3, 'year' => 2027, 'weekday' => 'Saturday', 'name' => 'Maha Shivratri'],
            ['date' => '2027-03-10', 'day' => 10, 'month' => 3, 'year' => 2027, 'weekday' => 'Wednesday', 'name' => 'Id-ul-Fitr (Tentative)'],
            ['date' => '2027-03-22', 'day' => 22, 'month' => 3, 'year' => 2027, 'weekday' => 'Monday', 'name' => 'Holi'],
            ['date' => '2027-03-26', 'day' => 26, 'month' => 3, 'year' => 2027, 'weekday' => 'Friday', 'name' => 'Good Friday'],
            ['date' => '2027-04-14', 'day' => 14, 'month' => 4, 'year' => 2027, 'weekday' => 'Wednesday', 'name' => 'Dr. Baba Saheb Ambedkar Jayanti'],
            ['date' => '2027-04-15', 'day' => 15, 'month' => 4, 'year' => 2027, 'weekday' => 'Thursday', 'name' => 'Shri Ram Navami'],
            ['date' => '2027-05-01', 'day' => 1, 'month' => 5, 'year' => 2027, 'weekday' => 'Saturday', 'name' => 'Maharashtra Day'],
            ['date' => '2027-08-15', 'day' => 15, 'month' => 8, 'year' => 2027, 'weekday' => 'Sunday', 'name' => 'Independence Day'],
            ['date' => '2027-10-02', 'day' => 2, 'month' => 10, 'year' => 2027, 'weekday' => 'Saturday', 'name' => 'Mahatma Gandhi Jayanti'],
            ['date' => '2027-10-09', 'day' => 9, 'month' => 10, 'year' => 2027, 'weekday' => 'Saturday', 'name' => 'Dussehra (Tentative)'],
            ['date' => '2027-10-29', 'day' => 29, 'month' => 10, 'year' => 2027, 'weekday' => 'Friday', 'name' => 'Diwali (Tentative)'],
            ['date' => '2027-12-25', 'day' => 25, 'month' => 12, 'year' => 2027, 'weekday' => 'Saturday', 'name' => 'Christmas'],

        ];

        if ($year === 2026 || $year === 2027) {
            $holidays = $all2026;
        } else {
            $holidays = [
                ['date' => sprintf('%04d-01-26', $year), 'day' => 26, 'month' => 1, 'year' => $year, 'weekday' => Carbon::createFromDate($year, 1, 26)->format('l'), 'name' => 'Republic Day'],
                ['date' => sprintf('%04d-05-01', $year), 'day' => 1, 'month' => 5, 'year' => $year, 'weekday' => Carbon::createFromDate($year, 5, 1)->format('l'), 'name' => 'Maharashtra Day'],
                ['date' => sprintf('%04d-08-15', $year), 'day' => 15, 'month' => 8, 'year' => $year, 'weekday' => Carbon::createFromDate($year, 8, 15)->format('l'), 'name' => 'Independence Day'],
                ['date' => sprintf('%04d-10-02', $year), 'day' => 2, 'month' => 10, 'year' => $year, 'weekday' => Carbon::createFromDate($year, 10, 2)->format('l'), 'name' => 'Mahatma Gandhi Jayanti'],
                ['date' => sprintf('%04d-12-25', $year), 'day' => 25, 'month' => 12, 'year' => $year, 'weekday' => Carbon::createFromDate($year, 12, 25)->format('l'), 'name' => 'Christmas'],
            ];
        }

        if ($month !== null) {
            $holidays = array_values(array_filter($holidays, fn($h) => (int)$h['month'] === (int)$month));
        }

        return $holidays;
    }

    /**
     * Weekday analysis (Monday through Friday).
     */
    public function calculateWeekdayAnalytics(Collection $trades): array
    {
        $weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
        $daily = $trades->groupBy(fn($t) => $t->effective_date);

        $stats = [];
        foreach ($weekdays as $dayName) {
            $dayTrades = $trades->filter(fn($t) => Carbon::parse($t->effective_date)->format('l') === $dayName);
            $dayDays = $daily->filter(fn($t, $d) => Carbon::parse($d)->format('l') === $dayName);

            $net = (float) $dayTrades->sum(function ($t) {
                if ($t->status === 'OPEN' && (float) $t->net_pnl === 0.0) {
                    return -abs((float) ($t->total_charges ?? 0));
                }
                return (float) ($t->net_pnl ?? 0);
            });
            $wins = $dayDays->filter(fn($dayGroup) => (float) $dayGroup->sum('net_pnl') > 0)->count();
            $losses = $dayDays->filter(fn($dayGroup) => (float) $dayGroup->sum('net_pnl') < 0)->count();
            $totalDays = $dayDays->count();

            $stats[$dayName] = [
                'day' => $dayName,
                'net_pnl' => round($net, 2),
                'trading_days' => $totalDays,
                'winning_days' => $wins,
                'losing_days' => $losses,
                'win_rate' => $totalDays > 0 ? round(($wins / $totalDays) * 100, 1) : 0,
            ];
        }

        // Find most and least profitable weekdays
        $sorted = collect($stats)->sortByDesc('net_pnl');
        $mostProfitable = $sorted->first();
        $leastProfitable = $sorted->last();

        return [
            'by_day' => array_values($stats),
            'most_profitable' => $mostProfitable,
            'least_profitable' => $leastProfitable,
        ];
    }

    /**
     * Detailed comparisons for the Analytics & Reports page.
     */
    public function getAdvancedAnalytics(User $user, ?int $accountId, string $filter = 'all', ?string $fromDate = null, ?string $toDate = null): array
    {
        [$startDate, $endDate] = $this->resolveDateRange($filter, $fromDate, $toDate);

        $query = Trade::with('orders')
            ->where('user_id', $user->id)
            ->when($accountId, fn($q) => $q->where('trading_account_id', $accountId))
            ->orderBy('trade_date', 'asc');

        $allTrades = $query->get();

        $trades = $allTrades->filter(function ($t) use ($startDate, $endDate) {
            $d = $t->effective_date;
            if ($startDate && $d < $startDate) return false;
            if ($endDate && $d > $endDate) return false;
            return true;
        })->values();

        $dailyGrouped = $trades->groupBy(fn($t) => $t->effective_date)->map(fn($t, $d) => (float) $t->sum('net_pnl'));

        // Best and Worst trading days
        $bestDay = $dailyGrouped->sortDesc()->keys()->first();
        $bestDayPnl = $bestDay ? $dailyGrouped[$bestDay] : 0.0;
        $worstDay = $dailyGrouped->sort()->keys()->first();
        $worstDayPnl = $worstDay ? $dailyGrouped[$worstDay] : 0.0;

        // Largest winning and losing trades
        $largestWinTrade = $trades->sortByDesc('net_pnl')->first();
        $largestLossTrade = $trades->sortBy('net_pnl')->first();

        // Average winning trade / average losing trade
        $winningTrades = $trades->where('net_pnl', '>', 0);
        $losingTrades = $trades->where('net_pnl', '<', 0);
        $avgWinTrade = $winningTrades->count() > 0 ? round($winningTrades->sum('net_pnl') / $winningTrades->count(), 2) : 0.0;
        $avgLossTrade = $losingTrades->count() > 0 ? round(abs($losingTrades->sum('net_pnl')) / $losingTrades->count(), 2) : 0.0;

        // Comparisons
        $niftyPnl = (float) $trades->where('index_name', 'NIFTY')->sum('net_pnl');
        $bankniftyPnl = (float) $trades->where('index_name', 'BANKNIFTY')->sum('net_pnl');
        $sensexPnl = (float) $trades->where('index_name', 'SENSEX')->sum('net_pnl');

        $cePnl = (float) $trades->where('option_type', 'CE')->sum('net_pnl');
        $pePnl = (float) $trades->where('option_type', 'PE')->sum('net_pnl');

        $intradayPnl = (float) $trades->where('trading_type', 'Intraday')->sum('net_pnl');
        $btstPnl = (float) $trades->where('trading_type', 'BTST')->sum('net_pnl');
        $overnightPnl = (float) $trades->where('trading_type', 'Overnight')->sum('net_pnl');

        // Quarterly performance
        $quarterly = [];
        foreach ($trades->groupBy(fn($t) => Carbon::parse($t->trade_date)->format('Y \Q') . Carbon::parse($t->trade_date)->quarter) as $q => $qTrades) {
            $quarterly[] = [
                'quarter' => $q,
                'net_pnl' => round((float) $qTrades->sum('net_pnl'), 2),
                'trades' => $qTrades->count(),
            ];
        }

        // Yearly performance
        $yearly = [];
        foreach ($trades->groupBy(fn($t) => Carbon::parse($t->trade_date)->format('Y')) as $yr => $yrTrades) {
            $yearly[] = [
                'year' => $yr,
                'net_pnl' => round((float) $yrTrades->sum('net_pnl'), 2),
                'trades' => $yrTrades->count(),
            ];
        }

        return [
            'metrics' => [
                'total_trades' => $trades->count(),
                'total_net_pnl' => round((float) $trades->sum('net_pnl'), 2),
                'total_gross_profit' => round((float) $trades->sum('gross_profit'), 2),
                'total_gross_loss' => round((float) $trades->sum('gross_loss'), 2),
                'total_charges' => round((float) $trades->sum('total_charges'), 2),
                'avg_winning_trade' => $avgWinTrade,
                'avg_losing_trade' => $avgLossTrade,
                'largest_winning_trade' => $largestWinTrade ? (float) $largestWinTrade->net_pnl : 0.0,
                'largest_losing_trade' => $largestLossTrade ? (float) $largestLossTrade->net_pnl : 0.0,
                'best_trading_day' => [
                    'date' => $bestDay,
                    'pnl' => round($bestDayPnl, 2),
                ],
                'worst_trading_day' => [
                    'date' => $worstDay,
                    'pnl' => round($worstDayPnl, 2),
                ],
            ],
            'comparisons' => [
                'nifty_vs_sensex' => [
                    'nifty' => round($niftyPnl, 2),
                    'sensex' => round($sensexPnl, 2),
                ],
                'banknifty_vs_nifty' => [
                    'banknifty' => round($bankniftyPnl, 2),
                    'nifty' => round($niftyPnl, 2),
                ],
                'ce_vs_pe' => [
                    'ce' => round($cePnl, 2),
                    'pe' => round($pePnl, 2),
                ],
                'type_comparison' => [
                    'intraday' => round($intradayPnl, 2),
                    'btst' => round($btstPnl, 2),
                    'overnight' => round($overnightPnl, 2),
                ],
                'quarterly' => $quarterly,
                'yearly' => $yearly,
            ],
            'weekday_analytics' => $this->calculateWeekdayAnalytics($trades),
        ];
    }
}
