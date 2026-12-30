//! Self-updater that fetches the GitHub Release `.zip` matching the connected
//! server's version (supporting both full releases and Alpha/Beta pre-releases),
//! verifies its SHA-256 checksum when present, extracts it safely, and swaps
//! the running binary on restart.

use std::io::Cursor;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use eframe::egui;
use ring::digest::{SHA256, digest};
use serde::Deserialize;

use crate::i18n::{t, t_fmt};
use crate::state::CLIENT_VERSION;

const GITHUB_API_BASE: &str = "https://api.github.com/repos/filliravaz/ORB";

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum UpdateStatus {
    #[default]
    Idle,
    Working(String),
    /// Staged and helper script launched; UI should quit so the new binary starts.
    ReadyToRestart,
    Failed(String),
}

#[derive(Debug, Clone, Deserialize)]
pub struct ReleaseAsset {
    pub name: String,
    pub browser_download_url: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GitHubRelease {
    pub tag_name: String,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub prerelease: bool,
    #[serde(default)]
    pub assets: Vec<ReleaseAsset>,
}

/// Normalize a version/tag for matching (`"v0.2.0-Alpha.1"` -> `"0.2.0-alpha.1"`).
pub fn normalize_version(v: &str) -> String {
    let trimmed = v.trim();
    let stripped = trimmed.strip_prefix(['v', 'V']).unwrap_or(trimmed);
    stripped.to_ascii_lowercase()
}

/// Candidate GitHub tag names to try directly on `/releases/tags/{tag}`.
pub fn candidate_tags(server_version: &str) -> Vec<String> {
    let trimmed = server_version.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let bare = trimmed.strip_prefix(['v', 'V']).unwrap_or(trimmed);
    let with_v = format!("v{bare}");
    let mut out = Vec::with_capacity(3);
    if trimmed != with_v && trimmed != bare {
        out.push(trimmed.to_string());
    }
    out.push(with_v);
    if !out.iter().any(|t| t == bare) {
        out.push(bare.to_string());
    }
    out
}

/// Find the release matching `server_version` from a GitHub releases list.
/// Includes both full releases and pre-releases (e.g. Alpha/Beta); skips drafts.
pub fn find_matching_release<'a>(
    releases: &'a [GitHubRelease],
    server_version: &str,
) -> Option<&'a GitHubRelease> {
    let want = normalize_version(server_version);
    if want.is_empty() {
        return None;
    }
    releases
        .iter()
        .find(|r| !r.draft && normalize_version(&r.tag_name) == want)
}

/// Pick the target-appropriate release archive asset for this OS.
/// On Windows, prefers `-windows-x64.zip` (`.zip`); on non-Windows, prefers
/// `-linux-x64.tar.gz` (`.tar.gz`, falling back to `.zip` if present).
pub fn select_archive_asset_for(assets: &[ReleaseAsset], windows: bool) -> Option<&ReleaseAsset> {
    if windows {
        let zips: Vec<&ReleaseAsset> = assets
            .iter()
            .filter(|a| a.name.to_ascii_lowercase().ends_with(".zip"))
            .collect();
        zips.iter()
            .copied()
            .find(|a| a.name.to_ascii_lowercase().ends_with("-windows-x64.zip"))
            .or_else(|| {
                zips.iter()
                    .copied()
                    .find(|a| a.name.to_ascii_lowercase().contains("windows"))
            })
            .or_else(|| zips.first().copied())
    } else {
        let tars: Vec<&ReleaseAsset> = assets
            .iter()
            .filter(|a| a.name.to_ascii_lowercase().ends_with(".tar.gz"))
            .collect();
        tars.iter()
            .copied()
            .find(|a| a.name.to_ascii_lowercase().ends_with("-linux-x64.tar.gz"))
            .or_else(|| {
                tars.iter()
                    .copied()
                    .find(|a| a.name.to_ascii_lowercase().contains("linux"))
            })
            .or_else(|| tars.first().copied())
            .or_else(|| {
                assets
                    .iter()
                    .find(|a| a.name.to_ascii_lowercase().ends_with(".zip"))
            })
    }
}

/// Pick the archive asset for the current compilation target.
pub fn select_zip_asset(assets: &[ReleaseAsset]) -> Option<&ReleaseAsset> {
    select_archive_asset_for(assets, cfg!(windows))
}

/// Pick the matching `.sha256` sidecar asset for `zip_name`, if published.
pub fn select_sha256_asset<'a>(
    assets: &'a [ReleaseAsset],
    zip_name: &str,
) -> Option<&'a ReleaseAsset> {
    let want = format!("{zip_name}.sha256").to_ascii_lowercase();
    assets
        .iter()
        .find(|a| a.name.to_ascii_lowercase() == want)
}

/// Verify `bytes` against a `.sha256` file (`"<64-hex>  <filename>"`).
pub fn verify_sha256(bytes: &[u8], sha256_text: &str) -> Result<(), String> {
    let expected = sha256_text
        .split_whitespace()
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if expected.len() != 64 || !expected.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Invalid SHA-256 checksum file format".into());
    }
    let actual_bytes = digest(&SHA256, bytes);
    let actual: String = actual_bytes
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if actual != expected {
        return Err(format!(
            "SHA-256 mismatch (expected {expected}, got {actual})"
        ));
    }
    Ok(())
}

/// Extract a `.zip` archive safely into `dest_dir` (preventing zip-slip) and
/// verify that the expected client binary is present inside.
pub fn extract_zip_to_dir(zip_bytes: &[u8], dest_dir: &Path) -> Result<(), String> {
    if dest_dir.exists() {
        std::fs::remove_dir_all(dest_dir)
            .map_err(|e| format!("Failed to clean staging directory: {e}"))?;
    }
    std::fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Failed to create staging directory: {e}"))?;

    let mut archive = zip::ZipArchive::new(Cursor::new(zip_bytes))
        .map_err(|e| format!("Failed to open update archive: {e}"))?;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Failed to read archive entry: {e}"))?;
        let Some(rel_path) = entry.enclosed_name() else {
            return Err("Update archive contains an unsafe file path".into());
        };
        let out_path = dest_dir.join(&rel_path);
        if entry.is_dir() {
            std::fs::create_dir_all(&out_path)
                .map_err(|e| format!("Failed to create directory: {e}"))?;
        } else {
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create parent directory: {e}"))?;
            }
            let mut out = std::fs::File::create(&out_path)
                .map_err(|e| format!("Failed to extract {}: {e}", rel_path.display()))?;
            std::io::copy(&mut entry, &mut out)
                .map_err(|e| format!("Failed to write {}: {e}", rel_path.display()))?;
        }
    }

    let expected_bin = if cfg!(windows) {
        "orb-client.exe"
    } else {
        "orb-client"
    };
    if !dest_dir.join(expected_bin).is_file() {
        return Err(format!(
            "Update archive did not contain {expected_bin}"
        ));
    }

    Ok(())
}

/// Spawn a background thread that fetches the GitHub release matching
/// `server_version` (including Alpha/Beta pre-releases), downloads its `.zip`,
/// verifies SHA-256, extracts it, and schedules a clean restart.
pub fn start_update(
    server_version: String,
    status: Arc<Mutex<UpdateStatus>>,
    ctx: egui::Context,
) {
    let set = |s: UpdateStatus, status: &Arc<Mutex<UpdateStatus>>, ctx: &egui::Context| {
        *status.lock().unwrap() = s;
        ctx.request_repaint();
    };

    set(
        UpdateStatus::Working(t_fmt("client.update_lookup", &[&server_version])),
        &status,
        &ctx,
    );

    std::thread::Builder::new()
        .name("orb-updater".into())
        .spawn(move || {
            let res = run_update(&server_version, &|msg| {
                set(UpdateStatus::Working(msg), &status, &ctx);
            });
            match res {
                Ok(()) => set(UpdateStatus::ReadyToRestart, &status, &ctx),
                Err(err) => {
                    tracing::error!("Auto-update failed: {err}");
                    set(UpdateStatus::Failed(err), &status, &ctx);
                }
            }
        })
        .expect("failed to spawn updater thread");
}

fn fetch_release(
    client: &reqwest::blocking::Client,
    server_version: &str,
) -> Result<GitHubRelease, String> {
    // 1. Direct tag lookup (supports both full releases and pre-releases).
    for tag in candidate_tags(server_version) {
        let url = format!("{GITHUB_API_BASE}/releases/tags/{tag}");
        let resp = client
            .get(&url)
            .send()
            .map_err(|e| format!("GitHub request failed: {e}"))?;
        if resp.status().is_success() {
            let rel: GitHubRelease = resp
                .json()
                .map_err(|e| format!("Failed to parse GitHub release: {e}"))?;
            if !rel.draft {
                return Ok(rel);
            }
        }
    }

    // 2. Fallback: list recent releases (includes Alpha/Beta pre-releases) and
    //    match normalized tag_name case-insensitively.
    let list_url = format!("{GITHUB_API_BASE}/releases?per_page=50");
    let resp = client
        .get(&list_url)
        .send()
        .map_err(|e| format!("GitHub releases list failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "GitHub API returned HTTP {} while looking for {server_version}",
            resp.status().as_u16()
        ));
    }
    let releases: Vec<GitHubRelease> = resp
        .json()
        .map_err(|e| format!("Failed to parse GitHub releases list: {e}"))?;
    find_matching_release(&releases, server_version)
        .cloned()
        .ok_or_else(|| format!("No GitHub release found matching server version '{server_version}'"))
}

fn run_update(server_version: &str, on_progress: &impl Fn(String)) -> Result<(), String> {
    let client = reqwest::blocking::Client::builder()
        .user_agent(format!("ORB-Client/{CLIENT_VERSION}"))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;

    let release = fetch_release(&client, server_version)?;
    let kind = if release.prerelease { "pre-release" } else { "release" };
    tracing::info!("Matched GitHub {kind}: {}", release.tag_name);

    let archive_asset = select_zip_asset(&release.assets).ok_or_else(|| {
        format!(
            "Release {} has no downloadable client archive for this platform",
            release.tag_name
        )
    })?;

    on_progress(t_fmt("client.update_downloading", &[&archive_asset.name]));
    let archive_resp = client
        .get(&archive_asset.browser_download_url)
        .send()
        .map_err(|e| format!("Download failed: {e}"))?;
    if !archive_resp.status().is_success() {
        return Err(format!(
            "Failed to download {} (HTTP {})",
            archive_asset.name,
            archive_resp.status().as_u16()
        ));
    }
    let archive_bytes = archive_resp
        .bytes()
        .map_err(|e| format!("Failed to read downloaded archive: {e}"))?;

    if let Some(sha_asset) = select_sha256_asset(&release.assets, &archive_asset.name) {
        on_progress(t("client.update_verifying").into());
        let sha_resp = client
            .get(&sha_asset.browser_download_url)
            .send()
            .map_err(|e| format!("Failed to download checksum {}: {e}", sha_asset.name))?;
        if !sha_resp.status().is_success() {
            return Err(format!(
                "Failed to download checksum {} (HTTP {})",
                sha_asset.name,
                sha_resp.status().as_u16()
            ));
        }
        let sha_text = sha_resp
            .text()
            .map_err(|e| format!("Failed to read checksum: {e}"))?;
        verify_sha256(&archive_bytes, &sha_text)?;
    } else {
        tracing::warn!(
            "Release {} has no .sha256 checksum asset for {}; proceeding without checksum verification",
            release.tag_name,
            archive_asset.name
        );
    }

    let current_exe = std::env::current_exe()
        .map_err(|e| format!("Failed to locate current executable: {e}"))?;
    let exe_dir = current_exe
        .parent()
        .ok_or_else(|| "Failed to resolve executable directory".to_string())?;
    let staging_dir = exe_dir.join(".orb-update-staging");

    on_progress(t("client.update_extracting").into());
    if archive_asset.name.to_ascii_lowercase().ends_with(".zip") {
        extract_zip_to_dir(&archive_bytes, &staging_dir)?;
    } else {
        extract_tar_gz_to_dir(&archive_bytes, &staging_dir)?;
    }

    on_progress(t("client.update_applying").into());
    schedule_apply_and_restart(&current_exe, exe_dir, &staging_dir)?;
    Ok(())
}

fn extract_tar_gz_to_dir(archive_bytes: &[u8], dest_dir: &Path) -> Result<(), String> {
    if dest_dir.exists() {
        std::fs::remove_dir_all(dest_dir)
            .map_err(|e| format!("Failed to clean staging directory: {e}"))?;
    }
    std::fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Failed to create staging directory: {e}"))?;

    let tmp_tar = std::env::temp_dir().join(format!("orb-update-{}.tar.gz", std::process::id()));
    std::fs::write(&tmp_tar, archive_bytes)
        .map_err(|e| format!("Failed to write temporary archive: {e}"))?;

    let status = std::process::Command::new("tar")
        .args(["-xzf", &tmp_tar.to_string_lossy(), "-C", &dest_dir.to_string_lossy()])
        .status()
        .map_err(|e| format!("Failed to run tar to extract update: {e}"))?;
    let _ = std::fs::remove_file(&tmp_tar);
    if !status.success() {
        return Err("Failed to extract .tar.gz update archive".into());
    }

    let expected_bin = if cfg!(windows) { "orb-client.exe" } else { "orb-client" };
    if !dest_dir.join(expected_bin).is_file() {
        return Err(format!("Update archive did not contain {expected_bin}"));
    }
    Ok(())
}

#[cfg(windows)]
fn schedule_apply_and_restart(
    current_exe: &Path,
    exe_dir: &Path,
    staging_dir: &Path,
) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let script_path = std::env::temp_dir().join(format!("orb-update-{}.cmd", std::process::id()));

    let exe_dir_str = exe_dir.to_string_lossy();
    let staging_str = staging_dir.to_string_lossy();
    let target_exe_str = current_exe.to_string_lossy();

    // Wait for both `--settings` and the parent daemon to release `orb-client.exe`
    // using `ping` (console-safe; unlike `timeout`, it never fails when stdin is
    // piped/null). On failure, clean staging and relaunch the existing binary so
    // the pilot is never left with a closed client.
    let script = format!(
        "@echo off\r\n\
         setlocal\r\n\
         set \"SRC={staging_str}\"\r\n\
         set \"DST={exe_dir_str}\"\r\n\
         set \"EXE={target_exe_str}\"\r\n\
         for /L %%i in (1,1,30) do (\r\n\
           copy /Y \"%SRC%\\orb-client.exe\" \"%EXE%\" >nul 2>&1 && goto copied\r\n\
           ping -n 2 127.0.0.1 >nul\r\n\
         )\r\n\
         rmdir /S /Q \"%SRC%\" >nul 2>&1\r\n\
         start \"\" \"%EXE%\" --open-settings\r\n\
         del /F /Q \"%~f0\" >nul 2>&1\r\n\
         exit /B 1\r\n\
         :copied\r\n\
         xcopy /E /I /Y /Q \"%SRC%\\*\" \"%DST%\\\" >nul 2>&1\r\n\
         rmdir /S /Q \"%SRC%\" >nul 2>&1\r\n\
         start \"\" \"%EXE%\" --open-settings\r\n\
         del /F /Q \"%~f0\" >nul 2>&1\r\n"
    );

    std::fs::write(&script_path, script)
        .map_err(|e| format!("Failed to write update helper script: {e}"))?;

    std::process::Command::new("cmd.exe")
        .args(["/C", &script_path.to_string_lossy()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Failed to launch update helper: {e}"))?;

    Ok(())
}

#[cfg(not(windows))]
fn schedule_apply_and_restart(
    current_exe: &Path,
    exe_dir: &Path,
    staging_dir: &Path,
) -> Result<(), String> {
    let staged_bin = staging_dir.join("orb-client");
    std::fs::rename(&staged_bin, current_exe)
        .map_err(|e| format!("Failed to replace executable: {e}"))?;
    let _ = std::fs::remove_dir_all(staging_dir);
    std::process::Command::new(current_exe)
        .arg("--open-settings")
        .current_dir(exe_dir)
        .spawn()
        .map_err(|e| format!("Failed to relaunch updated client: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn normalize_and_candidate_tags_handle_alpha_and_stable() {
        assert_eq!(normalize_version("v0.2.0-Alpha.1"), "0.2.0-alpha.1");
        assert_eq!(normalize_version("0.2.0-alpha.1"), "0.2.0-alpha.1");
        assert_eq!(
            candidate_tags("0.2.0-alpha.1"),
            vec!["v0.2.0-alpha.1".to_string(), "0.2.0-alpha.1".to_string()]
        );
        assert_eq!(
            candidate_tags("v1.0.0"),
            vec!["v1.0.0".to_string(), "1.0.0".to_string()]
        );
    }

    #[test]
    fn find_matching_release_supports_alpha_prereleases_and_skips_drafts() {
        let releases = vec![
            GitHubRelease {
                tag_name: "v0.3.0-alpha.2".into(),
                draft: true,
                prerelease: true,
                assets: vec![],
            },
            GitHubRelease {
                tag_name: "v0.3.0-alpha.1".into(),
                draft: false,
                prerelease: true,
                assets: vec![],
            },
            GitHubRelease {
                tag_name: "v0.2.0".into(),
                draft: false,
                prerelease: false,
                assets: vec![],
            },
        ];

        assert!(find_matching_release(&releases, "0.3.0-alpha.2").is_none());
        let matched = find_matching_release(&releases, "0.3.0-alpha.1").unwrap();
        assert_eq!(matched.tag_name, "v0.3.0-alpha.1");
        assert!(matched.prerelease);

        let stable = find_matching_release(&releases, "V0.2.0").unwrap();
        assert_eq!(stable.tag_name, "v0.2.0");
    }

    #[test]
    fn select_zip_and_sha256_assets() {
        let assets = vec![
            ReleaseAsset {
                name: "orb-client-v0.2.0-alpha.1-linux-x64.tar.gz".into(),
                browser_download_url: "https://example/linux.tar.gz".into(),
            },
            ReleaseAsset {
                name: "orb-client-v0.2.0-alpha.1-windows-x64.zip".into(),
                browser_download_url: "https://example/win.zip".into(),
            },
            ReleaseAsset {
                name: "orb-client-v0.2.0-alpha.1-windows-x64.zip.sha256".into(),
                browser_download_url: "https://example/win.zip.sha256".into(),
            },
        ];
        let win = select_archive_asset_for(&assets, true).unwrap();
        assert_eq!(win.name, "orb-client-v0.2.0-alpha.1-windows-x64.zip");
        let sha = select_sha256_asset(&assets, &win.name).unwrap();
        assert_eq!(sha.name, "orb-client-v0.2.0-alpha.1-windows-x64.zip.sha256");

        let linux = select_archive_asset_for(&assets, false).unwrap();
        assert_eq!(linux.name, "orb-client-v0.2.0-alpha.1-linux-x64.tar.gz");
    }

    #[test]
    fn verify_sha256_accepts_matching_and_rejects_bad() {
        let payload = b"hello orb update";
        let hex: String = digest(&SHA256, payload)
            .as_ref()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert!(verify_sha256(payload, &format!("{hex}  orb-client.zip")).is_ok());
        assert!(verify_sha256(payload, "0000000000000000000000000000000000000000000000000000000000000000").is_err());
        assert!(verify_sha256(payload, "not-a-hash").is_err());
    }

    #[test]
    fn extract_zip_extracts_binary_and_rejects_missing_binary() {
        let mut buf = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut buf);
            let opts = zip::write::SimpleFileOptions::default();
            let bin_name = if cfg!(windows) { "orb-client.exe" } else { "orb-client" };
            writer.start_file(bin_name, opts).unwrap();
            writer.write_all(b"fake-binary").unwrap();
            writer.start_file("THIRD-PARTY-NOTICES.txt", opts).unwrap();
            writer.write_all(b"notices").unwrap();
            writer.finish().unwrap();
        }

        let dir = std::env::temp_dir().join(format!("orb-updater-test-{}", std::process::id()));
        extract_zip_to_dir(buf.get_ref(), &dir).unwrap();
        assert!(dir.join("THIRD-PARTY-NOTICES.txt").is_file());
        let _ = std::fs::remove_dir_all(&dir);

        // Archive without the binary must be rejected.
        let mut empty_buf = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut empty_buf);
            let opts = zip::write::SimpleFileOptions::default();
            writer.start_file("README.txt", opts).unwrap();
            writer.write_all(b"no exe here").unwrap();
            writer.finish().unwrap();
        }
        assert!(extract_zip_to_dir(empty_buf.get_ref(), &dir).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
