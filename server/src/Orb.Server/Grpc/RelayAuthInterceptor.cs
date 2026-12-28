using Grpc.Core;
using Grpc.Core.Interceptors;
using Orb.Server.Auth;

namespace Orb.Server.Grpc;

public sealed class RelayAuthInterceptor(
    ITokenService tokenService,
    ILogger<RelayAuthInterceptor> logger) : Interceptor
{
    public const string ValidatedTokenKey = "orb.validated_token";

    public override async Task DuplexStreamingServerHandler<TRequest, TResponse>(
        IAsyncStreamReader<TRequest> requestStream,
        IServerStreamWriter<TResponse> responseStream,
        ServerCallContext context,
        DuplexStreamingServerMethod<TRequest, TResponse> continuation)
    {
        var validated = await AuthenticateAsync(context);
        context.UserState[ValidatedTokenKey] = validated;
        await continuation(requestStream, responseStream, context);
    }

    public override async Task<TResponse> UnaryServerHandler<TRequest, TResponse>(
        TRequest request,
        ServerCallContext context,
        UnaryServerMethod<TRequest, TResponse> continuation)
    {
        var validated = await AuthenticateAsync(context);
        context.UserState[ValidatedTokenKey] = validated;
        return await continuation(request, context);
    }

    private async Task<ValidatedRelayToken> AuthenticateAsync(ServerCallContext context)
    {
        var authHeader = context.RequestHeaders.GetValue("authorization");
        if (string.IsNullOrWhiteSpace(authHeader)
            || !authHeader.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
        {
            logger.LogWarning("Rejected gRPC call {Method} from {Peer}: missing Bearer token", context.Method, context.Peer);
            throw new RpcException(new Status(StatusCode.Unauthenticated, "Missing Bearer authorization token."));
        }

        var rawToken = authHeader["Bearer ".Length..].Trim();
        var validated = await tokenService.ValidateBearerTokenAsync(rawToken, context.CancellationToken);
        if (validated is null)
        {
            logger.LogWarning("Rejected gRPC call {Method} from {Peer}: invalid, expired or revoked token, or no recent web login", context.Method, context.Peer);
            throw new RpcException(new Status(StatusCode.Unauthenticated, "Invalid, expired, or revoked relay token, or no recent web login."));
        }

        return validated;
    }
}
