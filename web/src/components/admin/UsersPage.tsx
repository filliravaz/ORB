import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { listUsers, setUserTelemetryAccess } from '../../api/users';
import { useAuthStore } from '../../store/authStore';
import type { AdminUserDto } from '../../types/telemetry';

function formatTimestamp(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function UsersPage() {
  const currentUser = useAuthStore((s) => s.user);
  const [users, setUsers] = useState<AdminUserDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setUsers(await listUsers());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load users.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleToggleAccess = async (user: AdminUserDto) => {
    setUpdatingId(user.id);
    setError(null);
    try {
      const updated = await setUserTelemetryAccess(
        user.id,
        !user.canViewTelemetry,
      );
      setUsers((prev) =>
        prev.map((u) => (u.id === updated.id ? updated : u)),
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update access.',
      );
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <main className="flex-1 min-h-0 overflow-y-auto tactical-grid-bg p-6">
      <div className="max-w-5xl mx-auto space-y-4">
        <div className="glass-panel rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-sky-500/15 border border-sky-400/30 text-sky-300">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-100">
                Users &amp; Telemetry Access
              </h1>
              <p className="text-xs text-slate-400">
                Members can only create and rotate relay tokens by default.
                Grant telemetry view access below.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-sky-400/25 px-3 py-1.5 text-xs font-semibold text-sky-200 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-lg bg-red-500/10 border border-red-500/35 px-4 py-2.5 text-xs text-red-200">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="glass-panel rounded-xl overflow-hidden">
          {loading && users.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              Loading users…
            </div>
          ) : users.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              No users found in the database.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950/70 border-b border-sky-400/15 text-[10px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-4 py-3 font-semibold">User</th>
                    <th className="px-4 py-3 font-semibold">Role</th>
                    <th className="px-4 py-3 font-semibold">Active Tokens</th>
                    <th className="px-4 py-3 font-semibold">Last Login</th>
                    <th className="px-4 py-3 font-semibold">Telemetry View</th>
                    <th className="px-4 py-3 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {users.map((u) => {
                    const isAdmin = u.role === 'Admin';
                    const hasAccess = isAdmin || u.canViewTelemetry;
                    const busy = updatingId === u.id;
                    const isSelf = currentUser?.id === u.id;

                    return (
                      <tr
                        key={u.id}
                        className="hover:bg-slate-900/45 transition-colors"
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            {u.avatarUrl ? (
                              <img
                                src={u.avatarUrl}
                                alt={u.callsign}
                                className="w-7 h-7 rounded-full border border-sky-400/30 object-cover"
                              />
                            ) : (
                              <div className="w-7 h-7 rounded-full bg-sky-500/15 border border-sky-400/30 flex items-center justify-center text-[11px] font-bold text-sky-300">
                                {u.callsign.slice(0, 1).toUpperCase()}
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-100 truncate">
                                {u.callsign}
                                {isSelf && (
                                  <span className="ml-1.5 text-[10px] text-slate-500 font-normal">
                                    (you)
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] mono-telemetry text-slate-500">
                                Joined {formatTimestamp(u.createdAt)}
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-semibold uppercase tracking-wider ${
                              isAdmin
                                ? 'bg-sky-500/15 text-sky-300 border-sky-400/35'
                                : 'bg-slate-800/80 text-slate-300 border-slate-700'
                            }`}
                          >
                            <ShieldCheck className="w-3 h-3" />
                            {u.role}
                          </span>
                        </td>

                        <td className="px-4 py-3 mono-telemetry text-slate-300">
                          <span className="inline-flex items-center gap-1">
                            <KeyRound className="w-3 h-3 text-slate-500" />
                            {u.activeTokenCount}
                          </span>
                        </td>

                        <td className="px-4 py-3 mono-telemetry text-slate-400">
                          {formatTimestamp(u.lastLoginAt)}
                        </td>

                        <td className="px-4 py-3">
                          {hasAccess ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 text-[10px] font-semibold uppercase">
                              <Eye className="w-3 h-3" />
                              {isAdmin ? 'Admin' : 'Allowed'}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900 text-slate-400 border border-slate-700/80 text-[10px] font-semibold uppercase">
                              <EyeOff className="w-3 h-3" />
                              Tokens Only
                            </span>
                          )}
                        </td>

                        <td className="px-4 py-3 text-right">
                          {isAdmin ? (
                            <span className="text-[11px] text-slate-500">
                              Always enabled
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleToggleAccess(u)}
                              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-50 cursor-pointer ${
                                u.canViewTelemetry
                                  ? 'bg-red-500/10 hover:bg-red-500/20 border-red-500/35 text-red-200'
                                  : 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-400/40 text-emerald-200'
                              }`}
                            >
                              {busy
                                ? 'Saving…'
                                : u.canViewTelemetry
                                  ? 'Revoke View'
                                  : 'Allow View'}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
