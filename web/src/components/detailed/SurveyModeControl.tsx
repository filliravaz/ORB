import { HEIGHT_RAMP, SLOPE_RAMP, SURVEY_MODES, type RampStop, type SurveyMode } from '../../map/shared/surveyMode';
import { useViewStore } from '../../store/viewStore';

const INFO: Record<SurveyMode, { label: string; title: string }> = {
  natural: { label: 'Natural', title: 'Natural terrain colours' },
  slope: { label: 'Slope', title: 'Terrain colour by slope angle' },
  contour: { label: 'Contour', title: 'Contour lines every 10, 50, 250 or 1,250 m, depending on distance' },
  height: { label: 'Height', title: 'Terrain colour by altitude; blue is below the body datum' },
};

const LEGENDS: Partial<Record<SurveyMode, { ramp: readonly RampStop[]; from: string; to: string }>> = {
  slope: { ramp: SLOPE_RAMP, from: '0°', to: '60°+' },
  height: { ramp: HEIGHT_RAMP, from: 'Low', to: 'High' },
};

function gradient(ramp: readonly RampStop[]): string {
  const min = ramp[0].at;
  const span = ramp[ramp.length - 1].at - min;
  return `linear-gradient(to right, ${ramp.map((s) => `${s.color} ${((s.at - min) / span) * 100}%`).join(', ')})`;
}

/** Picks the terrain survey mode, shared by the star map and the tactical view. */
export function SurveyModeControl({ disabled = false }: { disabled?: boolean }) {
  const mode = useViewStore((s) => s.surveyMode);
  const setMode = useViewStore((s) => s.setSurveyMode);
  const legend = disabled ? undefined : LEGENDS[mode];
  return (
    <div
      role="group"
      aria-label="Terrain survey mode"
      className={`flex items-center gap-0.5 rounded-md border border-white/[0.08] bg-[#0e1015] p-0.5 ${
        disabled ? 'opacity-40' : ''
      }`}
    >
      {SURVEY_MODES.map((id) => (
        <button
          key={id}
          type="button"
          disabled={disabled}
          aria-pressed={mode === id}
          title={disabled ? 'No terrain is shown' : INFO[id].title}
          onClick={() => setMode(id)}
          className={`rounded-sm border px-2 py-1 text-[11px] font-medium transition-colors ${
            mode === id
              ? 'border-white/[0.16] bg-[#171a22] text-[#f8fafc]'
              : 'border-transparent text-[#64748b] enabled:hover:text-[#f1f5f9]'
          }`}
        >
          {INFO[id].label}
        </button>
      ))}
      {legend && (
        <span className="flex items-center gap-1 px-1.5 text-[10px] text-[#94a3b8]">
          {legend.from}
          <span className="h-1.5 w-12 rounded-sm" style={{ background: gradient(legend.ramp) }} />
          {legend.to}
        </span>
      )}
    </div>
  );
}
