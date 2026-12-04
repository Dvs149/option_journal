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
}
