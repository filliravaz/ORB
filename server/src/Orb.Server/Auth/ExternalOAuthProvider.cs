using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;
using Orb.Server.Configuration;
using Orb.Server.Data.Entities;

namespace Orb.Server.Auth;

/// <summary>
/// Generic OAuth2 / OIDC authentication provider configured via Auth:External:* environment variables.
/// Works with Keycloak, Authentik, Authelia, Google, GitHub, and other standard OAuth2 authorization code servers.
/// </summary>
public sealed class ExternalOAuthProvider(
    HttpClient httpClient,
    IOptions<AuthOptions> authOptions,
    ILogger<ExternalOAuthProvider> logger) : IExternalAuthProvider
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public string ProviderName =>
        string.IsNullOrWhiteSpace(authOptions.Value.External.ProviderKey)
            ? "External"
            : authOptions.Value.External.ProviderKey.Trim();

    public string BuildAuthorizationUrl(string state)
    {
        var ext = authOptions.Value.External;
        var query = new Dictionary<string, string?>
        {
            ["client_id"] = ext.ClientId,
            ["redirect_uri"] = ext.RedirectUri,
            ["response_type"] = "code",
            ["scope"] = string.IsNullOrWhiteSpace(ext.Scopes) ? "openid profile email" : ext.Scopes,
            ["state"] = state
        };

        var qs = string.Join("&", query.Select(kv =>
            $"{Uri.EscapeDataString(kv.Key)}={Uri.EscapeDataString(kv.Value ?? string.Empty)}"));
        var sep = ext.AuthorizeUrl.Contains('?') ? "&" : "?";
        return $"{ext.AuthorizeUrl}{sep}{qs}";
    }

    public async Task<ExternalUserVerificationResult> ExchangeAndVerifyAsync(
        string code,
        CancellationToken cancellationToken = default)
    {
        var ext = authOptions.Value.External;
        if (string.IsNullOrWhiteSpace(ext.AuthorizeUrl)
            || string.IsNullOrWhiteSpace(ext.TokenUrl)
            || string.IsNullOrWhiteSpace(ext.UserInfoUrl)
            || string.IsNullOrWhiteSpace(ext.ClientId)
            || string.IsNullOrWhiteSpace(ext.ClientSecret))
        {
            return Rejected("External OAuth2 provider is not fully configured.");
        }

        using var tokenReq = new HttpRequestMessage(HttpMethod.Post, ext.TokenUrl)
        {
            Content = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["client_id"] = ext.ClientId,
                ["client_secret"] = ext.ClientSecret,
                ["grant_type"] = "authorization_code",
                ["code"] = code,
                ["redirect_uri"] = ext.RedirectUri
            })
        };
        tokenReq.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        using var tokenResp = await httpClient.SendAsync(tokenReq, cancellationToken);
        if (!tokenResp.IsSuccessStatusCode)
        {
            logger.LogWarning("External OAuth token exchange failed with status {Status}", tokenResp.StatusCode);
            return Rejected("External OAuth token exchange failed.");
        }

        var tokenPayload = await tokenResp.Content.ReadFromJsonAsync<OAuthTokenResponse>(JsonOptions, cancellationToken);
        if (tokenPayload is null || string.IsNullOrWhiteSpace(tokenPayload.AccessToken))
        {
            return Rejected("Invalid external OAuth token response.");
        }

        using var userReq = new HttpRequestMessage(HttpMethod.Get, ext.UserInfoUrl);
        userReq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", tokenPayload.AccessToken);
        userReq.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        userReq.Headers.UserAgent.ParseAdd("ORB-Server/1.0");

        using var userResp = await httpClient.SendAsync(userReq, cancellationToken);
        if (!userResp.IsSuccessStatusCode)
        {
            logger.LogWarning("External OAuth userinfo GET {Url} returned {Status}", ext.UserInfoUrl, userResp.StatusCode);
            return Rejected("Could not fetch external OAuth user profile.");
        }

        using var doc = await JsonDocument.ParseAsync(
            await userResp.Content.ReadAsStreamAsync(cancellationToken),
            cancellationToken: cancellationToken);
        var root = doc.RootElement;

        var subjectId = GetStringClaim(root, ext.SubjectClaim, "sub", "id");
        if (string.IsNullOrWhiteSpace(subjectId))
        {
            return Rejected("External OAuth user profile is missing a subject identifier.");
        }

        var username = GetStringClaim(root, ext.UsernameClaim, "preferred_username", "login", "username", "email");
        var callsign = GetStringClaim(root, ext.CallsignClaim, "preferred_username", "name", "login", "username", "email")
            ?? username
            ?? subjectId;
        var avatarUrl = GetStringClaim(root, ext.AvatarClaim, "picture", "avatar_url");

        var roles = GetRolesClaim(root, ext.RolesClaim);
        var isAdmin = !string.IsNullOrWhiteSpace(ext.AdminRoleValue)
            && roles.Contains(ext.AdminRoleValue, StringComparer.OrdinalIgnoreCase);
        var isVerified = isAdmin
            || string.IsNullOrWhiteSpace(ext.VerifiedRoleValue)
            || roles.Contains(ext.VerifiedRoleValue, StringComparer.OrdinalIgnoreCase);

        if (!isVerified)
        {
            return Rejected($"User does not hold the required role for {ext.Name}.", subjectId);
        }

        return new ExternalUserVerificationResult(
            IsAllowed: true,
            Provider: ProviderName,
            ProviderSubjectId: subjectId,
            Callsign: callsign,
            Username: username,
            AvatarUrl: avatarUrl,
            Role: isAdmin ? UserRole.Admin : UserRole.Member);
    }

    private static string? GetStringClaim(JsonElement root, params string[] keys)
    {
        foreach (var key in keys)
        {
            if (string.IsNullOrWhiteSpace(key)) continue;
            if (!TryGetProperty(root, key, out var value)) continue;

            if (value.ValueKind == JsonValueKind.String)
            {
                var str = value.GetString();
                if (!string.IsNullOrWhiteSpace(str)) return str;
            }
            else if (value.ValueKind == JsonValueKind.Number)
            {
                return value.GetRawText();
            }
        }
        return null;
    }

    private static string[] GetRolesClaim(JsonElement root, string claimKey)
    {
        if (string.IsNullOrWhiteSpace(claimKey) || !TryGetProperty(root, claimKey, out var value))
        {
            return [];
        }

        if (value.ValueKind == JsonValueKind.Array)
        {
            var list = new List<string>();
            foreach (var item in value.EnumerateArray())
            {
                if (item.ValueKind == JsonValueKind.String)
                {
                    var s = item.GetString();
                    if (!string.IsNullOrWhiteSpace(s)) list.Add(s);
                }
            }
            return list.ToArray();
        }

        if (value.ValueKind == JsonValueKind.String)
        {
            var s = value.GetString();
            if (!string.IsNullOrWhiteSpace(s))
            {
                return s.Split([',', ' '], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            }
        }

        return [];
    }

    private static bool TryGetProperty(JsonElement root, string path, out JsonElement result)
    {
        result = root;
        foreach (var segment in path.Split('.', StringSplitOptions.RemoveEmptyEntries))
        {
            if (result.ValueKind != JsonValueKind.Object || !result.TryGetProperty(segment, out var next))
            {
                return false;
            }
            result = next;
        }
        return true;
    }

    private ExternalUserVerificationResult Rejected(string reason, string subjectId = "") =>
        new(false, ProviderName, subjectId, string.Empty, null, null, UserRole.Member, reason);

    private sealed class OAuthTokenResponse
    {
        [JsonPropertyName("access_token")]
        public string AccessToken { get; set; } = string.Empty;
    }
}
