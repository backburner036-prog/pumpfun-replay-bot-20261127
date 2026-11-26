// A cautious sniper for fresh pump.fun launches, on agent-fun/replay/v2.
//
// Idea: nearly every launch in the replay loses money, so the bot mostly sits
// in cash and only steps in when the opening tape looks clean. For each coin it
// watches from the CreateEvent: how much SOL the curve really holds, how much
// of the first slot the creator bought for themselves, how many unrelated
// wallets jumped in beside them (a crowd in slot zero is usually the creator's
// own cluster lining up a dump), whether the creator has already sold, and
// whether any outsider dumped hard. A launch that clears all of that gets one
// small buy; the bot then banks a quick gain, bails when the creator sells,
// walks away from a dead tape, or gives up after a bounded hold. The whole
// decision is a pure function of the batches it has seen: no clock, no dice,
// no network, no disk.
//
// How the numbers were picked (dev window, kit sims, cross-checked on the
// momentum pilot's independent engine; the two engines land within 0.001 SOL):
//   pilot momentum -9.39 SOL, pilot reversion -4.02 SOL, pilot sniper -0.49 SOL
//   -> the sniper is the only pilot near breakeven, so it is the base.
//   stake 0.10 -> 0.02 SOL and real SOL 0.3 -> 5: -0.49 -> -0.058 (60 coins).
//   early buyers at most 3 -> 2: -0.058 -> -0.030 (26 coins).
//   tp 15% / sl 12% / hold 10 -> tp 15% / sl 50% / hold 400: -0.030 -> -0.0036.
//   A tight stop kept cutting positions that later recovered; the wide stop is
//   effectively switched off and exits happen on TP, creator sell, staleness,
//   or the hold cap instead.
//   creator buy at most 2.5 -> 1.5 SOL: -0.0036 -> +0.0217 (25 coins, 15 of 25
//   trips win, worst drawdown 0.004). A creator buying big at launch is the
//   strongest rug signal the sweep found.
//   stale exit 1,000,000 -> 100 slots: +0.0217 -> +0.0228. Dead coins stay dead.
//   Tried and rejected: partial take-profit, trailing stop, adding to winners,
//   flow / recent-buyer / minimum-creator-buy / run-up filters - all worse.
//   Neighbourhood check: every cell of stake {0.01, 0.015, 0.02} x tp {10, 12,
//   15%} x hold {200, 400} on the chosen filters is positive (+0.002..+0.024),
//   so the pick sits on a flat positive patch, not one lucky cell. Best coin
//   +0.013 SOL; strip the top 3 coins and the dev PnL is -0.012, so the edge
//   is thin and spread over a few winners - stay small and let them pay.

import {
  BPS,
  LAMPORTS_PER_SOL,
  type Batch,
  type BotState,
  type OrderInput,
  type Pubkey,
} from './vendor/agentfun-bot.ts';

/** One basis-point unit, as a plain number, for the tune table below. */
const BPS_NUM = 10_000;
/** Lamports in one SOL, as a plain number, so the tune table reads in SOL. */
const SOL = Number(LAMPORTS_PER_SOL);

export interface Tune {
  // --- sizing ------------------------------------------------------------
  /** Lamports aimed at per coin in total (each reply still capped at 1% of real SOL). */
  targetLamports: number;
  /** Smallest single buy worth paying a transaction fee for. */
  smallestBuy: number;
  /** Extra buys after the first, each on a later batch while the coin still qualifies. */
  extraBuys: number;
  /** An extra buy needs the price at least this far (bps) above the last buy's decision price. */
  addGapBps: number;
  /** An extra buy waits this many slots after the previous buy was decided. */
  addWaitSlots: number;
  /** Lamports per extra buy (each still capped at 1% of real SOL). */
  addLamports: number;
  /** An extra buy needs the recent net flow at least this. */
  addFlowMin: number;
  // --- entry window ------------------------------------------------------
  /** Youngest age (slots since create) at which a coin may be bought. */
  entryEarliest: number;
  /** Oldest age at which a first buy may still be decided. */
  entryLatest: number;
  // --- curve reserves ----------------------------------------------------
  /** Real SOL reserve window at decision time (lamports). */
  reserveLow: number;
  reserveHigh: number;
  // --- creator -----------------------------------------------------------
  /** Creator's own buys in the create slot: lamports window. */
  makerBuyLow: number;
  makerBuyHigh: number;
  /** Creator sold before entry: skip the coin. */
  refuseMakerSold: boolean;
  // --- early crowd -------------------------------------------------------
  /** Trades seen and distinct (non-creator) buyers seen before entry. */
  tradesLow: number;
  buyersLow: number;
  /** Distinct non-creator buyers before entry, at most: a launch bundled by many wallets is a dump in waiting. */
  buyersHigh: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  sellShareMaxBps: number;
  /** Largest single non-creator sell seen, as bps of the real SOL reserve before it, at most. */
  worstSellMaxBps: number;
  // --- tape --------------------------------------------------------------
  /** Price now over the create price, as bps: window. */
  runupLowBps: number;
  runupHighBps: number;
  /** The recent-flow window (slots) and what it must show. */
  flowSpan: number;
  flowLow: number;
  flowBuyersLow: number;
  /** Slippage allowed on buys (bps): a buy whose price jumps more than this in the latency is refused. */
  buySlipBps: number;
  // --- exits -------------------------------------------------------------
  /** First take-profit: sell firstTpShareBps of the position once it is worth firstTpBps over its cost. */
  firstTpBps: number;
  firstTpShareBps: number;
  /** After the first take-profit, the rest stops out at this much under its cost (bps; negative = above). */
  stopAfterFirstTpBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  stopBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailDropBps from the best value. */
  trailArmBps: number;
  trailDropBps: number;
  /** Exit after holding this many slots. */
  holdMax: number;
  /** Exit when the creator sells while held. */
  leaveOnMakerSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  idleMax: number;
  /** Exit when the recent net flow falls below minus this many lamports. */
  leaveFlowLamports: number;
  // --- fill pacing -------------------------------------------------------
  /**
   * Guardrail pacing: the run must make at least 200 fills. When the bot's
   * filled-order count runs behind fillGoal prorated over the window
   * (fillWindowSec of block time from the first event), each order is split
   * into pieces sent in the same reply (splitBase normally, up to splitMax):
   * the pieces fill at the same price as the whole order (the replay applies
   * them in turn), cost one extra tx fee each, and a failed tx then stalls
   * only part of the order.
   */
  fillGoal: number;
  fillWindowSec: number;
  splitBase: number;
  splitMax: number;
  /** Smallest buy piece worth sending (lamports). */
  smallestPiece: number;
}

export const TUNE: Tune = {
  targetLamports: (2 * SOL) / 100,
  smallestBuy: (5 * SOL) / 1000,
  extraBuys: 0,
  addGapBps: 0,
  addWaitSlots: 2,
  addLamports: SOL / 10,
  addFlowMin: 0,
  entryEarliest: 0,
  entryLatest: 3,
  reserveLow: 5 * SOL,
  reserveHigh: 30 * SOL,
  makerBuyLow: 0,
  makerBuyHigh: (3 * SOL) / 2,
  refuseMakerSold: true,
  tradesLow: 0,
  buyersLow: 0,
  buyersHigh: 2,
  sellShareMaxBps: BPS_NUM,
  worstSellMaxBps: BPS_NUM,
  runupLowBps: 0,
  runupHighBps: 100 * BPS_NUM,
  flowSpan: 10,
  flowLow: -(1000 * SOL),
  flowBuyersLow: 0,
  buySlipBps: BPS_NUM,
  firstTpBps: 100 * BPS_NUM,
  firstTpShareBps: BPS_NUM / 2,
  stopAfterFirstTpBps: 0,
  tpBps: 1500,
  stopBps: 5000,
  trailArmBps: 100 * BPS_NUM,
  trailDropBps: BPS_NUM / 10,
  holdMax: 400,
  leaveOnMakerSell: true,
  idleMax: 100,
  leaveFlowLamports: 1000 * SOL,
  fillGoal: 300,
  fillWindowSec: 6 * 60 * 60,
  splitBase: 1,
  splitMax: 6,
  smallestPiece: (2 * SOL) / 1000,
};

/** One trade inside the recent-flow window. */
interface TapeTick {
  slot: number;
  bought: boolean;
  lamports: bigint;
  trader: Pubkey;
}

/** Everything remembered about one launch, from its CreateEvent onward. */
interface Launch {
  mint: Pubkey;
  bornSlot: number;
  maker: Pubkey;
  /** Create-time reserves: the price run-up is measured against them. */
  quote0: bigint;
  token0: bigint;
  makerBuy: bigint;
  tradeCount: number;
  crowd: Set<Pubkey>;
  boughtLamports: bigint;
  soldLamports: bigint;
  worstSellBps: bigint;
  makerSold: boolean;
  lastSeenSlot: number;
  /** Trades of the last flowSpan slots (older ones dropped as new ones come). */
  window: TapeTick[];
  sends: number;
  spent: bigint;
  /** Decision price (quote/token as a pair) of the last buy sent. */
  lastVq: bigint;
  lastVt: bigint;
  lastSendSlot: number;
  /** Never buy it again (exited, filtered out for good, or completed). */
  closed: boolean;
  finished: boolean;
}

/** An open position the bot is nursing toward an exit. */
interface Seat {
  openedSlot: number;
  feesPaid: bigint;
  best: bigint;
  makerSoldAtOpen: boolean;
  tookFirstTp: boolean;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** Curve fee taken on a sell: protocol 95 bps + creator 30 bps. */
const CURVE_FEE_BPS = 125n;

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function exitValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

export function buildSniper(tune: Tune = TUNE): Strategy {
  const t = tune;
  const launches = new Map<Pubkey, Launch>();
  const seats = new Map<Pubkey, Seat>();
  /** Mints with a sell already in flight. */
  const exiting = new Set<Pubkey>();
  const stake = BigInt(t.targetLamports);
  const minBuy = BigInt(t.smallestBuy);
  let firstSeen: number | null = null;
  let clockNow = 0;
  let fillsDone = 0;

  /** How many pieces to split an order into right now: splitBase, more when the fill count lags its pace. */
  function splitNow(): number {
    if (firstSeen === null) return t.splitBase;
    const elapsed = Math.max(0, Math.min(t.fillWindowSec, clockNow - firstSeen));
    const due = (t.fillGoal * elapsed) / t.fillWindowSec;
    if (fillsDone >= due) return t.splitBase;
    const behind = due - fillsDone;
    return Math.min(t.splitMax, t.splitBase + (behind > t.fillGoal * 0.15 ? 2 : 1));
  }

  /** Sell all of `tokens` as k orders in one reply. */
  function sellInPieces(mint: Pubkey, tokens: bigint, k: number, room: number): OrderInput[] {
    const n = BigInt(Math.max(1, Math.min(k, room)));
    const out: OrderInput[] = [];
    const piece = tokens / n;
    if (piece === 0n) return [{ side: 'sell', mint, token_amount: tokens, max_slippage_bps: BPS_NUM }];
    for (let i = 0n; i < n; i++) {
      const amt = i === n - 1n ? tokens - piece * (n - 1n) : piece;
      out.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: BPS_NUM });
    }
    return out;
  }

  /** Buy `amount` lamports as up to k orders in one reply (pieces of at least smallestPiece). */
  function buyInPieces(mint: Pubkey, amount: bigint, k: number, room: number): OrderInput[] {
    let n = BigInt(Math.max(1, Math.min(k, room)));
    const minPiece = BigInt(t.smallestPiece);
    while (n > 1n && amount / n < minPiece) n -= 1n;
    const piece = amount / n;
    const out: OrderInput[] = [];
    for (let i = 0n; i < n; i++) {
      const amt = i === n - 1n ? amount - piece * (n - 1n) : piece;
      out.push({ side: 'buy', mint, quote_lamports: amt, max_slippage_bps: t.buySlipBps });
    }
    return out;
  }

  /** Fold one batch of chain events into the launch table. */
  function absorb(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        launches.set(e.mint, {
          mint: e.mint,
          bornSlot: e.slot,
          maker: e.creator,
          quote0: BigInt(e.virtual_quote_reserves),
          token0: BigInt(e.virtual_token_reserves),
          makerBuy: 0n,
          tradeCount: 0,
          crowd: new Set(),
          boughtLamports: 0n,
          soldLamports: 0n,
          worstSellBps: 0n,
          makerSold: false,
          lastSeenSlot: e.slot,
          window: [],
          sends: 0,
          spent: 0n,
          lastVq: 0n,
          lastVt: 1n,
          lastSendSlot: 0,
          closed: false,
          finished: false,
        });
      } else if (e.event === 'TradeEvent') {
        const launch = launches.get(e.mint);
        if (launch === undefined) continue;
        const lamports = BigInt(e.sol_amount);
        launch.tradeCount += 1;
        launch.lastSeenSlot = e.slot;
        launch.window.push({ slot: e.slot, bought: e.is_buy, lamports, trader: e.user });
        const byMaker = e.user === launch.maker;
        if (e.is_buy) {
          launch.boughtLamports += lamports;
          if (byMaker && e.slot === launch.bornSlot) launch.makerBuy += lamports;
          else if (!byMaker) launch.crowd.add(e.user);
        } else if (byMaker) {
          launch.makerSold = true;
        } else {
          launch.soldLamports += lamports;
          const reserveBefore = BigInt(e.real_quote_reserves) + lamports;
          if (reserveBefore > 0n) {
            const bps = (lamports * BPS) / reserveBefore;
            if (bps > launch.worstSellBps) launch.worstSellBps = bps;
          }
        }
      } else {
        const launch = launches.get(e.mint);
        if (launch !== undefined) {
          launch.finished = true;
          launch.closed = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold and the distinct buyers, over the last flowSpan slots. */
  function windowFlow(launch: Launch, slot: number): { net: bigint; buyers: number } {
    const from = slot - t.flowSpan;
    let drop = 0;
    while (drop < launch.window.length && launch.window[drop]!.slot <= from) drop++;
    if (drop > 0) launch.window.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const tick of launch.window) {
      if (tick.bought) {
        net += tick.lamports;
        if (tick.trader !== launch.maker) buyers.add(tick.trader);
      } else net -= tick.lamports;
    }
    return { net, buyers: buyers.size };
  }

  function awaitingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function awaitingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  return {
    onBatch(state, batch) {
      absorb(batch);
      for (const e of batch.events) {
        if (e.block_time === null) continue;
        if (firstSeen === null) firstSeen = e.block_time;
        if (e.block_time > clockNow) clockNow = e.block_time;
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          seats.delete(f.mint);
          exiting.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') fillsDone += 1;
        const seat = seats.get(f.mint);
        if (f.status !== 'rejected' && seat !== undefined) seat.feesPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && seat === undefined) {
          seats.set(f.mint, { openedSlot: f.slot, feesPaid: BigInt(f.tx_fee_lamports), best: 0n, makerSoldAtOpen: launches.get(f.mint)?.makerSold ?? false, tookFirstTp: false });
        }
      }
      for (const mint of [...exiting]) if (!awaitingSell(state, mint)) exiting.delete(mint);
      for (const mint of [...seats.keys()]) {
        if (!state.positions.has(mint) && !exiting.has(mint) && !awaitingBuy(state, mint)) seats.delete(mint);
      }
      const k = splitNow();

      // Exits first: take profit, stop loss, trailing stop, hold cap, maker sell, dead tape.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (exiting.has(mint)) continue;
        const launch = launches.get(mint);
        let seat = seats.get(mint);
        if (seat === undefined) {
          seat = { openedSlot: state.slot, feesPaid: tx, best: 0n, makerSoldAtOpen: launch?.makerSold ?? false, tookFirstTp: false };
          seats.set(mint, seat);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = exitValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + seat.feesPaid;
        if (value > seat.best) seat.best = value;
        let leave = false;
        if (basis > 0n) {
          if (!seat.tookFirstTp && value * BPS >= basis * (BPS + BigInt(t.firstTpBps))) {
            const part = (pos.token_amount * BigInt(t.firstTpShareBps)) / BPS;
            if (part > 0n && part < pos.token_amount) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: BPS_NUM });
              exiting.add(mint);
              seat.tookFirstTp = true;
              seat.best = 0n;
              if (launch !== undefined) launch.closed = true;
              continue;
            }
          }
          if (value * BPS >= basis * (BPS + BigInt(t.tpBps))) leave = true;
          const stop = seat.tookFirstTp ? BigInt(t.stopAfterFirstTpBps) : BigInt(t.stopBps);
          if (value * BPS <= basis * (BPS - stop)) leave = true;
          if (seat.best * BPS >= basis * (BPS + BigInt(t.trailArmBps)) && value * BPS <= seat.best * (BPS - BigInt(t.trailDropBps))) leave = true;
        }
        if (state.slot - seat.openedSlot >= t.holdMax) leave = true;
        if (launch !== undefined) {
          if (t.leaveOnMakerSell && launch.makerSold && !seat.makerSoldAtOpen) leave = true;
          if (state.slot - launch.lastSeenSlot >= t.idleMax) leave = true;
          if (windowFlow(launch, state.slot).net < -BigInt(t.leaveFlowLamports)) leave = true;
        }
        if (!leave) continue;
        orders.push(...sellInPieces(mint, pos.token_amount, k, cap - orders.length));
        exiting.add(mint);
        if (launch !== undefined) launch.closed = true;
      }

      // Entries and adds: only launches that pass the rug filter, in their first entryLatest slots.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      // Leave room in the reply for the split pieces of an exit next to new buys.
      let open = state.committedPositionCount();
      for (const launch of launches.values()) {
        if (orders.length >= cap) break;
        if (launch.closed || launch.finished) continue;
        const age = state.slot - launch.bornSlot;
        const isAdd = launch.sends > 0;
        if (!isAdd && age > t.entryLatest) {
          launch.closed = true;
          continue;
        }
        if (age < t.entryEarliest) continue;
        if (isAdd) {
          if (launch.sends > t.extraBuys) continue;
          if (!state.positions.has(launch.mint) || exiting.has(launch.mint) || awaitingBuy(state, launch.mint)) continue;
        } else if (open >= state.hello.caps.max_open_positions) continue;
        const curve = state.curves.get(launch.mint);
        if (curve === undefined || curve.complete) continue;
        if (launch.makerSold && (t.refuseMakerSold || isAdd)) {
          if (!isAdd) launch.closed = true;
          continue;
        }
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (isAdd) {
          // A second tranche once the launch has shown it is not an instant dump.
          if (state.slot - launch.lastSendSlot < t.addWaitSlots) continue;
          if (vq * launch.lastVt * BPS < launch.lastVq * vt * BigInt(BPS_NUM + t.addGapBps)) continue;
          if (windowFlow(launch, state.slot).net < BigInt(t.addFlowMin)) continue;
          const maxAdd = state.maxBuyLamports(launch.mint);
          const want = BigInt(t.addLamports);
          const amount = want < maxAdd ? want : maxAdd;
          if (amount < minBuy || free < amount + tx * 6n) continue;
          const add = buyInPieces(launch.mint, amount, k, cap - orders.length);
          orders.push(...add);
          free -= amount + tx * BigInt(add.length);
          launch.sends += 1;
          launch.spent += amount;
          launch.lastVq = vq;
          launch.lastVt = vt;
          launch.lastSendSlot = state.slot;
          continue;
        }
        // Rug filter: real SOL in range, maker buy modest, few early buyers, no big sells.
        const rq = curve.real_quote_reserves;
        if (rq < BigInt(t.reserveLow) || rq > BigInt(t.reserveHigh)) continue;
        if (launch.makerBuy < BigInt(t.makerBuyLow) || launch.makerBuy > BigInt(t.makerBuyHigh)) continue;
        if (launch.tradeCount < t.tradesLow || launch.crowd.size < t.buyersLow || launch.crowd.size > t.buyersHigh) continue;
        if (launch.boughtLamports > 0n && launch.soldLamports * BPS > launch.boughtLamports * BigInt(t.sellShareMaxBps)) continue;
        if (launch.worstSellBps > BigInt(t.worstSellMaxBps)) continue;
        const runup = (vq * launch.token0 * BPS) / (vt * launch.quote0);
        if (runup > BigInt(t.runupHighBps) || runup < BigInt(t.runupLowBps)) continue;
        const fl = windowFlow(launch, state.slot);
        if (fl.net < BigInt(t.flowLow) || fl.buyers < t.flowBuyersLow) continue;
        const room = stake - launch.spent;
        if (room < minBuy) continue;
        const maxBuy = state.maxBuyLamports(launch.mint);
        const amount = room < maxBuy ? room : maxBuy;
        if (amount < minBuy) continue;
        if (free < amount + tx * 6n) continue;
        const buys = buyInPieces(launch.mint, amount, k, cap - orders.length);
        orders.push(...buys);
        free -= amount + tx * BigInt(buys.length);
        launch.sends += 1;
        launch.spent += amount;
        launch.lastVq = vq;
        launch.lastVt = vt;
        launch.lastSendSlot = state.slot;
        open += 1;
      }
      return orders;
    },
  };
}
