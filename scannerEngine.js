import config from "./config.js";
import { getSignalForSymbol } from "./signalEngine.js";

const scannerState = {
  running: false,
  lastRunAt: 0,
  findings: [],
  batchOffset: 0
};

export async function scanMarketBatch(symbols, activeTrades) {
  if (scannerState.running) return scannerState.findings;

  scannerState.running = true;
  try {
    const batchSize = config.scanner.batchSize;
    const start = scannerState.batchOffset;
    const end = Math.min(start + batchSize, symbols.length);
    const slice = symbols.slice(start, end);

    if (slice.length === 0) {
      scannerState.batchOffset = 0;
      return scannerState.findings;
    }

    const findings = [];

    for (const item of slice) {
      try {
        const signal = await getSignalForSymbol(item.symbol, "5min");
        const longProb = Number(signal.probabilities.longProb);
        const shortProb = Number(signal.probabilities.shortProb);
        const bestProb = Math.max(longProb, shortProb);

        if (bestProb >= 75) {
          findings.push({
            symbol: item.symbol,
            market: item.market,
            direction: signal.suggestedAction,
            probability: bestProb,
            score: signal.score,
            confidence: signal.confidence,
            regime: signal.regime,
            alreadyActive: activeTrades.some((t) => t.symbol === item.symbol && t.status === "OPEN"),
            timestamp: Date.now()
          });
        }
      } catch {
        // noop
      }
    }

    const merged = [...scannerState.findings, ...findings]
      .sort((a, b) => {
        if (b.probability !== a.probability) return b.probability - a.probability;
        return b.score - a.score;
      });

    const dedup = [];
    const seen = new Set();
    for (const item of merged) {
      if (seen.has(item.symbol)) continue;
      seen.add(item.symbol);
      dedup.push(item);
    }

    scannerState.findings = dedup.slice(0, 12);
    scannerState.lastRunAt = Date.now();

    scannerState.batchOffset = end >= symbols.length ? 0 : end;

    return scannerState.findings;
  } finally {
    scannerState.running = false;
  }
}

export function getScannerState() {
  return scannerState;
}