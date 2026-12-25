//! Secret encryption for the client store.
//!
//! The key is derived with HKDF-SHA256 from a per-database random salt and the
//! Windows machine GUID, so `orb.db` is machine-bound: copying it to another
//! machine yields an unreadable `secrets` table by design. Only `secrets` rows
//! are encrypted; `settings` rows stay plaintext on purpose.

use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use ring::hkdf::{Salt, HKDF_SHA256};
use ring::rand::SecureRandom;

/// HKDF info string — versioned so a future format change can re-derive.
pub const HKDF_INFO: &[u8] = b"orb-client-v1";
/// Derived key length (AES-256).
pub const KEY_LEN: usize = 32;
/// AES-GCM standard nonce length.
pub const NONCE_LEN: usize = 12;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CryptoError {
    KeyLength(usize),
    NonceLength(usize),
    Decrypt,
}

impl std::fmt::Display for CryptoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::KeyLength(n) => write!(f, "key must be {KEY_LEN} bytes, got {n}"),
            Self::NonceLength(n) => write!(f, "nonce must be {NONCE_LEN} bytes, got {n}"),
            Self::Decrypt => write!(f, "failed to decrypt secret"),
        }
    }
}

impl std::error::Error for CryptoError {}

/// Fixed output length for HKDF-Expand (ring 0.17 takes a `KeyType`, not usize).
struct FixedLen(usize);
impl ring::hkdf::KeyType for FixedLen {
    fn len(&self) -> usize {
        self.0
    }
}

/// HKDF-SHA256(salt, ikm, info = "orb-client-v1") → 32-byte key.
pub fn derive_key(salt: &[u8], ikm: &[u8]) -> [u8; KEY_LEN] {
    let salt = Salt::new(HKDF_SHA256, salt);
    let prk = salt.extract(ikm);
    let okm = prk
        .expand(&[HKDF_INFO], FixedLen(KEY_LEN))
        .expect("HKDF-SHA256 expand failed");
    let mut out = [0u8; KEY_LEN];
    okm.fill(&mut out).expect("HKDF-SHA256 fill failed");
    out
}

/// AES-256-GCM seal. Returns `(ciphertext || tag, nonce)`.
pub fn encrypt(key: &[u8; KEY_LEN], plaintext: &[u8]) -> Result<(Vec<u8>, Vec<u8>), CryptoError> {
    let unbound = UnboundKey::new(&AES_256_GCM, key).map_err(|_| CryptoError::KeyLength(key.len()))?;
    let key = LessSafeKey::new(unbound);

    let mut nonce = [0u8; NONCE_LEN];
    ring::rand::SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| CryptoError::NonceLength(nonce.len()))?;

    let mut buf = plaintext.to_vec();
    let tag = key
        .seal_in_place_separate_tag(Nonce::assume_unique_for_key(nonce), Aad::empty(), &mut buf)
        .map_err(|_| CryptoError::Decrypt)?;

    let mut out = Vec::with_capacity(buf.len() + tag.as_ref().len());
    out.extend_from_slice(&buf);
    out.extend_from_slice(tag.as_ref());
    Ok((out, nonce.to_vec()))
}

/// AES-256-GCM open. `ciphertext` is `ciphertext || tag`.
pub fn decrypt(key: &[u8; KEY_LEN], ciphertext: &[u8], nonce: &[u8]) -> Result<Vec<u8>, CryptoError> {
    if nonce.len() != NONCE_LEN {
        return Err(CryptoError::NonceLength(nonce.len()));
    }
    let unbound = UnboundKey::new(&AES_256_GCM, key).map_err(|_| CryptoError::KeyLength(key.len()))?;
    let key = LessSafeKey::new(unbound);

    let mut buf = ciphertext.to_vec();
    let nonce_arr: &[u8; NONCE_LEN] = nonce.try_into().map_err(|_| CryptoError::NonceLength(nonce.len()))?;
    let opened = key
        .open_in_place(Nonce::assume_unique_for_key(*nonce_arr), Aad::empty(), &mut buf)
        .map_err(|_| CryptoError::Decrypt)?;
    // ring truncates the slice to the plaintext length (tag stripped); copy it out.
    Ok(opened.to_vec())
}

/// Machine-bound input material for the HKDF.
///
/// - Windows: reads the `MachineGuid` value of `HKLM\SOFTWARE\Microsoft\Cryptography`.
/// - Linux: reads `/etc/machine-id` (or `/var/lib/dbus/machine-id`).
/// - Fallback: SHA-256 of hostname + username.
pub fn machine_ikm() -> Vec<u8> {
    #[cfg(windows)]
    {
        if let Some(guid) = read_machine_guid() {
            return guid.into_bytes();
        }
    }
    #[cfg(target_os = "linux")]
    {
        for path in ["/etc/machine-id", "/var/lib/dbus/machine-id"] {
            if let Ok(id) = std::fs::read_to_string(path) {
                let trimmed = id.trim();
                if !trimmed.is_empty() {
                    return trimmed.as_bytes().to_vec();
                }
            }
        }
    }
    fallback_ikm()
}

/// Guessable, so only used where the machine has no ID.
pub fn fallback_ikm() -> Vec<u8> {
    let host = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "unknown-host".to_string());
    let user = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "unknown-user".to_string());
    let digest = ring::digest::digest(&ring::digest::SHA256, format!("{host}:{user}").as_bytes());
    digest.as_ref().to_vec()
}

#[cfg(windows)]
fn read_machine_guid() -> Option<String> {
    use windows_sys::Win32::System::Registry::{
        HKEY_LOCAL_MACHINE, RegCloseKey, RegOpenKeyExW, RegQueryValueExW,
    };

    const KEY_READ: u32 = 0x20019;
    const REG_SZ: u32 = 1;

    let sub_key: Vec<u16> = "SOFTWARE\\Microsoft\\Cryptography\0"
        .encode_utf16()
        .collect();
    let value_name: Vec<u16> = "MachineGuid\0".encode_utf16().collect();

    unsafe {
        let mut hkey = std::ptr::null_mut();
        let status = RegOpenKeyExW(HKEY_LOCAL_MACHINE, sub_key.as_ptr(), 0, KEY_READ, &mut hkey);
        if status != 0 || hkey.is_null() {
            return None;
        }

        let mut buf = [0u16; 64];
        let mut buf_len = (buf.len() * 2) as u32;
        let mut value_type = 0u32;
        let status = RegQueryValueExW(
            hkey,
            value_name.as_ptr(),
            std::ptr::null_mut(),
            &mut value_type,
            buf.as_mut_ptr() as *mut u8,
            &mut buf_len,
        );
        RegCloseKey(hkey);

        if status != 0 || value_type != REG_SZ {
            return None;
        }
        let len = (buf_len as usize) / 2;
        let s = String::from_utf16_lossy(&buf[..len]);
        let s = s.trim_end_matches('\0').trim().to_string();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn salt() -> [u8; 32] {
        ring::rand::generate::<[u8; 32]>(&ring::rand::SystemRandom::new())
            .unwrap()
            .expose()
    }

    #[test]
    fn key_is_deterministic_for_same_salt_and_ikm() {
        let s = salt();
        let ikm = b"machine-guid-abc".to_vec();
        assert_eq!(derive_key(&s, &ikm), derive_key(&s, &ikm));
    }

    #[test]
    fn key_differs_across_salts() {
        let ikm = b"machine-guid-abc".to_vec();
        assert_ne!(derive_key(&salt(), &ikm), derive_key(&salt(), &ikm));
    }

    #[test]
    fn encrypt_decrypt_round_trip() {
        let key = derive_key(&salt(), b"ikm");
        let msg = b"super-secret-token".to_vec();
        let (ct, nonce) = encrypt(&key, &msg).unwrap();
        assert_eq!(decrypt(&key, &ct, &nonce).unwrap(), msg);
    }

    #[test]
    fn tampered_ciphertext_fails() {
        let key = derive_key(&salt(), b"ikm");
        let (mut ct, nonce) = encrypt(&key, b"hello").unwrap();
        ct[0] ^= 0xff;
        assert_eq!(decrypt(&key, &ct, &nonce), Err(CryptoError::Decrypt));
    }

    #[test]
    fn wrong_salt_fails() {
        let key_a = derive_key(&salt(), b"ikm");
        let key_b = derive_key(&salt(), b"ikm");
        let (ct, nonce) = encrypt(&key_a, b"hello").unwrap();
        assert_eq!(decrypt(&key_b, &ct, &nonce), Err(CryptoError::Decrypt));
    }

    #[test]
    #[cfg(windows)]
    fn machine_ikm_uses_the_machine_guid() {
        assert_ne!(machine_ikm(), fallback_ikm());
    }
}