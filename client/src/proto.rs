pub mod sc {
    pub mod game {
        pub mod telemetry {
            pub mod v1 {
                tonic::include_proto!("sc.game.telemetry.v1");
            }
        }
    }
}

pub mod orb {
    pub mod relay {
        pub mod v1 {
            tonic::include_proto!("orb.relay.v1");
        }
    }
}
