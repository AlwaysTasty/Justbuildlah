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
  const packPct = Math.max(4, Math.round((contextPackTokens / maxVal) * 100));
  const historyPct = rawHistoryTokens > 0 ? Math.max(4, Math.round((rawHistoryTokens / maxVal) * 100)) : 0;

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
            ? `Context pack vs. history (attempt ${attempt})`
            : `Attempt ${attempt} started fresh: ${formatTokenShort(contextPackTokens)}-token pack vs. ${formatTokenShort(rawHistoryTokens)} of stored history`}
        </span>
        {savedPct !== null ? (
          <span className="ctx-meter-badge ctx-meter-badge-saved">
            {savedPct}% smaller than history
          </span>
        ) : (
          <span className="ctx-meter-badge">Fresh pack (no raw history)</span>
        )}
      </div>

      <div className="ctx-meter-rows">
        <div className="ctx-meter-row">
          <div className="ctx-meter-label-row">
            <span className="ctx-meter-label">Context pack sent to worker</span>
            <span className="ctx-meter-val">{contextPackTokens.toLocaleString()} tok</span>
          </div>
          <div className="ctx-meter-track">
            <div className="ctx-meter-fill ctx-meter-fill-pack" style={{ width: `${packPct}%` }} />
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
              style={{ width: `${historyPct}%` }}
            />
          </div>
        </div>
      </div>

      {!compact && (
        <p className="ctx-meter-note">
          Workers never receive raw chat history. Each attempt gets only the confirmed brief, rubric,
          active skills, and a compressed revision summary (&le;300 tokens).
        </p>
      )}
    </div>
  );
}
