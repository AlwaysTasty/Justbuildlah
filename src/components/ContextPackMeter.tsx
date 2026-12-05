interface ContextPackMeterProps {
  attempt: number;
  contextPackTokens: number;
  rawHistoryTokens: number;
  compact?: boolean;
}

function formatTokenShort(tokens: number): string {
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1)}k`;
  }
  return tokens.toLocaleString();
}

export function ContextPackMeter({
  attempt,
  contextPackTokens,
  rawHistoryTokens,
  compact = false,
}: ContextPackMeterProps) {
  const maxVal = Math.max(contextPackTokens, rawHistoryTokens, 1);
  const packScale = Math.max(0.04, Math.min(1, contextPackTokens / maxVal));
  const historyScale =
    rawHistoryTokens > 0 ? Math.max(0.04, Math.min(1, rawHistoryTokens / maxVal)) : 0;

  const savedTokens = rawHistoryTokens - contextPackTokens;
  const savedPct =
    rawHistoryTokens > 0 && savedTokens > 0
      ? Math.round((savedTokens / rawHistoryTokens) * 100)
      : null;

  return (
    <div
      className={`ctx-meter${compact ? ' ctx-meter-compact' : ''}`}
      aria-label="Context pack tokens versus stored history tokens"
    >
      <div className="ctx-meter-head">
        <span className="ctx-meter-title">
          {compact
            ? `Attempt ${attempt} pack vs. history`
            : `Attempt ${attempt} started fresh: ${formatTokenShort(contextPackTokens)}-token pack vs. ${formatTokenShort(rawHistoryTokens)} stored`}
        </span>
        {savedPct !== null ? (
          <span className="ctx-meter-badge ctx-meter-badge-saved">
            {savedPct}% smaller than history
          </span>
        ) : (
          <span className="ctx-meter-badge">Fresh pack</span>
        )}
      </div>

      <div className="ctx-meter-rows">
        <div className="ctx-meter-row">
          <div className="ctx-meter-label-row">
            <span className="ctx-meter-label">Context pack sent to worker</span>
            <span className="ctx-meter-val">{contextPackTokens.toLocaleString()} tok</span>
          </div>
          <div className="ctx-meter-track">
            <div
              className="ctx-meter-fill ctx-meter-fill-pack"
              style={{ transform: `scaleX(${packScale})` }}
            />
          </div>
        </div>

        <div className="ctx-meter-row">
          <div className="ctx-meter-label-row">
            <span className="ctx-meter-label">Stored task history (excluded)</span>
            <span className="ctx-meter-val">{rawHistoryTokens.toLocaleString()} tok</span>
          </div>
          <div className="ctx-meter-track">
            <div
              className="ctx-meter-fill ctx-meter-fill-history"
              style={{ transform: `scaleX(${historyScale})` }}
            />
          </div>
        </div>
      </div>

      {!compact && (
        <p className="ctx-meter-note">
          Workers never receive raw chat history. Each attempt receives only the confirmed brief,
          rubric, active skills, and a compact revision summary (&le;300 tokens).
        </p>
      )}
    </div>
  );
}
