export function adviseTrade({ trade, signal, currentPosition }) {
  const entry = Number(trade.entryPrice || 0);
  const mark = Number(signal?.metrics?.markPrice || entry || 0);
  const side = trade.direction;

  const pnlPct =
    entry > 0
      ? side === "LONG"
        ? ((mark - entry) / entry) * 100
        : ((entry - mark) / entry) * 100
      : 0;

  const longProb = Number(signal?.probabilities?.longProb || 50);
  const shortProb = Number(signal?.probabilities?.shortProb || 50);
  const suggested = signal?.suggestedAction || side;
  const score = Number(signal?.score || 0);
  const confidence = signal?.confidence || "LOW";

  const aligned = suggested === side;
  const probForSide = side === "LONG" ? longProb : shortProb;
  const probAgainstSide = side === "LONG" ? shortProb : longProb;
  const edge = probForSide - probAgainstSide;

  const ageMin = trade?.openedAt ? (Date.now() - trade.openedAt) / 60000 : 0;

  let recommendation = "ESPERAR";
  let reason = "La señal sigue razonablemente alineada.";

  if (!aligned && edge < -6) {
    recommendation = "CERRAR";
    reason = "La señal se giró contra la posición.";
  } else if (ageMin >= 4 && pnlPct < 0.1) {
    recommendation = "CERRAR";
    reason = "No hubo follow-through en pocos minutos.";
  } else if (pnlPct >= 0.45 && confidence !== "HIGH") {
    recommendation = "PROTEGER GANANCIA";
    reason = "Ya hay ganancia útil y la convicción actual bajó.";
  } else if (pnlPct >= 0.8) {
    recommendation = "CERRAR";
    reason = "Movimiento corto probablemente ya capturado.";
  } else if (pnlPct <= -0.35 && !aligned) {
    recommendation = "CERRAR";
    reason = "Va en contra y la señal dejó de acompañar.";
  } else if (score < 40) {
    recommendation = "VIGILAR";
    reason = "El contexto perdió calidad.";
  } else if (aligned && edge >= 14 && pnlPct > 0.15) {
    recommendation = "ESPERAR";
    reason = "Dirección alineada y todavía con combustible.";
  }

  return {
    recommendation,
    reason,
    pnlPct: Number(pnlPct.toFixed(3)),
    aligned,
    score,
    confidence,
    probForSide: Number(probForSide.toFixed(1)),
    probAgainstSide: Number(probAgainstSide.toFixed(1)),
    liveSideFromSignal: suggested,
    currentMarkPrice: mark,
    openInterest: currentPosition?.open_interest || null,
    ageMin: Number(ageMin.toFixed(2))
  };
}