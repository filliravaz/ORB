fn main() -> Result<(), Box<dyn std::error::Error>> {
    let protoc_path = protoc_bin_vendored::protoc_bin_path()?;
    // SAFETY: build script runs single-threaded before cargo invokes rustc.
    unsafe {
        std::env::set_var("PROTOC", protoc_path);
    }

    tonic_build::configure()
        .build_server(false)
        .compile_protos(
            &[
                "../proto/sc/game/telemetry/v1/api.proto",
                "../proto/orb/relay/v1/relay.proto",
            ],
            &["../proto"],
        )?;

    println!("cargo:rerun-if-changed=../proto/sc/game/telemetry/v1/api.proto");
    println!("cargo:rerun-if-changed=../proto/sc/game/telemetry/v1/types.proto");
    println!("cargo:rerun-if-changed=../proto/orb/relay/v1/relay.proto");
    Ok(())
}
