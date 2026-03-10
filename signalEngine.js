import { getMarketTicker, getMarketKline } from "./coinex.js";
import { logSignal } from "./db.js";

const oiStore = new Map();

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function sma(values) {
  if (!values.length) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function last(arr) {
  return arr[arr.length - 1];
}

function calcTrueRange(curr, prevClose) {
  const high = num(curr.high);
  const low = num(curr.low);

  if (!Number.isFinite(prevClose) || prevClose <= 0) {
    return high - low;
  }

  return Math.max(
    high - low,
    Math.abs(high - prevClose),
    Math.abs(low - prevClose)
  );
}

function calcATR(candles, length = 14) {
  if (!candles || candles.length < length + 1) return { currentATR: 0, atrSeries: [] };

  const trs = [];
  for (let i = 0; i < candles.length; i += 1) {
    const prevClose = i > 0 ? num(candles[i - 1].close) : NaN;
    trs.push(calcTrueRange(candles[i], prevClose));
  }

  const atrSeries = [];
  for (let i = length - 1; i < trs.length; i += 1) {
    atrSeries.push(sma(trs.slice(i - length + 1, i + 1)));
  }

  return {
    currentATR: atrSeries.length ? last(atrSeries) : 0,
    atrSeries
  };
}

function calcRSI(candles, length = 14) {
  if (!candles || candles.length < length + 1) return 50;

  const closes = candles.map((c) => num(c.close));
  const gains = [];
  const losses = [];

  for (let i = 1; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1];
    gains.push(diff > 0 ? diff : 0);
    losses.push(diff < 0 ? Math.abs(diff) : 0);
  }

  let avgGain = sma(gains.slice(0, length));
  let avgLoss = sma(losses.slice(0, length));

  for (let i = length; i < gains.length; i += 1) {
    avgGain = ((avgGain * (length - 1)) + gains[i]) / length;
    avgLoss = ((avgLoss * (length - 1)) + losses[i]) / length;
  }

  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - (100 / (1 + rs));
}

function calcVolumeRatio(candles, lookback = 20) {
  if (!candles || candles.length < lookback + 1) return 1;
  const current = num(last(candles).volume);
  const avgVolume = sma(candles.slice(-(lookback + 1), -1).map((c) => num(c.volume)));
  return avgVolume > 0 ? current / avgVolume : 1;
}

function calcAtrRatio(candles, atrLength = 14, baselineLookback = 14) {
  const { atrSeries } = calcATR(candles, atrLength);
  if (atrSeries.length < baselineLookback + 1) return 1;
  const current = last(atrSeries);
  const avgATR = sma(atrSeries.slice(-(baselineLookback + 1), -1));
  return avgATR > 0 ? current / avgATR : 1;
}

function recordOiSnapshot(market, oi, price) {
  const arr = oiStore.get(market) || [];
  arr.push({ ts: Date.now(), oi: num(oi), price: num(price) });
  if (arr.length > 300) arr.splice(0, arr.length - 300);
  oiStore.set(market, arr);
}

function calcOiSignal(market) {
  const arr = oiStore.get(market) || [];
  if (arr.length < 6) {
    return { ratio: 1, changePct: 0, points: arr.length };
  }

  const current = last(arr).oi;
  const baselineSlice = arr.slice(Math.max(0, arr.length - 13), arr.length - 1);
  const avgOI = sma(baselineSlice.map((x) => x.oi));
  const oldest = baselineSlice.length ? baselineSlice[0].oi : current;
  const changePct = oldest > 0 ? ((current - oldest) / oldest) * 100 : 0;

  return {
    ratio: avgOI > 0 ? current / avgOI : 1,
    changePct,
    points: arr.length
  };
}

function calcMovePct(candles, barsBack) {
  if (candles.length <= barsBack) return 0;
  const from = num(candles[candles.length - 1 - barsBack].close);
  const to = num(last(candles).close);
  return from > 0 ? ((to - from) / from) * 100 : 0;
}

function normalizeScorePart(v, scale, maxPart) {
  return clamp((v / scale) * maxPart, 0, maxPart);
}

function regimeLabel(bias1h, ctx15m, trigger5m) {
  if (ctx15m.atrRatio > 1.15 && trigger5m.volumeRatio > 1.2) {
    return bias1h === "BULL" ? "TRENDING_UP_EXPANSION" : bias1h === "BEAR" ? "TRENDING_DOWN_EXPANSION" : "NEUTRAL_EXPANSION";
  }
  if (ctx15m.atrRatio < 1.0 && trigger5m.volumeRatio < 1.0) {
    return "COMPRESSION";
  }
  return "TRANSITION";
}

function getBiasFromRsiAndMove(rsi, movePct) {
  if (rsi >= 55 && movePct > 0) return "BULL";
  if (rsi <= 45 && movePct < 0) return "BEAR";
  return "NEUTRAL";
}

function classifyConfidence(score, edge) {
  if (score >= 75 && edge >= 18) return "HIGH";
  if (score >= 50 && edge >= 10) return "MEDIUM";
  return "LOW";
}

function buildProbabilities({ bias1h, bias15m, rsi5, move5, move15, volumeRatio, atrRatio, oiRatio, oiChangePct }) {
  let longProb = 50;
  let shortProb = 50;

  if (bias1h === "BULL") longProb += 10;
  if (bias1h === "BEAR") shortProb += 10;

  if (bias15m === "BULL") longProb += 8;
  if (bias15m === "BEAR") shortProb += 8;

  longProb += (rsi5 - 50) * 0.8;
  shortProb += (50 - rsi5) * 0.8;

  longProb += move5 * 8;
  shortProb += (-move5) * 8;

  longProb += move15 * 4;
  shortProb += (-move15) * 4;

  if (volumeRatio > 1.2 && atrRatio > 1.05) {
    if (rsi5 >= 52 && move5 > 0) longProb += 8;
    if (rsi5 <= 48 && move5 < 0) shortProb += 8;
  }

  if (oiRatio > 1.05 || oiChangePct > 1) {
    if (bias15m === "BULL") longProb += 6;
    if (bias15m === "BEAR") shortProb += 6;
  }

  longProb = clamp(longProb, 1, 99);
  shortProb = clamp(shortProb, 1, 99);

  const total = longProb + shortProb;
  return {
    longProb: Number(((longProb / total) * 100).toFixed(1)),
    shortProb: Number(((shortProb / total) * 100).toFixed(1))
  };
}
function isLateLongEntry({ rsi5, move5 }) {
  return rsi5 > 70 || move5 > 0.9;
}

function isLateShortEntry({ rsi5, move5 }) {
  return rsi5 < 30 || move5 < -0.9;
}

function regimePenalty({ atrRatio, volumeRatio }) {
  if (atrRatio < 0.95 && volumeRatio < 1.0) return 12;
  if (atrRatio > 2.0) return 8;
  return 0;
}
export async function getSignalForSymbol(symbol, triggerPeriod = "5min") {
  const market = `${String(symbol).toUpperCase()}USDT`;

  const [tickerList, kline5, kline15, kline1h] = await Promise.all([
    getMarketTicker(market),
    getMarketKline({ market, period: triggerPeriod, limit: 120, priceType: "latest_price" }),
    getMarketKline({ market, period: "15min", limit: 120, priceType: "latest_price" }),
    getMarketKline({ market, period: "1hour", limit: 120, priceType: "latest_price" })
  ]);

  const ticker = Array.isArray(tickerList) ? tickerList[0] : null;
  if (!ticker) throw new Error(`No se pudo obtener ticker para ${market}`);

  const c5 = [...kline5].sort((a, b) => num(a.created_at) - num(b.created_at));
  const c15 = [...kline15].sort((a, b) => num(a.created_at) - num(b.created_at));
  const c1h = [...kline1h].sort((a, b) => num(a.created_at) - num(b.created_at));

  recordOiSnapshot(market, ticker.open_interest_volume, ticker.mark_price || ticker.last);

  const rsi5 = calcRSI(c5, 14);
  const rsi15 = calcRSI(c15, 14);
  const rsi1h = calcRSI(c1h, 14);

  const move5 = calcMovePct(c5, 4);
  const move15 = calcMovePct(c15, 4);
  const move1h = calcMovePct(c1h, 4);

  const volumeRatio = calcVolumeRatio(c5, 20);
  const atrRatio = calcAtrRatio(c15, 14, 14);
  const oi = calcOiSignal(market);

  const bias1h = getBiasFromRsiAndMove(rsi1h, move1h);
  const bias15m = getBiasFromRsiAndMove(rsi15, move15);
  const triggerBias = getBiasFromRsiAndMove(rsi5, move5);

  const scoreVolume = normalizeScorePart(volumeRatio, 2.2, 25);
  const scoreATR = normalizeScorePart(atrRatio, 1.6, 20);
  const scoreOI = normalizeScorePart(Math.max(oi.ratio, 1) + Math.max(oi.changePct, 0) / 10, 2.2, 20);
  const scoreMomentum = normalizeScorePart(Math.abs(rsi5 - 50) + Math.abs(move5) * 4, 35, 20);
  const scoreContext = bias1h === bias15m ? 15 : 8;

 const baseScore = scoreVolume + scoreATR + scoreOI + scoreMomentum + scoreContext;
    const score = Number(clamp(baseScore - regimePenalty({ atrRatio, volumeRatio }), 5, 100).toFixed(2));
    let probabilities = buildProbabilities({
    bias1h,
    bias15m,
    rsi5,
    move5,
    move15,
    volumeRatio,
    atrRatio,
    oiRatio: oi.ratio,
    oiChangePct: oi.changePct
    });

let longProb = probabilities.longProb;
let shortProb = probabilities.shortProb;

// penalización por desalineación multitimeframe
if (!(bias1h === "BULL" && bias15m === "BULL")) {
  longProb -= 10;
}
if (!(bias1h === "BEAR" && bias15m === "BEAR")) {
  shortProb -= 10;
}

// penalización por entrada tardía
if (isLateLongEntry({ rsi5, move5 })) {
  longProb -= 18;
}
if (isLateShortEntry({ rsi5, move5 })) {
  shortProb -= 18;
}

// penalización por régimen malo
const regPenalty = regimePenalty({ atrRatio, volumeRatio });
longProb -= regPenalty;
shortProb -= regPenalty;

// recorte si el trigger no acompaña
if (triggerBias !== "BULL") longProb -= 8;
if (triggerBias !== "BEAR") shortProb -= 8;

// clamp
longProb = clamp(longProb, 1, 99);
shortProb = clamp(shortProb, 1, 99);

// renormalizar
const total = longProb + shortProb;
probabilities = {
  longProb: Number(((longProb / total) * 100).toFixed(1)),
  shortProb: Number(((shortProb / total) * 100).toFixed(1))
};

const suggestedAction = probabilities.longProb >= probabilities.shortProb ? "LONG" : "SHORT";
const edge = Math.abs(probabilities.longProb - probabilities.shortProb);
const confidence = classifyConfidence(score, edge);

  const label =
    score >= 80 ? "MUY FUERTE" :
    score >= 65 ? "FUERTE" :
    score >= 50 ? "MEDIA" :
    score >= 35 ? "DÉBIL" : "MUY DÉBIL";

  const signal = {
    market,
    period: triggerPeriod,
    score,
    label,
    confidence,
    suggestedAction,
    probabilities,
    regime: regimeLabel(bias1h, { atrRatio }, { volumeRatio }),
    mtf: {
      bias1h,
      bias15m,
      triggerBias
    },
    metrics: {
      volumeRatio: Number(volumeRatio.toFixed(3)),
      atrRatio: Number(atrRatio.toFixed(3)),
      oiRatio: Number(oi.ratio.toFixed(3)),
      oiChangePct: Number(oi.changePct.toFixed(3)),
      oiPoints: oi.points,
      rsi5: Number(rsi5.toFixed(2)),
      rsi15: Number(rsi15.toFixed(2)),
      rsi1h: Number(rsi1h.toFixed(2)),
      move5: Number(move5.toFixed(3)),
      move15: Number(move15.toFixed(3)),
      move1h: Number(move1h.toFixed(3)),
      markPrice: Number(num(ticker.mark_price || ticker.last).toFixed(8))
    },
    components: {
      scoreVolume: Number(scoreVolume.toFixed(2)),
      scoreATR: Number(scoreATR.toFixed(2)),
      scoreOI: Number(scoreOI.toFixed(2)),
      scoreMomentum: Number(scoreMomentum.toFixed(2)),
      scoreContext: Number(scoreContext.toFixed(2))
    },
    timestamp: Date.now()
  };

  logSignal(symbol, signal);
  return signal;
}