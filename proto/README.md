# Proto Definitions

Protocol Buffer (`.proto`) definitions shared between the Rust client (`client/`) and .NET 10 backend (`server/`).

- `orb/relay/v1/relay.proto`: Bidirectional gRPC relay stream (`5 Hz` `PositionUpdate`, `1 Hz` `StatusUpdate`, immediate `DiscreteEvent`, and `FleetComms` / `ServerPacket`).
- `sc/game/telemetry/v1/`: Star Citizen local telemetry definitions.
