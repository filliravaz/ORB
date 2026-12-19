//! Minimal runtime i18n: two parallel key/value tables (EN source of truth,
//! IT mirror) selected by a global [`Locale`]. No dependencies, no macros —
//! [`t`] / [`t_fmt`] are plain lookups so any thread (UI, hotkey handler,
//! tray) can translate without borrowing the app.

use std::sync::atomic::{AtomicU8, Ordering};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Locale {
    En,
    It,
}

/// 0 = En, 1 = It. Relaxed is enough: the locale only steers UI text.
static LOCALE: AtomicU8 = AtomicU8::new(0);

pub fn set_locale(l: Locale) {
    LOCALE.store(l as u8, Ordering::Relaxed);
}

pub fn locale() -> Locale {
    if LOCALE.load(Ordering::Relaxed) == 1 {
        Locale::It
    } else {
        Locale::En
    }
}

// ---------------------------------------------------------------------------
// Tables — EN is the source of truth; IT mirrors 1:1 (parity is test-enforced).
// Placeholders are {0}, {1}, ... and are substituted by [`t_fmt`].
// ---------------------------------------------------------------------------

static EN: [(&str, &str); 107] = [
    // common.*
    ("common.comms_help", "Requesting immediate assistance!"),
    ("common.comms_ack", "Copy / En route"),
    // status.*
    ("status.offline", "OFFLINE"),
    ("status.connecting", "CONNECTING"),
    ("status.online", "ONLINE"),
    ("status.auth", "AUTH"),
    ("status.err", "ERR"),
    // hotkey.*
    ("hotkey.toggle_interact", "Toggle Interact"),
    ("hotkey.call_for_help", "Call For Help"),
    ("hotkey.ack_alert", "Ack Alert"),
    ("hotkey.toggle_hud", "Toggle HUD"),
    ("hotkey.settings", "Settings"),
    ("hotkey.invalid_binding", "'{0}' is not a valid binding for {1}"),
    ("hotkey.conflict", "'{0}' is already used by {1} — pick a different key for {2}"),
    // window.*
    ("window.title_hud", "ORB HUD"),
    ("window.title_settings", "ORB — Settings"),
    // tray.*
    ("tray.tooltip", "ORB HUD"),
    ("tray.show_overlay", "Show overlay"),
    ("tray.exit", "Exit"),
    // client.* — chrome
    ("client.tab_status", "STATUS"),
    ("client.tab_settings", "SETTINGS"),
    ("client.simple", "Simple"),
    ("client.advanced", "Advanced"),
    ("client.hint_settings", "settings"),
    ("client.hint_hud", "hud"),
    ("client.hint_help", "help"),
    // client.* — card / subsection titles
    ("client.card_connection", "Connection"),
    ("client.card_client_service", "Client service"),
    ("client.card_fleet", "Fleet"),
    ("client.card_account", "Account & session"),
    ("client.card_hotkeys", "Hotkeys & input"),
    ("client.card_telemetry", "Telemetry & profile"),
    ("client.card_consent", "Profile consent"),
    ("client.card_overlay", "Overlay & display"),
    ("client.sub_session", "Session"),
    ("client.sub_bindings", "Bindings"),
    ("client.sub_profile", "Profile"),
    ("client.sub_blacklist", "Blacklist"),
    ("client.sub_geometry", "Geometry"),
    ("client.sub_debug", "Debug"),
    ("client.tag_debug", "DEBUG"),
    ("client.tag_tbd", "TBD"),
    // client.* — kv labels
    ("client.kv_sc_grpc", "SC gRPC"),
    ("client.kv_relay_tls", "Relay TLS"),
    ("client.kv_rtt", "RTT"),
    ("client.kv_fetcher", "fetcher"),
    ("client.kv_throttler", "throttler"),
    ("client.kv_store", "store"),
    ("client.kv_relay_token", "relay token"),
    ("client.kv_callsign", "callsign"),
    ("client.kv_source", "source"),
    ("client.kv_rates", "rates"),
    ("client.kv_language", "language"),
    // client.* — hints / notices / buttons / pills / templates
    ("client.fleet_hint", "server sends \"info\" — rendered info-by-info when ready"),
    ("client.hint_token", "paste relay token"),
    ("client.hint_callsign", "callsign"),
    ("client.save", "Save"),
    ("client.log_out", "Log out"),
    ("client.record", "Record"),
    ("client.reset_defaults", "Reset defaults"),
    ("client.pill_ok", "OK"),
    ("client.pill_off", "OFF"),
    ("client.pill_token_stored", "token stored"),
    ("client.pill_no_token", "no token"),
    ("client.relay_rejected", "Relay rejected the token — paste a valid one and Save."),
    ("client.relay_error", "Relay error: {0}"),
    ("client.saved", "Saved."),
    ("client.press_key", "press a key…"),
    ("client.source_rev", "server · rev {0}"),
    ("client.rates", "{0} Hz / {1} Hz"),
    ("client.read_only", " (read-only)"),
    ("client.blacklist_hint", "toggled off = not sent to server"),
    ("client.resizable", "resizable"),
    ("client.geometry_hint", "drag header · resize corner · min 320×160"),
    ("client.debug_hint", "show debug line on overlay"),
    ("client.notice_token_empty", "Paste a relay token before saving."),
    ("client.notice_saved", "Account saved — relay reconnecting."),
    ("client.notice_logged_out", "Logged out — token dropped."),
    // overlay.*
    ("overlay.fleet", "FLEET: {0}"),
    ("overlay.mode_interact", "[{0}] INTERACT"),
    ("overlay.mode_locked", "[{0}] LOCKED"),
    ("overlay.passphrase_required", "SC telemetry passphrase required"),
    ("overlay.passphrase_hint", "Press [{0}] to paste passphrase from SC Options"),
    ("overlay.crime_stat", "CS {0}"),
    ("overlay.hull_line", "HULL {0}%  SHLD {1}%  SPD {2} m/s  ALT {3} m"),
    ("overlay.btn_help", "[{0}] HELP"),
    ("overlay.btn_ack", "[{0}] ACK"),
    ("overlay.btn_hide", "[{0}] HIDE"),
    ("overlay.tag_sos", "SOS"),
    ("overlay.tag_ack", "ACK"),
    ("overlay.tag_ctr", "CTR"),
    ("overlay.tag_msg", "MSG"),
    ("overlay.ack_suffix", " [ACK: {0}]"),
    ("overlay.alert_line", "{0}: {1} ({2}s){3}"),
    ("overlay.hint_passphrase", "SC telemetry passphrase..."),
    ("overlay.btn_link", "LINK SC"),
    ("overlay.hint_message", "Fleet message..."),
    ("overlay.btn_send", "SEND"),
    ("overlay.status_fmt", "{0}:{1}"),
    // consent.* (S9 profile consent flow)
    ("consent.title", "Telemetry profile rev {0} — approve?"),
    ("consent.approve", "Approve"),
    ("consent.deny", "Deny"),
    ("consent.hint", "Press [{0}] to approve or deny"),
    ("consent.diff_rates", "rates {0} → {1}"),
    ("consent.diff_categories", "disabled categories: {0}"),
    ("consent.diff_fields", "disabled fields: {0}"),
    ("consent.diff_callsign", "callsign {0} → {1}"),
];

static IT: [(&str, &str); 107] = [
    // common.*
    ("common.comms_help", "Richiesta di assistenza immediata!"),
    ("common.comms_ack", "Ricevuto / In arrivo"),
    // status.*
    ("status.offline", "OFFLINE"),
    ("status.connecting", "IN CONNESSIONE"),
    ("status.online", "ONLINE"),
    ("status.auth", "AUTH"),
    ("status.err", "ERR"),
    // hotkey.*
    ("hotkey.toggle_interact", "Attiva interazione"),
    ("hotkey.call_for_help", "Chiama aiuto"),
    ("hotkey.ack_alert", "Conferma allarme"),
    ("hotkey.toggle_hud", "Mostra/nascondi HUD"),
    ("hotkey.settings", "Impostazioni"),
    ("hotkey.invalid_binding", "'{0}' non è un binding valido per {1}"),
    ("hotkey.conflict", "'{0}' è già usato da {1} — scegli un tasto diverso per {2}"),
    // window.*
    ("window.title_hud", "ORB HUD"),
    ("window.title_settings", "ORB — Impostazioni"),
    // tray.*
    ("tray.tooltip", "ORB HUD"),
    ("tray.show_overlay", "Mostra overlay"),
    ("tray.exit", "Esci"),
    // client.* — chrome
    ("client.tab_status", "STATO"),
    ("client.tab_settings", "IMPOSTAZIONI"),
    ("client.simple", "Semplice"),
    ("client.advanced", "Avanzato"),
    ("client.hint_settings", "impostazioni"),
    ("client.hint_hud", "HUD"),
    ("client.hint_help", "aiuto"),
    // client.* — card / subsection titles
    ("client.card_connection", "Connessione"),
    ("client.card_client_service", "Servizio client"),
    ("client.card_fleet", "Flotta"),
    ("client.card_account", "Account e sessione"),
    ("client.card_hotkeys", "Tasti di scelta e input"),
    ("client.card_telemetry", "Telemetria e profilo"),
    ("client.card_consent", "Consenso profilo"),
    ("client.card_overlay", "Overlay e display"),
    ("client.sub_session", "Sessione"),
    ("client.sub_bindings", "Binding"),
    ("client.sub_profile", "Profilo"),
    ("client.sub_blacklist", "Blacklist"),
    ("client.sub_geometry", "Geometria"),
    ("client.sub_debug", "Debug"),
    ("client.tag_debug", "DEBUG"),
    ("client.tag_tbd", "TBD"),
    // client.* — kv labels
    ("client.kv_sc_grpc", "SC gRPC"),
    ("client.kv_relay_tls", "Relay TLS"),
    ("client.kv_rtt", "RTT"),
    ("client.kv_fetcher", "fetcher"),
    ("client.kv_throttler", "throttler"),
    ("client.kv_store", "store"),
    ("client.kv_relay_token", "token relay"),
    ("client.kv_callsign", "callsign"),
    ("client.kv_source", "sorgente"),
    ("client.kv_rates", "rate"),
    ("client.kv_language", "lingua"),
    // client.* — hints / notices / buttons / pills / templates
    ("client.fleet_hint", "il server invia \"info\" — mostrata info-per-info quando pronta"),
    ("client.hint_token", "incolla il token relay"),
    ("client.hint_callsign", "callsign"),
    ("client.save", "Salva"),
    ("client.log_out", "Esci"),
    ("client.record", "Registra"),
    ("client.reset_defaults", "Ripristina predefiniti"),
    ("client.pill_ok", "OK"),
    ("client.pill_off", "OFF"),
    ("client.pill_token_stored", "token salvato"),
    ("client.pill_no_token", "nessun token"),
    ("client.relay_rejected", "Il relay ha rifiutato il token — incollane uno valido e Salva."),
    ("client.relay_error", "Errore relay: {0}"),
    ("client.saved", "Salvato."),
    ("client.press_key", "premi un tasto…"),
    ("client.source_rev", "server · rev {0}"),
    ("client.rates", "{0} Hz / {1} Hz"),
    ("client.read_only", " (sola lettura)"),
    ("client.blacklist_hint", "disattivato = non inviato al server"),
    ("client.resizable", "ridimensionabile"),
    ("client.geometry_hint", "trascina l'intestazione · ridimensiona dall'angolo · min 320×160"),
    ("client.debug_hint", "mostra la riga di debug sull'overlay"),
    ("client.notice_token_empty", "Incolla un token relay prima di salvare."),
    ("client.notice_saved", "Account salvato — il relay si riconnette."),
    ("client.notice_logged_out", "Disconnesso — token eliminato."),
    // overlay.*
    ("overlay.fleet", "FLOTTA: {0}"),
    ("overlay.mode_interact", "[{0}] INTERAZIONE"),
    ("overlay.mode_locked", "[{0}] BLOCCATO"),
    ("overlay.passphrase_required", "Passphrase telemetria SC richiesta"),
    ("overlay.passphrase_hint", "Premi [{0}] per incollare la passphrase dalle Opzioni SC"),
    ("overlay.crime_stat", "CS {0}"),
    ("overlay.hull_line", "SCAFO {0}%  SCUDO {1}%  VEL {2} m/s  QUOTA {3} m"),
    ("overlay.btn_help", "[{0}] AIUTO"),
    ("overlay.btn_ack", "[{0}] ACK"),
    ("overlay.btn_hide", "[{0}] NASCONDI"),
    ("overlay.tag_sos", "SOS"),
    ("overlay.tag_ack", "ACK"),
    ("overlay.tag_ctr", "CTR"),
    ("overlay.tag_msg", "MSG"),
    ("overlay.ack_suffix", " [ACK: {0}]"),
    ("overlay.alert_line", "{0}: {1} ({2}s){3}"),
    ("overlay.hint_passphrase", "Passphrase telemetria SC..."),
    ("overlay.btn_link", "COLLEGA SC"),
    ("overlay.hint_message", "Messaggio flotta..."),
    ("overlay.btn_send", "INVIA"),
    ("overlay.status_fmt", "{0}:{1}"),
    // consent.* (S9 profile consent flow)
    ("consent.title", "Profilo telemetria rev {0} — approvare?"),
    ("consent.approve", "Approva"),
    ("consent.deny", "Rifiuta"),
    ("consent.hint", "Premi [{0}] per approvare o rifiutare"),
    ("consent.diff_rates", "rate {0} → {1}"),
    ("consent.diff_categories", "categorie disattivate: {0}"),
    ("consent.diff_fields", "campi disattivati: {0}"),
    ("consent.diff_callsign", "callsign {0} → {1}"),
];

fn lookup(table: &[(&'static str, &'static str)], key: &str) -> Option<&'static str> {
    table.iter().find(|(k, _)| *k == key).map(|(_, v)| *v)
}

/// Translate through `table`, falling back to EN, then to the key itself.
/// `key` is `'static` because the last fallback leg returns it verbatim.
fn t_in(table: &[(&'static str, &'static str)], key: &'static str) -> &'static str {
    lookup(table, key).or_else(|| lookup(&EN, key)).unwrap_or(key)
}

/// Current-locale translation of `key`.
pub fn t(key: &'static str) -> &'static str {
    let table: &[(&'static str, &'static str)] = match locale() {
        Locale::It => &IT,
        Locale::En => &EN,
    };
    t_in(table, key)
}

/// [`t`] with `{0}`, `{1}`, ... placeholders replaced by `args`.
pub fn t_fmt(key: &'static str, args: &[&str]) -> String {
    let mut s = t(key).to_string();
    for (i, arg) in args.iter().enumerate() {
        s = s.replace(&format!("{{{i}}}"), arg);
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    // Locale is process-global; serialize the tests that flip it. Poisoning
    // from a failed assert must not cascade into the other locale tests.
    static LOCALE_LOCK: Mutex<()> = Mutex::new(());

    fn lock_locale() -> std::sync::MutexGuard<'static, ()> {
        LOCALE_LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    #[test]
    fn unknown_key_returns_key() {
        let _g = lock_locale();
        assert_eq!(t("no.such.key"), "no.such.key");
    }

    #[test]
    fn it_locale_falls_back_to_en_for_missing_key() {
        let _g = lock_locale();
        set_locale(Locale::It);
        // An empty primary table exercises the EN fallback leg of the chain:
        // a key missing from the active table resolves through EN, never to
        // the key itself.
        assert_eq!(t_in(&[], "common.comms_help"), "Requesting immediate assistance!");
        set_locale(Locale::En);
    }

    #[test]
    fn en_it_tables_have_identical_key_sets() {
        let mut en: Vec<&str> = EN.iter().map(|(k, _)| *k).collect();
        let mut it: Vec<&str> = IT.iter().map(|(k, _)| *k).collect();
        en.sort_unstable();
        it.sort_unstable();
        assert_eq!(en, it, "EN and IT key sets must mirror 1:1");
    }

    #[test]
    fn set_locale_switches_output() {
        let _g = lock_locale();
        set_locale(Locale::It);
        assert_eq!(t("client.save"), "Salva");
        set_locale(Locale::En);
        assert_eq!(t("client.save"), "Save");
    }

    #[test]
    fn t_fmt_substitutes_placeholders() {
        let _g = lock_locale();
        assert_eq!(t_fmt("client.rates", &["5", "1"]), "5 Hz / 1 Hz");
        assert_eq!(
            t_fmt("hotkey.conflict", &["F8", "A", "B"]),
            "'F8' is already used by A — pick a different key for B"
        );
    }
}