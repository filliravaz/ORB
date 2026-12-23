import { useEffect, useState } from 'react';
import { getSolarBody, surfaceSolarState, type Vec3 } from '../../map/simple/solarTime';
import type { PoiSummaryData } from '../../types/assets';

/** h:mm for a countdown in real seconds. */
export function formatCountdown(seconds: number): string {
  const total = Math.max(0, Math.round(seconds / 60));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h}:${String(m).padStart(2, '0')}`;
}

function formatLocalTime(hours: number): string {
  const totalMin = Math.floor(hours * 60) % (24 * 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Local time, day/night and real-time sunrise/sunset countdowns for a surface POI.
 * Renders nothing for orbital POIs or bodies without calibration data. Ticks once a second
 * inside this component only, so the rest of the inspector does not re-render.
 */
export function SurfaceSolarReadout({ poi }: { poi: PoiSummaryData }) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const body = poi.parentBodyId ? getSolarBody(poi.parentBodyId) : undefined;
  if (!body) return null;

  const offset: Vec3 = {
    x: poi.position.x - body.position.x,
    y: poi.position.y - body.position.y,
    z: poi.position.z - body.position.z,
  };
  const dist = Math.hypot(offset.x, offset.y, offset.z);
  // Surface points lie on the body's radius; anything far off is an orbital POI.
  if (!(dist > 0.5 * body.radiusMeters && dist < 1.5 * body.radiusMeters)) return null;

  const starOffset: Vec3 = {
    x: body.sunPosition.x - body.position.x,
    y: body.sunPosition.y - body.position.y,
    z: body.sunPosition.z - body.position.z,
  };
  const state = surfaceSolarState({
    offset,
    starOffset,
    dayHours: body.dayHours,
    correctionDeg: body.correctionDeg,
    nowMs,
  });

  const dayLabel = state.polar === 'day'
    ? 'Polar day'
    : state.polar === 'night'
      ? 'Polar night'
      : state.isDay ? 'Day' : 'Night';

  return (
    <div className="mt-2.5 rounded-sm border border-white/[0.08] bg-[#12141a] px-2.5 py-2 text-[11px] text-[#94a3b8]">
      <div className="mono-telemetry flex items-center justify-between">
        <span>Local {formatLocalTime(state.localHours)}</span>
        <span className="text-[#f1f5f9]">{dayLabel}</span>
      </div>
      {state.polar === null && (
        <div className="mono-telemetry mt-1 flex items-center justify-between">
          <span>Sunrise in {formatCountdown(state.sunriseInSec ?? 0)}</span>
          <span>Sunset in {formatCountdown(state.sunsetInSec ?? 0)}</span>
        </div>
      )}
    </div>
  );
}
