import React from 'react';
import { COLORS, getStatusConfig } from './tokens.js';

// Part of Component 2.1 (KPI Card) — "Healthy: under 25% · You: 19%" line
// with a tiny inline bar showing where the user sits vs. the healthy range.
const BenchmarkBar = ({ healthyText, valueText, rangeStart = 0, rangeEnd, markerPosition, status }) => {
  const markerColor = getStatusConfig(status).color;

  return (
    <div>
      {(healthyText || valueText) && (
        <div className="flex items-center justify-between text-sm mb-2" style={{ color: COLORS.textSecondary }}>
          {healthyText && <span>{healthyText}</span>}
          {valueText && <span style={{ color: markerColor }}>{valueText}</span>}
        </div>
      )}
      <div className="relative h-[6.3px] rounded-full overflow-hidden" style={{ background: COLORS.border }}>
        {rangeEnd != null && (
          <div
            className="absolute top-0 bottom-0 rounded-full"
            style={{
              left: `${rangeStart}%`,
              width: `${Math.max(0, rangeEnd - rangeStart)}%`,
              background: 'rgba(18, 183, 106,0.35)',
            }}
          />
        )}
        {markerPosition != null && (
          <div
            className="absolute -top-[2.3px] w-[3.6px] h-[10.8px] rounded-sm"
            style={{ left: `${markerPosition}%`, background: markerColor }}
          />
        )}
      </div>
    </div>
  );
};

export default BenchmarkBar;
