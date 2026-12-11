<?php

namespace App\Services;

use App\Models\Trade;
use App\Models\User;
use App\Models\ZerodhaIntegration;
use Carbon\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

class LivePnlService
{
    public function __construct(
        protected OptionChainService $optionChainService,
        protected ZerodhaKiteService $kiteService
    ) {}

    /**
     * Filter open/partially-closed trades to active contracts eligible for live LTP lookup.
     */
    protected function filterEligibleOpenTrades(Collection $openTrades): Collection
    {
        $today = Carbon::today('Asia/Kolkata');

        return $openTrades->filter(function (Trade $trade) use ($today) {
            if (!in_array($trade->status, ['OPEN', 'PARTIALLY_CLOSED'], true)) {
                return false;
            }

            $expiryDate = $trade->expiry_date ? Carbon::parse($trade->expiry_date, 'Asia/Kolkata') : null;
            $tradeDate = $trade->trade_date ? Carbon::parse($trade->trade_date, 'Asia/Kolkata') : null;

            // Skip genuinely historical expired contracts (e.g. old unclosed trades from past months/years)
            if ($expiryDate && $expiryDate->lt($today->copy()->subDays(7))) {
                if (!$tradeDate || $tradeDate->lt($today->copy()->subDays(14))) {
                    return false;
                }
            }

            return true;
        })->values();
    }

    /**
     * Fetch real-time LTP and unrealized/net P&L for a user's open/partial trades.
     */
    public function getLivePnlForTrades(User $user, Collection $openTrades, bool $forceRefresh = false): array
    {
        $today = Carbon::today('Asia/Kolkata');
        $eligibleTrades = $this->filterEligibleOpenTrades($openTrades);

        if ($eligibleTrades->isEmpty()) {
            return [
                'status' => 'success',
                'timestamp' => Carbon::now('Asia/Kolkata')->toIso8601String(),
                'source' => null,
                'positions' => (object) [],
                'summary' => [
                    'open_count' => 0,
                    'resolved_count' => 0,
                    'total_unrealized_pnl' => 0.0,
                    'gross_profit_delta' => 0.0,
                    'gross_loss_delta' => 0.0,
                    'net_pnl_delta' => 0.0,
                ],
            ];
        }

        // Step 1: Attempt live Zerodha Kite positions / quote LTP if connected with live token
        $kiteMatches = $this->resolveViaZerodhaKite($user, $eligibleTrades, $forceRefresh);

        // Step 2: For any trade still needing LTP, resolve via live NSE/BSE Option Chain
        $chainCache = [];
        $positions = [];
        $sourcesUsed = [];
        $totalUnrealizedPnl = 0.0;
        $grossProfitDelta = 0.0;
        $grossLossDelta = 0.0;
        $netPnlDelta = 0.0;

        foreach ($eligibleTrades as $trade) {
            $quote = $kiteMatches[$trade->id] ?? null;

            if (!$quote) {
                $quote = $this->resolveViaOptionChain($trade, $today, $forceRefresh, $chainCache);
            }

            if (!$quote || (($quote['ltp'] ?? null) === null && ($quote['ce_ltp'] ?? null) === null)) {
                continue;
            }

            $computed = $this->computeTradeLiveMetrics($trade, $quote);
            if ($computed === null) {
                continue;
            }

            $positions[(string) $trade->id] = $computed;
            $sourcesUsed[$computed['source']] = true;

            $totalUnrealizedPnl += $computed['unrealized_pnl'];
            $netPnlDelta += $computed['unrealized_pnl'];

            $oldGP = (float) ($trade->gross_profit ?? 0);
            $oldGL = (float) ($trade->gross_loss ?? 0);
            $newGP = $computed['live_gross_pnl'] >= 0 ? $computed['live_gross_pnl'] : 0.0;
            $newGL = $computed['live_gross_pnl'] < 0 ? abs($computed['live_gross_pnl']) : 0.0;

            $grossProfitDelta += ($newGP - $oldGP);
            $grossLossDelta += ($newGL - $oldGL);
        }

        $primarySource = !empty($sourcesUsed) ? array_key_first($sourcesUsed) : null;

        return [
            'status' => 'success',
            'timestamp' => Carbon::now('Asia/Kolkata')->toIso8601String(),
            'source' => $primarySource,
            'positions' => empty($positions) ? (object) [] : $positions,
            'summary' => [
                'open_count' => $eligibleTrades->count(),
                'resolved_count' => count($positions),
                'total_unrealized_pnl' => round($totalUnrealizedPnl, 2),
                'gross_profit_delta' => round($grossProfitDelta, 2),
                'gross_loss_delta' => round($grossLossDelta, 2),
                'net_pnl_delta' => round($netPnlDelta, 2),
            ],
        ];
    }

    /**
     * Build local WebSocket relay configuration (Kite WS credentials + trade-to-instrument_token map).
     */
    public function getLiveStreamConfig(User $user, Collection $openTrades): array
    {
        $eligibleTrades = $this->filterEligibleOpenTrades($openTrades);
        $creds = $this->getActiveKiteCredentials($user);

        if (!$creds || $eligibleTrades->isEmpty()) {
            return [
                'status' => 'success',
                'kite' => [
                    'enabled' => false,
                ],
                'trades' => [],
                'tokens' => [],
            ];
        }

        $kiteMatches = $this->resolveViaZerodhaKite($user, $eligibleTrades, true, true);
        $streamTrades = [];
        $tokenSet = [];

        foreach ($eligibleTrades as $trade) {
            $match = $kiteMatches[$trade->id] ?? null;
            if (!$match) {
                continue;
            }

            $orders = $trade->relationLoaded('orders')
                ? $trade->orders->sortBy(fn($o) => ($o->order_date?->format('Y-m-d') ?? '') . '-' . str_pad((string) $o->id, 10, '0', STR_PAD_LEFT))->values()
                : collect();
            $firstOrder = $orders->first();
            $isShort = $firstOrder && strtoupper((string) $firstOrder->order_type) === 'SELL';
            $openQty = (int) (($trade->open_quantity ?? 0) > 0 ? $trade->open_quantity : ($trade->quantity ?? 0));
            if ($openQty <= 0) {
                continue;
            }

            $optType = strtoupper((string) ($trade->option_type ?? 'CE'));
            $instToken = isset($match['instrument_token']) ? (int) $match['instrument_token'] : null;
            $ceToken = isset($match['ce_instrument_token']) ? (int) $match['ce_instrument_token'] : null;
            $peToken = isset($match['pe_instrument_token']) ? (int) $match['pe_instrument_token'] : null;

            if ($optType === 'BOTH') {
                if (!$ceToken || !$peToken) {
                    continue;
                }
                $tokenSet[$ceToken] = true;
                $tokenSet[$peToken] = true;
                $entryPrice = round((float) ($trade->ce_entry_price ?? 0) + (float) ($trade->pe_entry_price ?? 0), 2);
            } else {
                if (!$instToken) {
                    continue;
                }
                $tokenSet[$instToken] = true;
                $entryPrice = round((float) ($trade->avg_entry_price ?: $trade->entry_premium ?: 0), 2);
            }

            if ($entryPrice <= 0) {
                continue;
            }

            $streamTrades[] = [
                'trade_id' => $trade->id,
                'trade_date' => $trade->effective_date,
                'option_type' => $optType,
                'is_short' => $isShort,
                'open_quantity' => $openQty,
                'entry_price' => $entryPrice,
                'ce_entry_price' => $optType === 'BOTH' ? round((float) ($trade->ce_entry_price ?? 0), 2) : null,
                'pe_entry_price' => $optType === 'BOTH' ? round((float) ($trade->pe_entry_price ?? 0), 2) : null,
                'realized_gross_pnl' => round((float) ($trade->gross_profit ?? 0) - (float) ($trade->gross_loss ?? 0), 2),
                'old_gross_profit' => round((float) ($trade->gross_profit ?? 0), 2),
                'old_gross_loss' => round((float) ($trade->gross_loss ?? 0), 2),
                'charges' => round((float) ($trade->total_charges ?? 0), 2),
                'expiry_used' => $match['expiry_used'] ?? ($trade->expiry_date ? Carbon::parse($trade->expiry_date)->toDateString() : null),
                'tradingsymbol' => $match['tradingsymbol'] ?? null,
                'exchange' => $match['exchange'] ?? 'NFO',
                'instrument_token' => $instToken,
                'ce_instrument_token' => $ceToken,
                'pe_instrument_token' => $peToken,
                'initial_ltp' => $match['ltp'] ?? null,
                'initial_ce_ltp' => $match['ce_ltp'] ?? null,
                'initial_pe_ltp' => $match['pe_ltp'] ?? null,
            ];
        }

        return [
            'status' => 'success',
            'kite' => [
                'enabled' => !empty($streamTrades) && !empty($tokenSet),
                'api_key' => $creds['api_key'],
                'access_token' => $creds['access_token'],
                'ws_url' => 'wss://ws.kite.trade',
            ],
            'trades' => $streamTrades,
            'tokens' => array_map('intval', array_keys($tokenSet)),
        ];
    }

    /**
     * Resolve active Zerodha Kite API credentials and auth headers if connected.
     */
    protected function getActiveKiteCredentials(User $user): ?array
    {
        $integration = ZerodhaIntegration::where('user_id', $user->id)->first();
        if (!$integration || !$integration->is_connected || $integration->is_demo || empty($integration->access_token)) {
            return null;
        }

        $apiKey = $integration->api_key ?: config('services.zerodha.api_key');
        if (empty($apiKey)) {
            return null;
        }

        return [
            'api_key' => $apiKey,
            'access_token' => $integration->access_token,
            'headers' => [
                'X-Kite-Version' => '3',
                'Authorization' => "token {$apiKey}:{$integration->access_token}",
                'Accept' => 'application/json',
            ],
        ];
    }

    /**
     * Attempt to fetch real-time LTP directly from Zerodha Kite Connect (/quote/ltp or /portfolio/positions).
     * Never clears stored tokens or throws on session expiration so NSE fallback always runs cleanly.
     */
    protected function resolveViaZerodhaKite(User $user, Collection $trades, bool $forceRefresh, bool $requireTokens = false): array
    {
        $creds = $this->getActiveKiteCredentials($user);
        if (!$creds) {
            return [];
        }

        $headers = $creds['headers'];
        $resolved = [];

        try {
            // If we already cached exact instrument tokens/symbols for all eligible single-leg trades
            // and this account has /quote/ltp permission, hit ultra-fast /quote/ltp
            $quoteForbiddenKey = "live_pnl_kite_quote_forbidden_{$user->id}";
            if (!$requireTokens && !Cache::get($quoteForbiddenKey)) {
                $instrumentKeys = [];
                $tradeKeyMap = [];
                foreach ($trades as $trade) {
                    $cachedKey = Cache::get("live_pnl_kite_sym_{$user->id}_{$trade->id}");
                    if (is_string($cachedKey) && str_contains($cachedKey, ':')) {
                        $instrumentKeys[$cachedKey] = $cachedKey;
                        $tradeKeyMap[$trade->id] = $cachedKey;
                    }
                }

                if (!empty($instrumentKeys) && count($tradeKeyMap) === $trades->count()) {
                    $queryParams = implode('&', array_map(fn($k) => 'i=' . urlencode($k), array_values($instrumentKeys)));
                    $ltpRes = Http::withHeaders($headers)->timeout(4)->get("https://api.kite.trade/quote/ltp?{$queryParams}");
                    if ($ltpRes->successful()) {
                        $data = $ltpRes->json('data') ?? [];
                        foreach ($tradeKeyMap as $tradeId => $instKey) {
                            if (isset($data[$instKey]['last_price']) && (float) $data[$instKey]['last_price'] > 0) {
                                $sym = explode(':', $instKey, 2)[1] ?? $instKey;
                                $resolved[$tradeId] = [
                                    'ltp' => round((float) $data[$instKey]['last_price'], 2),
                                    'tradingsymbol' => $sym,
                                    'expiry_used' => $this->extractExpiryFromKiteSymbol($sym),
                                    'source' => 'zerodha_kite',
                                ];
                            }
                        }
                        if (!empty($resolved)) {
                            return $resolved;
                        }
                    } elseif ($ltpRes->status() === 403) {
                        // Kite Personal API tokens cannot call /quote/ltp; remember for 1h and use /portfolio/positions directly
                        Cache::put($quoteForbiddenKey, true, 3600);
                    }
                }
            }

            // Otherwise fetch /portfolio/positions (cached for 2s unless forced) to discover symbols, tokens & live last_price
            $cacheKey = "live_pnl_kite_positions_{$user->id}";
            if ($forceRefresh) {
                Cache::forget($cacheKey);
            }

            $netPositions = Cache::remember($cacheKey, 2, function () use ($headers) {
                $posRes = Http::withHeaders($headers)->timeout(4)->get('https://api.kite.trade/portfolio/positions');
                if (!$posRes->successful()) {
                    return null;
                }
                return $posRes->json('data.net') ?? [];
            });

            if (!is_array($netPositions) || empty($netPositions)) {
                return [];
            }

            // Index Kite positions by (index_name, strike, option_type)
            $parsedPositions = [];
            foreach ($netPositions as $pos) {
                $sym = (string) ($pos['tradingsymbol'] ?? '');
                $exch = strtoupper((string) ($pos['exchange'] ?? 'NFO'));
                if ($sym === '' || !in_array($exch, ['NFO', 'BFO', 'NSE', 'BSE'], true)) {
                    continue;
                }
                $parsed = $this->kiteService->parseTradingSymbol($sym);
                $posQty = (int) ($pos['quantity'] ?? 0);
                $lastPrice = (float) ($pos['last_price'] ?? 0);
                if ($lastPrice <= 0) {
                    continue;
                }
                $parsedPositions[] = [
                    'raw' => $pos,
                    'parsed' => $parsed,
                    'is_open_pos' => $posQty !== 0,
                    'inst_key' => "{$exch}:{$sym}",
                    'last_price' => $lastPrice,
                ];
            }

            foreach ($trades as $trade) {
                $idx = $this->normalizeIndexName($trade->index_name);
                $strike = (float) ($trade->strike_price ?? 0);
                $optType = strtoupper((string) ($trade->option_type ?? ''));

                if ($optType === 'BOTH') {
                    $ceMatch = $this->findBestKitePositionMatch($parsedPositions, $idx, $strike, 'CE', (float) ($trade->ce_entry_price ?? 0));
                    $peMatch = $this->findBestKitePositionMatch($parsedPositions, $idx, $strike, 'PE', (float) ($trade->pe_entry_price ?? 0));
                    if ($ceMatch && $peMatch) {
                        $ceSym = (string) ($ceMatch['raw']['tradingsymbol'] ?? '');
                        $resolved[$trade->id] = [
                            'ltp' => round($ceMatch['last_price'] + $peMatch['last_price'], 2),
                            'ce_ltp' => round($ceMatch['last_price'], 2),
                            'pe_ltp' => round($peMatch['last_price'], 2),
                            'ce_instrument_token' => !empty($ceMatch['raw']['instrument_token']) ? (int) $ceMatch['raw']['instrument_token'] : null,
                            'pe_instrument_token' => !empty($peMatch['raw']['instrument_token']) ? (int) $peMatch['raw']['instrument_token'] : null,
                            'exchange' => strtoupper((string) ($ceMatch['raw']['exchange'] ?? 'NFO')),
                            'expiry_used' => $this->extractExpiryFromKiteSymbol($ceSym),
                            'source' => 'zerodha_kite',
                        ];
                    }
                    continue;
                }

                $entry = (float) ($trade->avg_entry_price ?: $trade->entry_premium ?: 0);
                $match = $this->findBestKitePositionMatch($parsedPositions, $idx, $strike, $optType, $entry);
                if ($match) {
                    Cache::put("live_pnl_kite_sym_{$user->id}_{$trade->id}", $match['inst_key'], 600);
                    $sym = (string) ($match['raw']['tradingsymbol'] ?? '');
                    $resolved[$trade->id] = [
                        'ltp' => round($match['last_price'], 2),
                        'tradingsymbol' => $sym !== '' ? $sym : null,
                        'instrument_token' => !empty($match['raw']['instrument_token']) ? (int) $match['raw']['instrument_token'] : null,
                        'exchange' => strtoupper((string) ($match['raw']['exchange'] ?? 'NFO')),
                        'expiry_used' => $sym !== '' ? $this->extractExpiryFromKiteSymbol($sym) : null,
                        'source' => 'zerodha_kite',
                    ];
                }
            }
        } catch (\Throwable $e) {
            Log::info('LivePnlService Kite fetch skipped: ' . $e->getMessage());
        }

        return $resolved;
    }

    /**
     * Find best matching Zerodha position candidate for an open trade leg.
     */
    protected function findBestKitePositionMatch(array $candidates, string $indexName, float $strike, string $optType, float $entryPrice): ?array
    {
        $matches = array_values(array_filter($candidates, function ($c) use ($indexName, $strike, $optType) {
            return $this->normalizeIndexName($c['parsed']['index_name'] ?? '') === $indexName
                && strtoupper((string) ($c['parsed']['option_type'] ?? '')) === $optType
                && abs((float) ($c['parsed']['strike_price'] ?? 0) - $strike) < 0.01;
        }));

        if (empty($matches)) {
            return null;
        }

        usort($matches, function ($a, $b) use ($entryPrice) {
            // Open quantity positions first
            if ($a['is_open_pos'] !== $b['is_open_pos']) {
                return $a['is_open_pos'] ? -1 : 1;
            }
            // Closest average/buy price next
            $aAvg = (float) ($a['raw']['average_price'] ?? $a['raw']['buy_price'] ?? 0);
            $bAvg = (float) ($b['raw']['average_price'] ?? $b['raw']['buy_price'] ?? 0);
            return abs($aAvg - $entryPrice) <=> abs($bAvg - $entryPrice);
        });

        return $matches[0];
    }

    /**
     * Resolve LTP from live NSE/BSE Option Chain service, deduplicated & cached cleanly.
     */
    protected function resolveViaOptionChain(Trade $trade, Carbon $today, bool $forceRefresh, array &$inMemoryChains): ?array
    {
        $symbol = $this->normalizeIndexName($trade->index_name);
        $expiryDate = $trade->expiry_date ? Carbon::parse($trade->expiry_date, 'Asia/Kolkata') : null;

        // If trade's expiry is in the future/today, request that expiry; otherwise request nearest active expiry (null)
        $targetExpiry = ($expiryDate && $expiryDate->gte($today)) ? $expiryDate->toDateString() : null;
        $cacheKey = "live_pnl_oc_{$symbol}_" . ($targetExpiry ?: 'nearest');

        if (!isset($inMemoryChains[$cacheKey])) {
            if ($forceRefresh) {
                Cache::forget($cacheKey);
            }

            $inMemoryChains[$cacheKey] = Cache::remember($cacheKey, 3, function () use ($symbol, $targetExpiry, $forceRefresh) {
                return $this->optionChainService->getOptionChain($symbol, $targetExpiry, $forceRefresh);
            });
        }

        $chainData = $inMemoryChains[$cacheKey];
        if (!is_array($chainData) || empty($chainData['chain'])) {
            return null;
        }

        $strike = (float) ($trade->strike_price ?? 0);
        $matchedRow = null;
        foreach ($chainData['chain'] as $row) {
            if (abs((float) ($row['strike_price'] ?? 0) - $strike) < 0.01) {
                $matchedRow = $row;
                break;
            }
        }

        if (!$matchedRow) {
            return null;
        }

        $optType = strtoupper((string) ($trade->option_type ?? 'CE'));
        $rawSource = strtoupper((string) ($chainData['source'] ?? ''));

        // Never treat synthetic Black-Scholes / simulated option chains as real-time market LTP
        if (!str_contains($rawSource, 'REAL_LIVE')) {
            Cache::forget($cacheKey);
            return null;
        }

        $friendlySource = str_contains($rawSource, 'NSE') ? 'nse_live' : strtolower($rawSource);

        if ($optType === 'BOTH') {
            $ceLtp = isset($matchedRow['call']['ltp']) ? (float) $matchedRow['call']['ltp'] : null;
            $peLtp = isset($matchedRow['put']['ltp']) ? (float) $matchedRow['put']['ltp'] : null;
            if (($ceLtp === null || $ceLtp <= 0) && ($peLtp === null || $peLtp <= 0)) {
                return null;
            }
            return [
                'ltp' => round((float) ($ceLtp ?? 0) + (float) ($peLtp ?? 0), 2),
                'ce_ltp' => $ceLtp !== null ? round($ceLtp, 2) : null,
                'pe_ltp' => $peLtp !== null ? round($peLtp, 2) : null,
                'expiry_used' => $chainData['selected_expiry'] ?? $targetExpiry,
                'spot_price' => $chainData['spot_price'] ?? null,
                'source' => $friendlySource,
            ];
        }

        $leg = $optType === 'PE' ? ($matchedRow['put'] ?? null) : ($matchedRow['call'] ?? null);
        if (!$leg || !isset($leg['ltp']) || (float) $leg['ltp'] <= 0) {
            return null;
        }

        return [
            'ltp' => round((float) $leg['ltp'], 2),
            'change' => isset($leg['change']) ? round((float) $leg['change'], 2) : null,
            'change_pct' => isset($leg['change_pct']) ? round((float) $leg['change_pct'], 2) : null,
            'expiry_used' => $chainData['selected_expiry'] ?? $targetExpiry,
            'spot_price' => $chainData['spot_price'] ?? null,
            'source' => $friendlySource,
        ];
    }

    /**
     * Compute real-time Unrealized P&L, Live Gross P&L, and Live Net P&L for a single trade.
     */
    protected function computeTradeLiveMetrics(Trade $trade, array $quote): ?array
    {
        $orders = $trade->relationLoaded('orders')
            ? $trade->orders->sortBy(fn($o) => ($o->order_date?->format('Y-m-d') ?? '') . '-' . str_pad((string) $o->id, 10, '0', STR_PAD_LEFT))->values()
            : collect();

        $firstOrder = $orders->first();
        $isShort = $firstOrder && strtoupper((string) $firstOrder->order_type) === 'SELL';
        $openQty = (int) (($trade->open_quantity ?? 0) > 0 ? $trade->open_quantity : ($trade->quantity ?? 0));
        if ($openQty <= 0) {
            return null;
        }

        $optType = strtoupper((string) ($trade->option_type ?? 'CE'));
        $ltp = (float) ($quote['ltp'] ?? 0);
        $ceLtp = $quote['ce_ltp'] ?? null;
        $peLtp = $quote['pe_ltp'] ?? null;

        if ($optType === 'BOTH' && $ceLtp !== null && $peLtp !== null && (float) ($trade->ce_entry_price ?? 0) > 0 && (float) ($trade->pe_entry_price ?? 0) > 0) {
            $ceEntry = (float) $trade->ce_entry_price;
            $peEntry = (float) $trade->pe_entry_price;
            $entryPrice = round($ceEntry + $peEntry, 2);

            $ceUnrealized = $isShort ? ($ceEntry - (float) $ceLtp) * $openQty : ((float) $ceLtp - $ceEntry) * $openQty;
            $peUnrealized = $isShort ? ($peEntry - (float) $peLtp) * $openQty : ((float) $peLtp - $peEntry) * $openQty;
            $unrealizedPnl = round($ceUnrealized + $peUnrealized, 2);
        } else {
            $entryPrice = (float) ($trade->avg_entry_price ?: $trade->entry_premium ?: 0);
            if ($entryPrice <= 0 || $ltp <= 0) {
                return null;
            }
            $unrealizedPnl = round($isShort ? ($entryPrice - $ltp) * $openQty : ($ltp - $entryPrice) * $openQty, 2);
        }

        $realizedGross = round((float) ($trade->gross_profit ?? 0) - (float) ($trade->gross_loss ?? 0), 2);
        $liveGrossPnl = round($realizedGross + $unrealizedPnl, 2);
        $charges = round((float) ($trade->total_charges ?? 0), 2);
        $liveNetPnl = round($liveGrossPnl - $charges, 2);

        $pnlPct = ($entryPrice > 0)
            ? round((($isShort ? ($entryPrice - $ltp) : ($ltp - $entryPrice)) / $entryPrice) * 100, 2)
            : 0.0;
        $capitalBasis = $entryPrice * $openQty;
        $netPnlPct = ($capitalBasis > 0)
            ? round(($liveNetPnl / $capitalBasis) * 100, 2)
            : 0.0;

        return [
            'trade_id' => $trade->id,
            'trade_date' => $trade->effective_date,
            'ltp' => round($ltp, 2),
            'ce_ltp' => $ceLtp,
            'pe_ltp' => $peLtp,
            'change' => $quote['change'] ?? null,
            'change_pct' => $quote['change_pct'] ?? null,
            'entry_price' => round($entryPrice, 2),
            'open_quantity' => $openQty,
            'is_short' => $isShort,
            'pnl_pct' => $pnlPct,
            'net_pnl_pct' => $netPnlPct,
            'unrealized_pnl' => $unrealizedPnl,
            'realized_gross_pnl' => $realizedGross,
            'live_gross_pnl' => $liveGrossPnl,
            'charges' => $charges,
            'live_net_pnl' => $liveNetPnl,
            'expiry_used' => $quote['expiry_used'] ?? ($trade->expiry_date ? Carbon::parse($trade->expiry_date)->toDateString() : null),
            'spot_price' => $quote['spot_price'] ?? null,
            'tradingsymbol' => $quote['tradingsymbol'] ?? null,
            'source' => $quote['source'] ?? 'nse_live',
        ];
    }

    /**
     * Extract YYYY-MM-DD expiry from a weekly Kite option tradingsymbol (e.g. NIFTY26D0825750CE -> 2026-12-08).
     */
    protected function extractExpiryFromKiteSymbol(?string $symbol): ?string
    {
        if (!$symbol || !preg_match('/^(?:NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY|SENSEX)(\d{2})([1-9OND])(\d{2})\d+(?:CE|PE)$/i', trim($symbol), $m)) {
            return null;
        }

        $year = 2000 + (int) $m[1];
        $monthMap = ['O' => 10, 'N' => 11, 'D' => 12];
        $monthChar = strtoupper($m[2]);
        $month = $monthMap[$monthChar] ?? (int) $monthChar;
        $day = (int) $m[3];

        if (!checkdate($month, $day, $year)) {
            return null;
        }

        return sprintf('%04d-%02d-%02d', $year, $month, $day);
    }

    /**
     * Normalize index name aliases like "BANK NIFTY" -> "BANKNIFTY".
     */
    protected function normalizeIndexName(?string $name): string
    {
        $clean = strtoupper(str_replace(' ', '', trim((string) $name)));
        return $clean !== '' ? $clean : 'NIFTY';
    }
}
