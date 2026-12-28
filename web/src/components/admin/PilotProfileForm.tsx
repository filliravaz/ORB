import { useEffect, useState, type FormEvent } from 'react';
import { getPilotProfile, updatePilotProfile } from '../../api/users';
import type { AdminUserDto } from '../../types/telemetry';

// The values are the exact names the server and the desktop client compare against.
const CATEGORIES = [
  { value: 'Position', label: 'Position' },
  { value: 'Status', label: 'Status' },
  { value: 'Events', label: 'Events' },
  { value: 'Comms', label: 'Comms' },
];

const FIELDS = [
  { value: 'location', label: 'Location' },
  { value: 'crime_stat', label: 'CrimeStat' },
  { value: 'uec', label: 'UEC balance' },
  { value: 'contracts', label: 'Contracts' },
  { value: 'annunciators', label: 'Annunciators' },
  { value: 'ammo', label: 'Ammo' },
  { value: 'fuel', label: 'Fuel' },
];

const INPUT_CLASS =
  'w-32 rounded-lg bg-[#0e1015] border border-white/[0.09] focus:border-sky-400/55 px-3 py-2 text-xs text-[#f1f5f9]';

/** Checked means "sent"; only the clicked value changes, so names this form does not know are kept. */
function SentCheckboxes({
  legend,
  options,
  disabledValues,
  onChange,
}: {
  legend: string;
  options: { value: string; label: string }[];
  disabledValues: string[];
  onChange: (disabledValues: string[]) => void;
}) {
  return (
    <fieldset>
      <legend className="text-[11px] font-medium text-[#94a3b8] mb-1.5">
        {legend}
      </legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {options.map((opt) => (
          <label
            key={opt.value}
            className="flex items-center gap-2 text-xs text-[#f1f5f9] cursor-pointer select-none"
          >
            <input
              type="checkbox"
              checked={!disabledValues.includes(opt.value)}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? disabledValues.filter((v) => v !== opt.value)
                    : [...disabledValues, opt.value],
                )
              }
              className="rounded border-white/[0.16] bg-[#0e1015] accent-sky-400"
            />
            {opt.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function PilotProfileForm({
  user,
  onClose,
}: {
  user: AdminUserDto;
  onClose: () => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [positionHz, setPositionHz] = useState('');
  const [statusHz, setStatusHz] = useState('');
  const [disabledFields, setDisabledFields] = useState<string[]>([]);
  const [disabledCategories, setDisabledCategories] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getPilotProfile(user.id)
      .then((profile) => {
        if (cancelled) return;
        setPositionHz(String(profile.positionHz));
        setStatusHz(String(profile.statusHz));
        setDisabledFields(profile.disabledFields);
        setDisabledCategories(profile.disabledCategories);
        setLoaded(true);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'Failed to load profile',
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [user.id]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await updatePilotProfile(user.id, {
        positionHz: Number(positionHz),
        statusHz: Number(statusHz),
        disabledFields,
        disabledCategories,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save profile');
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      aria-label={`Telemetry profile of ${user.callsign}`}
      className="space-y-3"
    >
      <p className="text-xs text-[#94a3b8]">
        What the desktop client of {user.callsign} sends, and how often. The
        pilot must approve a change in the client before it applies; until then
        the previous settings stay in use.
      </p>

      {error && (
        <div
          role="alert"
          className="rounded-lg px-3.5 py-2 text-xs border bg-red-500/10 border-red-500/25 text-red-200"
        >
          {error}
        </div>
      )}

      {!loaded && !error && (
        <p className="text-xs text-[#64748b]">Loading profile…</p>
      )}

      {loaded && (
        <>
          <div className="flex flex-wrap gap-3">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#94a3b8] block">
                Position rate (Hz, 0.1–30)
              </span>
              <input
                type="number"
                min={0.1}
                max={30}
                step="any"
                required
                value={positionHz}
                onChange={(e) => setPositionHz(e.target.value)}
                className={INPUT_CLASS}
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#94a3b8] block">
                Status rate (Hz, 0.1–30)
              </span>
              <input
                type="number"
                min={0.1}
                max={30}
                step="any"
                required
                value={statusHz}
                onChange={(e) => setStatusHz(e.target.value)}
                className={INPUT_CLASS}
              />
            </label>
          </div>
          <SentCheckboxes
            legend="Categories sent"
            options={CATEGORIES}
            disabledValues={disabledCategories}
            onChange={setDisabledCategories}
          />
          <SentCheckboxes
            legend="Fields sent"
            options={FIELDS}
            disabledValues={disabledFields}
            onChange={setDisabledFields}
          />
        </>
      )}

      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={!loaded || saving}
          className="inline-flex items-center rounded-lg bg-sky-500 hover:bg-sky-400 px-3.5 py-1.5 text-xs font-medium text-[#0c0d10] transition-colors disabled:opacity-50 cursor-pointer"
        >
          {saving ? 'Saving…' : 'Save profile'}
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={onClose}
          className="inline-flex items-center rounded-lg bg-[#12141a] hover:bg-[#171a22] border border-white/[0.09] hover:border-white/[0.16] px-3.5 py-1.5 text-xs font-medium text-[#f1f5f9] transition-colors disabled:opacity-50 cursor-pointer"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
