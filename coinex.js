import crypto from "crypto";
import config from "./config.js";

const BASE_URL = config.coinex.baseUrl;

function nowMs() {
  return Date.now().toString();
}

function buildQueryString(query = {}) {
  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    params.append(key, String(value));
  }

  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

function signRequest(method, pathWithQuery, bodyString, timestamp, secretKey) {
  const prepared = `${method.toUpperCase()}${pathWithQuery}${bodyString || ""}${timestamp}`;
  return crypto.createHmac("sha256", secretKey).update(prepared).digest("hex").toLowerCase();
}

async function parseJsonSafe(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Respuesta no JSON de CoinEx: ${text}`);
  }
}

async function coinexRequest({ method = "GET", path, query = null, body = null, auth = false }) {
  const qs = buildQueryString(query || {});
  const pathWithQuery = `/v2${path}${qs}`;
  const url = `${BASE_URL}${path}${qs}`;
  const bodyString = body ? JSON.stringify(body) : "";

  const headers = {
    "Content-Type": "application/json"
  };

  if (auth) {
    const timestamp = nowMs();
    const sign = signRequest(method, pathWithQuery, bodyString, timestamp, config.coinex.secretKey);

    headers["X-COINEX-KEY"] = config.coinex.accessId;
    headers["X-COINEX-SIGN"] = sign;
    headers["X-COINEX-TIMESTAMP"] = timestamp;
    headers["X-COINEX-WINDOWTIME"] = String(config.coinex.windowTime);
  }

  const res = await fetch(url, {
    method,
    headers,
    body: body ? bodyString : undefined
  });

  const payload = await parseJsonSafe(res);

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} - ${payload?.message || "Error HTTP"}`);
  }

  if (payload?.code !== 0) {
    const error = new Error(payload?.message || "Error CoinEx");
    error.coinexCode = payload?.code;
    throw error;
  }

  return payload.data;
}

export async function getAllFuturesMarkets() {
  return coinexRequest({
    method: "GET",
    path: "/futures/market",
    query: { market: "" },
    auth: false
  });
}

export async function getMarketStatus(market) {
  const data = await coinexRequest({
    method: "GET",
    path: "/futures/market",
    query: { market },
    auth: false
  });

  return Array.isArray(data) ? data[0] || null : null;
}

export async function getPositionLevels(market) {
  const data = await coinexRequest({
    method: "GET",
    path: "/futures/position-level",
    query: { market },
    auth: false
  });

  return Array.isArray(data) ? data[0] || null : null;
}

export async function getMarketTicker(markets) {
  const market = Array.isArray(markets) ? markets.join(",") : markets;

  return coinexRequest({
    method: "GET",
    path: "/futures/ticker",
    query: { market },
    auth: false
  });
}

export async function getMarketKline({ market, period = "5min", limit = 120, priceType = "latest_price" }) {
  return coinexRequest({
    method: "GET",
    path: "/futures/kline",
    query: {
      market,
      period,
      limit,
      price_type: priceType
    },
    auth: false
  });
}

export async function getFuturesBalances() {
  const data = await coinexRequest({
    method: "GET",
    path: "/assets/futures/balance",
    auth: true
  });

  const map = {};
  for (const item of data) map[item.ccy] = item;
  return map;
}

export async function getCurrentPositions(market = "") {
  return coinexRequest({
    method: "GET",
    path: "/futures/pending-position",
    query: {
      market,
      market_type: "FUTURES",
      page: 1,
      limit: 100
    },
    auth: true
  });
}

export async function setLeverage({ market, leverage, marginMode }) {
  return coinexRequest({
    method: "POST",
    path: "/futures/adjust-position-leverage",
    body: {
      market,
      market_type: "FUTURES",
      margin_mode: marginMode,
      leverage
    },
    auth: true
  });
}

export async function placeFuturesOrder({ market, side, type = "market", amount, clientId }) {
  return coinexRequest({
    method: "POST",
    path: "/futures/order",
    body: {
      market,
      market_type: "FUTURES",
      side,
      type,
      amount: String(amount),
      client_id: clientId
    },
    auth: true
  });
}

export async function closePosition({ market, amount = null, clientId = null }) {
  return coinexRequest({
    method: "POST",
    path: "/futures/close-position",
    body: {
      market,
      market_type: "FUTURES",
      type: "market",
      amount: amount === null ? null : String(amount),
      client_id: clientId || undefined
    },
    auth: true
  });
}

export async function setPositionStopLoss({ market, stopLossType, stopLossPrice }) {
  return coinexRequest({
    method: "POST",
    path: "/futures/set-position-stop-loss",
    body: {
      market,
      market_type: "FUTURES",
      stop_loss_type: stopLossType,
      stop_loss_price: String(stopLossPrice)
    },
    auth: true
  });
}

export async function setPositionTakeProfit({ market, takeProfitType, takeProfitPrice }) {
  return coinexRequest({
    method: "POST",
    path: "/futures/set-position-take-profit",
    body: {
      market,
      market_type: "FUTURES",
      take_profit_type: takeProfitType,
      take_profit_price: String(takeProfitPrice)
    },
    auth: true
  });
}