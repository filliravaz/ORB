using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using Orb.Server.Auth;
using Orb.Server.Data;
using Orb.Server.State;
using Orb.Server.WebSockets;

namespace Orb.Server.Recording;

public static class RecordingEndpoints
{
    public static void MapRecordingEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/recordings").RequireAuthorization("AdminOnly");

        group.MapGet("/", async (OrbDbContext db, TelemetryRecorderService recorder, CancellationToken ct) =>
        {
            var sessions = await db.RecordingSessions
                .AsNoTracking()
                .OrderByDescending(r => r.StartedAt)
                .ToListAsync(ct);

            return Results.Ok(new
            {
                active = recorder.GetActiveRecording(),
                sessions
            });
        });

        group.MapGet("/{id:guid}", async (
            Guid id,
            OrbDbContext db,
            RecordingStore store,
            CancellationToken ct) =>
        {
            var session = await db.RecordingSessions.AsNoTracking().FirstOrDefaultAsync(r => r.Id == id, ct);
            if (session is null)
            {
                return Results.NotFound();
            }

            var index = await store.ReadIndexAsync(id, ct);
            return Results.Ok(new { session, index });
        });

        group.MapPost("/start", async (
            StartRecordingRequest? req,
            ClaimsPrincipal principal,
            TelemetryRecorderService recorder,
            CancellationToken ct) =>
        {
            AuthEndpoints.TryGetUserId(principal, out var userId);
            try
            {
                var session = await recorder.StartRecordingAsync(req?.Name, userId == Guid.Empty ? null : userId, ct);
                return Results.Created($"/api/recordings/{session.Id}", session);
            }
            catch (InvalidOperationException ex)
            {
                return Results.Conflict(new { error = ex.Message });
            }
        });

        group.MapPost("/stop", async (TelemetryRecorderService recorder, CancellationToken ct) =>
        {
            var stopped = await recorder.StopRecordingAsync(null, ct);
            return stopped is null ? Results.NotFound(new { error = "No active recording." }) : Results.Ok(stopped);
        });

        group.MapPost("/{id:guid}/stop", async (Guid id, TelemetryRecorderService recorder, CancellationToken ct) =>
        {
            var stopped = await recorder.StopRecordingAsync(id, ct);
            return stopped is null ? Results.NotFound(new { error = "Recording not active." }) : Results.Ok(stopped);
        });

        // Re-include a pilot who was excluded when the active recording started (e.g., joined the op midway).
        group.MapPost("/active/include/{pilotId}", (
            string pilotId,
            FleetStateStore stateStore,
            FleetBroadcaster broadcaster,
            TelemetryRecorderService recorder) =>
        {
            if (recorder.GetActiveRecording() is null)
            {
                return Results.NotFound(new { error = "No active recording." });
            }

            var includedInRecording = recorder.IncludePilotInActiveRecording(pilotId);
            if (stateStore.IncludePilot(pilotId))
            {
                var ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                broadcaster.BroadcastToAdmins(new WsEnvelope("excludedPilots", ts, Data: stateStore.GetExcludedPilotIds()));
            }

            return Results.Ok(new
            {
                included = includedInRecording,
                active = recorder.GetActiveRecording()
            });
        });

        group.MapDelete("/{id:guid}", async (
            Guid id,
            OrbDbContext db,
            RecordingStore store,
            TelemetryRecorderService recorder,
            CancellationToken ct) =>
        {
            var active = recorder.GetActiveRecording();
            if (active is not null && active.SessionId == id)
            {
                return Results.Conflict(new { error = "Stop the active recording before deleting it." });
            }

            var session = await db.RecordingSessions.FirstOrDefaultAsync(r => r.Id == id, ct);
            if (session is null)
            {
                return Results.NotFound();
            }

            db.RecordingSessions.Remove(session);
            await db.SaveChangesAsync(ct);
            store.DeleteSessionFiles(id);
            return Results.NoContent();
        });
    }

    public sealed record StartRecordingRequest(string? Name);
}
