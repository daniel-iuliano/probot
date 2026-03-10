import config from "./config.js";

const MEME_SET = new Set([
  "DOGE", "SHIB", "PEPE", "FLOKI", "BONK", "WIF", "BOME", "MEME",
  "TURBO", "PONKE", "BRETT", "MOG", "NEIRO", "BABYDOGE", "POPCAT",
  "CAT", "PENGU", "MOODENG", "TRUMP", "PNUT", "GOAT", "MEW"
]);

const BLOCKED_SET = new Set(config.risk.symbolFilters?.blocked || []);
const REDUCED_SET = new Set(config.risk.symbolFilters?.memeReducedSize || []);

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function isBlockedSymbol(symbol) {
  return BLOCKED_SET.has(symbol);
}

export function isMemeSymbol(symbol) {
  return MEME_SET.has(symbol);
}

export function classifyBucket(symbol) {
  return isMemeSymbol(symbol) ? "MEME" : "MAJOR_OR_ALT";
}

export function resolveLeverage(marketInfo) {
  const supported = (marketInfo?.leverage || []).map((x) => Number(x)).filter(Number.isFinite);
  if (!supported.length) throw new Error("No hay leverage soportado para el mercado.");

  const maxMarketLev = Math.max(...supported);
  return Math.min(maxMarketLev, config.risk.maxLeverageCap);
}

export function canOpenNewTrade({ symbol, activeTrades, symbolState }) {
  if (isBlockedSymbol(symbol)) {
    return { ok: false, reason: `Símbolo bloqueado: ${symbol}` };
  }

  if (activeTrades.length >= config.risk.maxConcurrentTrades) {
    return { ok: false, reason: "Máximo de trades concurrentes alcanzado." };
  }

  const bucket = classifyBucket(symbol);
  const sameBucketCount = activeTrades.filter((t) => classifyBucket(t.symbol) === bucket).length;

  if (sameBucketCount >= config.risk.maxTradesPerBucket) {
    return { ok: false, reason: `Máximo de trades para bucket ${bucket} alcanzado.` };
  }

  const sameSymbol = activeTrades.some((t) => t.symbol === symbol && t.status === "OPEN");
  if (sameSymbol) {
    return { ok: false, reason: "Ya hay un trade activo en ese símbolo." };
  }

  const state = symbolState?.get(symbol);
  if (state?.cooldownUntil && Date.now() < state.cooldownUntil) {
    return { ok: false, reason: `Símbolo en cooldown hasta ${new Date(state.cooldownUntil).toLocaleTimeString()}` };
  }

  if (state?.lastTradeAt) {
    const minMinutes = isMemeSymbol(symbol)
      ? config.risk.symbolFilters.minMinutesBetweenTradesPerMeme
      : config.risk.symbolFilters.minMinutesBetweenTradesPerSymbol;

    const diffMs = Date.now() - state.lastTradeAt;
    if (diffMs < minMinutes * 60 * 1000) {
      return { ok: false, reason: `Reentrada demasiado rápida en ${symbol}` };
    }
  }

  return { ok: true, reason: "OK" };
}

export function sizeBySignal({ symbol, availableUsdt, percentRequested, leverage, entryPrice, basePrecision, signal }) {
  const score = num(signal?.score || 0);
  const confidence = signal?.confidence || "LOW";

  let confidenceMultiplier = 0.35;
  if (confidence === "MEDIUM") confidenceMultiplier = 0.6;
  if (confidence === "HIGH") confidenceMultiplier = 0.85;

  const scoreMultiplier =
    score >= 80 ? 1 :
    score >= 65 ? 0.75 :
    score >= 50 ? 0.5 : 0.3;

  let symbolMultiplier = 1;

  if (REDUCED_SET.has(symbol) || isMemeSymbol(symbol)) {
    symbolMultiplier = 0.35;
  }

  const effectivePercent = (percentRequested / 100) * confidenceMultiplier * scoreMultiplier * symbolMultiplier;
  const usableMargin = availableUsdt * effectivePercent;
  const notional = usableMargin * leverage;
  const rawAmount = entryPrice > 0 ? notional / entryPrice : 0;

  const factor = 10 ** basePrecision;
  const amount = Math.floor(rawAmount * factor) / factor;

  return {
    effectivePercent: Number((effectivePercent * 100).toFixed(2)),
    usableMargin: Number(usableMargin.toFixed(6)),
    notional: Number(notional.toFixed(6)),
    amount
  };
}