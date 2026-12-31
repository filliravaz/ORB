using System.Net.WebSockets;
using Grpc.Core;
using Microsoft.EntityFrameworkCore;
using Orb.Server.Auth;
using Orb.Server.Configuration;
using Orb.Server.Data;
using Orb.Server.Data.Entities;
using Orb.Server.Protos.Relay.V1;
using Orb.Server.State;
using Orb.Server.WebSockets;

namespace Orb.Server.Grpc;

public enum RelayEndReason
{
    Normal,
    Revoked,
    Replaced,
    Expired
}

public sealed class RelayGrpcService(
    FleetStateStore stateStore,
    FleetBroadcaster broadcaster,
    OrbDbContext db,
    IHostApplicationLifetime lifetime,
    ILogger<RelayGrpcService> logger) : RelayService.RelayServiceBase
{
    private const int MaxPacketsPerSecond = 100; // a client at the highest allowed rates sends about 60
    private const int MaxAlertChars = 500;

    public override async Task StreamRelay(
        IAsyncStreamReader<ClientPacket> requestStream,
        IServerStreamWriter<ServerPacket> responseStream,
        ServerCallContext context)
    {
        if (!context.UserState.TryGetValue(RelayAuthInterceptor.ValidatedTokenKey, out var obj)
            || obj is not ValidatedRelayToken auth)
        {
            throw new RpcException(new Status(StatusCode.Unauthenticated, "Unauthenticated stream."));
        }

        await context.WriteResponseHeadersAsync(new Metadata { { "x-orb-version", ServerOptions.AppVersion } });

        var reason = await RunSessionAsync(
            auth,
            async ct => await requestStream.MoveNext(ct) ? requestStream.Current : null,
            (pkt, ct) => responseStream.WriteAsync(pkt, ct),
            "gRPC",
            context.CancellationToken);

        switch (reason)
        {
            case RelayEndReason.Revoked:
                throw new RpcException(new Status(StatusCode.Unauthenticated, "Relay token was revoked."));
            case RelayEndReason.Replaced:
                // Tells the client not to fight the newer connection by reconnecting at once.
                context.Status = new Status(StatusCode.Aborted, "Replaced by a newer connection of the same account.");
                break;
            case RelayEndReason.Expired:
                context.Status = new Status(StatusCode.Unauthenticated, "The relay token has expired.");
                break;
        }
    }

    public async Task<RelayEndReason> RunSessionAsync(
        ValidatedRelayToken auth,
        Func<CancellationToken, Task<ClientPacket?>> readNext,
        Func<ServerPacket, CancellationToken, Task> writePacket,
        string transport,
        CancellationToken callCt)
    {
        var pilotId = auth.UserId.ToString();
        var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        using var ending = CancellationTokenSource.CreateLinkedTokenSource(callCt, lifetime.ApplicationStopping);
        if (auth.ExpiresAt is { } expiresAt)
        {
            // Capped at the longest timer .NET allows (49 days); a stream that old just reconnects.
            var leftMs = (expiresAt - DateTimeOffset.UtcNow).TotalMilliseconds;
            ending.CancelAfter(TimeSpan.FromMilliseconds(Math.Clamp(leftMs, 0, uint.MaxValue - 1)));
        }
        var client = broadcaster.RegisterGrpcClient(auth.TokenId, auth.UserId, auth.Callsign, ending.Token);
        var streamCt = client.DisconnectCts.Token;
        Task? writerTask = null;
        var revoked = false;

        try
        {
            // Checked again only now that a revocation can find this stream: the token was validated before that.
            var tokenInfo = await db.RelayTokens
                .Where(t => t.Id == auth.TokenId && t.RevokedAt == null && t.User.IsVerified)
                .Select(t => new { t.User.IsMuted, CanView = t.User.Role == UserRole.Admin || t.User.CanViewTelemetry })
                .FirstOrDefaultAsync(streamCt);
            if (tokenInfo is null)
            {
                revoked = true;
                return RelayEndReason.Revoked;
            }
            broadcaster.SetUserMuted(auth.UserId, tokenInfo.IsMuted);
            broadcaster.SetUserCanView(auth.UserId, tokenInfo.CanView);

            // Lazy-upsert the pilot's telemetry profile and push it as the FIRST ServerPacket.
            var profile = await db.PilotProfiles.FirstOrDefaultAsync(p => p.UserId == auth.UserId, callCt);
            if (profile is null)
            {
                profile = new PilotProfile { UserId = auth.UserId };
                db.PilotProfiles.Add(profile);
                await db.SaveChangesAsync(callCt);
            }
            client.OutboundChannel.Writer.TryWrite(BuildProfilePacket(profile, auth.Callsign, nowMs));

            // Replace any stale stream from the same pilot so its cleanup cannot evict this connection
            var feedProfile = FeedProfileDto.From(profile);
            stateStore.UpsertPilotConnected(pilotId, auth.Callsign, client.ConnectionId, nowMs);
            stateStore.SetPilotProfile(pilotId, feedProfile);
            broadcaster.DisconnectUser(auth.UserId, client.ConnectionId);
            logger.LogInformation("Pilot {Callsign} ({PilotId}) connected to {Transport} relay", auth.Callsign, pilotId, transport);

            BroadcastPresence("pilotOnline", auth.UserId, pilotId, auth.Callsign, nowMs);
            broadcaster.BroadcastToAdmins(new WsEnvelope("profile", nowMs, pilotId, feedProfile));
            client.OutboundChannel.Writer.TryWrite(new ServerPacket
            {
                TimestampMs = (ulong)nowMs,
                ShardStatus = stateStore.BuildPilotShardStatus(pilotId)
            });
            client.OutboundChannel.Writer.TryWrite(
                broadcaster.BuildCommsPolicyPacket(auth.UserId, stateStore.FreeTextViewersOnly, nowMs));

            // Background writer pumping ServerPacket outbound channel to this client
            writerTask = Task.Run(async () =>
            {
                try
                {
                    await foreach (var packet in client.OutboundChannel.Reader.ReadAllAsync(streamCt))
                    {
                        await writePacket(packet, streamCt);
                    }
                }
                catch (OperationCanceledException)
                {
                    // Normal disconnect
                }
                catch (Exception ex)
                {
                    logger.LogDebug(ex, "{Transport} outbound writer ended for {Callsign}", transport, auth.Callsign);
                }
            }, CancellationToken.None);

            var windowStartMs = nowMs;
            var windowPackets = 0;
            while (await readNext(streamCt) is { } pkt)
            {
                var receivedMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                if (receivedMs - windowStartMs >= 1000)
                {
                    windowStartMs = receivedMs;
                    windowPackets = 0;
                }
                if (++windowPackets > MaxPacketsPerSecond)
                {
                    continue;
                }

                // pkt.TimestampMs is the pilot's PC clock, which can be wrong: everything uses the receive time.
                switch (pkt.PayloadCase)
                {
                    case ClientPacket.PayloadOneofCase.Position:
                        HandlePosition(auth.UserId, pilotId, auth.Callsign, pkt.Position, receivedMs);
                        break;

                    case ClientPacket.PayloadOneofCase.Status:
                        HandleStatus(auth.UserId, pilotId, auth.Callsign, pkt.Status, receivedMs);
                        break;

                    case ClientPacket.PayloadOneofCase.Event:
                        HandleDiscreteEvent(auth.UserId, pilotId, auth.Callsign, pkt.Event, receivedMs);
                        break;

                    case ClientPacket.PayloadOneofCase.Comms:
                        if (!broadcaster.IsUserMuted(auth.UserId))
                        {
                            HandleFleetComms(pilotId, auth.UserId, auth.Callsign, pkt.Comms, receivedMs);
                        }
                        break;

                    case ClientPacket.PayloadOneofCase.Decision:
                        HandleProfileDecision(pilotId, auth.Callsign, pkt.Decision, receivedMs);
                        break;
                }
            }
        }
        catch (OperationCanceledException)
        {
            // Stream closed, token revoked or expired, or server stopping
        }
        catch (Exception ex) when (ex is IOException or WebSocketException)
        {
            logger.LogDebug(ex, "Pilot {Callsign} {Transport} stream closed abruptly", auth.Callsign, transport);
        }
        finally
        {
            broadcaster.UnregisterGrpcClient(client.ConnectionId);
            if (writerTask is not null)
            {
                await writerTask;
            }

            if (stateStore.RemovePilotIfConnection(pilotId, client.ConnectionId, out _, out var shardsChanged))
            {
                var offMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                BroadcastPresence("pilotOffline", auth.UserId, pilotId, auth.Callsign, offMs);
                if (shardsChanged)
                {
                    broadcaster.BroadcastToAdmins(new WsEnvelope("shards", offMs, Data: stateStore.GetShardsSnapshot()));
                    broadcaster.BroadcastShardStatusToGrpcClients(stateStore, offMs);
                }
            }

            logger.LogInformation("Pilot {Callsign} ({PilotId}) disconnected from {Transport} relay", auth.Callsign, pilotId, transport);
        }

        if (revoked)
        {
            return RelayEndReason.Revoked;
        }
        if (client.Replaced)
        {
            return RelayEndReason.Replaced;
        }
        if (auth.ExpiresAt <= DateTimeOffset.UtcNow.AddSeconds(1)) // timers may fire slightly early
        {
            return RelayEndReason.Expired;
        }
        return RelayEndReason.Normal;
    }

    private void HandlePosition(Guid userId, string pilotId, string callsign, PositionUpdate pos, long ts)
    {
        var dto = new PositionDto(
            Callsign: callsign,
            Coords: pos.Coords is null ? null : new Vec3Dto(pos.Coords.X, pos.Coords.Y, pos.Coords.Z),
            ReferenceFrame: pos.ReferenceFrame,
            AimDirection: pos.AimDirection is null
                ? null
                : new Direction3Dto(
                    pos.AimDirection.X,
                    pos.AimDirection.Y,
                    pos.AimDirection.Z,
                    pos.AimDirection.HeadingDeg,
                    pos.AimDirection.PitchDeg,
                    pos.AimDirection.RollDeg),
            Altitude: pos.Altitude,
            RadarAltitude: pos.RadarAltitude,
            Speed: pos.Speed,
            IsLanded: pos.IsLanded);

        stateStore.UpdatePosition(pilotId, dto, ts);
        var envelope = new WsEnvelope("position", ts, pilotId, dto);
        broadcaster.BroadcastToAdmins(envelope);
        broadcaster.SendToSelfSubscribers(userId, envelope);
    }

    private void HandleStatus(Guid userId, string pilotId, string callsign, StatusUpdate st, long ts)
    {
        ActorHealthDto? actorHealth = st.ActorHealth is null
            ? null
            : new ActorHealthDto(
                st.ActorHealth.Health,
                st.ActorHealth.Oxygen,
                st.ActorHealth.HasHead ? st.ActorHealth.Head.ToString() : null,
                st.ActorHealth.HasTorso ? st.ActorHealth.Torso.ToString() : null,
                st.ActorHealth.HasLeftArm ? st.ActorHealth.LeftArm.ToString() : null,
                st.ActorHealth.HasRightArm ? st.ActorHealth.RightArm.ToString() : null,
                st.ActorHealth.HasLeftLeg ? st.ActorHealth.LeftLeg.ToString() : null,
                st.ActorHealth.HasRightLeg ? st.ActorHealth.RightLeg.ToString() : null);

        ShipHealthDto? shipHealth = st.ShipHealth is null
            ? null
            : new ShipHealthDto(
                st.ShipHealth.Hull,
                st.ShipHealth.HasArmor ? st.ShipHealth.Armor : null,
                st.ShipHealth.ShieldLevel,
                st.ShipHealth.ShieldFaces.ToArray());

        AnnunciatorsDto? annunciators = st.Annunciators is null
            ? null
            : new AnnunciatorsDto(
                st.Annunciators.RadarLock,
                st.Annunciators.MissileLock,
                st.Annunciators.MissileIncoming,
                st.Annunciators.Pwr.ToString(),
                st.Annunciators.Wpn.ToString(),
                st.Annunciators.Thr.ToString(),
                st.Annunciators.Shld.ToString(),
                st.Annunciators.Cool.ToString(),
                st.Annunciators.Qdrv.ToString(),
                st.Annunciators.Radr.ToString(),
                st.Annunciators.Prox.ToString(),
                st.Annunciators.Hit.ToString(),
                st.Annunciators.Misl.ToString());

        AmmoDto? ammo = st.Ammo is null
            ? null
            : new AmmoDto(
                st.Ammo.Overall.ToString(),
                st.Ammo.Guns.ToString(),
                st.Ammo.Missiles.ToString(),
                st.Ammo.Torpedoes.ToString(),
                st.Ammo.Bombs.ToString(),
                st.Ammo.DecoyCount,
                st.Ammo.NoiseCount);

        FuelDto? fuel = st.Fuel is null
            ? null
            : new FuelDto(st.Fuel.Hydrogen, st.Fuel.HasQuantum ? st.Fuel.Quantum : null, st.Fuel.BoostReserves);

        var extra = st.Extra.Count > 0 ? new Dictionary<string, string>(st.Extra) : null;

        var dto = new StatusDto(
            Callsign: callsign,
            ShipName: st.ShipName,
            ShipClass: st.ShipClass,
            MasterMode: st.MasterMode,
            QdrvSpooled: st.QdrvSpooled,
            Locomotion: st.Locomotion,
            CrewRole: st.CrewRole,
            CrimeStat: st.CrimeStat,
            Location: st.Location,
            UecBalance: st.UecBalance,
            ActorHealth: actorHealth,
            ShipHealth: shipHealth,
            Annunciators: annunciators,
            Ammo: ammo,
            Fuel: fuel,
            Extra: extra,
            ShardId: string.IsNullOrWhiteSpace(st.ShardId) ? null : st.ShardId,
            ShardName: string.IsNullOrWhiteSpace(st.ShardName) ? null : st.ShardName);

        stateStore.UpdateStatus(pilotId, dto, ts, out var shardsChanged);
        var envelope = new WsEnvelope("status", ts, pilotId, dto);
        broadcaster.BroadcastToAdmins(envelope);
        broadcaster.SendToSelfSubscribers(userId, envelope);
        if (shardsChanged)
        {
            broadcaster.BroadcastToAdmins(new WsEnvelope("shards", ts, Data: stateStore.GetShardsSnapshot()));
            broadcaster.BroadcastShardStatusToGrpcClients(stateStore, ts);
        }
    }

    private void HandleDiscreteEvent(Guid userId, string pilotId, string callsign, DiscreteEvent ev, long ts)
    {
        var dto = new DiscreteEventDto(callsign, ev.Kind.ToString(), ev.Detail);
        var envelope = new WsEnvelope("event", ts, pilotId, dto);
        broadcaster.BroadcastToAdmins(envelope);
        broadcaster.SendToSelfSubscribers(userId, envelope);
    }

    /// <summary>
    /// S9 consent flow: the pilot's answer to a pushed TelemetryProfile.
    /// Fire-and-forget — log it and notify admins; no DB write, no ack. The
    /// client applies the profile locally, so the stream keeps ingesting.
    /// </summary>
    private void HandleProfileDecision(string pilotId, string callsign, ProfileDecision decision, long ts)
    {
        logger.LogInformation(
            "Pilot {Callsign} ({PilotId}) profile decision rev {Revision}: {Decision}",
            callsign,
            pilotId,
            decision.Revision,
            decision.Approved ? "approved" : "denied");
        broadcaster.BroadcastToAdmins(new WsEnvelope(
            "profileDecision",
            ts,
            pilotId,
            new ProfileDecisionDto(callsign, (long)decision.Revision, decision.Approved)));
    }

    private void HandleFleetComms(string pilotId, Guid userId, string callsign, FleetComms comms, long ts)
    {
        if (comms.Kind == AlertKind.Ack && !string.IsNullOrWhiteSpace(comms.TargetAlertId))
        {
            if (stateStore.TryAckAlert(comms.TargetAlertId, callsign))
            {
                var ackDto = new AlertAckDto(comms.TargetAlertId, callsign, ts);
                broadcaster.BroadcastToAdmins(new WsEnvelope("ack", ts, pilotId, ackDto));
                broadcaster.BroadcastToGrpcClients(new ServerPacket
                {
                    TimestampMs = (ulong)ts,
                    Ack = new AlertAck
                    {
                        AlertId = comms.TargetAlertId,
                        AckedBy = callsign,
                        TimestampMs = (ulong)ts
                    }
                });
            }
            return;
        }

        if ((comms.Kind == AlertKind.Help || comms.Kind == AlertKind.Sos)
            && !string.IsNullOrWhiteSpace(comms.TargetAlertId))
        {
            if (stateStore.TryRecallAlert(comms.TargetAlertId, callsign))
            {
                broadcaster.BroadcastToAdmins(new WsEnvelope("alertRecall", ts, pilotId, new { alertId = comms.TargetAlertId, sender = callsign }));
                var recallMsg = string.IsNullOrWhiteSpace(comms.Message) ? "SOS recalled" : comms.Message;
                var standDown = stateStore.AddAlert(callsign, AlertKind.Comms.ToString(), Truncate(recallMsg), Truncate(comms.ShipName), ts);
                broadcaster.BroadcastToAdmins(new WsEnvelope("alert", ts, pilotId, standDown));
                broadcaster.BroadcastToGrpcClients(new ServerPacket
                {
                    TimestampMs = (ulong)ts,
                    Alert = new FleetAlert
                    {
                        AlertId = standDown.AlertId,
                        Sender = standDown.Sender,
                        Kind = AlertKind.Comms,
                        Message = standDown.Message,
                        ShipName = standDown.ShipName,
                        TimestampMs = (ulong)standDown.TimestampMs
                    }
                });
            }
            return;
        }

        // When viewers-only free-text mode is enabled, non-viewers may still raise
        // Help/SOS alerts (and recall them above), but cannot broadcast free-text comms.
        if (comms.Kind != AlertKind.Help
            && comms.Kind != AlertKind.Sos
            && stateStore.FreeTextViewersOnly
            && !broadcaster.IsUserViewer(userId))
        {
            return;
        }

        var alert = stateStore.AddAlert(callsign, comms.Kind.ToString(), Truncate(comms.Message), Truncate(comms.ShipName), ts);
        broadcaster.BroadcastToAdmins(new WsEnvelope("alert", ts, pilotId, alert));
        broadcaster.BroadcastToGrpcClients(new ServerPacket
        {
            TimestampMs = (ulong)ts,
            Alert = new FleetAlert
            {
                AlertId = alert.AlertId,
                Sender = alert.Sender,
                Kind = comms.Kind,
                Message = alert.Message,
                ShipName = alert.ShipName,
                TimestampMs = (ulong)alert.TimestampMs
            }
        });
    }

    private static string Truncate(string text) => text.Length <= MaxAlertChars ? text : text[..MaxAlertChars];

    private void BroadcastPresence(string type, Guid userId, string pilotId, string callsign, long ts)
    {
        var online = stateStore.OnlinePilotCount;
        broadcaster.BroadcastToAdmins(new WsEnvelope(type, ts, pilotId, new PilotPresenceDto(callsign, online)));
        broadcaster.SendToSelfSubscribers(userId, new WsEnvelope(type, ts, pilotId, new SelfPresenceDto(callsign)));
        broadcaster.BroadcastToGrpcClients(new ServerPacket
        {
            TimestampMs = (ulong)ts,
            Summary = new FleetSummary { OnlinePilots = (uint)online }
        });
    }

    /// <summary>
    /// Builds the ServerPacket carrying a pilot's telemetry profile. Shared by the
    /// connect-time first packet and the admin PUT live re-push.
    /// </summary>
    public static ServerPacket BuildProfilePacket(PilotProfile profile, string callsign, long timestampMs) => new()
    {
        TimestampMs = (ulong)timestampMs,
        Profile = new TelemetryProfile
        {
            Revision = (ulong)profile.Revision,
            PositionHz = profile.PositionHz,
            StatusHz = profile.StatusHz,
            Callsign = callsign,
            DisabledFields = { profile.DisabledFields.Where(f => f is not null) },
            DisabledCategories =
            {
                profile.DisabledCategories
                    .Select(c => Enum.TryParse<TelemetryCategory>(c, out var cat) ? cat : TelemetryCategory.Unspecified)
                    .Where(c => c != TelemetryCategory.Unspecified)
            }
        }
    };
}
