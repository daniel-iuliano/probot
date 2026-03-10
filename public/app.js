let allSymbols = [];
let currentSignal = null;

function qs(id) {
  return document.getElementById(id);
}

function setText(id, value) {
  const el = qs(id);
  if (el) el.textContent = value;
}

function setHTML(id, value) {
  const el = qs(id);
  if (el) el.innerHTML = value;
}

function setResult(message, isError = false) {
  const box = qs("resultBox");
  if (!box) return;

  box.classList.remove("hidden");
  box.classList.toggle("error", isError);
  box.classList.toggle("success", !isError);
  box.textContent = message;
}

function formatNum(v, digits = 8) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "-";
  return n.toLocaleString("es-AR", { maximumFractionDigits: digits });
}

async function api(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.error || "Error desconocido");
  }
  return data;
}

function updateMarketPreview() {
  const symbol = qs("symbol")?.value || "-";
  setText("marketPreview", symbol === "-" ? "-" : `${symbol}USDT`);

  const item = allSymbols.find((x) => x.symbol === symbol);
  setText(
    "symbolHint",
    item
      ? item.memeLike
        ? "Detectado como meme-like por heurística visual."
        : "Disponible en futures USDT."
      : "Seleccioná un símbolo válido."
  );
}

function refillSymbolSelect() {
  const search = (qs("symbolSearch")?.value || "").trim().toUpperCase();
  const memeFilter = qs("memeOnly")?.value || "all";
  const select = qs("symbol");
  if (!select) return;

  const prev = select.value;
  let filtered = [...allSymbols];

  if (search) filtered = filtered.filter((x) => x.symbol.includes(search));
  if (memeFilter === "meme") filtered = filtered.filter((x) => x.memeLike);
  else if (memeFilter === "normal") filtered = filtered.filter((x) => !x.memeLike);

  select.innerHTML = "";

  for (const item of filtered) {
    const opt = document.createElement("option");
    opt.value = item.symbol;
    opt.textContent = item.memeLike ? `${item.symbol} 🔥` : item.symbol;
    select.appendChild(opt);
  }

  if (filtered.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Sin resultados";
    select.appendChild(opt);
  }

  if (filtered.some((x) => x.symbol === prev)) {
    select.value = prev;
  }

  setText("symbolsCount", `${filtered.length} / ${allSymbols.length}`);
  updateMarketPreview();
}

function setSignalAlertClass(action, confidence) {
  const el = qs("signalAlert");
  if (!el) return;

  el.className = "signal-alert";

  if (action === "LONG") {
    el.classList.add(confidence === "HIGH" ? "bull" : "watch");
  } else if (action === "SHORT") {
    el.classList.add(confidence === "HIGH" ? "bear" : "watch");
  } else {
    el.classList.add("neutral");
  }
}

function renderSignal(signal) {
  currentSignal = signal;
  if (!signal) return;

  setText("signalScore", signal.score ?? "-");
  setText("signalLabel", signal.label ?? "-");
  setText("signalAction", `${signal.suggestedAction} · ${signal.confidence}`);
  setText(
    "signalAlert",
    `Dirección sugerida: ${signal.suggestedAction}. Long ${formatNum(signal.probabilities?.longProb, 1)}% / Short ${formatNum(signal.probabilities?.shortProb, 1)}% · Regime ${signal.regime}`
  );

  setText("metricLongProb", `${formatNum(signal.probabilities?.longProb, 1)}%`);
  setText("metricShortProb", `${formatNum(signal.probabilities?.shortProb, 1)}%`);
  setText("metricRegime", signal.regime ?? "-");
  setText("metricBias1h", signal.mtf?.bias1h ?? "-");
  setText("metricBias15m", signal.mtf?.bias15m ?? "-");
  setText("metricBiasTrigger", signal.mtf?.triggerBias ?? "-");

  setText("metricRsi5", formatNum(signal.metrics?.rsi5, 2));
  setText("metricRsi15", formatNum(signal.metrics?.rsi15, 2));
  setText("metricRsi1h", formatNum(signal.metrics?.rsi1h, 2));
  setText("metricAtrRatio", formatNum(signal.metrics?.atrRatio, 3));
  setText("metricOiRatio", formatNum(signal.metrics?.oiRatio, 3));
  setText("metricVolumeRatio", formatNum(signal.metrics?.volumeRatio, 3));

  setSignalAlertClass(signal.suggestedAction, signal.confidence);
}

function draftCardHtml(draft) {
  const t = draft.trade;
  return `
    <div class="list-card">
      <div class="title-row">
        <strong>${t.symbol} · ${t.direction}</strong>
        <span class="tag">${t.confidence}</span>
      </div>

      <div class="info-grid">
        <div class="info-row"><span>Leverage</span><strong>${t.leverage}x</strong></div>
        <div class="info-row"><span>Percent base</span><strong>${t.requestedPercent}%</strong></div>
        <div class="info-row"><span>Percent efectivo</span><strong>${t.effectivePercent}%</strong></div>
        <div class="info-row"><span>Notional</span><strong>${t.notional}</strong></div>
        <div class="info-row"><span>Cantidad</span><strong>${t.amount}</strong></div>
        <div class="info-row"><span>Entrada ref.</span><strong>${t.entryReference}</strong></div>
        <div class="info-row"><span>SL</span><strong>${t.stopLoss}</strong></div>
        <div class="info-row"><span>TP</span><strong>${t.takeProfit}</strong></div>
      </div>

      <div class="card-actions">
        <button onclick="executeDraft('${draft.draftId}')" class="btn btn-primary">Iniciar</button>
        <button onclick="cancelDraft('${draft.draftId}')" class="btn btn-secondary">Cancelar</button>
      </div>
    </div>
  `;
}

function tradeCardHtml(trade) {
  const pos = trade.livePosition || {};
  const advice = trade.advice || {};

  return `
    <div class="list-card highlight">
      <div class="title-row">
        <strong>${trade.symbol} · ${trade.direction}</strong>
        <span class="tag">${advice.recommendation || "-"}</span>
      </div>

      <div class="info-grid">
        <div class="info-row"><span>Trade ID</span><strong>${trade.tradeId}</strong></div>
        <div class="info-row"><span>Leverage</span><strong>${trade.leverage}x</strong></div>
        <div class="info-row"><span>Entry</span><strong>${trade.entryPrice}</strong></div>
        <div class="info-row"><span>Mark</span><strong>${advice.currentMarkPrice ?? "-"}</strong></div>
        <div class="info-row"><span>PnL %</span><strong>${advice.pnlPct ?? "-"}</strong></div>
        <div class="info-row"><span>Signal live</span><strong>${advice.liveSideFromSignal ?? "-"}</strong></div>
        <div class="info-row"><span>Prob favor</span><strong>${advice.probForSide ?? "-"}%</strong></div>
        <div class="info-row"><span>Prob contra</span><strong>${advice.probAgainstSide ?? "-"}%</strong></div>
        <div class="info-row"><span>OI</span><strong>${pos.open_interest ?? "-"}</strong></div>
        <div class="info-row"><span>Motivo</span><strong>${advice.reason ?? "-"}</strong></div>
      </div>

      <div class="card-actions">
        <button onclick="closeTrade('${trade.tradeId}')" class="btn btn-danger">Cerrar</button>
      </div>
    </div>
  `;
}

function scannerCardHtml(item) {
  return `
    <div class="list-card highlight">
      <div class="title-row">
        <strong>${item.symbol} · ${item.direction}</strong>
        <span class="tag">${formatNum(item.probability, 1)}%</span>
      </div>

      <div class="info-grid">
        <div class="info-row"><span>Score</span><strong>${item.score}</strong></div>
        <div class="info-row"><span>Confianza</span><strong>${item.confidence}</strong></div>
        <div class="info-row"><span>Regime</span><strong>${item.regime}</strong></div>
        <div class="info-row"><span>Activa ya</span><strong>${item.alreadyActive ? "Sí" : "No"}</strong></div>
      </div>

      <div class="card-actions">
        <button onclick="focusScannerSymbol('${item.symbol}')" class="btn btn-primary">Ver ${item.symbol}</button>
      </div>
    </div>
  `;
}

function renderScannerFindings(findings) {
  if (!findings || !findings.length) {
    setHTML("scannerAlertBox", `<div class="empty-state">Sin oportunidades destacadas.</div>`);
    return;
  }

  const currentSymbol = qs("symbol")?.value || "";
  const visible = findings.filter((f) => f.symbol !== currentSymbol);

  if (!visible.length) {
    setHTML("scannerAlertBox", `<div class="empty-state">No hay alertas externas al símbolo actual.</div>`);
    return;
  }

  setHTML("scannerAlertBox", visible.map(scannerCardHtml).join(""));
}

async function loadSymbols(forceRefresh = false) {
  const suffix = forceRefresh ? "?refresh=1" : "";
  const data = await api(`/api/symbols${suffix}`);
  allSymbols = data.symbols || [];
  refillSymbolSelect();
}

async function loadHealth() {
  try {
    const data = await api("/api/health");
    setText("healthBadge", `OK · ${data.botStatus}`);
  } catch {
    setText("healthBadge", "ERROR");
  }
}

async function loadBalances() {
  const data = await api("/api/balances");
  const usdt = data.usdt?.available ?? "-";
  setText("topUsdtBalance", formatNum(usdt));
}

async function loadSignal() {
  const symbol = qs("symbol")?.value;
  if (!symbol) return;

  try {
    const period = qs("signalPeriod")?.value || "5min";
    const data = await api(`/api/signal?symbol=${encodeURIComponent(symbol)}&period=${encodeURIComponent(period)}`);
    renderSignal(data.signal);
  } catch (e) {
    setResult(`Señal: ${e.message}`, true);
  }
}

async function loadScanner() {
  try {
    const data = await api("/api/scan-opportunities");
    renderScannerFindings(data.findings || []);
  } catch (e) {
    console.error("Scanner error:", e.message);
  }
}

async function loadStatus() {
  const data = await api("/api/status");
  const bot = data.bot || {};

  setText("botStatus", bot.status || "-");
  setText("botStatusPanel", bot.status || "-");
  setText("botAction", bot.lastAction || "-");
  setText("botError", bot.lastError || "-");
  setText("rawStatus", JSON.stringify(data, null, 2));

  const drafts = data.drafts || [];
  setHTML(
    "draftsBox",
    drafts.length
      ? drafts.map(draftCardHtml).join("")
      : `<div class="empty-state">Sin previews.</div>`
  );

  const tradesData = await api("/api/trades");
  const trades = tradesData.trades || [];
  setHTML(
    "tradesBox",
    trades.length
      ? trades.map(tradeCardHtml).join("")
      : `<div class="empty-state">Sin trades activos.</div>`
  );
}

async function refreshAll() {
  await Promise.all([
    loadHealth(),
    loadBalances(),
    loadSignal(),
    loadScanner(),
    loadStatus(),
    loadAutoStatus(),
    loadAutoHistory()
  ]);
}

async function previewTrade() {
  const symbol = qs("symbol")?.value;
  if (!symbol) {
    setResult("No hay símbolo válido seleccionado.", true);
    return;
  }

  const payload = {
    symbol,
    percent: Number(qs("percent")?.value || 20),
    stopLossPct: Number(qs("sl")?.value || 0.6),
    takeProfitPct: Number(qs("tp")?.value || 0.8),
    signalPeriod: qs("signalPeriod")?.value || "5min"
  };

  try {
    const data = await api("/api/preview-trade", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    setResult(`Preview creada para ${data.preview.trade.symbol}.`);
    await loadStatus();
  } catch (e) {
    setResult(e.message, true);
  }
}

async function executeDraft(draftId) {
  try {
    const data = await api("/api/execute-trade", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draftId })
    });

    setResult(data.message || "Trade iniciada.");
    await loadStatus();
  } catch (e) {
    setResult(e.message, true);
  }
}

async function cancelDraft(draftId) {
  try {
    const data = await api("/api/cancel-preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draftId })
    });

    setResult(data.message || "Preview cancelada.");
    await loadStatus();
  } catch (e) {
    setResult(e.message, true);
  }
}

async function closeTrade(tradeId) {
  try {
    const data = await api(`/api/close-trade/${encodeURIComponent(tradeId)}`, {
      method: "POST"
    });

    setResult(data.message || "Trade cerrada.");
    await loadStatus();
  } catch (e) {
    setResult(e.message, true);
  }
}

async function focusScannerSymbol(symbol) {
  const select = qs("symbol");
  if (select) select.value = symbol;
  updateMarketPreview();
  await loadSignal();
}
function renderAutoStatus(enabled) {
  setText("autoStatusLabel", enabled ? "AUTO ON" : "AUTO OFF");

  const btn = qs("autoToggleBtn");
  if (btn) {
    btn.textContent = enabled ? "Desactivar" : "Activar";
  }
}

function autoOpenedCardHtml(item) {
  return `
    <div class="list-card">
      <div class="title-row">
        <strong>${item.symbol} · ${item.direction}</strong>
        <span class="tag">AUTO OPEN</span>
      </div>
      <div class="info-grid">
        <div class="info-row"><span>Trade ID</span><strong>${item.tradeId}</strong></div>
        <div class="info-row"><span>Leverage</span><strong>${item.leverage}x</strong></div>
        <div class="info-row"><span>Abierta</span><strong>${new Date(item.openedAt).toLocaleString()}</strong></div>
      </div>
    </div>
  `;
}

function autoClosedCardHtml(item) {
  return `
    <div class="list-card">
      <div class="title-row">
        <strong>${item.symbol} · ${item.direction}</strong>
        <span class="tag">${item.reason}</span>
      </div>
      <div class="info-grid">
        <div class="info-row"><span>Trade ID</span><strong>${item.tradeId}</strong></div>
        <div class="info-row"><span>Abierta</span><strong>${new Date(item.openedAt).toLocaleString()}</strong></div>
        <div class="info-row"><span>Cerrada</span><strong>${new Date(item.closedAt).toLocaleString()}</strong></div>
      </div>
    </div>
  `;
}

async function loadAutoStatus() {
  try {
    const data = await api("/api/auto-status");
    renderAutoStatus(Boolean(data.enabled));
  } catch (e) {
    console.error("Auto status error:", e.message);
  }
}

async function loadAutoHistory() {
  try {
    const data = await api("/api/auto-history");

    setHTML(
      "autoOpenedBox",
      data.autoOpenedTrades?.length
        ? data.autoOpenedTrades.map(autoOpenedCardHtml).join("")
        : `<div class="empty-state">Sin aperturas automáticas.</div>`
    );

    setHTML(
      "autoClosedBox",
      data.autoClosedTrades?.length
        ? data.autoClosedTrades.map(autoClosedCardHtml).join("")
        : `<div class="empty-state">Sin cierres automáticos.</div>`
    );
  } catch (e) {
    console.error("Auto history error:", e.message);
  }
}
async function toggleAutoTrading() {
  try {
    const current = (qs("autoStatusLabel")?.textContent || "").includes("ON");
    const data = await api("/api/auto-toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !current })
    });

    renderAutoStatus(Boolean(data.enabled));
    setResult(data.enabled ? "Auto trading activado." : "Auto trading desactivado.");
    await loadStatus();
  } catch (e) {
    setResult(e.message, true);
  }
}


window.executeDraft = executeDraft;
window.cancelDraft = cancelDraft;
window.closeTrade = closeTrade;
window.focusScannerSymbol = focusScannerSymbol;

qs("previewBtn")?.addEventListener("click", previewTrade);
qs("refreshBtn")?.addEventListener("click", refreshAll);
qs("refreshSignalBtn")?.addEventListener("click", loadSignal);

qs("symbolSearch")?.addEventListener("input", refillSymbolSelect);
qs("memeOnly")?.addEventListener("change", refillSymbolSelect);

qs("symbol")?.addEventListener("change", async () => {
  updateMarketPreview();
  await loadSignal();
});
qs("autoToggleBtn")?.addEventListener("click", toggleAutoTrading);
qs("signalPeriod")?.addEventListener("change", loadSignal);

qs("reloadSymbolsBtn")?.addEventListener("click", async () => {
  try {
    const btn = qs("reloadSymbolsBtn");
    if (btn) btn.disabled = true;

    await loadSymbols(true);
    setResult("Símbolos recargados desde CoinEx.");
    await loadSignal();
  } catch (e) {
    setResult(e.message, true);
  } finally {
    const btn = qs("reloadSymbolsBtn");
    if (btn) btn.disabled = false;
  }
});

(async function init() {
  try {
    await loadSymbols(false);
    await refreshAll();
  } catch (e) {
    setResult(e.message, true);
  }
})();

setInterval(loadHealth, 10000);
setInterval(loadBalances, 12000);
setInterval(loadSignal, 5000);
setInterval(loadScanner, 5000);
setInterval(loadStatus, 5000);
setInterval(loadAutoStatus, 5000);
setInterval(loadAutoHistory, 5000);