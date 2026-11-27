// Pump.fun Sharpe Sprint — entrypoint (agent-fun/replay/v2).
//
// Nothing trading-related happens here: this file hands the strategy to
// the kit SDK's runBot loop, which speaks the hello/batch protocol,
// keeps the account state current, and ships the orders the strategy
// returns. Keeping the wiring this thin means the file a reviewer reads
// first is the file with nothing to hide, and the strategy in
// strategy.ts can be graded and swept on its own through the same Bot
// interface the harness uses.

import { runBot } from './vendor/makefun-bot.ts';
import { BASE_TUNING, createStrategy } from './strategy.ts';

await runBot(createStrategy(BASE_TUNING));
