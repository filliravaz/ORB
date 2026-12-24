using Grpc.Core;
using Microsoft.EntityFrameworkCore;
using Orb.Server.Auth;
using Orb.Server.Data;
using Orb.Server.Data.Entities;
using Orb.Server.Protos.Relay.V1;
using Orb.Server.State;
using Orb.Server.WebSockets;

namespace Orb.Server.Grpc;

public sealed class RelayGrpcService(
    FleetStateStore stateStore,
    FleetBroadcaster broadcaster,
    OrbDbContext db,
    ILogger<RelayGrpcService> logger) : RelayService.RelayServiceBase
{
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

        var pilotId = auth.UserId.ToString();
        var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var client = broadcaster.RegisterGrpcClient(auth.TokenId, auth.UserId, auth.Callsign, context.CancellationToken);
        var streamCt = client.DisconnectCts.Token;

        // Lazy-upsert the pilot's telemetry profile and push it as the FIRST ServerPacket.
        var profile = await db.PilotProfiles.FirstOrDefaultAsync(p => p.UserId == auth.UserId, context.CancellationToken);
        if (profile is null)
        {
            profile = new PilotProfile { UserId = auth.UserId };
            db.PilotProfiles.Add(profile);
            await db.SaveChangesAsync(context.CancellationToken);
        }
        client.OutboundChannel.Writer.TryWrite(BuildProfilePacket(profile, auth.Callsign, nowMs));

        // Replace any stale stream from the same pilot so its cleanup cannot evict this connection
        stateStore.UpsertPilotConnected(pilotId, auth.Callsign, client.ConnectionId, nowMs);
        broadcaster.DisconnectUser(auth.UserId, client.ConnectionId);
        logger.LogInformation("Pilot {Callsign} ({PilotId}) connected to gRPC relay", auth.Callsign, pilotId);

        BroadcastPresence("pilotOnline", pilotId, auth.Callsign, nowMs);

        // Background writer pumping ServerPacket outbound channel to this gRPC client
        var writerTask = Task.Run(async () =>
        {
            try
            {
                await foreach (var packet in client.OutboundChannel.Reader.ReadAllAsync(streamCt))
                {
                    await responseStream.WriteAsync(packet, streamCt);
                }
            }
            catch (OperationCanceledException)
            {
                // Normal disconnect
            }
            catch (Exception ex)
            {
                logger.LogDebug(ex, "gRPC outbound writer ended for {Callsign}", auth.Callsign);
            }
        }, CancellationToken.None);

        try
        {
            while (await requestStream.MoveNext(streamCt))
            {
                var pkt = requestStream.Current;
                var ts = pkt.TimestampMs > 0
                    ? (long)pkt.TimestampMs
                    : DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

                switch (pkt.PayloadCase)
                {
                    case ClientPacket.PayloadOneofCase.Position:
                        HandlePosition(pilotId, auth.Callsign, pkt.Position, ts);
                        break;

                    case ClientPacket.PayloadOneofCase.Status:
                        HandleStatus(pilotId, auth.Callsign, pkt.Status, ts);
                        break;

                    case ClientPacket.PayloadOneofCase.Event:
                        HandleDiscreteEvent(pilotId, auth.Callsign, pkt.Event, ts);
                        break;

                    case ClientPacket.PayloadOneofCase.Comms:
                        HandleFleetComms(pilotId, auth.Callsign, pkt.Comms, ts);
                        break;

                    case ClientPacket.PayloadOneofCase.Decision:
                        HandleProfileDecision(pilotId, auth.Callsign, pkt.Decision, ts);
                        break;
                }
            }
        }
        catch (OperationCanceledException)
        {
            // Stream closed or token revoked
        }
        catch (IOException ex)
        {
            logger.LogDebug(ex, "Pilot {Callsign} stream closed abruptly", auth.Callsign);
        }
        finally
        {
            broadcaster.UnregisterGrpcClient(client.ConnectionId);
            try { await writerTask; } catch { /* ignore */ }

            if (stateStore.RemovePilotIfConnection(pilotId, client.ConnectionId, out _))
            {
                var offMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                BroadcastPresence("pilotOffline", pilotId, auth.Callsign, offMs);
            }

            logger.LogInformation("Pilot {Callsign} ({PilotId}) disconnected from gRPC relay", auth.Callsign, pilotId);
        }
    }

    private void HandlePosition(string pilotId, string defaultCallsign, PositionUpdate pos, long ts)
    {
        var callsign = string.IsNullOrWhiteSpace(pos.Callsign) ? defaultCallsign : pos.Callsign;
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
        broadcaster.BroadcastToAdmins(new WsEnvelope("position", ts, pilotId, dto));
    }

    private void HandleStatus(string pilotId, string defaultCallsign, StatusUpdate st, long ts)
    {
        var callsign = string.IsNullOrWhiteSpace(st.Callsign) ? defaultCallsign : st.Callsign;

        ActorHealthDto? actorHealth = st.ActorHealth is null
            ? null
            : new ActorHealthDto(
                st.ActorHealth.Health,
                st.ActorHealth.Oxygen,
                st.ActorHealth.Head.ToString(),
                st.ActorHealth.Torso.ToString(),
                st.ActorHealth.LeftArm.ToString(),
                st.ActorHealth.RightArm.ToString(),
                st.ActorHealth.LeftLeg.ToString(),
                st.ActorHealth.RightLeg.ToString());

        ShipHealthDto? shipHealth = st.ShipHealth is null
            ? null
            : new ShipHealthDto(
                st.ShipHealth.Hull,
                st.ShipHealth.Armor,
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
            Extra: extra);

        stateStore.UpdateStatus(pilotId, dto, ts);
        broadcaster.BroadcastToAdmins(new WsEnvelope("status", ts, pilotId, dto));
    }

    private void HandleDiscreteEvent(string pilotId, string callsign, DiscreteEvent ev, long ts)
    {
        var dto = new DiscreteEventDto(callsign, ev.Kind.ToString(), ev.Detail);
        broadcaster.BroadcastToAdmins(new WsEnvelope("event", ts, pilotId, dto));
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

    private void HandleFleetComms(string pilotId, string callsign, FleetComms comms, long ts)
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

        var alert = stateStore.AddAlert(callsign, comms.Kind.ToString(), comms.Message, comms.ShipName, ts);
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

    private void BroadcastPresence(string type, string pilotId, string callsign, long ts)
    {
        var online = stateStore.OnlinePilotCount;
        broadcaster.BroadcastToAdmins(new WsEnvelope(type, ts, pilotId, new PilotPresenceDto(callsign, online)));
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
            DisabledFields = { profile.DisabledFields },
            DisabledCategories =
            {
                profile.DisabledCategories
                    .Select(c => Enum.TryParse<TelemetryCategory>(c, out var cat) ? cat : TelemetryCategory.Unspecified)
                    .Where(c => c != TelemetryCategory.Unspecified)
            }
        }
    };
}
