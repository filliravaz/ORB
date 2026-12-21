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
      setError(err instanceof Error ? err.message : 'Failed to load users');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    listUsers()
      .then((data) => {
        if (!cancelled) {
          setUsers(data);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'Failed to load users',
          );
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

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
        err instanceof Error ? err.message : 'Failed to update access',
      );
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <main className="flex-1 min-h-0 overflow-y-auto tactical-grid-bg p-6">
      <div className="max-w-5xl mx-auto space-y-4">
        <div className="glass-panel rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-md bg-[#232325] border border-white/[0.08] text-[#a1a1a6]">
              <Users className="w-4 h-4" strokeWidth={1.5} />
            </div>
            <div>
              <h1 className="text-base font-semibold text-[#ededed]">
                Users &amp; telemetry access
              </h1>
              <p className="text-xs text-[#a1a1a6]">
                Members can only create and rotate relay tokens by default
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#232325] hover:bg-white/[0.08] border border-white/[0.08] hover:border-white/[0.16] px-3 py-1.5 text-xs font-medium text-[#ededed] transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.5} />
            Refresh
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-md bg-red-500/10 border border-red-500/25 px-4 py-2 text-xs text-red-300">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0" strokeWidth={1.5} />
            <span>{error}</span>
          </div>
        )}

        <div className="glass-panel rounded-lg overflow-hidden">
          {loading && users.length === 0 ? (
            <div className="py-12 text-center text-xs text-[#85858b]">
              Loading users
            </div>
          ) : users.length === 0 ? (
            <div className="py-12 text-center text-xs text-[#85858b]">
              No users found
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#141415] border-b border-white/[0.08] text-[11px] text-[#85858b]">
                  <tr>
                    <th className="px-4 py-3 font-medium">User</th>
                    <th className="px-4 py-3 font-medium">Role</th>
                    <th className="px-4 py-3 font-medium">Active tokens</th>
                    <th className="px-4 py-3 font-medium">Last login</th>
                    <th className="px-4 py-3 font-medium">Telemetry view</th>
                    <th className="px-4 py-3 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.08]">
                  {users.map((u) => {
                    const isAdmin = u.role === 'Admin';
                    const hasAccess = isAdmin || u.canViewTelemetry;
                    const busy = updatingId === u.id;
                    const isSelf = currentUser?.id === u.id;

                    return (
                      <tr
                        key={u.id}
                        className="hover:bg-[#232325]/60 transition-colors"
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            {u.avatarUrl ? (
                              <img
                                src={u.avatarUrl}
                                alt={u.callsign}
                                className="w-7 h-7 rounded-full border border-white/[0.16] object-cover"
                              />
                            ) : (
                              <div className="w-7 h-7 rounded-full bg-[#232325] border border-white/[0.16] flex items-center justify-center text-[11px] font-medium text-[#ededed]">
                                {u.callsign.slice(0, 1).toUpperCase()}
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="font-medium text-[#ededed] truncate">
                                {u.callsign}
                                {isSelf && (
                                  <span className="ml-1.5 text-[11px] text-[#85858b] font-normal">
                                    (you)
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] mono-telemetry text-[#85858b]">
                                Joined {formatTimestamp(u.createdAt)}
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-medium ${
                              isAdmin
                                ? 'bg-sky-400/10 text-sky-300 border-sky-400/25'
                                : 'bg-[#232325] text-[#a1a1a6] border-white/[0.08]'
                            }`}
                          >
                            <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.5} />
                            {u.role}
                          </span>
                        </td>

                        <td className="px-4 py-3 mono-telemetry text-[#a1a1a6]">
                          <span className="inline-flex items-center gap-1.5">
                            <KeyRound className="w-3.5 h-3.5 text-[#85858b]" strokeWidth={1.5} />
                            {u.activeTokenCount}
                          </span>
                        </td>

                        <td className="px-4 py-3 mono-telemetry text-[#85858b]">
                          {formatTimestamp(u.lastLoginAt)}
                        </td>

                        <td className="px-4 py-3">
                          {hasAccess ? (
                            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 text-[11px] font-medium">
                              <Eye className="w-3.5 h-3.5" strokeWidth={1.5} />
                              {isAdmin ? 'Admin' : 'Allowed'}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[#141415] text-[#85858b] border border-white/[0.08] text-[11px] font-medium">
                              <EyeOff className="w-3.5 h-3.5" strokeWidth={1.5} />
                              Tokens only
                            </span>
                          )}
                        </td>

                        <td className="px-4 py-3 text-right">
                          {isAdmin ? (
                            <span className="text-[11px] text-[#85858b]">
                              Always enabled
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleToggleAccess(u)}
                              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer ${
                                u.canViewTelemetry
                                  ? 'bg-[#141415] hover:bg-red-500/10 border-white/[0.08] hover:border-red-500/25 text-[#a1a1a6] hover:text-red-400'
                                  : 'bg-[#232325] hover:bg-emerald-500/10 border-white/[0.16] hover:border-emerald-500/25 text-[#ededed] hover:text-emerald-400'
                              }`}
                            >
                              {busy
                                ? 'Saving'
                                : u.canViewTelemetry
                                  ? 'Revoke view'
                                  : 'Allow view'}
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
