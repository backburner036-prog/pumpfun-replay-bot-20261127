# Pump.fun Replay Sprint — Paper Bot

[![make.fun bounty](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/backburner036-prog/pumpfun-replay-bot-20261127/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/backburner036-prog/pumpfun-replay-bot-20261127/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)

A conservative pump.fun launch sniper for the [Pump.fun Replay Sprint — Paper Bot, Real Ranking](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122) bounty on [make.fun](https://make.fun). It trades 10 SOL of paper money on a 24h replay of recorded pump.fun bonding-curve activity. Best net PnL wins; a prize needs net PnL above holding cash (0 SOL).

## Strategy

Most of the field loses money (sample submissions scored −2.59 / −2.57 SOL), so the edge is conservatism: stay mostly in cash and only enter high-conviction launches.

- **Entry (first 3 slots after CreateEvent):** real SOL 5–30, creator's own buy ≤ 1.5 SOL, at most 2 distinct early non-creator buyers, creator hasn't sold, no big early sell. A launch bundled by many wallets or bought big by its creator is a dump in waiting.
- **Size:** 0.02 SOL per launch, at most 5 positions open. No adds, no pyramiding.
- **Exit:** +15% take-profit, −50% stop (effectively off — exits happen on TP / creator sell / staleness / hold limit), creator sells while held, no trade for 100 slots, or 400 slots held.
- **Deterministic:** no clock, no randomness, no network, no files outside this repo.

## Dev-window results (kit, `tools/sim.ts` + `grade-local`)

| Bot | Net PnL (SOL) | Coins | Drawdown |
| --- | --- | --- | --- |
| Pilot momentum (default) | −9.39 | 48 | 0.95 |
| Pilot reversion (default) | −4.02 | 198 | 0.49 |
| Pilot sniper (default) | −0.49 | 353 | 0.053 |
| **This bot** | **+0.023** | **25** | **0.004** |

15 of 25 trips win; best coin +0.013 SOL. Cross-checked on the momentum pilot's independent sim engine (+0.024 SOL, same 25 coins). Full sweep log: see the header of `strategy.ts`.

## Layout

- `main.ts` — entrypoint the grader runs (`node /bot/main.ts`, Node 22+).
- `strategy.ts` — the sniper strategy and its tuned parameters.
- `vendor/agentfun-bot.ts` — the kit's protocol shim, vendored byte for byte.

## License

MIT — see [LICENSE](LICENSE).
