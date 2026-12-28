fn main() -> Result<(), Box<dyn std::error::Error>> {
    let protoc_path = protoc_bin_vendored::protoc_bin_path()?;
    // SAFETY: build script runs single-threaded before cargo invokes rustc.
    unsafe {
        std::env::set_var("PROTOC", protoc_path);
    }

    tonic_prost_build::configure()
        .build_server(false)
        // Sent between the overlay process and the settings window (settings_link.rs).
        .type_attribute("orb.relay.v1.TelemetryProfile", "#[derive(serde::Serialize, serde::Deserialize)]")
        .compile_protos(&["../proto/orb/relay/v1/relay.proto"], &["../proto"])?;

    println!("cargo:rerun-if-changed=../proto/orb/relay/v1/relay.proto");

    #[cfg(windows)]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let icon_path = "../assets/orb-icon.ico";
        println!("cargo:rerun-if-changed={icon_path}");

        let mut res = winresource::WindowsResource::new();
        res.set_icon(icon_path)
            .set("ProductName", "ORB — Operational Relay Board")
            .set(
                "FileDescription",
                "ORB Star Citizen telemetry relay and HUD overlay",
            )
            .set("CompanyName", "ORB Project")
            .set("InternalName", "orb-client")
            .set("OriginalFilename", "orb-client.exe")
            .set("LegalCopyright", "Copyright (c) ORB Project (AGPLv3)");
        res.compile()?;
    }

    Ok(())
}
