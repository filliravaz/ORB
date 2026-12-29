import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Shield,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { getLegalInfo, updateLegalInfo, type LegalInfoDto } from '../../api/legal';
import {
  deleteUser,
  listUsers,
  revokeUserAccess,
  setUserMuted,
  setUserRole,
  setUserTelemetryAccess,
  updateUserCallsign,
} from '../../api/users';
import { useAuthStore } from '../../store/authStore';
import type { AdminUserDto } from '../../types/telemetry';
import { PilotProfileForm } from './PilotProfileForm';

type AccessFilter = 'all' | 'allowed' | 'tokens_only' | 'admins';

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
  const checkAuth = useAuthStore((s) => s.checkAuth);
  const [users, setUsers] = useState<AdminUserDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingCallsign, setEditingCallsign] = useState('');
  const [profileId, setProfileId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [accessFilter, setAccessFilter] = useState<AccessFilter>('all');

  // Data controller & privacy contact settings (shown on Privacy Policy / Terms)
  const [legalForm, setLegalForm] = useState<LegalInfoDto>({
    dataControllerName: '',
    dataControllerContact: '',
    deletionRequestUrl: '',
    retentionSummary: '',
    dataLocation: '',
    supervisoryAuthority: '',
  });
  const [legalSaving, setLegalSaving] = useState(false);
  const [legalFeedback, setLegalFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    getLegalInfo()
      .then((info) => {
        if (!cancelled) setLegalForm(info);
      })
      .catch(() => {
        // Keep form empty if endpoint is unavailable
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSaveLegal = async () => {
    setLegalSaving(true);
    setLegalFeedback(null);
    try {
      const saved = await updateLegalInfo(legalForm);
      setLegalForm(saved);
      setLegalFeedback({
        type: 'ok',
        text: 'Saved. Privacy Policy and Terms now display this contact info.',
      });
    } catch (err) {
      setLegalFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to save privacy contact settings',
      });
    } finally {
      setLegalSaving(false);
    }
  };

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

  const handleToggleMute = async (user: AdminUserDto) => {
    setUpdatingId(user.id);
    setError(null);
    try {
      const updated = await setUserMuted(user.id, !user.isMuted);
      setUsers((prev) =>
        prev.map((u) => (u.id === updated.id ? updated : u)),
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update mute status',
      );
    } finally {
      setUpdatingId(null);
    }
  };

  const handleToggleAdmin = async (user: AdminUserDto) => {
    const nextRole = user.role === 'Admin' ? 'Member' : 'Admin';
    setUpdatingId(user.id);
    setError(null);
    try {
      const updated = await setUserRole(user.id, nextRole);
      setUsers((prev) =>
        prev.map((u) => (u.id === updated.id ? updated : u)),
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update admin role',
      );
    } finally {
      setUpdatingId(null);
    }
  };

  const handleRevokeAccess = async (user: AdminUserDto) => {
    if (
      !window.confirm(
        `Revoke all access of ${user.callsign}? They are signed out everywhere and their client tokens stop working. To keep them out, also remove their role at the sign-in provider, or they can sign in again.`,
      )
    ) {
      return;
    }
    setUpdatingId(user.id);
    setError(null);
    try {
      const updated = await revokeUserAccess(user.id);
      setUsers((prev) =>
        prev.map((u) => (u.id === updated.id ? updated : u)),
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to revoke access',
      );
    } finally {
      setUpdatingId(null);
    }
  };

  const handleDeleteUser = async (user: AdminUserDto) => {
    if (
      !window.confirm(
        `Permanently delete the account of ${user.callsign}? This removes the account, its client tokens and its telemetry profile, and cannot be undone. Existing recordings are not changed. To keep them out, also remove their role at the sign-in provider, or signing in again creates a new account.`,
      )
    ) {
      return;
    }
    setUpdatingId(user.id);
    setError(null);
    try {
      await deleteUser(user.id);
      setUsers((prev) => prev.filter((u) => u.id !== user.id));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to delete account',
      );
    } finally {
      setUpdatingId(null);
    }
  };

  const startEditCallsign = (user: AdminUserDto) => {
    setEditingId(user.id);
    setEditingCallsign(user.callsign);
    setError(null);
  };

  const cancelEditCallsign = () => {
    setEditingId(null);
    setEditingCallsign('');
  };

  const saveEditCallsign = async (user: AdminUserDto) => {
    const trimmed = editingCallsign.trim();
    if (!trimmed) {
      setError('Callsign cannot be empty.');
      return;
    }
    if (trimmed === user.callsign) {
      cancelEditCallsign();
      return;
    }

    setUpdatingId(user.id);
    setError(null);
    try {
      const updated = await updateUserCallsign(user.id, trimmed);
      setUsers((prev) =>
        prev.map((u) => (u.id === updated.id ? updated : u)),
      );
      if (currentUser?.id === updated.id) {
        void checkAuth();
      }
      cancelEditCallsign();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update callsign',
      );
    } finally {
      setUpdatingId(null);
    }
  };

  const metrics = useMemo(() => {
    let admins = 0;
    let allowed = 0;
    let totalTokens = 0;
    for (const u of users) {
      if (u.role === 'Admin') {
        admins += 1;
        allowed += 1;
      } else if (u.canViewTelemetry) {
        allowed += 1;
      }
      totalTokens += u.activeTokenCount;
    }
    return { total: users.length, admins, allowed, totalTokens };
  }, [users]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      const isAdmin = u.role === 'Admin';
      const hasAccess = isAdmin || u.canViewTelemetry;
      if (accessFilter === 'admins' && !isAdmin) return false;
      if (accessFilter === 'allowed' && !hasAccess) return false;
      if (accessFilter === 'tokens_only' && hasAccess) return false;
      if (!q) return true;
      return u.callsign.toLowerCase().includes(q);
    });
  }, [users, search, accessFilter]);

  return (
    <main className="flex-1 min-h-0 overflow-y-auto tactical-grid-bg p-4 sm:p-6">
      <div className="max-w-5xl mx-auto space-y-4">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-[#f1f5f9]">
              Users &amp; access
            </h1>
            <p className="text-xs text-[#94a3b8] mt-0.5">
              Members default to token-only access unless explicitly granted
              live telemetry view.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#12141a] hover:bg-[#171a22] border border-white/[0.09] hover:border-white/[0.16] px-3.5 py-2 text-xs font-medium text-[#f1f5f9] transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-[#94a3b8] ${
                loading ? 'animate-spin' : ''
              }`}
              strokeWidth={1.75}
            />
            Refresh
          </button>
        </div>

        {/* At-a-Glance Summary KPI Row */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[
            {
              label: 'Total users',
              value: metrics.total,
              icon: Users,
              tone: 'text-[#f1f5f9]',
            },
            {
              label: 'Admins',
              value: metrics.admins,
              icon: ShieldCheck,
              tone: 'text-sky-300',
            },
            {
              label: 'Telemetry access',
              value: metrics.allowed,
              icon: Eye,
              tone: 'text-emerald-300',
            },
            {
              label: 'Active tokens',
              value: metrics.totalTokens,
              icon: KeyRound,
              tone: 'text-[#f1f5f9]',
            },
          ].map((stat) => {
            const Icon = stat.icon;
            return (
              <div
                key={stat.label}
                className="glass-panel rounded-xl px-4 py-3 flex items-center justify-between gap-2"
              >
                <div>
                  <div className="text-[11px] font-medium text-[#94a3b8]">
                    {stat.label}
                  </div>
                  <div
                    className={`text-xl font-semibold mono-telemetry mt-0.5 ${stat.tone}`}
                  >
                    {stat.value}
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-[#0e1015] border border-white/[0.07] text-[#64748b]">
                  <Icon className="w-4 h-4" strokeWidth={1.6} />
                </div>
              </div>
            );
          })}
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-lg bg-red-500/10 border border-red-500/25 px-4 py-2.5 text-xs text-red-200">
            <AlertCircle
              className="w-4 h-4 text-red-400 shrink-0"
              strokeWidth={1.75}
            />
            <span>{error}</span>
          </div>
        )}

        {/* Filter & Table Card */}
        <div className="glass-panel rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-white/[0.075] bg-[#0e1015]/60 flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-48 max-w-xs">
              <Search className="w-3.5 h-3.5 text-[#64748b] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search callsign…"
                className="w-full rounded-lg bg-[#12141a] border border-white/[0.08] focus:border-sky-400/50 pl-8 pr-3 py-1.5 text-xs text-[#f1f5f9] placeholder:text-[#64748b]"
              />
            </div>

            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#12141a] border border-white/[0.08]">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'allowed', label: 'Allowed' },
                  { id: 'tokens_only', label: 'Tokens only' },
                  { id: 'admins', label: 'Admins' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={accessFilter === opt.id}
                  onClick={() => setAccessFilter(opt.id)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                    accessFilter === opt.id
                      ? 'bg-sky-500/15 text-sky-300 border border-sky-400/25'
                      : 'text-[#94a3b8] hover:text-[#f1f5f9] border border-transparent'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {loading && users.length === 0 ? (
            <div className="py-12 text-center text-xs text-[#64748b]">
              Loading users…
            </div>
          ) : filteredUsers.length === 0 ? (
            <div className="py-12 text-center text-xs text-[#64748b]">
              {users.length === 0
                ? 'No users found.'
                : 'No users match the current search or filter.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0e1015] border-b border-white/[0.075] text-[11px] text-[#64748b] uppercase tracking-wider">
                  <tr>
                    <th className="px-4 py-3 font-medium">User</th>
                    <th className="px-4 py-3 font-medium">Role</th>
                    <th className="px-4 py-3 font-medium">Tokens</th>
                    <th className="px-4 py-3 font-medium">Last login</th>
                    <th className="px-4 py-3 font-medium">Access</th>
                    <th className="px-4 py-3 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {filteredUsers.map((u) => {
                    const isAdmin = u.role === 'Admin';
                    const hasAccess = isAdmin || u.canViewTelemetry;
                    const busy = updatingId === u.id;
                    const isSelf = currentUser?.id === u.id;

                    return (
                      <Fragment key={u.id}>
                        <tr className="hover:bg-white/[0.025] transition-colors">
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-3">
                              {u.avatarUrl ? (
                                <img
                                  src={u.avatarUrl}
                                  alt={u.callsign}
                                  className="w-8 h-8 rounded-full border border-white/[0.12] object-cover"
                                />
                              ) : (
                                <div className="w-8 h-8 rounded-full bg-[#171a22] border border-white/[0.12] flex items-center justify-center text-xs font-semibold text-[#f1f5f9]">
                                  {u.callsign.slice(0, 1).toUpperCase()}
                                </div>
                              )}
                              <div className="min-w-0">
                                {editingId === u.id ? (
                                  <div className="flex items-center gap-1.5">
                                    <input
                                      type="text"
                                      value={editingCallsign}
                                      onChange={(e) =>
                                        setEditingCallsign(e.target.value)
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          void saveEditCallsign(u);
                                        } else if (e.key === 'Escape') {
                                          cancelEditCallsign();
                                        }
                                      }}
                                      maxLength={64}
                                      autoFocus
                                      disabled={busy}
                                      aria-label={`Edit username for ${u.callsign}`}
                                      className="w-40 rounded-md bg-[#0e1015] border border-sky-400/50 px-2 py-0.5 text-xs text-[#f1f5f9] focus:outline-none"
                                    />
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void saveEditCallsign(u)}
                                      title="Save username"
                                      aria-label="Save username"
                                      className="p-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 transition-colors cursor-pointer disabled:opacity-50"
                                    >
                                      <Check className="w-3 h-3" strokeWidth={2} />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={cancelEditCallsign}
                                      title="Cancel"
                                      aria-label="Cancel edit"
                                      className="p-1 rounded bg-[#171a22] hover:bg-white/[0.08] border border-white/[0.1] text-[#94a3b8] hover:text-[#f1f5f9] transition-colors cursor-pointer disabled:opacity-50"
                                    >
                                      <X className="w-3 h-3" strokeWidth={2} />
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-1.5 font-medium text-[#f1f5f9] truncate">
                                    <span className="truncate">{u.callsign}</span>
                                    {isSelf && (
                                      <span className="text-[11px] text-[#64748b] font-normal">
                                        (you)
                                      </span>
                                    )}
                                    {u.isSsoAdmin && (
                                      <span className="px-1.5 py-px rounded bg-sky-500/15 border border-sky-400/35 text-[10px] font-medium text-sky-300">
                                        SSO Admin
                                      </span>
                                    )}
                                    {u.isMuted && (
                                      <span className="px-1.5 py-px rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-medium text-amber-300">
                                        Muted
                                      </span>
                                    )}
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => startEditCallsign(u)}
                                      title="Edit username"
                                      aria-label={`Edit username for ${u.callsign}`}
                                      className="p-1 rounded text-[#64748b] hover:text-sky-300 hover:bg-white/[0.06] transition-colors cursor-pointer disabled:opacity-50"
                                    >
                                      <Pencil className="w-3 h-3" strokeWidth={1.75} />
                                    </button>
                                  </div>
                                )}
                                <div className="text-[11px] mono-telemetry text-[#64748b]">
                                  Joined {formatTimestamp(u.createdAt)}
                                </div>
                              </div>
                            </div>
                          </td>

                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-medium ${
                                isAdmin
                                  ? 'bg-sky-500/12 text-sky-300 border-sky-400/25'
                                  : 'bg-[#171a22] text-[#94a3b8] border-white/[0.08]'
                              }`}
                            >
                              <ShieldCheck
                                className="w-3 h-3"
                                strokeWidth={1.75}
                              />
                              {u.role}
                            </span>
                          </td>

                          <td className="px-4 py-3 mono-telemetry text-[#f1f5f9]">
                            <span className="inline-flex items-center gap-1.5">
                              <KeyRound
                                className="w-3.5 h-3.5 text-[#64748b]"
                                strokeWidth={1.6}
                              />
                              {u.activeTokenCount}
                            </span>
                          </td>

                          <td className="px-4 py-3 mono-telemetry text-[#94a3b8]">
                            {formatTimestamp(u.lastLoginAt)}
                          </td>

                          <td className="px-4 py-3">
                            {hasAccess ? (
                              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-300 border border-emerald-500/25 text-[11px] font-medium">
                                <Eye className="w-3 h-3" strokeWidth={1.75} />
                                {isAdmin ? 'Admin' : 'Allowed'}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#0e1015] text-[#64748b] border border-white/[0.08] text-[11px] font-medium">
                                <EyeOff className="w-3 h-3" strokeWidth={1.6} />
                                Tokens only
                              </span>
                            )}
                          </td>

                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              id={`profile-toggle-${u.id}`}
                              aria-expanded={profileId === u.id}
                              aria-label={`Telemetry profile of ${u.callsign}`}
                              onClick={() =>
                                setProfileId(profileId === u.id ? null : u.id)
                              }
                              className="mr-2 inline-flex items-center rounded-lg border border-white/[0.08] bg-[#0e1015] hover:bg-white/[0.06] px-3 py-1.5 text-[11px] font-medium text-[#94a3b8] hover:text-[#f1f5f9] transition-colors cursor-pointer"
                            >
                              Profile
                            </button>
                            {isAdmin ? (
                              <span className="text-[11px] text-[#64748b]">
                                Always enabled
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleToggleAccess(u)}
                                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer ${
                                  u.canViewTelemetry
                                    ? 'bg-[#0e1015] hover:bg-red-500/12 border-white/[0.08] hover:border-red-500/30 text-[#94a3b8] hover:text-red-300'
                                    : 'bg-[#171a22] hover:bg-emerald-500/15 border-white/[0.12] hover:border-emerald-500/30 text-[#f1f5f9] hover:text-emerald-300'
                                }`}
                              >
                                {busy
                                  ? 'Saving…'
                                  : u.canViewTelemetry
                                    ? 'Revoke view'
                                    : 'Allow view'}
                              </button>
                            )}
                            {currentUser?.canManageAdmins && !isSelf && !u.isSsoAdmin && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleToggleAdmin(u)}
                                className={`ml-2 inline-flex items-center rounded-lg border px-3 py-1.5 text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer ${
                                  isAdmin
                                    ? 'bg-[#0e1015] hover:bg-red-500/12 border-white/[0.08] hover:border-red-500/30 text-[#94a3b8] hover:text-red-300'
                                    : 'bg-sky-500/15 hover:bg-sky-500/25 border-sky-400/35 text-sky-200'
                                }`}
                              >
                                {isAdmin ? 'Remove admin' : 'Make admin'}
                              </button>
                            )}
                            {!isSelf && !u.isSsoAdmin && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleToggleMute(u)}
                                title="Block this user from sending fleet messages on web and client"
                                className={`ml-2 inline-flex items-center rounded-lg border px-3 py-1.5 text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer ${
                                  u.isMuted
                                    ? 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/35 text-amber-200'
                                    : 'bg-[#0e1015] hover:bg-amber-500/12 border-white/[0.08] hover:border-amber-500/30 text-[#94a3b8] hover:text-amber-300'
                                }`}
                              >
                                {u.isMuted ? 'Unmute' : 'Mute'}
                              </button>
                            )}
                            {!isSelf && !u.isSsoAdmin && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleRevokeAccess(u)}
                                title="Sign out everywhere and cancel client tokens"
                                className="ml-2 inline-flex items-center rounded-lg border border-red-500/30 bg-[#0e1015] hover:bg-red-500/12 px-3 py-1.5 text-[11px] font-medium text-red-300 transition-colors disabled:opacity-50 cursor-pointer"
                              >
                                Revoke access
                              </button>
                            )}
                            {!isSelf && !u.isSsoAdmin && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleDeleteUser(u)}
                                title="Permanently delete the account, its tokens and its profile"
                                className="ml-2 inline-flex items-center rounded-lg border border-red-500/30 bg-[#0e1015] hover:bg-red-500/12 px-3 py-1.5 text-[11px] font-medium text-red-300 transition-colors disabled:opacity-50 cursor-pointer"
                              >
                                Delete account
                              </button>
                            )}
                          </td>
                        </tr>
                        {profileId === u.id && (
                          <tr>
                            <td colSpan={6} className="px-4 py-3 bg-[#0e1015]/60">
                              <PilotProfileForm
                                user={u}
                                onClose={() => {
                                  setProfileId(null);
                                  document
                                    .getElementById(`profile-toggle-${u.id}`)
                                    ?.focus();
                                }}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Data Controller & Privacy Contact Card */}
        <section className="glass-panel rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="p-2 rounded-lg bg-[#0e1015] border border-white/[0.08] text-sky-400 shrink-0">
                <Shield className="w-4 h-4" strokeWidth={1.75} />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[#f1f5f9]">
                  Data controller &amp; deletion contact
                </h2>
                <p className="text-xs text-[#94a3b8] mt-0.5">
                  Shown publicly on the{' '}
                  <a
                    href="#/privacy"
                    className="text-sky-400 hover:text-sky-300 underline-offset-2 hover:underline"
                  >
                    Privacy Policy
                  </a>{' '}
                  so users know who holds their data and how to request
                  deletion.
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={legalSaving}
              onClick={() => void handleSaveLegal()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 px-3.5 py-1.5 text-xs font-medium text-[#0c0d10] transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" strokeWidth={2} />
              {legalSaving ? 'Saving…' : 'Save contact'}
            </button>
          </div>

          {legalFeedback && (
            <div
              className={`rounded-lg px-3.5 py-2 text-xs border ${
                legalFeedback.type === 'ok'
                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                  : 'bg-red-500/10 border-red-500/25 text-red-200'
              }`}
            >
              {legalFeedback.text}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#94a3b8] block">
                Data controller / organization
              </span>
              <input
                type="text"
                value={legalForm.dataControllerName}
                onChange={(e) =>
                  setLegalForm((prev) => ({
                    ...prev,
                    dataControllerName: e.target.value,
                  }))
                }
                maxLength={120}
                placeholder="e.g. Vanguard Org / Admin Name"
                className="w-full rounded-lg bg-[#0e1015] border border-white/[0.09] focus:border-sky-400/55 px-3 py-2 text-xs text-[#f1f5f9] placeholder:text-[#64748b]"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#94a3b8] block">
                Contact for deletion requests
              </span>
              <input
                type="text"
                value={legalForm.dataControllerContact}
                onChange={(e) =>
                  setLegalForm((prev) => ({
                    ...prev,
                    dataControllerContact: e.target.value,
                  }))
                }
                maxLength={200}
                placeholder="e.g. privacy@example.com or Discord @admin"
                className="w-full rounded-lg bg-[#0e1015] border border-white/[0.09] focus:border-sky-400/55 px-3 py-2 text-xs text-[#f1f5f9] placeholder:text-[#64748b]"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#94a3b8] block">
                Deletion request URL (optional)
              </span>
              <input
                type="text"
                value={legalForm.deletionRequestUrl}
                onChange={(e) =>
                  setLegalForm((prev) => ({
                    ...prev,
                    deletionRequestUrl: e.target.value,
                  }))
                }
                maxLength={300}
                placeholder="e.g. mailto:privacy@example.com or https://..."
                className="w-full rounded-lg bg-[#0e1015] border border-white/[0.09] focus:border-sky-400/55 px-3 py-2 text-xs text-[#f1f5f9] placeholder:text-[#64748b]"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#94a3b8] block">
                Hosting location / region (optional)
              </span>
              <input
                type="text"
                value={legalForm.dataLocation}
                onChange={(e) =>
                  setLegalForm((prev) => ({
                    ...prev,
                    dataLocation: e.target.value,
                  }))
                }
                maxLength={200}
                placeholder="e.g. EU — Germany (self-hosted)"
                className="w-full rounded-lg bg-[#0e1015] border border-white/[0.09] focus:border-sky-400/55 px-3 py-2 text-xs text-[#f1f5f9] placeholder:text-[#64748b]"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#94a3b8] block">
                Supervisory authority (optional, GDPR Art. 77)
              </span>
              <input
                type="text"
                value={legalForm.supervisoryAuthority}
                onChange={(e) =>
                  setLegalForm((prev) => ({
                    ...prev,
                    supervisoryAuthority: e.target.value,
                  }))
                }
                maxLength={200}
                placeholder="e.g. Garante (IT) / BfDI (DE)"
                className="w-full rounded-lg bg-[#0e1015] border border-white/[0.09] focus:border-sky-400/55 px-3 py-2 text-xs text-[#f1f5f9] placeholder:text-[#64748b]"
              />
            </label>

            <label className="space-y-1 md:col-span-2">
              <span className="text-[11px] font-medium text-[#94a3b8] block">
                Retention note (optional)
              </span>
              <input
                type="text"
                value={legalForm.retentionSummary}
                onChange={(e) =>
                  setLegalForm((prev) => ({
                    ...prev,
                    retentionSummary: e.target.value,
                  }))
                }
                maxLength={500}
                placeholder="e.g. Recordings purged after 30 days"
                className="w-full rounded-lg bg-[#0e1015] border border-white/[0.09] focus:border-sky-400/55 px-3 py-2 text-xs text-[#f1f5f9] placeholder:text-[#64748b]"
              />
            </label>
          </div>
        </section>
      </div>
    </main>
  );
}
