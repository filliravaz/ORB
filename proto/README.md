# Proto Definitions

Protocol Buffer (`.proto`) definitions shared between the Rust client (`client/`) and .NET 10 backend (`server/`).

- `orb/relay/v1/relay.proto`: Bidirectional gRPC relay stream (`5 Hz` `PositionUpdate`, `1 Hz` `StatusUpdate`, immediate `DiscreteEvent`, and `FleetComms` / `ServerPacket`).

The Star Citizen telemetry definitions come from the SDK crate (`sc-telemetry-proto`), see `client/Cargo.toml`.
