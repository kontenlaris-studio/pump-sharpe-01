<div align="center">

<img src="assets/logo.png?v=1" width="280">

**Steady-scalp paper bot for the Pump.fun Sharpe Sprint — proven-demand entries, tight mechanical exits, tuned for hourly Sharpe over raw PnL**

[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&labelColor=FF7A00&color=0A1931)](https://www.typescriptlang.org/) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=for-the-badge&labelColor=FF7A00&color=0A1931)](LICENSE) [![By Kontenlaris Studio](https://img.shields.io/badge/By-Kontenlaris%20Studio?style=for-the-badge&labelColor=FF7A00&color=0A1931)](https://github.com/kontenlaris-studio)

</div>

# Pump.fun Sharpe Sprint — Steady-Scalp Book

[![make.fun · u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/kontenlaris-studio/pump-sharpe-01/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/kontenlaris-studio/pump-sharpe-01/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

A paper-trading bot for the Pump.fun Sharpe Sprint, built for the metric
that board actually ranks: the **hourly Sharpe ratio** — the mean of the
bot's hourly equity returns divided by their sample standard deviation,
not annualized. Steady, controlled gains beat one lucky moonshot, so
this book is tuned for consistency first and size second.

## How it trades

- **Proven demand only.** A coin becomes a candidate only after its
  curve already holds at least 8 SOL of real reserves and a rolling
  90-slot window shows at least 1.5 SOL of buying that is at least 75%
  one-sided across at least 10 distinct wallets, with price up 4–30%
  across the window and within 8% of its high. Launches, blow-off tops,
  and anything whose creator has sold are never touched.
- **Small, uniform stakes.** 0.30 SOL per position, at most 3 open at
  once, so no single coin can dominate an hour's equity mark and each
  hour's result averages several independent scalps.
- **Mechanical, tight exits.** Bank at +10%, cut at −8%, a trailing exit
  that arms at +8% and closes on a 5% give-back from the peak, a
  1,200-slot maximum hold, and instant exits when the creator sells, a
  single sell of 2 SOL or more prints, or window flow flips to sellers.
  Tight bands truncate both tails of the per-trade outcome — exactly
  what an hourly Sharpe rewards.
- **Throughput on purpose.** Short holds and a 1,500-slot rest keep
  capital recycling into fresh proven coins, comfortably clearing the
  guardrail of round trips of at least 0.01 SOL on at least 20 distinct
  mints inside the six-hour final window.

The bot is deterministic: it reads only the harness's hello/batch
stream — no wall clock, no randomness, no network — so two executions
over the same tape emit byte-identical order streams.

## Dev-window results (kit grade-local, 24h calibration tape)

| Metric | Value |
| --- | --- |
| Hourly Sharpe | **0.146** |
| Sortino | 0.285 |
| Net PnL | **+0.1237 SOL** (prize bar: above 0 after fees) |
| Round trips | 67 over 55 distinct mints (bar: 20) |
| Win rate | 40.3% |
| Max drawdown | 2.03% (bar: 50%) |
| Guardrails | all met |

Honest caveats: the dev window is one 24-hour sample and the final is a
fresh six-hour window, where only about six hourly returns decide the
Sharpe — variance across windows is large. A stress run on 8 rebuilt
copies of the dev tape gave a median net PnL of −0.06 SOL (10th
percentile −0.19, 90th +0.29; 3 of 8 copies lost money), so the dev
score leans on this window's particular coins and no result is
promised. A breakeven-guard exit variant was tested and removed: it
lifted the win rate slightly but cut both Sharpe (0.146 → 0.130) and
net PnL (+0.124 → +0.092 SOL) on the dev tape.

## Layout

- `main.ts` — entrypoint; wires the strategy to the kit SDK's runBot.
- `strategy.ts` — the whole strategy: demand gates, exits, sizing.
- `vendor/makefun-bot.ts` — the competition kit's TypeScript SDK,
  vendored byte for byte.

## License

MIT — see `LICENSE`.
