import dotenv from "dotenv";

dotenv.config();

const config = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || "development",

  coinex: {
    accessId: process.env.COINEX_ACCESS_ID || "",
    secretKey: process.env.COINEX_SECRET_KEY || "",
    baseUrl: "https://api.coinex.com/v2",
    windowTime: Number(process.env.COINEX_WINDOWTIME || 5000),
    defaultMarginMode: process.env.DEFAULT_MARGIN_MODE || "isolated",
    defaultTriggerPriceType: process.env.DEFAULT_TRIGGER_PRICE_TYPE || "mark_price",
    marketsCacheMs: Number(process.env.MARKETS_CACHE_MS || 120000)
  },

  risk: {
    maxLeverageCap: Number(process.env.MAX_LEVERAGE_CAP || 20),
    maxConcurrentTrades: Number(process.env.MAX_CONCURRENT_TRADES || 12),
    maxTradesPerBucket: Number(process.env.MAX_TRADES_PER_BUCKET || 4),
    symbolFilters: {
    blocked: ["BABY", "RIVER", "KITE", "BABYDOGE", "PIPPIN"],
    memeReducedSize: ["DOGE", "SHIB", "PEPE", "FLOKI", "BONK", "WIF", "BOME", "MEME", "BRETT", "MOG"],
    minMinutesBetweenTradesPerSymbol: 10,
    minMinutesBetweenTradesPerMeme: 20,
    maxConsecutiveLossesBeforeCooldown: 2,
    cooldownMinutesAfterLossStreak: 60
    },
  },

  scanner: {
    batchSize: Number(process.env.SCANNER_BATCH_SIZE || 20),
    intervalMs: Number(process.env.SCANNER_INTERVAL_MS || 5000)
  },

    auto: {
    enabled: true,
    autoEntryProbability: 98,
    autoTakeProfitRoe: 25,
    autoScanIntervalMs: 5000,
    defaultPercent: 20,
    defaultStopLossPct: 1,
    defaultTakeProfitPct: 3,
    defaultSignalPeriod: "15min"
    },

  dbPath: process.env.DB_PATH || "./coinex_pro_bot.db"
};

function assertConfig() {
  if (!config.coinex.accessId) throw new Error("Falta COINEX_ACCESS_ID en .env");
  if (!config.coinex.secretKey) throw new Error("Falta COINEX_SECRET_KEY en .env");

  const validMarginModes = new Set(["isolated", "cross"]);
  if (!validMarginModes.has(config.coinex.defaultMarginMode)) {
    throw new Error("DEFAULT_MARGIN_MODE debe ser isolated o cross");
  }

  const validTriggerTypes = new Set(["mark_price", "latest_price", "index_price"]);
  if (!validTriggerTypes.has(config.coinex.defaultTriggerPriceType)) {
    throw new Error("DEFAULT_TRIGGER_PRICE_TYPE debe ser mark_price, latest_price o index_price");
  }
}

assertConfig();

export default config;