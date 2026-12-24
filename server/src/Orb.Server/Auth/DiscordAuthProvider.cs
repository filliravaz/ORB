using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;
using Orb.Server.Configuration;
using Orb.Server.Data.Entities;

namespace Orb.Server.Auth;

public sealed class DiscordAuthProvider(
    HttpClient httpClient,
    IOptions<AuthOptions> authOptions,
    ILogger<DiscordAuthProvider> logger) : IExternalAuthProvider
{
    private const string AuthorizeBase = "https://discord.com/api/oauth2/authorize";
    private const string TokenUrl = "https://discord.com/api/oauth2/token";
    private const string ApiBase = "https://discord.com/api/v10";

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public string ProviderName => "Discord";

    public string BuildAuthorizationUrl(string state)
    {
        var discord = authOptions.Value.Discord;
        var scopes = string.IsNullOrWhiteSpace(discord.GuildId)
            ? "identify"
            : "identify guilds.members.read";

        var query = new Dictionary<string, string?>
        {
            ["client_id"] = discord.ClientId,
            ["redirect_uri"] = discord.RedirectUri,
            ["response_type"] = "code",
            ["scope"] = scopes,
            ["state"] = state
        };

        var qs = string.Join("&", query.Select(kv =>
            $"{Uri.EscapeDataString(kv.Key)}={Uri.EscapeDataString(kv.Value ?? string.Empty)}"));
        return $"{AuthorizeBase}?{qs}";
    }

    public async Task<ExternalUserVerificationResult> ExchangeAndVerifyAsync(
        string code,
        CancellationToken cancellationToken = default)
    {
        var discord = authOptions.Value.Discord;
        if (string.IsNullOrWhiteSpace(discord.ClientId) || string.IsNullOrWhiteSpace(discord.ClientSecret))
        {
            return Rejected("Discord OAuth2 credentials are not configured.");
        }

        using var tokenContent = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["client_id"] = discord.ClientId,
            ["client_secret"] = discord.ClientSecret,
            ["grant_type"] = "authorization_code",
            ["code"] = code,
            ["redirect_uri"] = discord.RedirectUri
        });

        using var tokenResp = await httpClient.PostAsync(TokenUrl, tokenContent, cancellationToken);
        if (!tokenResp.IsSuccessStatusCode)
        {
            logger.LogWarning("Discord token exchange failed with status {Status}", tokenResp.StatusCode);
            return Rejected("Discord OAuth token exchange failed.");
        }

        var tokenPayload = await tokenResp.Content.ReadFromJsonAsync<DiscordTokenResponse>(JsonOptions, cancellationToken);
        if (tokenPayload is null || string.IsNullOrWhiteSpace(tokenPayload.AccessToken))
        {
            return Rejected("Invalid Discord token response.");
        }

        var (user, _) = await GetAsync<DiscordUser>($"{ApiBase}/users/@me", tokenPayload.AccessToken, cancellationToken);
        if (user is null || string.IsNullOrWhiteSpace(user.Id))
        {
            return Rejected("Could not fetch Discord user profile.");
        }

        var callsign = !string.IsNullOrWhiteSpace(user.GlobalName) ? user.GlobalName : user.Username;
        var avatarUrl = !string.IsNullOrWhiteSpace(user.Avatar)
            ? $"https://cdn.discordapp.com/avatars/{user.Id}/{user.Avatar}.png"
            : null;

        // If no GuildId is configured, allow any authenticated Discord user as Member (useful in staging).
        if (string.IsNullOrWhiteSpace(discord.GuildId))
        {
            return new ExternalUserVerificationResult(
                IsAllowed: true,
                Provider: ProviderName,
                ProviderSubjectId: user.Id,
                Callsign: callsign,
                Username: user.Username,
                AvatarUrl: avatarUrl,
                Role: UserRole.Member);
        }

        var (member, memberStatus) = await GetAsync<DiscordGuildMember>(
            $"{ApiBase}/users/@me/guilds/{Uri.EscapeDataString(discord.GuildId)}/member",
            tokenPayload.AccessToken,
            cancellationToken);

        if (member is null)
        {
            // Only a 404 proves the user left; an outage or rate limit must not revoke anyone.
            return memberStatus == HttpStatusCode.NotFound
                ? Rejected("User is not a member of the required Discord server.", user.Id)
                : Rejected("Could not check Discord server membership. Try again later.");
        }

        if (!string.IsNullOrWhiteSpace(member.Nick))
        {
            callsign = member.Nick;
        }

        var roles = member.Roles ?? [];
        var isAdmin = !string.IsNullOrWhiteSpace(discord.AdminRoleId) && roles.Contains(discord.AdminRoleId);
        var isVerified = isAdmin
            || string.IsNullOrWhiteSpace(discord.VerifiedRoleId)
            || roles.Contains(discord.VerifiedRoleId);

        if (!isVerified)
        {
            return Rejected("User does not hold the required Discord verification role.", user.Id);
        }

        return new ExternalUserVerificationResult(
            IsAllowed: true,
            Provider: ProviderName,
            ProviderSubjectId: user.Id,
            Callsign: callsign,
            Username: user.Username,
            AvatarUrl: avatarUrl,
            Role: isAdmin ? UserRole.Admin : UserRole.Member);
    }

    private async Task<(T? Value, HttpStatusCode Status)> GetAsync<T>(string url, string accessToken, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        using var resp = await httpClient.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode)
        {
            logger.LogWarning("Discord GET {Url} returned {Status}", url, resp.StatusCode);
            return (default, resp.StatusCode);
        }
        return (await resp.Content.ReadFromJsonAsync<T>(JsonOptions, ct), resp.StatusCode);
    }

    private ExternalUserVerificationResult Rejected(string reason, string subjectId = "") =>
        new(false, ProviderName, subjectId, string.Empty, null, null, UserRole.Member, reason);

    private sealed class DiscordTokenResponse
    {
        [JsonPropertyName("access_token")]
        public string AccessToken { get; set; } = string.Empty;
    }

    private sealed class DiscordUser
    {
        [JsonPropertyName("id")]
        public string Id { get; set; } = string.Empty;

        [JsonPropertyName("username")]
        public string Username { get; set; } = string.Empty;

        [JsonPropertyName("global_name")]
        public string? GlobalName { get; set; }

        [JsonPropertyName("avatar")]
        public string? Avatar { get; set; }
    }

    private sealed class DiscordGuildMember
    {
        [JsonPropertyName("nick")]
        public string? Nick { get; set; }

        [JsonPropertyName("roles")]
        public string[]? Roles { get; set; }
    }
}
