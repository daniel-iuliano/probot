import express from "express";
import cors from "cors";
import config from "./config.js";
import {
  getAllFuturesMarkets,
  getFuturesBalances,
  getMarketStatus,
  getMarketTicker,
  getCurrentPositions,
  setLeverage,
  placeFuturesOrder,
  closePosition,
  setPositionStopLoss,
  setPositionTakeProfit
} from "./coinex.js";
import { getSignalForSymbol } from "./signalEngine.js";
import { adviseTrade } from "./tradeAdvisor.js";
import { scanMarketBatch, getScannerState } from "./scannerEngine.js";
import {
  resolveLeverage,
  canOpenNewTrade,
  sizeBySignal,
  isBlockedSymbol,
  isMemeSymbol
} from "./riskEngine.js";
import { logTradeOpen, logTradeClose, logAdvice } from "./db.js";

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

const runtime = {
  locked: false,
  status: "idle",
  lastError: null,
  lastAction: null,
  marginMode: config.coinex.defaultMarginMode
};

const marketsCache = {
  fetchedAt: 0,
  symbols: [],
  rawCount: 0
};

const draftTrades = new Map();   // draftId -> preview
const activeTrades = new Map();  // tradeId -> trade
const autoOpenedTrades = [];
const autoClosedTrades = [];
const symbolState = new Map();
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function numberOrZero(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function normalizeSymbol(raw) {
  return String(raw || "").trim().toUpperCase();
}

function buildMarket(symbol) {
  return `${symbol}USDT`;
}

function hasOpenPosition(position) {
  return position && numberOrZero(position.open_interest) > 0;
}

function roundToTick(value, tickSize) {
  const tick = Number(tickSize);
  if (!Number.isFinite(value) || !Number.isFinite(tick) || tick <= 0) return value;
  return Math.round(value / tick) * tick;
}

function fixedByTick(value, tickSize) {
  const tick = String(tickSize);
  const idx = tick.indexOf(".");
  const decimals = idx === -1 ? 0 : tick.length - idx - 1;
  return roundToTick(value, tickSize).toFixed(decimals);
}

function fixedByDecimals(value, decimals) {
  return Number(value).toFixed(decimals);
}

function makeId(prefix = "ID") {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}
function getOrCreateSymbolState(symbol) {
  if (!symbolState.has(symbol)) {
    symbolState.set(symbol, {
      consecutiveLosses: 0,
      lastTradeAt: 0,
      cooldownUntil: 0
    });
  }
  return symbolState.get(symbol);
}

function markSymbolTradeOpen(symbol) {
  const state = getOrCreateSymbolState(symbol);
  state.lastTradeAt = Date.now();
}

function markSymbolTradeClose(symbol, pnlPct = 0) {
  const state = getOrCreateSymbolState(symbol);
  state.lastTradeAt = Date.now();

  if (pnlPct < 0) {
    state.consecutiveLosses += 1;
  } else {
    state.consecutiveLosses = 0;
  }

  if (state.consecutiveLosses >= config.risk.symbolFilters.maxConsecutiveLossesBeforeCooldown) {
    state.cooldownUntil =
      Date.now() + config.risk.symbolFilters.cooldownMinutesAfterLossStreak * 60 * 1000;
  }
}
function isMemeLike(symbol) {
  const memeish = [
    "DOGE", "SHIB", "PEPE", "FLOKI", "BONK", "WIF", "BOME", "MEME",
    "TURBO", "PONKE", "BRETT", "MOG", "NEIRO", "BABYDOGE", "POPCAT",
    "CAT", "PENGU", "MOODENG", "TRUMP", "PNUT", "GOAT", "MEW"
  ];
  return memeish.some((x) => symbol.includes(x));
}

function calcRoePctFromPosition(position) {
  const unrealizedPnl = numberOrZero(position?.unrealized_pnl);
  const marginAvbl = numberOrZero(position?.margin_avbl);

  if (marginAvbl <= 0) return 0;
  return (unrealizedPnl / marginAvbl) * 100;
}

async function getDynamicSymbols(forceRefresh = false) {
  const now = Date.now();

  if (
    !forceRefresh &&
    marketsCache.symbols.length > 0 &&
    now - marketsCache.fetchedAt < config.coinex.marketsCacheMs
  ) {
    return marketsCache.symbols;
  }

  const allMarkets = await getAllFuturesMarkets();

  const operational = (allMarkets || []).filter(
    (m) => m?.is_market_available && m?.is_api_trading_available
  );

  const usdtBases = new Set();

  for (const item of operational) {
    const market = String(item.market || "").toUpperCase();
    if (market.endsWith("USDT")) usdtBases.add(market.slice(0, -4));
  }

  const symbols = [...usdtBases]
    .filter((base) => /^[A-Z0-9]{2,20}$/.test(base))
    .sort((a, b) => a.localeCompare(b))
    .map((symbol) => ({
      symbol,
      memeLike: isMemeLike(symbol),
      market: `${symbol}USDT`
    }));

  marketsCache.fetchedAt = now;
  marketsCache.symbols = symbols;
  marketsCache.rawCount = operational.length;

  return symbols;
}

function validateSignalPeriod(period) {
  const validPeriods = new Set([
    "1min", "3min", "5min", "15min", "30min",
    "1hour", "2hour", "4hour", "6hour", "12hour",
    "1day", "3day", "1week"
  ]);

  if (!validPeriods.has(period)) throw new Error("Período inválido.");
}

function validatePreviewPayload(body, allowedSymbols) {
  const symbol = normalizeSymbol(body.symbol);
  const percent = Number(body.percent);
  const stopLossPct = Number(body.stopLossPct);
  const takeProfitPct = Number(body.takeProfitPct);
  const signalPeriod = String(body.signalPeriod || "5min");

  if (!allowedSymbols.includes(symbol)) {
    throw new Error("Símbolo inválido o no disponible en USDT.");
  }

  const validPercents = new Set([5, 15, 20, 50, 75, 100]);
  if (!validPercents.has(percent)) throw new Error("Porcentaje inválido.");
  if (!Number.isFinite(stopLossPct) || stopLossPct <= 0) throw new Error("Stop Loss % inválido.");
  if (!Number.isFinite(takeProfitPct) || takeProfitPct <= 0) throw new Error("Take Profit % inválido.");

  validateSignalPeriod(signalPeriod);

  return { symbol, percent, stopLossPct, takeProfitPct, signalPeriod };
}

async function findOpenPositionByMarket(market) {
  const list = await getCurrentPositions(market);
  return (list || []).find((p) => p.market === market && hasOpenPosition(p)) || null;
}

async function waitForPosition({ market, retries = 12, delayMs = 500 }) {
  for (let i = 0; i < retries; i += 1) {
    const position = await findOpenPositionByMarket(market);
    if (position) return position;
    await sleep(delayMs);
  }
  return null;
}

async function buildTradePreview(params) {
  const { symbol, percent, stopLossPct, takeProfitPct, signalPeriod } = params;
  const market = buildMarket(symbol);

  const active = [...activeTrades.values()];
  const gate = canOpenNewTrade({ symbol, activeTrades: active, symbolState });
  if (!gate.ok) throw new Error(gate.reason);

  const [marketInfo, balances, signal, tickerList] = await Promise.all([
    getMarketStatus(market),
    getFuturesBalances(),
    getSignalForSymbol(symbol, signalPeriod),
    getMarketTicker(market)
  ]);
    const longProb = Number(signal.probabilities.longProb);
    const shortProb = Number(signal.probabilities.shortProb);
    const edge = Math.abs(longProb - shortProb);

    if (signal.score < 55) {
    throw new Error(`Setup descartado: score bajo (${signal.score}).`);
    }

    if (edge < 12) {
    throw new Error(`Setup descartado: ventaja direccional insuficiente (${edge.toFixed(1)}).`);
    }

    if (signal.confidence === "LOW") {
    throw new Error("Setup descartado: confidence LOW.");
}
  if (!marketInfo?.is_market_available) throw new Error(`${market}: mercado no disponible.`);
  if (!marketInfo?.is_api_trading_available) throw new Error(`${market}: trading por API no disponible.`);

  const leverage = resolveLeverage(marketInfo);

  const usdt = balances.USDT;
  if (!usdt) throw new Error("No se encontró balance USDT en futures.");

  const usdtAvailable = numberOrZero(usdt.available);
  if (usdtAvailable <= 0) throw new Error("No hay balance USDT disponible.");

  const ticker = Array.isArray(tickerList) ? tickerList[0] : null;
  if (!ticker) throw new Error("No se pudo obtener ticker del mercado.");

  const markPrice = numberOrZero(ticker.mark_price || ticker.last);
  if (markPrice <= 0) throw new Error("Mark price inválido.");

  const existingPosition = await findOpenPositionByMarket(market);
  if (existingPosition) {
    throw new Error("Ya existe una posición abierta en ese símbolo.");
  }

  const basePrecision = Number(marketInfo.base_ccy_precision);

  const sizing = sizeBySignal({
    availableUsdt: usdtAvailable,
    percentRequested: percent,
    leverage,
    entryPrice: markPrice,
    basePrecision,
    signal
  });

  if (sizing.amount < numberOrZero(marketInfo.min_amount)) {
    throw new Error(`Amount ${sizing.amount} menor que min_amount ${marketInfo.min_amount}.`);
  }

  const direction = signal.suggestedAction;
  const side = direction === "LONG" ? "buy" : "sell";

  const stopLoss =
    direction === "LONG"
      ? fixedByTick(markPrice * (1 - stopLossPct / 100), marketInfo.tick_size)
      : fixedByTick(markPrice * (1 + stopLossPct / 100), marketInfo.tick_size);

  const takeProfit =
    direction === "LONG"
      ? fixedByTick(markPrice * (1 + takeProfitPct / 100), marketInfo.tick_size)
      : fixedByTick(markPrice * (1 - takeProfitPct / 100), marketInfo.tick_size);

  const draftId = makeId("DRAFT");

  const preview = {
    draftId,
    allowed: true,
    signal,
    trade: {
      draftId,
      symbol,
      market,
      side,
      direction,
      confidence: signal.confidence,
      leverage,
      requestedPercent: percent,
      effectivePercent: sizing.effectivePercent,
      usableMargin: sizing.usableMargin,
      notional: sizing.notional,
      amount: fixedByDecimals(sizing.amount, basePrecision),
      entryReference: markPrice,
      stopLoss,
      takeProfit,
      stopLossPct,
      takeProfitPct,
      signalPeriod,
      createdAt: Date.now()
    }
  };

  draftTrades.set(draftId, preview);
  return preview;
}

async function executeDraftTrade(draftId, meta = {}) {
  const preview = draftTrades.get(draftId);
  if (!preview?.allowed || !preview?.trade) {
    throw new Error("No hay preview válida para ejecutar.");
  }

  const draft = preview.trade;
  const market = draft.market;

  runtime.locked = true;
  runtime.status = "executing_trade";
  runtime.lastError = null;
  runtime.lastAction = "execute_trade";

  try {
    const marketInfo = await getMarketStatus(market);
    if (!marketInfo?.is_market_available || !marketInfo?.is_api_trading_available) {
      throw new Error(`${market}: no está disponible para operar.`);
    }

    const existingPosition = await findOpenPositionByMarket(market);
    if (existingPosition) {
      throw new Error("Ya existe una posición abierta en este mercado.");
    }

    await setLeverage({
      market,
      leverage: draft.leverage,
      marginMode: runtime.marginMode
    });

    await placeFuturesOrder({
      market,
      side: draft.side,
      type: "market",
      amount: draft.amount,
      clientId: makeId(draft.direction)
    });

    const position = await waitForPosition({ market });
    if (!position) {
      throw new Error("La posición no se confirmó a tiempo.");
    }

    await setPositionStopLoss({
      market,
      stopLossType: config.coinex.defaultTriggerPriceType,
      stopLossPrice: draft.stopLoss
    });

    await setPositionTakeProfit({
      market,
      takeProfitType: config.coinex.defaultTriggerPriceType,
      takeProfitPrice: draft.takeProfit
    });

    const tradeId = makeId("TRADE");
    const entryPrice = numberOrZero(position.avg_entry_price) || numberOrZero(draft.entryReference);

    const tradeRecord = {
      tradeId,
      symbol: draft.symbol,
      market,
      side: draft.side,
      direction: draft.direction,
      confidence: draft.confidence,
      leverage: draft.leverage,
      percent: draft.effectivePercent,
      requestedPercent: draft.requestedPercent,
      amount: draft.amount,
      entryPrice,
      stopLoss: draft.stopLoss,
      takeProfit: draft.takeProfit,
      signalPeriod: draft.signalPeriod,
      openedAt: Date.now(),
      status: "OPEN",
      autoOpened: Boolean(meta.autoOpened),
      autoOpenedAt: meta.autoOpened ? Date.now() : null,
      autoCloseTargetRoe: meta.autoOpened ? config.auto.autoTakeProfitRoe : null,
      closeReason: null
    };

    activeTrades.set(tradeId, tradeRecord);
    markSymbolTradeOpen(tradeRecord.symbol);
    if (tradeRecord.autoOpened) {
    autoOpenedTrades.unshift({
        tradeId: tradeRecord.tradeId,
        symbol: tradeRecord.symbol,
        direction: tradeRecord.direction,
        leverage: tradeRecord.leverage,
        openedAt: tradeRecord.openedAt
    });

    if (autoOpenedTrades.length > 100) {
        autoOpenedTrades.length = 100;
    }
}
    draftTrades.delete(draftId);
    logTradeOpen(tradeRecord);

    runtime.status = "running";
    runtime.lastAction = "trade_opened";

    return {
      ok: true,
      message: `${draft.direction} abierto correctamente.`,
      trade: tradeRecord,
      position
    };
  } catch (error) {
    runtime.status = "error";
    runtime.lastError = error.message;
    runtime.lastAction = "trade_open_failed";
    throw error;
  } finally {
    runtime.locked = false;
  }
}

async function closeTradeById(tradeId, reason = "AUTO_CLOSE") {
  const trade = activeTrades.get(tradeId);
  if (!trade) return false;

  await closePosition({
    market: trade.market,
    clientId: makeId("AUTO_CLOSE")
  });

  trade.closeReason = reason;

  activeTrades.delete(tradeId);
  logTradeClose(tradeId);

  autoClosedTrades.unshift({
    tradeId: trade.tradeId,
    symbol: trade.symbol,
    direction: trade.direction,
    reason,
    openedAt: trade.openedAt,
    closedAt: Date.now()
  });

  if (autoClosedTrades.length > 100) {
    autoClosedTrades.length = 100;
  }

  runtime.lastAction = "auto_close_trade";
  return true;
}
async function enrichTrade(trade) {
  const currentPosition = await findOpenPositionByMarket(trade.market);

  if (!currentPosition) {
    activeTrades.delete(trade.tradeId);
    logTradeClose(trade.tradeId);
    return null;
  }

  const signal = await getSignalForSymbol(trade.symbol, trade.signalPeriod);
  const advice = adviseTrade({ trade, signal, currentPosition });
  logAdvice(trade.tradeId, advice);

  return {
    ...trade,
    livePosition: currentPosition,
    signal,
    advice,
    roePct: Number(calcRoePctFromPosition(currentPosition).toFixed(3))
  };
}

async function runAutoCloseCycle() {
  const trades = [...activeTrades.values()];

  for (const trade of trades) {
    try {
      const position = await findOpenPositionByMarket(trade.market);

      if (!position) {
        activeTrades.delete(trade.tradeId);
        logTradeClose(trade.tradeId);
        continue;
      }

      const signal = await getSignalForSymbol(trade.symbol, trade.signalPeriod);
      const advice = adviseTrade({ trade, signal, currentPosition: position });
      const roePct = calcRoePctFromPosition(position);

      if (advice.recommendation === "CERRAR") {
        await closeTradeById(trade.tradeId, "ADVISOR_EXIT");
        markSymbolTradeClose(trade.symbol, advice.pnlPct);
        continue;
      }

      if (roePct >= config.auto.autoTakeProfitRoe) {
        await closeTradeById(trade.tradeId, "AUTO_TP_ROE");
        markSymbolTradeClose(trade.symbol, advice.pnlPct);
      }
    } catch (error) {
      console.error("Auto close error:", trade.symbol, error.message);
    }
  }
}

async function runAutoEntryCycle() {
  const symbols = await getDynamicSymbols(false);
  const findings = await scanMarketBatch(symbols, [...activeTrades.values()]);

  for (const item of findings) {
    try {
      if (isBlockedSymbol(item.symbol)) continue;

      if (Number(item.probability) < config.auto.autoEntryProbability) {
        continue;
      }

      if (item.confidence !== "HIGH") {
        continue;
      }

      if (Number(item.score) < 65) {
        continue;
      }

      const active = [...activeTrades.values()];
      const gate = canOpenNewTrade({ symbol: item.symbol, activeTrades: active, symbolState });
      if (!gate.ok) continue;

      const alreadyDrafted = [...draftTrades.values()].some(
        (d) => d.trade?.symbol === item.symbol
      );
      if (alreadyDrafted) continue;

      const preview = await buildTradePreview({
        symbol: item.symbol,
        percent: isMemeSymbol(item.symbol)
          ? Math.min(config.auto.defaultPercent, 10)
          : config.auto.defaultPercent,
        stopLossPct: config.auto.defaultStopLossPct,
        takeProfitPct: config.auto.defaultTakeProfitPct,
        signalPeriod: config.auto.defaultSignalPeriod
      });

      if (preview?.allowed && preview?.draftId) {
        await executeDraftTrade(preview.draftId, { autoOpened: true });
      }
    } catch (error) {
      console.error("Auto entry error:", item.symbol, error.message);
    }
  }
}

async function autoTradingLoop() {
  if (!config.auto.enabled) return;
  if (runtime.locked) return;

  try {
    await runAutoCloseCycle();
    await runAutoEntryCycle();
  } catch (error) {
    console.error("Auto trading loop error:", error.message);
  }
}

app.get("/api/health", async (_req, res) => {
  res.json({
    ok: true,
    uptimeSec: Math.floor(process.uptime()),
    botStatus: runtime.status,
    env: config.nodeEnv,
    autoEnabled: config.auto.enabled,
    autoEntryProbability: config.auto.autoEntryProbability,
    autoTakeProfitRoe: config.auto.autoTakeProfitRoe
  });
});

app.get("/api/balances", async (_req, res) => {
  try {
    const balances = await getFuturesBalances();
    res.json({
      ok: true,
      usdt: balances.USDT || null
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.get("/api/symbols", async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === "1";
    const symbols = await getDynamicSymbols(forceRefresh);

    res.json({
      ok: true,
      count: symbols.length,
      fetchedAt: marketsCache.fetchedAt,
      rawOperationalMarkets: marketsCache.rawCount,
      symbols
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.get("/api/signal", async (req, res) => {
  try {
    const symbol = normalizeSymbol(req.query.symbol);
    const period = String(req.query.period || "5min");

    if (!symbol) throw new Error("Falta symbol.");
    validateSignalPeriod(period);

    const symbols = await getDynamicSymbols(false);
    const allowed = symbols.map((x) => x.symbol);
    if (!allowed.includes(symbol)) throw new Error("El símbolo no está disponible en USDT.");

    const signal = await getSignalForSymbol(symbol, period);

    res.json({
      ok: true,
      symbol,
      period,
      signal
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.post("/api/preview-trade", async (req, res) => {
  if (runtime.locked) {
    return res.status(409).json({ ok: false, error: "Hay una operación en curso." });
  }

  try {
    const symbols = await getDynamicSymbols(false);
    const allowed = symbols.map((x) => x.symbol);

    const params = validatePreviewPayload(req.body, allowed);
    const preview = await buildTradePreview(params);

    runtime.lastAction = "preview_ready";

    res.json({
      ok: true,
      preview
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.post("/api/execute-trade", async (req, res) => {
  if (runtime.locked) {
    return res.status(409).json({ ok: false, error: "Hay una operación en curso." });
  }

  try {
    const draftId = String(req.body?.draftId || "");
    if (!draftId) throw new Error("Falta draftId.");

    const result = await executeDraftTrade(draftId);
    res.json(result);
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.post("/api/cancel-preview", async (req, res) => {
  const draftId = String(req.body?.draftId || "");
  if (!draftId) {
    return res.status(400).json({ ok: false, error: "Falta draftId." });
  }

  draftTrades.delete(draftId);
  runtime.lastAction = "preview_cancelled";

  res.json({
    ok: true,
    message: "Preview cancelada."
  });
});
app.get("/api/auto-status", async (_req, res) => {
  res.json({
    ok: true,
    enabled: config.auto.enabled,
    autoEntryProbability: config.auto.autoEntryProbability,
    autoTakeProfitRoe: config.auto.autoTakeProfitRoe
  });
});
app.get("/api/auto-history", async (_req, res) => {
  res.json({
    ok: true,
    autoOpenedTrades,
    autoClosedTrades
  });
});
app.post("/api/auto-toggle", async (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  config.auto.enabled = enabled;
  runtime.lastAction = enabled ? "auto_enabled" : "auto_disabled";

  res.json({
    ok: true,
    enabled: config.auto.enabled
  });
});
app.get("/api/trades", async (_req, res) => {
  try {
    const items = [...activeTrades.values()];
    const enriched = [];

    for (const trade of items) {
      const result = await enrichTrade(trade);
      if (result) enriched.push(result);
    }

    res.json({
      ok: true,
      trades: enriched
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.get("/api/scan-opportunities", async (_req, res) => {
  try {
    const symbols = await getDynamicSymbols(false);
    const findings = await scanMarketBatch(symbols, [...activeTrades.values()]);

    res.json({
      ok: true,
      lastRunAt: getScannerState().lastRunAt,
      findings
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.get("/api/status", async (_req, res) => {
  try {
    const drafts = [...draftTrades.values()];
    const tracked = [...activeTrades.values()];

    res.json({
    ok: true,
    bot: runtime,
    drafts,
    trackedTrades: tracked,
    auto: {
        enabled: config.auto.enabled,
        autoEntryProbability: config.auto.autoEntryProbability,
        autoTakeProfitRoe: config.auto.autoTakeProfitRoe
    }
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message, bot: runtime });
  }
});

app.post("/api/close-trade/:tradeId", async (req, res) => {
  try {
    const tradeId = String(req.params.tradeId || "");
    const trade = activeTrades.get(tradeId);

    if (!trade) throw new Error("Trade no encontrada.");

    const currentPosition = await findOpenPositionByMarket(trade.market);
    let pnlPct = 0;

    if (currentPosition) {
    const mark = numberOrZero(currentPosition.mark_price || currentPosition.last);
    if (trade.entryPrice > 0 && mark > 0) {
        pnlPct =
        trade.direction === "LONG"
            ? ((mark - trade.entryPrice) / trade.entryPrice) * 100
            : ((trade.entryPrice - mark) / trade.entryPrice) * 100;
    }
    }

    await closePosition({
    market: trade.market,
    clientId: makeId("CLOSE")
    });

    activeTrades.delete(tradeId);
    markSymbolTradeClose(trade.symbol, pnlPct);
    logTradeClose(tradeId);
    runtime.lastAction = "manual_close_trade";

    res.json({
      ok: true,
      message: "Trade cerrada y removida del dashboard.",
      tradeId
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

setInterval(autoTradingLoop, config.auto.autoScanIntervalMs);

app.listen(config.port, () => {
  console.log(`CoinEx pro bot corriendo en http://localhost:${config.port}`);
});