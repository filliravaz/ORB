import { memo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { POI_TYPE_INFO, type PoiGroup } from '../../map/shared/poiTaxonomy';
import type { PoiType } from '../../types/assets';
import { activeFilterCount, NO_FILTER, type PoiCounts, type PoiFilter } from './starmapPoi';
import { PANEL_DIVIDER, PANEL_HEADING } from './starmapStyles';

const GROUP_LABEL: Record<PoiGroup, string> = {
  hubs: 'Hubs',
  navigation: 'Navigation',
  asteroids: 'Asteroids',
  settlements: 'Settlements',
  facilities: 'Facilities',
  wilds: 'Wilds',
  other: 'Other',
};

const FOCUS = 'focus-visible:outline focus-visible:outline-1 focus-visible:outline-amber-300';

function Chip({
  pressed,
  label,
  count,
  onClick,
}: {
  pressed: boolean | 'mixed';
  label: string;
  count: number;
  onClick: () => void;
}) {
  const tone =
    pressed === false
      ? 'border-white/[0.12] bg-[#0e1015] text-[#94a3b8] hover:text-[#f1f5f9]'
      : 'border-amber-400/60 bg-amber-400/20 text-amber-100';
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`inline-flex cursor-pointer items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[10px] transition-colors ${tone} ${FOCUS}`}
    >
      {label}
      <span className="mono-telemetry opacity-60">{count}</span>
    </button>
  );
}

export const StarmapFilters = memo(function StarmapFilters({
  counts,
  filter,
  onChange,
}: {
  counts: PoiCounts;
  filter: PoiFilter;
  onChange: (filter: PoiFilter) => void;
}) {
  const [open, setOpen] = useState(false);
  const [openGroup, setOpenGroup] = useState<PoiGroup | null>(null);
  const active = activeFilterCount(filter);
  if (counts.types.size === 0) return null;

  const groups = new Map<PoiGroup, PoiType[]>();
  for (const type of Object.keys(POI_TYPE_INFO) as PoiType[]) {
    if (!counts.types.has(type)) continue;
    const { group } = POI_TYPE_INFO[type];
    groups.set(group, [...(groups.get(group) ?? []), type]);
  }

  const setTypes = (types: PoiType[], on: boolean) => {
    const next = new Set(filter.types);
    for (const t of types) {
      if (on) next.add(t);
      else next.delete(t);
    }
    onChange({ ...filter, types: next });
  };

  const attributes: { label: string; count: number; on: boolean; toggle: Partial<PoiFilter> }[] = [
    { label: 'Quantum target', count: counts.quantum, on: filter.quantum, toggle: { quantum: !filter.quantum } },
    ...(['armistice', 'hostile'] as const).map((s) => ({
      label: s === 'armistice' ? 'Armistice' : 'Hostile',
      count: counts[s],
      on: filter.security === s,
      toggle: { security: filter.security === s ? null : s },
    })),
    { label: 'Loot anchors', count: counts.loot, on: filter.loot, toggle: { loot: !filter.loot } },
    { label: '3D model', count: counts.model, on: filter.model, toggle: { model: !filter.model } },
  ].filter((a) => a.count > 0);

  const openTypes = openGroup ? groups.get(openGroup) : undefined;

  return (
    <div className={`${PANEL_DIVIDER} px-3 py-1.5`}>
      <div className="flex items-center justify-between">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={`${PANEL_HEADING} inline-flex cursor-pointer items-center gap-1 ${FOCUS}`}
        >
          <ChevronDown className={`h-3 w-3 transition-transform ${open ? '' : '-rotate-90'}`} />
          Filters
          {active > 0 && <span className="mono-telemetry text-amber-200">{active}</span>}
        </button>
        {active > 0 && (
          <button
            type="button"
            onClick={() => onChange(NO_FILTER)}
            className={`cursor-pointer text-[10px] uppercase tracking-[0.12em] text-[#94a3b8] hover:text-white ${FOCUS}`}
          >
            Clear
          </button>
        )}
      </div>

      {open && (
        <div className="max-h-40 space-y-1.5 overflow-y-auto pt-1.5">
          <div className="flex flex-wrap gap-1">
            {[...groups].map(([group, types]) => {
              const picked = types.filter((t) => filter.types.has(t)).length;
              const all = picked === types.length;
              return (
                <span key={group} className="inline-flex">
                  <Chip
                    pressed={all ? true : picked > 0 ? 'mixed' : false}
                    label={GROUP_LABEL[group]}
                    count={types.reduce((n, t) => n + counts.types.get(t)!, 0)}
                    onClick={() => setTypes(types, !all)}
                  />
                  <button
                    type="button"
                    aria-label={`${GROUP_LABEL[group]} types`}
                    aria-expanded={openGroup === group}
                    onClick={() => setOpenGroup(openGroup === group ? null : group)}
                    className={`cursor-pointer rounded px-0.5 text-[#64748b] hover:text-[#f1f5f9] ${FOCUS}`}
                  >
                    <ChevronDown className={`h-3 w-3 ${openGroup === group ? 'rotate-180' : ''}`} />
                  </button>
                </span>
              );
            })}
          </div>

          {openTypes && (
            <div className="flex flex-wrap gap-1 border-l border-white/[0.12] pl-2">
              {openTypes.map((type) => (
                <Chip
                  key={type}
                  pressed={filter.types.has(type)}
                  label={POI_TYPE_INFO[type].label}
                  count={counts.types.get(type)!}
                  onClick={() => setTypes([type], !filter.types.has(type))}
                />
              ))}
            </div>
          )}

          {attributes.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {attributes.map((a) => (
                <Chip
                  key={a.label}
                  pressed={a.on}
                  label={a.label}
                  count={a.count}
                  onClick={() => onChange({ ...filter, ...a.toggle })}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
