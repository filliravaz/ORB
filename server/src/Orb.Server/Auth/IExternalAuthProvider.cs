using Orb.Server.Data.Entities;

namespace Orb.Server.Auth;

/// <param name="ProviderSubjectId">
/// On a rejection: set only when the provider confirmed that this account no longer qualifies,
/// so its existing access is revoked. Empty when the check itself failed.
/// </param>
public sealed record ExternalUserVerificationResult(
    bool IsAllowed,
    string Provider,
    string ProviderSubjectId,
    string Callsign,
    string? Username,
    string? AvatarUrl,
    UserRole Role,
    string? RejectionReason = null);

/// <summary>
/// Abstraction over external OAuth2 / OIDC login and role verification.
/// Currently implemented for Discord; can be swapped or extended for another OAuth system later.
/// </summary>
public interface IExternalAuthProvider
{
    string ProviderName { get; }

    string BuildAuthorizationUrl(string state);

    Task<ExternalUserVerificationResult> ExchangeAndVerifyAsync(
        string code,
        CancellationToken cancellationToken = default);
}
