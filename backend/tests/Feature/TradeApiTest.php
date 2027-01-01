<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class TradeApiTest extends TestCase
{
    use RefreshDatabase;

    public function test_user_registration_and_login(): void
    {
        $response = $this->postJson('/api/register', [
            'name' => 'Amit Sharma',
            'email' => 'amit@example.com',
            'password' => 'password123',
            'password_confirmation' => 'password123',
            'initial_capital' => 300000.00,
        ]);

        $response->assertStatus(201)
            ->assertJsonStructure(['message', 'user', 'token']);

        $loginResponse = $this->postJson('/api/login', [
            'email' => 'amit@example.com',
            'password' => 'password123',
        ]);

        $loginResponse->assertStatus(200)
            ->assertJsonStructure(['message', 'user', 'token']);
    }

    public function test_create_and_manage_trade(): void
    {
        $user = User::factory()->create();
        $account = $user->tradingAccounts()->create([
            'account_name' => 'Primary Test Account',
            'initial_capital' => 500000.00,
            'is_default' => true,
        ]);

        $token = $user->createToken('test_token')->plainTextToken;

        // Create trade
        $tradeResponse = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->postJson('/api/trades', [
                'trading_account_id' => $account->id,
                'trade_date' => '2025-08-31',
                'index_name' => 'NIFTY',
                'trading_type' => 'Intraday',
                'strategy_name' => 'Directional CE',
                'option_type' => 'CE',
                'strike_price' => 24800,
                'entry_premium' => 140.00,
                'exit_premium' => 265.00,
                'quantity' => 100,
                'lots' => 2,
                'brokerage' => 40.00,
                'stt' => 16.50,
                'exchange_charges' => 13.20,
                'gst' => 9.80,
                'sebi_charges' => 0.50,
                'stamp_duty' => 0.00,
                'other_charges' => 70.00,
                'entry_reason' => '15m VWAP breakout',
                'exit_reason' => '1:2 target reached',
                'market_conditions' => 'Bullish trend',
            ]);

        $tradeResponse->assertStatus(201)
            ->assertJsonPath('trade.net_pnl', '12350.00');

        $tradeId = $tradeResponse->json('trade.id');

        // Fetch dashboard
        $dashResponse = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->getJson('/api/dashboard?filter=all');

        $dashResponse->assertStatus(200)
            ->assertJsonStructure([
                'account',
                'stats' => ['total_net_profit', 'win_rate', 'current_capital'],
                'charts' => ['daily_pnl', 'equity_curve'],
            ]);

        // Duplicate trade
        $duplicateResponse = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->postJson("/api/trades/{$tradeId}/duplicate");

        $duplicateResponse->assertStatus(201);

        // Delete trade
        $deleteResponse = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->deleteJson("/api/trades/{$tradeId}");

        $deleteResponse->assertStatus(200);
    }

    public function test_sync_and_import_orders_in_ascending_creation_order(): void
    {
        $user = User::factory()->create();
        $account = $user->tradingAccounts()->create([
            'account_name' => 'Ascending Test Account',
            'initial_capital' => 500000.00,
            'is_default' => true,
        ]);

        $token = $user->createToken('test_token')->plainTextToken;

        // Provide orders intentionally in reverse / descending order (latest first):
        // Trade 2: 14:44 BUY, 14:47 SELL
        // Trade 1: 09:40 BUY, 09:41 SELL
        $reverseOrders = [
            [
                'id' => 'ord_4',
                'order_id' => 'ord_4',
                'raw_timestamp' => '2026-11-18 14:47:24',
                'time' => '14:47:24',
                'type' => 'SELL',
                'index_name' => 'SENSEX',
                'strike_price' => '82100',
                'option_type' => 'CE',
                'quantity' => 300,
                'price' => 323.83,
            ],
            [
                'id' => 'ord_3',
                'order_id' => 'ord_3',
                'raw_timestamp' => '2026-11-18 14:44:50',
                'time' => '14:44:50',
                'type' => 'BUY',
                'index_name' => 'SENSEX',
                'strike_price' => '82100',
                'option_type' => 'CE',
                'quantity' => 300,
                'price' => 317.55,
            ],
            [
                'id' => 'ord_2',
                'order_id' => 'ord_2',
                'raw_timestamp' => '2026-11-18 09:41:08',
                'time' => '09:41:08',
                'type' => 'SELL',
                'index_name' => 'SENSEX',
                'strike_price' => '82200',
                'option_type' => 'CE',
                'quantity' => 100,
                'price' => 349.01,
            ],
            [
                'id' => 'ord_1',
                'order_id' => 'ord_1',
                'raw_timestamp' => '2026-11-18 09:40:38',
                'time' => '09:40:38',
                'type' => 'BUY',
                'index_name' => 'SENSEX',
                'strike_price' => '82200',
                'option_type' => 'CE',
                'quantity' => 100,
                'price' => 341.32,
            ],
        ];

        $res = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->postJson('/api/trades/import-screenshot-orders', [
                'orders' => $reverseOrders,
                'trade_date' => '2026-11-18',
                'import_mode' => 'smart',
                'option_type' => 'auto',
            ]);

        $res->assertStatus(200);
        $tradeIds = $res->json('trade_ids');
        $this->assertCount(2, $tradeIds);

        // Verify that Trade 1 (09:40) was created FIRST and has a LOWER ID than Trade 2 (14:44)
        $firstCreatedTrade = \App\Models\Trade::find($tradeIds[0]);
        $secondCreatedTrade = \App\Models\Trade::find($tradeIds[1]);

        $this->assertEquals(82200, (int)$firstCreatedTrade->strike_price);
        $this->assertEquals(82100, (int)$secondCreatedTrade->strike_price);
        $this->assertLessThan($secondCreatedTrade->id, $firstCreatedTrade->id);

        // Verify that within Trade 1, Leg 1 (BUY 09:40) is order #1 and Leg 2 (SELL 09:41) is order #2
        $ordersT1 = $firstCreatedTrade->orders;
        $this->assertEquals('BUY', $ordersT1[0]->order_type);
        $this->assertEquals('SELL', $ordersT1[1]->order_type);
        $this->assertLessThan($ordersT1[1]->id, $ordersT1[0]->id);
    }

    public function test_month_weeks_pnl_summary(): void
    {
        $user = User::factory()->create();
        $account = $user->tradingAccounts()->create([
            'account_name' => 'Primary Test Account',
            'initial_capital' => 500000.00,
            'is_default' => true,
        ]);

        $token = $user->createToken('test_token')->plainTextToken;

        // Create a profitable trade in week 1 (Nov 3)
        $user->trades()->create([
            'trading_account_id' => $account->id,
            'trade_date' => '2026-11-03',
            'exit_date' => '2026-11-03',
            'index_name' => 'NIFTY',
            'trading_type' => 'Intraday',
            'strategy_name' => 'Directional CE',
            'option_type' => 'CE',
            'strike_price' => 24800,
            'entry_premium' => 100.00,
            'exit_premium' => 150.00,
            'quantity' => 100,
            'lots' => 2,
            'brokerage' => 40.00,
            'exchange_charges' => 10.00,
            'gst' => 9.00,
            'sebi_charges' => 0.20,
            'stamp_duty' => 3.00,
            'stt' => 25.00,
            'total_charges' => 87.20,
            'gross_pnl' => 5000.00,
            'net_pnl' => 4912.80,
            'status' => 'CLOSED',
        ]);

        // Create a loss trade in week 2 (Nov 10)
        $user->trades()->create([
            'trading_account_id' => $account->id,
            'trade_date' => '2026-11-10',
            'exit_date' => '2026-11-10',
            'index_name' => 'BANKNIFTY',
            'trading_type' => 'Intraday',
            'strategy_name' => 'Directional PE',
            'option_type' => 'PE',
            'strike_price' => 51000,
            'entry_premium' => 200.00,
            'exit_premium' => 150.00,
            'quantity' => 30,
            'lots' => 2,
            'brokerage' => 40.00,
            'exchange_charges' => 10.00,
            'gst' => 9.00,
            'sebi_charges' => 0.20,
            'stamp_duty' => 3.00,
            'stt' => 25.00,
            'total_charges' => 87.20,
            'gross_pnl' => -1500.00,
            'net_pnl' => -1587.20,
            'status' => 'CLOSED',
        ]);

        $res = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->getJson('/api/calendar/month-weeks?year=2026&month=11');

        $res->assertStatus(200)
            ->assertJson([
                'status' => 'success',
                'year' => 2026,
                'month' => 11,
            ]);

        $weeks = $res->json('weeks');
        $this->assertCount(5, $weeks);

        // Week 1: profitable
        $this->assertEquals('week_1', $weeks[0]['key']);
        $this->assertEquals('profit', $weeks[0]['status']);
        $this->assertEquals(1, $weeks[0]['trade_count']);
        $this->assertGreaterThan(0, $weeks[0]['net_pnl']);

        // Week 2: loss
        $this->assertEquals('week_2', $weeks[1]['key']);
        $this->assertEquals('loss', $weeks[1]['status']);
        $this->assertEquals(1, $weeks[1]['trade_count']);
        $this->assertLessThan(0, $weeks[1]['net_pnl']);

        // Week 3, 4, 5: no trades
        $this->assertEquals('week_3', $weeks[2]['key']);
        $this->assertEquals('no_trades', $weeks[2]['status']);
        $this->assertEquals(0, $weeks[2]['trade_count']);

        $this->assertEquals('week_4', $weeks[3]['key']);
        $this->assertEquals('no_trades', $weeks[3]['status']);

        $this->assertEquals('week_5', $weeks[4]['key']);
        $this->assertEquals('no_trades', $weeks[4]['status']);
    }

    public function test_calendar_month_wise_and_year_wise_views(): void
    {
        $user = User::factory()->create();
        $account = $user->tradingAccounts()->create([
            'account_name' => 'Primary Test Account',
            'initial_capital' => 500000.00,
            'is_default' => true,
        ]);
        $token = $user->createToken('test_token')->plainTextToken;

        $baseTrade = [
            'trading_account_id' => $account->id,
            'index_name' => 'NIFTY',
            'trading_type' => 'Intraday',
            'strategy_name' => 'Directional CE',
            'option_type' => 'CE',
            'strike_price' => 24800,
            'entry_premium' => 100.00,
            'exit_premium' => 150.00,
            'quantity' => 100,
            'lots' => 2,
            'brokerage' => 40.00,
            'exchange_charges' => 10.00,
            'gst' => 9.00,
            'sebi_charges' => 0.20,
            'stamp_duty' => 3.00,
            'stt' => 25.00,
            'total_charges' => 87.20,
            'status' => 'CLOSED',
        ];

        // 2025 Nov profitable
        $user->trades()->create(array_merge($baseTrade, [
            'trade_date' => '2025-11-12',
            'exit_date' => '2025-11-12',
            'gross_pnl' => 6000.00,
            'net_pnl' => 5912.80,
        ]));

        // 2026 Oct profitable
        $user->trades()->create(array_merge($baseTrade, [
            'trade_date' => '2026-10-05',
            'exit_date' => '2026-10-05',
            'gross_pnl' => 8000.00,
            'net_pnl' => 7912.80,
        ]));

        // 2026 Nov losing
        $user->trades()->create(array_merge($baseTrade, [
            'trade_date' => '2026-11-18',
            'exit_date' => '2026-11-18',
            'gross_pnl' => -3000.00,
            'net_pnl' => -3087.20,
        ]));

        // 1. Month-wise view for 2026
        $monthRes = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->getJson('/api/calendar?view=month&year=2026');

        $monthRes->assertStatus(200)
            ->assertJson([
                'view' => 'month',
                'year' => 2026,
                'total_trades' => 2,
                'winning_months' => 1,
                'losing_months' => 1,
            ]);

        $months = $monthRes->json('months');
        $this->assertCount(12, $months);
        $this->assertEquals('profit', $months[9]['status']); // Oct (index 9)
        $this->assertEquals(7912.80, $months[9]['net_pnl']);
        $this->assertEquals('loss', $months[10]['status']); // Nov (index 10)
        $this->assertEquals(-3087.20, $months[10]['net_pnl']);
        $this->assertEquals('no_trades', $months[0]['status']); // Jan

        // 2. Year-wise view
        $yearRes = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->getJson('/api/calendar?view=year');

        $yearRes->assertStatus(200)
            ->assertJson([
                'view' => 'year',
                'total_trades' => 3,
                'total_trading_years' => 2,
                'winning_years' => 2,
                'losing_years' => 0,
            ]);

        $years = collect($yearRes->json('years'))->keyBy('year');
        $this->assertEquals(5912.80, $years[2025]['net_pnl']);
        $this->assertEquals('profit', $years[2025]['status']);
        $this->assertEquals(4825.60, $years[2026]['net_pnl']);
        $this->assertEquals('profit', $years[2026]['status']);
        $this->assertEquals(2, $years[2026]['active_months']);
    }

    public function test_live_pnl_fetches_ltp_and_computes_realtime_mtm_and_net_pnl(): void
    {
        $user = User::factory()->create();
        $account = $user->tradingAccounts()->create([
            'account_name' => 'Primary Test Account',
            'initial_capital' => 500000.00,
            'is_default' => true,
        ]);
        $token = $user->createToken('test_token')->plainTextToken;
        $today = \Carbon\Carbon::today('Asia/Kolkata')->toDateString();
        $tomorrow = \Carbon\Carbon::today('Asia/Kolkata')->addDay()->toDateString();

        // Open CE trade (BUY 650 @ 137.65)
        $ceTrade = $user->trades()->create([
            'trading_account_id' => $account->id,
            'trade_date' => $today,
            'expiry_date' => $tomorrow,
            'index_name' => 'NIFTY',
            'trading_type' => 'BTST',
            'strategy_name' => 'Screenshot Import',
            'option_type' => 'CE',
            'strike_price' => 25750,
            'entry_premium' => 137.65,
            'avg_entry_price' => 137.65,
            'quantity' => 650,
            'open_quantity' => 650,
            'lots' => 10,
            'total_charges' => 64.22,
            'gross_profit' => 0,
            'gross_loss' => 0,
            'net_pnl' => -64.22,
            'status' => 'OPEN',
        ]);
        $ceTrade->orders()->create([
            'user_id' => $user->id,
            'order_type' => 'BUY',
            'quantity' => 650,
            'price' => 137.65,
            'order_date' => $today,
            'total_charges' => 64.22,
        ]);

        // Open PE trade (BUY 650 @ 134.55)
        $peTrade = $user->trades()->create([
            'trading_account_id' => $account->id,
            'trade_date' => $today,
            'expiry_date' => $tomorrow,
            'index_name' => 'NIFTY',
            'trading_type' => 'BTST',
            'strategy_name' => 'Screenshot Import',
            'option_type' => 'PE',
            'strike_price' => 25750,
            'entry_premium' => 134.55,
            'avg_entry_price' => 134.55,
            'quantity' => 650,
            'open_quantity' => 650,
            'lots' => 10,
            'total_charges' => 63.37,
            'gross_profit' => 0,
            'gross_loss' => 0,
            'net_pnl' => -63.37,
            'status' => 'OPEN',
        ]);
        $peTrade->orders()->create([
            'user_id' => $user->id,
            'order_type' => 'BUY',
            'quantity' => 650,
            'price' => 134.55,
            'order_date' => $today,
            'total_charges' => 63.37,
        ]);

        // Old historical expired partial trade (must be excluded cleanly)
        $user->trades()->create([
            'trading_account_id' => $account->id,
            'trade_date' => '2022-12-20',
            'expiry_date' => '2022-12-20',
            'index_name' => 'NIFTY',
            'trading_type' => 'Intraday',
            'strategy_name' => 'Directional CE',
            'option_type' => 'CE',
            'strike_price' => 25750,
            'entry_premium' => 100.00,
            'avg_entry_price' => 100.00,
            'quantity' => 50,
            'open_quantity' => 25,
            'lots' => 1,
            'total_charges' => 40.00,
            'net_pnl' => -40.00,
            'status' => 'PARTIALLY_CLOSED',
        ]);

        $mockOptionChain = \Mockery::mock(\App\Services\OptionChainService::class);
        $mockOptionChain->shouldReceive('getOptionChain')
            ->once()
            ->with('NIFTY', $tomorrow, false)
            ->andReturn([
                'success' => true,
                'source' => 'NSE_REAL_LIVE',
                'spot_price' => 25698.90,
                'selected_expiry' => $tomorrow,
                'chain' => [
                    [
                        'strike_price' => 25750,
                        'call' => ['ltp' => 139.35, 'change' => 1.70, 'change_pct' => 1.24],
                        'put' => ['ltp' => 136.10, 'change' => 1.55, 'change_pct' => 1.15],
                    ],
                ],
            ]);
        $this->app->instance(\App\Services\OptionChainService::class, $mockOptionChain);

        $res = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->getJson('/api/trades/live-pnl');

        $res->assertStatus(200)
            ->assertJson([
                'status' => 'success',
                'source' => 'nse_live',
                'summary' => [
                    'open_count' => 2,
                    'resolved_count' => 2,
                    'total_unrealized_pnl' => 2112.50,
                    'gross_profit_delta' => 2112.50,
                    'gross_loss_delta' => 0.0,
                    'net_pnl_delta' => 2112.50,
                ],
            ]);

        $positions = $res->json('positions');
        $this->assertEquals(139.35, $positions[(string) $ceTrade->id]['ltp']);
        $this->assertEquals(1105.00, $positions[(string) $ceTrade->id]['live_gross_pnl']);
        $this->assertEquals(1040.78, $positions[(string) $ceTrade->id]['live_net_pnl']);
        $this->assertEquals(1.16, $positions[(string) $ceTrade->id]['net_pnl_pct']);

        $this->assertEquals(136.10, $positions[(string) $peTrade->id]['ltp']);
        $this->assertEquals(1007.50, $positions[(string) $peTrade->id]['live_gross_pnl']);
        $this->assertEquals(944.13, $positions[(string) $peTrade->id]['live_net_pnl']);
        $this->assertEquals(1.08, $positions[(string) $peTrade->id]['net_pnl_pct']);
    }

    public function test_live_pnl_prefers_zerodha_kite_when_authenticated(): void
    {
        $user = User::factory()->create();
        $account = $user->tradingAccounts()->create([
            'account_name' => 'Primary Test Account',
            'initial_capital' => 500000.00,
            'is_default' => true,
        ]);
        $token = $user->createToken('test_token')->plainTextToken;
        $today = \Carbon\Carbon::today('Asia/Kolkata')->toDateString();

        \App\Models\ZerodhaIntegration::create([
            'user_id' => $user->id,
            'api_key' => 'test_api_key',
            'api_secret' => 'test_secret',
            'access_token' => 'live_token_123',
            'is_connected' => true,
            'is_demo' => false,
        ]);

        $trade = $user->trades()->create([
            'trading_account_id' => $account->id,
            'trade_date' => $today,
            'expiry_date' => '2026-12-04',
            'index_name' => 'NIFTY',
            'trading_type' => 'BTST',
            'strategy_name' => 'Screenshot Import',
            'option_type' => 'CE',
            'strike_price' => 25750,
            'entry_premium' => 137.65,
            'avg_entry_price' => 137.65,
            'quantity' => 650,
            'open_quantity' => 650,
            'lots' => 10,
            'total_charges' => 64.22,
            'net_pnl' => -64.22,
            'status' => 'OPEN',
        ]);
        $trade->orders()->create([
            'user_id' => $user->id,
            'order_type' => 'BUY',
            'quantity' => 650,
            'price' => 137.65,
            'order_date' => $today,
            'total_charges' => 64.22,
        ]);

        \Illuminate\Support\Facades\Http::fake([
            'https://api.kite.trade/portfolio/positions' => \Illuminate\Support\Facades\Http::response([
                'status' => 'success',
                'data' => [
                    'net' => [
                        [
                            'tradingsymbol' => 'NIFTY26DEC25750CE',
                            'exchange' => 'NFO',
                            'quantity' => 650,
                            'average_price' => 137.65,
                            'last_price' => 142.00,
                            'pnl' => 2827.50,
                        ],
                    ],
                ],
            ], 200),
        ]);

        $res = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->getJson('/api/trades/live-pnl');

        $res->assertStatus(200)
            ->assertJson([
                'status' => 'success',
                'source' => 'zerodha_kite',
                'summary' => [
                    'open_count' => 1,
                    'resolved_count' => 1,
                    'total_unrealized_pnl' => 2827.50,
                ],
            ]);

        $pos = $res->json('positions.' . $trade->id);
        $this->assertEquals(142.00, $pos['ltp']);
        $this->assertEquals(2827.50, $pos['live_gross_pnl']);
        $this->assertEquals(2763.28, $pos['live_net_pnl']);
        $this->assertEquals('NIFTY26DEC25750CE', $pos['tradingsymbol']);
    }

    public function test_live_pnl_rejects_simulated_black_scholes_fallback(): void
    {
        $user = User::factory()->create();
        $account = $user->tradingAccounts()->create([
            'account_name' => 'Primary Test Account',
            'initial_capital' => 500000.00,
            'is_default' => true,
        ]);
        $token = $user->createToken('test_token')->plainTextToken;
        $today = \Carbon\Carbon::today('Asia/Kolkata')->toDateString();

        $trade = $user->trades()->create([
            'trading_account_id' => $account->id,
            'trade_date' => $today,
            'expiry_date' => $today,
            'index_name' => 'NIFTY',
            'trading_type' => 'BTST',
            'strategy_name' => 'Screenshot Import',
            'option_type' => 'CE',
            'strike_price' => 25750,
            'entry_premium' => 137.65,
            'avg_entry_price' => 137.65,
            'quantity' => 650,
            'open_quantity' => 650,
            'lots' => 10,
            'total_charges' => 64.22,
            'net_pnl' => -64.22,
            'status' => 'OPEN',
        ]);

        $mockOptionChain = \Mockery::mock(\App\Services\OptionChainService::class);
        $mockOptionChain->shouldReceive('getOptionChain')
            ->once()
            ->andReturn([
                'success' => true,
                'source' => 'SIMULATED_BLACK_SCHOLES',
                'spot_price' => 25700.00,
                'selected_expiry' => $today,
                'chain' => [
                    [
                        'strike_price' => 25750,
                        'call' => ['ltp' => 296.80, 'change' => 0, 'change_pct' => 0],
                        'put' => ['ltp' => 152.45, 'change' => 0, 'change_pct' => 0],
                    ],
                ],
            ]);
        $this->app->instance(\App\Services\OptionChainService::class, $mockOptionChain);

        $res = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->getJson('/api/trades/live-pnl?force=1');

        $res->assertStatus(200)
            ->assertJson([
                'status' => 'success',
                'source' => null,
                'summary' => [
                    'open_count' => 1,
                    'resolved_count' => 0,
                    'total_unrealized_pnl' => 0.0,
                ],
            ]);
    }

    public function test_live_pnl_caches_kite_quote_403_and_parses_weekly_symbol_expiry(): void
    {
        $user = User::factory()->create();
        $account = $user->tradingAccounts()->create([
            'account_name' => 'Primary Test Account',
            'initial_capital' => 500000.00,
            'is_default' => true,
        ]);
        $token = $user->createToken('test_token')->plainTextToken;
        $today = \Carbon\Carbon::today('Asia/Kolkata')->toDateString();

        \App\Models\ZerodhaIntegration::create([
            'user_id' => $user->id,
            'api_key' => 'test_api_key',
            'api_secret' => 'test_secret',
            'access_token' => 'live_token_123',
            'is_connected' => true,
            'is_demo' => false,
        ]);

        $trade = $user->trades()->create([
            'trading_account_id' => $account->id,
            'trade_date' => $today,
            'expiry_date' => '2026-12-04',
            'index_name' => 'NIFTY',
            'trading_type' => 'BTST',
            'strategy_name' => 'Screenshot Import',
            'option_type' => 'CE',
            'strike_price' => 25750,
            'entry_premium' => 137.65,
            'avg_entry_price' => 137.65,
            'quantity' => 650,
            'open_quantity' => 650,
            'lots' => 10,
            'total_charges' => 64.22,
            'net_pnl' => -64.22,
            'status' => 'OPEN',
        ]);
        $trade->orders()->create([
            'user_id' => $user->id,
            'order_type' => 'BUY',
            'quantity' => 650,
            'price' => 137.65,
            'order_date' => $today,
            'total_charges' => 64.22,
        ]);

        // Pre-seed cached instrument key so /quote/ltp would be attempted first
        \Illuminate\Support\Facades\Cache::put("live_pnl_kite_sym_{$user->id}_{$trade->id}", 'NFO:NIFTY26D0825750CE', 600);

        \Illuminate\Support\Facades\Http::fake([
            'https://api.kite.trade/quote/ltp*' => \Illuminate\Support\Facades\Http::response([
                'status' => 'error',
                'message' => 'Insufficient permission for that call.',
                'error_type' => 'PermissionException',
            ], 403),
            'https://api.kite.trade/portfolio/positions' => \Illuminate\Support\Facades\Http::response([
                'status' => 'success',
                'data' => [
                    'net' => [
                        [
                            'tradingsymbol' => 'NIFTY26D0825750CE',
                            'exchange' => 'NFO',
                            'quantity' => 650,
                            'average_price' => 137.65,
                            'last_price' => 147.30,
                            'pnl' => 6272.50,
                        ],
                    ],
                ],
            ], 200),
        ]);

        $res = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->getJson('/api/trades/live-pnl?force=1');

        $res->assertStatus(200)
            ->assertJson([
                'status' => 'success',
                'source' => 'zerodha_kite',
                'summary' => [
                    'open_count' => 1,
                    'resolved_count' => 1,
                    'total_unrealized_pnl' => 6272.50,
                ],
            ]);

        $pos = $res->json('positions.' . $trade->id);
        $this->assertEquals(147.30, $pos['ltp']);
        $this->assertEquals('2026-12-08', $pos['expiry_used']);
        $this->assertTrue((bool) \Illuminate\Support\Facades\Cache::get("live_pnl_kite_quote_forbidden_{$user->id}"));
    }

    public function test_sync_zerodha_assigns_post_330pm_orders_to_next_working_date_without_duplicates(): void
    {
        \Carbon\Carbon::setTestNow(\Carbon\Carbon::parse('2026-12-10 17:26:00', 'Asia/Kolkata'));

        try {
            $kiteService = app(\App\Services\ZerodhaKiteService::class);

            // Cutoff & holiday/weekend boundary checks
            $this->assertEquals('2026-12-10', $kiteService->resolveEffectiveOrderDate(\Carbon\Carbon::parse('2026-12-10 15:30:00', 'Asia/Kolkata')));
            $this->assertEquals('2026-12-11', $kiteService->resolveEffectiveOrderDate(\Carbon\Carbon::parse('2026-12-10 15:30:01', 'Asia/Kolkata')));
            // Friday after 3:30 PM -> Monday
            $this->assertEquals('2026-12-14', $kiteService->resolveEffectiveOrderDate(\Carbon\Carbon::parse('2026-12-11 15:44:59', 'Asia/Kolkata')));
            // Thursday Dec 24 after 3:30 PM skips Dec 25 Christmas + Sat-Sun -> Monday Dec 28
            $this->assertEquals('2026-12-28', $kiteService->resolveEffectiveOrderDate(\Carbon\Carbon::parse('2026-12-24 15:35:00', 'Asia/Kolkata')));

            $user = User::factory()->create();
            $account = $user->tradingAccounts()->create([
                'account_name' => 'Primary Test Account',
                'initial_capital' => 500000.00,
                'is_default' => true,
            ]);
            $token = $user->createToken('test_token')->plainTextToken;

            \App\Models\ZerodhaIntegration::create([
                'user_id' => $user->id,
                'api_key' => 'test_api_key',
                'api_secret' => 'test_secret',
                'access_token' => 'live_token_123',
                'is_connected' => true,
                'is_demo' => false,
            ]);

            \Illuminate\Support\Facades\Http::fake([
                'https://api.kite.trade/user/margins' => \Illuminate\Support\Facades\Http::response(['status' => 'success', 'data' => []], 200),
                'https://api.kite.trade/portfolio/positions' => \Illuminate\Support\Facades\Http::response(['status' => 'success', 'data' => ['net' => [], 'day' => []]], 200),
                'https://api.kite.trade/portfolio/holdings' => \Illuminate\Support\Facades\Http::response(['status' => 'success', 'data' => []], 200),
                'https://api.kite.trade/mf/holdings' => \Illuminate\Support\Facades\Http::response(['status' => 'success', 'data' => []], 200),
                'https://api.kite.trade/orders' => \Illuminate\Support\Facades\Http::response([
                    'status' => 'success',
                    'data' => [
                        [
                            'order_id' => 'ORD_MORNING_1',
                            'status' => 'COMPLETE',
                            'tradingsymbol' => 'NIFTY26D1525750CE',
                            'transaction_type' => 'BUY',
                            'quantity' => 195,
                            'filled_quantity' => 195,
                            'average_price' => 150.00,
                            'product' => 'NRML',
                            'order_timestamp' => '2026-12-10 11:15:00',
                        ],
                        [
                            'order_id' => 'ORD_AFTER_330_CE',
                            'status' => 'COMPLETE',
                            'tradingsymbol' => 'NIFTY26D1525750CE',
                            'transaction_type' => 'BUY',
                            'quantity' => 195,
                            'filled_quantity' => 195,
                            'average_price' => 156.35,
                            'product' => 'NRML',
                            'order_timestamp' => '2026-12-10 15:44:48',
                        ],
                        [
                            'order_id' => 'ORD_AFTER_330_PE',
                            'status' => 'COMPLETE',
                            'tradingsymbol' => 'NIFTY26D1525750PE',
                            'transaction_type' => 'BUY',
                            'quantity' => 195,
                            'filled_quantity' => 195,
                            'average_price' => 162.10,
                            'product' => 'NRML',
                            'order_timestamp' => '2026-12-10 15:44:59',
                        ],
                    ],
                ], 200),
            ]);

            $res = $this->withHeader('Authorization', 'Bearer ' . $token)
                ->postJson('/api/zerodha/sync-today-orders');

            $res->assertStatus(200)
                ->assertJson([
                    'status' => 'success',
                    'synced_count' => 3,
                    'synced_dates' => ['2026-12-10', '2026-12-11'],
                ]);

            $morningOrder = \App\Models\TradeOrder::where('notes', 'LIKE', '%ORD_MORNING_1%')->first();
            $ceAfterOrder = \App\Models\TradeOrder::where('notes', 'LIKE', '%ORD_AFTER_330_CE%')->first();
            $peAfterOrder = \App\Models\TradeOrder::where('notes', 'LIKE', '%ORD_AFTER_330_PE%')->first();

            $this->assertNotNull($morningOrder);
            $this->assertNotNull($ceAfterOrder);
            $this->assertNotNull($peAfterOrder);

            $this->assertEquals('2026-12-10', $morningOrder->order_date->toDateString());
            $this->assertEquals('2026-12-10', $morningOrder->trade->trade_date->toDateString());

            $this->assertEquals('2026-12-11', $ceAfterOrder->order_date->toDateString());
            $this->assertEquals('2026-12-11', $ceAfterOrder->trade->trade_date->toDateString());
            $this->assertEquals('2026-12-11', $peAfterOrder->order_date->toDateString());
            $this->assertEquals('2026-12-11', $peAfterOrder->trade->trade_date->toDateString());

            // Clicking Sync Zerodha again must detect all 3 as already synced (including next working day orders)
            $secondRes = $this->withHeader('Authorization', 'Bearer ' . $token)
                ->postJson('/api/zerodha/sync-today-orders');

            $secondRes->assertStatus(200)
                ->assertJson([
                    'status' => 'success',
                    'synced_count' => 0,
                    'already_added_count' => 3,
                ]);
        } finally {
            \Carbon\Carbon::setTestNow();
        }
    }

    public function test_live_stream_config_returns_kite_tokens_for_loopback_and_blocks_remote(): void
    {
        $user = User::factory()->create();
        $account = $user->tradingAccounts()->create([
            'account_name' => 'Primary Test Account',
            'initial_capital' => 500000.00,
            'is_default' => true,
        ]);
        $token = $user->createToken('test_token')->plainTextToken;
        $today = \Carbon\Carbon::today('Asia/Kolkata')->toDateString();

        \App\Models\ZerodhaIntegration::create([
            'user_id' => $user->id,
            'api_key' => 'test_api_key',
            'api_secret' => 'test_secret',
            'access_token' => 'live_token_ws_123',
            'is_connected' => true,
            'is_demo' => false,
        ]);

        $trade = $user->trades()->create([
            'trading_account_id' => $account->id,
            'trade_date' => $today,
            'expiry_date' => $today,
            'index_name' => 'NIFTY',
            'trading_type' => 'BTST',
            'strategy_name' => 'Screenshot Import',
            'option_type' => 'CE',
            'strike_price' => 25750,
            'entry_premium' => 125.10,
            'avg_entry_price' => 125.10,
            'quantity' => 65,
            'open_quantity' => 65,
            'lots' => 1,
            'total_charges' => 39.22,
            'net_pnl' => -39.22,
            'status' => 'OPEN',
        ]);
        $trade->orders()->create([
            'user_id' => $user->id,
            'order_type' => 'BUY',
            'quantity' => 65,
            'price' => 125.10,
            'order_date' => $today,
            'total_charges' => 39.22,
        ]);

        \Illuminate\Support\Facades\Http::fake([
            'https://api.kite.trade/portfolio/positions' => \Illuminate\Support\Facades\Http::response([
                'status' => 'success',
                'data' => [
                    'net' => [
                        [
                            'tradingsymbol' => 'NIFTY26D1525750CE',
                            'exchange' => 'NFO',
                            'instrument_token' => 13516802,
                            'quantity' => 65,
                            'average_price' => 125.10,
                            'last_price' => 125.75,
                            'pnl' => 42.25,
                        ],
                    ],
                ],
            ], 200),
        ]);

        // Remote IP must be denied
        $remoteRes = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->withServerVariables(['REMOTE_ADDR' => '192.168.1.50'])
            ->getJson('/api/trades/live-stream-config');
        $remoteRes->assertStatus(403);

        // Localhost relay receives instrument_token mapping
        $localRes = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->withServerVariables(['REMOTE_ADDR' => '127.0.0.1'])
            ->getJson('/api/trades/live-stream-config');

        $localRes->assertStatus(200)
            ->assertJson([
                'status' => 'success',
                'kite' => [
                    'enabled' => true,
                    'ws_url' => 'wss://ws.kite.trade',
                ],
                'tokens' => [13516802],
            ]);

        $trades = $localRes->json('trades');
        $this->assertCount(1, $trades);
        $this->assertEquals($trade->id, $trades[0]['trade_id']);
        $this->assertEquals(13516802, $trades[0]['instrument_token']);
        $this->assertEquals(125.75, $trades[0]['initial_ltp']);
    }

    public function test_live_stream_config_resolves_manual_trade_tokens_and_option_chain_fallback(): void
    {
        $user = User::factory()->create();
        $account = $user->tradingAccounts()->create([
            'account_name' => 'Primary Test Account',
            'initial_capital' => 500000.00,
            'is_default' => true,
        ]);
        $token = $user->createToken('test_token')->plainTextToken;
        $today = \Carbon\Carbon::today('Asia/Kolkata')->toDateString();
        $expiry = \Carbon\Carbon::today('Asia/Kolkata')->addDays(6)->toDateString();

        \App\Models\ZerodhaIntegration::create([
            'user_id' => $user->id,
            'api_key' => 'test_api_key',
            'api_secret' => 'test_secret',
            'access_token' => 'live_token_ws_manual',
            'is_connected' => true,
            'is_demo' => false,
        ]);

        // 1. Kite synced trade
        $kiteTrade = $user->trades()->create([
            'trading_account_id' => $account->id,
            'trade_date' => $today,
            'expiry_date' => $expiry,
            'index_name' => 'SENSEX',
            'trading_type' => 'BTST',
            'strategy_name' => 'Screenshot Import',
            'option_type' => 'PE',
            'strike_price' => 82900,
            'entry_premium' => 346.20,
            'avg_entry_price' => 346.20,
            'quantity' => 300,
            'open_quantity' => 300,
            'lots' => 15,
            'total_charges' => 66.55,
            'net_pnl' => -66.55,
            'status' => 'OPEN',
        ]);

        // 2. Manually created trade NOT in Zerodha /portfolio/positions
        $manualTrade = $user->trades()->create([
            'trading_account_id' => $account->id,
            'trade_date' => $today,
            'expiry_date' => $expiry,
            'index_name' => 'NIFTY',
            'trading_type' => 'Intraday',
            'strategy_name' => 'Long Straddle',
            'option_type' => 'CE',
            'strike_price' => 25450,
            'entry_premium' => 165.00,
            'avg_entry_price' => 165.00,
            'quantity' => 65,
            'open_quantity' => 65,
            'lots' => 1,
            'total_charges' => 0,
            'net_pnl' => 0,
            'status' => 'OPEN',
        ]);

        // 3. Another manual trade whose token isn't in Kite CSV, falling back cleanly via Option Chain
        $fallbackManualTrade = $user->trades()->create([
            'trading_account_id' => $account->id,
            'trade_date' => $today,
            'expiry_date' => $expiry,
            'index_name' => 'NIFTY',
            'trading_type' => 'Intraday',
            'strategy_name' => 'Manual Trade',
            'option_type' => 'PE',
            'strike_price' => 25500,
            'entry_premium' => 120.00,
            'avg_entry_price' => 120.00,
            'quantity' => 65,
            'open_quantity' => 65,
            'lots' => 1,
            'total_charges' => 0,
            'net_pnl' => 0,
            'status' => 'OPEN',
        ]);

        $nfoCsv = implode("\n", [
            'instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange',
            "16392962,64035,NIFTY26DEC25450CE,\"NIFTY\",0,{$expiry},25450,0.05,65,CE,NFO-OPT,NFO",
        ]);

        \Illuminate\Support\Facades\Http::fake([
            'https://api.kite.trade/portfolio/positions' => \Illuminate\Support\Facades\Http::response([
                'status' => 'success',
                'data' => [
                    'net' => [
                        [
                            'tradingsymbol' => 'SENSEX26D2482900PE',
                            'exchange' => 'BFO',
                            'instrument_token' => 211213317,
                            'quantity' => 300,
                            'average_price' => 346.20,
                            'last_price' => 370.75,
                            'pnl' => 7365.00,
                        ],
                    ],
                ],
            ], 200),
            'https://api.kite.trade/instruments/NFO' => \Illuminate\Support\Facades\Http::response($nfoCsv, 200),
        ]);

        $mockOptionChain = \Mockery::mock(\App\Services\OptionChainService::class);
        $mockOptionChain->shouldReceive('getOptionChain')
            ->with('NIFTY', $expiry, false)
            ->andReturn([
                'success' => true,
                'source' => 'NSE_REAL_LIVE',
                'spot_price' => 25443.95,
                'selected_expiry' => $expiry,
                'chain' => [
                    [
                        'strike_price' => 25450,
                        'call' => ['ltp' => 164.75, 'change' => -11.15, 'change_pct' => -6.34],
                        'put' => ['ltp' => 150.00, 'change' => 0, 'change_pct' => 0],
                    ],
                    [
                        'strike_price' => 25500,
                        'call' => ['ltp' => 110.00, 'change' => 0, 'change_pct' => 0],
                        'put' => ['ltp' => 132.50, 'change' => 12.50, 'change_pct' => 10.42],
                    ],
                ],
            ]);
        $this->app->instance(\App\Services\OptionChainService::class, $mockOptionChain);

        $res = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->withServerVariables(['REMOTE_ADDR' => '127.0.0.1'])
            ->getJson('/api/trades/live-stream-config');

        $res->assertStatus(200)
            ->assertJson([
                'status' => 'success',
                'total_open_count' => 3,
                'kite' => [
                    'enabled' => true,
                ],
                'tokens' => [211213317, 16392962],
            ]);

        $tradesById = collect($res->json('trades'))->keyBy('trade_id');
        $this->assertTrue($tradesById->has($kiteTrade->id));
        $this->assertTrue($tradesById->has($manualTrade->id));
        $this->assertEquals(16392962, $tradesById[$manualTrade->id]['instrument_token']);
        $this->assertEquals(164.75, $tradesById[$manualTrade->id]['initial_ltp']);

        $fallbackPositions = $res->json('fallback_positions');
        $this->assertArrayHasKey((string) $fallbackManualTrade->id, $fallbackPositions);
        $this->assertEquals(132.50, $fallbackPositions[(string) $fallbackManualTrade->id]['ltp']);
    }

    public function test_sync_zerodha_returns_needs_auth_with_login_url_when_session_not_logged_in(): void
    {
        $user = User::factory()->create();
        $token = $user->createToken('test_token')->plainTextToken;

        $integration = \App\Models\ZerodhaIntegration::create([
            'user_id' => $user->id,
            'api_key' => 'my_kite_key_123',
            'api_secret' => 'test_secret',
            'access_token' => null,
            'is_connected' => true,
            'is_demo' => false,
        ]);

        // Case 1: Empty daily access_token -> must return needs_auth with login_url, never misleading "No executed orders found"
        $resEmpty = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->postJson('/api/zerodha/sync-today-orders');

        $resEmpty->assertStatus(200)
            ->assertJson([
                'status' => 'needs_auth',
                'is_authenticated' => false,
                'login_url' => 'https://kite.zerodha.com/connect/login?v=3&api_key=my_kite_key_123',
                'synced_count' => 0,
            ]);

        // Case 2: Expired token rejected by Kite API with 403 TokenException -> must also return needs_auth
        $integration->update(['access_token' => 'expired_tok']);
        \Illuminate\Support\Facades\Http::fake([
            'https://api.kite.trade/user/margins' => \Illuminate\Support\Facades\Http::response([
                'status' => 'error',
                'message' => 'Incorrect api_key or access_token.',
                'error_type' => 'TokenException',
            ], 403),
        ]);

        $resExpired = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->postJson('/api/zerodha/sync-today-orders');

        $resExpired->assertStatus(200)
            ->assertJson([
                'status' => 'needs_auth',
                'is_authenticated' => false,
                'login_url' => 'https://kite.zerodha.com/connect/login?v=3&api_key=my_kite_key_123',
                'synced_count' => 0,
            ]);
    }

    public function test_strategy_builder_live_quotes_and_ws_stream_config_resolve_spot_and_legs(): void
    {
        $user = User::factory()->create();
        $token = $user->createToken('test_token')->plainTextToken;
        $expiry = \Carbon\Carbon::today('Asia/Kolkata')->addDays(5)->toDateString();

        \App\Models\ZerodhaIntegration::create([
            'user_id' => $user->id,
            'api_key' => 'test_api_key',
            'api_secret' => 'test_secret',
            'access_token' => 'live_token_builder',
            'is_connected' => true,
            'is_demo' => false,
        ]);

        $nfoCsv = implode("\n", [
            'instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange',
            "16392001,64001,NIFTY27JAN25300CE,\"NIFTY\",0,{$expiry},25300,0.05,65,CE,NFO-OPT,NFO",
            "16392002,64002,NIFTY27JAN25250PE,\"NIFTY\",0,{$expiry},25250,0.05,65,PE,NFO-OPT,NFO",
        ]);

        \Illuminate\Support\Facades\Http::fake([
            'https://api.kite.trade/portfolio/positions' => \Illuminate\Support\Facades\Http::response([
                'status' => 'success',
                'data' => ['net' => []],
            ], 200),
            'https://api.kite.trade/instruments/NFO' => \Illuminate\Support\Facades\Http::response($nfoCsv, 200),
        ]);

        $mockOptionChain = \Mockery::mock(\App\Services\OptionChainService::class);
        $mockOptionChain->shouldReceive('getOptionChain')
            ->with('NIFTY', $expiry, \Mockery::any())
            ->andReturn([
                'success' => true,
                'source' => 'NSE_REAL_LIVE',
                'spot_price' => 25202.25,
                'spot_change' => -115.80,
                'spot_change_pct' => -0.46,
                'selected_expiry' => $expiry,
                'chain' => [
                    [
                        'strike_price' => 25300,
                        'call' => ['ltp' => 88.40, 'iv' => 14.1],
                        'put' => ['ltp' => 180.00, 'iv' => 14.9],
                    ],
                    [
                        'strike_price' => 25250,
                        'call' => ['ltp' => 112.00, 'iv' => 14.0],
                        'put' => ['ltp' => 152.10, 'iv' => 14.6],
                    ],
                ],
            ]);
        $this->app->instance(\App\Services\OptionChainService::class, $mockOptionChain);

        $payload = [
            'symbol' => 'NIFTY',
            'expiry' => $expiry,
            'legs' => [
                ['id' => 'leg_ce', 'type' => 'CE', 'strike' => 25300, 'expiry' => $expiry, 'entryPrice' => 111.95],
                ['id' => 'leg_pe', 'type' => 'PE', 'strike' => 25250, 'expiry' => $expiry, 'entryPrice' => 117.80],
            ],
        ];

        $res = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->postJson('/api/strategy-builder/live-quotes', $payload);

        $res->assertStatus(200)
            ->assertJson([
                'status' => 'success',
                'symbol' => 'NIFTY',
                'spot_price' => 25202.25,
                'legs' => [
                    'leg_ce' => ['ltp' => 88.40, 'instrument_token' => 16392001],
                    'leg_pe' => ['ltp' => 152.10, 'instrument_token' => 16392002],
                ],
            ]);

        $streamRes = $this->withHeader('Authorization', 'Bearer ' . $token)
            ->withServerVariables(['REMOTE_ADDR' => '127.0.0.1'])
            ->postJson('/api/trades/live-stream-config', array_merge($payload, ['mode' => 'builder']));

        $streamRes->assertStatus(200)
            ->assertJson([
                'status' => 'success',
                'mode' => 'builder',
                'spot_token' => 256265,
                'initial_spot' => 25202.25,
                'kite' => ['enabled' => true],
                'tokens' => [256265, 16392001, 16392002],
            ]);
    }
}
