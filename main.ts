// pumpfun-replay-bot: a conservative pump.fun launch sniper for agent-fun/replay/v2.
// The grader runs `node /bot/main.ts` (Node 22.23.4; also runs on Node 24, no installs).
// The sniper itself lives in strategy.ts (tuned on the kit's dev window: +0.023 SOL,
// 25 coins, 15/25 winning trips, max drawdown 0.004 - the sweep log is in the
// header there). The protocol shim is vendor/agentfun-bot.ts, vendored byte for
// byte from the kit's pilot vendor file. Deterministic: no clock, no randomness,
// no network, no files outside this repository. It buys 0.02 SOL per launch,
// only launches whose creator bought at most 1.5 SOL and that drew at most 2
// early buyers, and leaves on +15% take-profit, creator sell, staleness (100
// slots without a trade), or after 400 slots held. Most of the 10 SOL paper
// capital stays in cash: the field mostly loses money, so not losing is the edge.

import { runBot } from './vendor/agentfun-bot.ts';
import { buildSniper, TUNE } from './strategy.ts';

const sniper = buildSniper(TUNE);

await runBot({
  onBatch: (state, batch) => sniper.onBatch(state, batch),
});
