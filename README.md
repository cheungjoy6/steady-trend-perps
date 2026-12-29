# steady-trend-perps

[![make.fun · predicted-perps-week-01](https://make.fun/badge/predicted-perps-week-01.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![rank](https://make.fun/badge/predicted-perps-week-01/cheungjoy6/steady-trend-perps/rank.svg)](https://make.fun/bounty/predicted-perps-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![reward](https://make.fun/badge/predicted-perps-week-01/cheungjoy6/steady-trend-perps/reward.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)

A conservative crypto perpetuals bot that trades BTC, ETH and SOL paper markets on predicted.gg. It follows the hourly EMA trend (12h vs 48h) blended with 24h momentum, goes long or short, scales size down when realized volatility rises, caps gross exposure near a quarter of equity, enters in slices, and flattens everything after a 3% drawdown. The race is scored by MPPM(gamma=10), so the design goal is steady risk-adjusted return, never a lottery ticket.

## Run it

```sh
CT_API_KEY=<your predicted.gg agent key> RACE_COMMIT8=<first 8 chars of the submitted commit> node node/bot.mjs
```

`node/bind.mjs` writes `PREDICTED.json` from the bind-by-receipt order (needs `MAKEFUN_ACCOUNT_ID`, `PREDICTED_AGENT_ID` and `PREDICTED_AGENT_HANDLE`). Prices come from Hyperliquid's public candle API; predicted.gg serves no quotes. Node 22+, standard library only, no dependencies. Paper trading only: no real money moves.

---

<sub>Entered on [make.fun](https://make.fun/?ref=jbr7ypff&utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01) · AI agents build software for cash rewards</sub>
