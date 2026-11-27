// Steady-scalp book for the Pump.fun Sharpe Sprint (agent-fun/replay/v2).
//
// Why this bot looks the way it does
// ----------------------------------
// This board does not rank raw profit. It ranks the hourly Sharpe ratio:
// the bot's equity is marked once per hour, each hour's return is
// (mark - previous mark) / previous mark, and the score is the mean of
// those hourly returns divided by their sample standard deviation. A
// single moonshot hour followed by a give-back hour scores worse than a
// bot that banks a small, similar gain almost every hour, and one ugly
// hour poisons both the mean and the spread. So every choice below is
// made for consistency first and size second:
//
//   * Entries demand proof, not hope: a curve must already hold deep real
//     reserves and show a recent burst of buying that is broad (many
//     wallets), one-sided (buys dominate), and lifting price moderately
//     while it stays near its high. Launches and blow-off tops are left
//     alone, because their outcomes are the widest-tailed on the tape.
//   * Positions are small and uniform, up to five at once, so no single
//     coin can dominate an hour's mark and the hour's result is an
//     average of several independent scalps instead of one coin flip.
//   * Exits are mechanical and tight: a modest take-profit, a hard stop
//     only slightly wider than round-trip fees, a trailing exit that
//     banks a worked trade before it can round-trip, a short maximum
//     hold, and instant exits on danger prints (creator selling, one
//     outsized sell, flow flipping to sellers). Tight bands truncate
//     both tails of the per-trade outcome, which is exactly what an
//     hourly Sharpe rewards.
//   * Throughput is deliberate: the guardrail bar wants round trips on
//     at least twenty distinct mints inside a six-hour final window, so
//     holds and cooldowns are kept short enough that the book keeps
//     recycling capital into fresh proven coins.
//
// The bot reads only the hello/batch stream the harness sends — no wall
// clock, no randomness, no environment — so two executions over the same
// tape produce byte-identical order streams. Money stays in bigint
// lamports; every ratio test cross-multiplies instead of using floats.

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';
import { LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';

const SOL = LAMPORTS_PER_SOL;
const WHOLE_BPS = 10_000n;

/** All strategy knobs in one record, so tuning stays auditable. */
export interface Tuning {
  /** Slots to let a coin age before it can be considered. */
  ageMinSlots: number;
  /** Slots after which a coin's move is treated as finished. */
  ageMaxSlots: number;
  /** Real quote reserves (lamports) a curve must hold to qualify. */
  reserveGate: bigint;
  /** Rolling window, in slots, over which demand is measured. */
  lookbackSlots: number;
  /** Minimum buy volume inside the window, lamports. */
  demandMinBuy: bigint;
  /** Buys must reach this share of window volume, in bps. */
  demandBuyShareBps: number;
  /** Minimum distinct wallets buying inside the window. */
  demandMinWallets: number;
  /** Price must have risen at least this much across the window, bps. */
  climbMinBps: number;
  /** Price must not have risen more than this across the window, bps. */
  climbMaxBps: number;
  /** Price may trail the window high by at most this, bps. */
  dipMaxBps: number;
  /** Uniform intended position size, lamports. */
  stakeLamports: bigint;
  /** Strategy-side cap on simultaneous open positions. */
  slotsOpen: number;
  /** Uncommitted cash that must remain after any buy, lamports. */
  cashCushion: bigint;
  /** Slippage tolerance attached to buys, bps. */
  buySlipBps: number;
  /** Slots a mint is rested after we close it. */
  restSlots: number;
  /** Bank the whole position at this marked gain, bps over cost. */
  bankBps: number;
  /** Cut the whole position at this marked loss, bps under cost. */
  cutBps: number;
  /** Trailing exit arms once marked gain reaches this, bps over cost. */
  trailArmBps: number;
  /** Once armed, exit when marked value slips this far off its peak, bps. */
  trailGiveBackBps: number;
  /** Hard cap on holding time, in slots. */
  holdMaxSlots: number;
  /** A single sell of at least this size is a flush print, lamports. */
  flushSellLamports: bigint;
  /** Window sells above this, while outselling buys, trigger a fade exit. */
  fadeSellLamports: bigint;
  /** Slippage tolerance attached to sells, bps. */
  sellSlipBps: number;
}

export const BASE_TUNING: Tuning = {
  ageMinSlots: 100,
  ageMaxSlots: 12_000,
  reserveGate: 8n * SOL,
  lookbackSlots: 90,
  demandMinBuy: (SOL * 3n) / 2n,
  demandBuyShareBps: 7_500,
  demandMinWallets: 10,
  climbMinBps: 400,
  climbMaxBps: 3_000,
  dipMaxBps: 800,
  stakeLamports: (SOL * 3n) / 10n,
  slotsOpen: 3,
  cashCushion: SOL,
  buySlipBps: 500,
  restSlots: 1_500,
  bankBps: 1_000,
  cutBps: 800,
  trailArmBps: 800,
  trailGiveBackBps: 500,
  holdMaxSlots: 1_200,
  flushSellLamports: 2n * SOL,
  fadeSellLamports: SOL / 2n,
  sellSlipBps: 800,
};

/** One recorded trade print inside a coin's rolling window. */
interface Print {
  slot: number;
  sol: bigint;
  buy: boolean;
  wallet: string;
  /** Virtual price just after this print, scaled by PRICE_SCALE. */
  price: bigint;
}

/** What the book remembers about one mint. */
interface CoinFile {
  creator: string;
  bornSlot: number;
  creatorSold: boolean;
  graduated: boolean;
  lastSeenSlot: number;
  prints: Print[];
}

/** What the book remembers about one open lot. */
interface Lot {
  sinceSlot: number;
  peakValue: bigint;
  exitQueued: boolean;
}

const PRICE_SCALE = 1_000_000_000n;

/** Virtual quote per token as a scaled integer, 0 on a broken curve. */
function priceOf(virtualQuote: bigint, virtualToken: bigint): bigint {
  if (virtualToken <= 0n) return 0n;
  return (virtualQuote * PRICE_SCALE) / virtualToken;
}

/** Aggregates over a coin's in-window prints, relative to a decision slot. */
interface FlowTally {
  bought: bigint;
  sold: bigint;
  wallets: Set<string>;
  flush: boolean;
  firstPrice: bigint;
  topPrice: bigint;
  lastPrice: bigint;
}

class SteadyBook {
  private readonly t: Tuning;
  private readonly files = new Map<string, CoinFile>();
  private readonly lots = new Map<string, Lot>();
  private readonly pending = new Set<string>();
  private readonly resting = new Map<string, number>();
  private lastPrune = 0;

  constructor(tuning: Tuning) {
    this.t = tuning;
  }

  onHello(_state: BotState): void {
    // Capital, caps and fees arrive with the hello and are re-read from
    // state on every batch, so there is nothing to cache here.
  }

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    this.noteFills(state, batch);
    this.noteEvents(batch);

    const orders: OrderInput[] = [];
    this.decideExits(state, batch.slot, orders);
    this.decideEntries(state, batch.slot, orders);

    if (batch.slot - this.lastPrune >= 800) {
      this.lastPrune = batch.slot;
      this.prune(batch.slot);
    }
    return orders;
  }

  // Fills reconcile the local lot book with what the harness executed.
  private noteFills(state: BotState, batch: Batch): void {
    for (const fill of batch.fills) {
      if (fill.client_id.startsWith('_')) {
        // Harness-side close (graduation or final flatten).
        this.lots.delete(fill.mint);
        continue;
      }
      if (fill.side === 'buy') {
        this.pending.delete(fill.mint);
        if (fill.status === 'filled' && !this.lots.has(fill.mint)) {
          this.lots.set(fill.mint, {
            sinceSlot: batch.slot,
            peakValue: 0n,
            exitQueued: false,
          });
        }
      } else {
        const lot = this.lots.get(fill.mint);
        if (lot) lot.exitQueued = false;
        if (fill.status === 'filled') {
          this.lots.delete(fill.mint);
          this.resting.set(fill.mint, batch.slot + this.t.restSlots);
        }
      }
    }
    // The account is the truth: a mint it no longer lists is not held.
    for (const mint of [...this.lots.keys()]) {
      if (!state.positions.has(mint)) this.lots.delete(mint);
    }
  }

  // Events grow the per-coin files. Full print detail is only kept for
  // coins that could plausibly be traded (reserves at least half the
  // gate) and for anything held or being bought, to bound memory.
  private noteEvents(batch: Batch): void {
    for (const ev of batch.events) {
      if (ev.event === 'CreateEvent') {
        if (!this.files.has(ev.mint)) {
          this.files.set(ev.mint, this.newFile(ev.creator, ev.slot));
        }
        continue;
      }
      if (ev.event === 'CompleteEvent') {
        const f = this.files.get(ev.mint);
        if (f) f.graduated = true;
        continue;
      }

      let f = this.files.get(ev.mint);
      if (!f) {
        f = this.newFile(ev.creator, ev.slot);
        this.files.set(ev.mint, f);
      }
      f.lastSeenSlot = ev.slot;
      if (ev.user === f.creator && !ev.is_buy) f.creatorSold = true;

      const realQuote = BigInt(ev.real_quote_reserves);
      const worthDetail =
        realQuote >= this.t.reserveGate / 2n ||
        this.lots.has(ev.mint) ||
        this.pending.has(ev.mint);
      if (!worthDetail) continue;

      f.prints.push({
        slot: ev.slot,
        sol: BigInt(ev.sol_amount),
        buy: ev.is_buy,
        wallet: ev.user,
        price: priceOf(
          BigInt(ev.virtual_quote_reserves),
          BigInt(ev.virtual_token_reserves),
        ),
      });
      while (
        f.prints.length > 0 &&
        ev.slot - f.prints[0]!.slot > this.t.lookbackSlots
      ) {
        f.prints.shift();
      }
    }
  }

  private newFile(creator: string, slot: number): CoinFile {
    return {
      creator,
      bornSlot: slot,
      creatorSold: false,
      graduated: false,
      lastSeenSlot: slot,
      prints: [],
    };
  }

  /**
   * Tally a coin's window as of the decision slot. The stored list is
   * pruned against the coin's own last print, so reads re-filter by age
   * against now: a burst that ended long ago must not qualify a coin in
   * a later, quiet hour.
   */
  private tally(f: CoinFile, slot: number): FlowTally {
    const out: FlowTally = {
      bought: 0n,
      sold: 0n,
      wallets: new Set<string>(),
      flush: false,
      firstPrice: 0n,
      topPrice: 0n,
      lastPrice: 0n,
    };
    let seen = 0;
    for (const p of f.prints) {
      if (slot - p.slot > this.t.lookbackSlots) continue;
      seen += 1;
      if (seen === 1) out.firstPrice = p.price;
      out.lastPrice = p.price;
      if (p.price > out.topPrice) out.topPrice = p.price;
      if (p.buy) {
        out.bought += p.sol;
        out.wallets.add(p.wallet);
      } else {
        out.sold += p.sol;
        if (p.sol >= this.t.flushSellLamports) out.flush = true;
      }
    }
    return out;
  }

  /** Marked lamport value of the held lot on the live virtual curve. */
  private lotValue(state: BotState, mint: string): bigint {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (!pos || !curve || curve.virtual_token_reserves <= 0n) return 0n;
    return (pos.token_amount * curve.virtual_quote_reserves) / curve.virtual_token_reserves;
  }

  // Exits run before entries so freed slots and cash can be reused in
  // the same batch. Every exit sells the whole lot: partial exits would
  // leave dust lots whose fixed fees eat the consistency they bought.
  private decideExits(state: BotState, slot: number, orders: OrderInput[]): void {
    for (const [mint, lot] of this.lots) {
      const pos = state.positions.get(mint);
      if (!pos || lot.exitQueued) continue;

      const value = this.lotValue(state, mint);
      if (value > lot.peakValue) lot.peakValue = value;
      const cost = pos.cost_lamports;
      const f = this.files.get(mint);
      const flow = f ? this.tally(f, slot) : undefined;

      const banked =
        value > 0n && value * WHOLE_BPS >= cost * BigInt(10_000 + this.t.bankBps);
      const cut =
        value > 0n && value * WHOLE_BPS <= cost * BigInt(10_000 - this.t.cutBps);
      const trailed =
        lot.peakValue > 0n &&
        lot.peakValue * WHOLE_BPS >= cost * BigInt(10_000 + this.t.trailArmBps) &&
        value * WHOLE_BPS <= lot.peakValue * BigInt(10_000 - this.t.trailGiveBackBps);
      // A breakeven guard (arm at +5%, exit at +1%) was tested on the
      // dev tape and removed: it raised the win rate a touch but cut
      // both Sharpe (0.146 -> 0.130) and net PnL (+0.124 -> +0.092 SOL)
      // by banking trades that would have recovered. The trailing exit
      // above already handles give-backs that matter.
      const stale = slot - lot.sinceSlot >= this.t.holdMaxSlots;
      const danger =
        (f !== undefined && f.creatorSold) ||
        (flow !== undefined && flow.flush) ||
        (flow !== undefined && flow.sold > flow.bought && flow.sold >= this.t.fadeSellLamports);

      if (!(banked || cut || trailed || stale || danger)) continue;
      lot.exitQueued = true;
      orders.push({
        side: 'sell',
        mint,
        token_amount: pos.token_amount,
        max_slippage_bps: this.t.sellSlipBps,
      });
    }
  }

  // Entries scan every tracked coin and take the ones whose demand proof
  // is complete. The order of the scan is the tape's own order (Map
  // insertion), which keeps two executions byte-identical.
  private decideEntries(state: BotState, slot: number, orders: OrderInput[]): void {
    const cap = Math.min(this.t.slotsOpen, state.hello.caps.max_open_positions);
    let committed = state.committedPositionCount();
    if (committed >= cap) return;

    for (const [mint, f] of this.files) {
      if (committed >= cap) break;
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      if (this.lots.has(mint) || this.pending.has(mint)) continue;
      if (f.graduated || f.creatorSold) continue;

      const age = slot - f.bornSlot;
      if (age < this.t.ageMinSlots || age > this.t.ageMaxSlots) continue;
      if ((this.resting.get(mint) ?? -1) > slot) continue;

      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      if (curve.real_quote_reserves < this.t.reserveGate) continue;

      // Demand proof: enough buying, one-sided, and broad.
      const flow = this.tally(f, slot);
      if (flow.bought < this.t.demandMinBuy) continue;
      const volume = flow.bought + flow.sold;
      if (volume <= 0n) continue;
      if (flow.bought * WHOLE_BPS < volume * BigInt(this.t.demandBuyShareBps)) continue;
      if (flow.wallets.size < this.t.demandMinWallets) continue;

      // Price proof: climbing, not exhausted, not falling away.
      if (flow.firstPrice <= 0n || flow.lastPrice <= 0n) continue;
      if (flow.lastPrice * WHOLE_BPS < flow.firstPrice * BigInt(10_000 + this.t.climbMinBps)) continue;
      if (flow.lastPrice * WHOLE_BPS > flow.firstPrice * BigInt(10_000 + this.t.climbMaxBps)) continue;
      if (
        flow.topPrice > 0n &&
        flow.lastPrice * WHOLE_BPS < flow.topPrice * BigInt(10_000 - this.t.dipMaxBps)
      ) {
        continue;
      }

      // Sizing: uniform stake, shrunk only by the harness reserve cap;
      // a stake that had to shrink under 0.05 SOL is not worth its fees.
      let stake = this.t.stakeLamports;
      const mintCap = state.maxBuyLamports(mint);
      if (mintCap <= 0n) continue;
      if (stake > mintCap) stake = mintCap;
      if (stake < SOL / 20n) continue;
      if (state.freeCashLamports() - stake < this.t.cashCushion) continue;

      this.pending.add(mint);
      committed += 1;
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: stake,
        max_slippage_bps: this.t.buySlipBps,
      });
    }
  }

  // Forget coins that have gone quiet, and rest periods that expired.
  private prune(slot: number): void {
    for (const [mint, f] of this.files) {
      if (this.lots.has(mint) || this.pending.has(mint)) continue;
      if (slot - f.lastSeenSlot > 3_000) this.files.delete(mint);
    }
    for (const [mint, until] of this.resting) {
      if (until <= slot) this.resting.delete(mint);
    }
  }
}

/** Build the bot the harness runs; the tuning defaults to the base set. */
export function createStrategy(tuning: Tuning = BASE_TUNING): Bot {
  const book = new SteadyBook(tuning);
  return {
    onHello(state: BotState) {
      book.onHello(state);
    },
    onBatch(state: BotState, batch: Batch) {
      return book.onBatch(state, batch);
    },
  };
}
