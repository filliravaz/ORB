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

static EN: [(&str, &str); 200] = [
    // common.*
    ("common.comms_help", "Requesting immediate assistance!"),
    ("common.comms_ack", "Copy / En route"),
    ("common.help_queued", "NOT SENT YET: sent on reconnect within 5 min"),
    ("common.help_not_sent", "NOT SENT: call again if you still need help"),
    ("common.help_comms_off", "NOT SENT: fleet comms are off in your profile"),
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
    ("hotkey.reg_title", "Some global hotkeys could not be registered"),
    ("hotkey.reg_hint", "Another application (e.g. OBS, NVIDIA/AMD overlay, Discord) may already own these keys. Rebind them in Hotkeys."),
    ("hotkey.reg_in_use", "{0} ({1}) — already in use by another app"),
    ("hotkey.reg_failed", "{0} ({1}) — registration failed (error {2})"),
    ("hotkey.pill_in_use", "in use"),
    // window.*
    ("window.title_hud", "ORB HUD"),
    ("window.title_settings", "ORB — Control Center"),
    // tray.*
    ("tray.tooltip", "ORB — Operational Relay Board"),
    ("tray.open_client", "Open Control Center"),
    ("tray.show_overlay", "Show overlay"),
    ("tray.hide_overlay", "Hide overlay"),
    ("tray.lock_overlay", "Lock overlay"),
    ("tray.unlock_overlay", "Unlock overlay"),
    ("tray.reset_overlay", "Reset overlay position"),
    ("tray.exit", "Quit ORB"),
    // client.* — chrome & navigation
    ("client.brand_sub", "Telemetry Client"),
    ("client.nav_overview", "Overview"),
    ("client.nav_connection", "Connection"),
    ("client.nav_overlay", "Overlay"),
    ("client.nav_hotkeys", "Hotkeys"),
    ("client.nav_telemetry", "Telemetry"),
    ("client.nav_fleet", "Fleet"),
    ("client.overview_desc", "Live telemetry links, profile status, and quick overlay controls."),
    ("client.connection_desc", "Configure relay authentication, endpoints, and Star Citizen linking."),
    ("client.overlay_desc", "Control the transparent in-game tactical HUD overlay."),
    ("client.hotkeys_desc", "Global hotkeys active even while Star Citizen is focused."),
    ("client.telemetry_desc", "Active server telemetry profile and local send blacklist."),
    ("client.tab_status", "STATUS"),
    ("client.tab_settings", "SETTINGS"),
    ("client.simple", "Simple"),
    ("client.advanced", "Advanced"),
    ("client.hint_settings", "control center"),
    ("client.hint_hud", "toggle HUD"),
    ("client.hint_help", "help"),
    // client.* — card / subsection titles
    ("client.card_connection", "Connection status"),
    ("client.card_quick_actions", "Quick actions"),
    ("client.card_client_service", "Client service"),
    ("client.card_fleet", "Fleet"),
    ("client.card_account", "Relay account"),
    ("client.card_sc_link", "Star Citizen link"),
    ("client.card_hotkeys", "Hotkeys & input"),
    ("client.card_telemetry", "Telemetry & profile"),
    ("client.card_consent", "Profile consent required"),
    ("client.card_uri_confirm", "Confirm relay connection"),
    ("client.uri_confirm_body", "An orb:// link requested switching your relay configuration. Approve to apply?"),
    ("client.uri_confirm_server", "Server: {0} → {1}"),
    ("client.uri_confirm_token", "Token: {0}"),
    ("client.uri_confirm_applied", "Relay connection updated from orb:// link."),
    ("client.uri_confirm_stale", "The pending orb:// link changed or expired — review the current request."),
    ("client.card_overlay", "Display & behavior"),
    ("client.sub_session", "Session"),
    ("client.sub_bindings", "Bindings"),
    ("client.sub_profile", "Active profile"),
    ("client.sub_blacklist", "Local send blacklist"),
    ("client.sub_geometry", "Geometry"),
    ("client.sub_debug", "Debug line"),
    ("client.tag_debug", "DEBUG"),
    ("client.tag_tbd", "TBD"),
    ("client.group_fields", "Fields"),
    ("client.group_categories", "Categories"),
    // client.* — kv labels
    ("client.kv_sc_grpc", "Star Citizen gRPC"),
    ("client.kv_relay_tls", "ORB Relay TLS"),
    ("client.kv_rtt", "RTT"),
    ("client.kv_fetcher", "fetcher"),
    ("client.kv_throttler", "throttler"),
    ("client.kv_store", "store"),
    ("client.kv_relay_token", "Relay token"),
    ("client.kv_server_addr", "Relay address"),
    ("client.kv_sc_addr", "SC gRPC address"),
    ("client.kv_sc_passphrase", "SC passphrase"),
    ("client.kv_mock_sc", "Mock telemetry"),
    ("client.kv_callsign", "Callsign"),
    ("client.kv_source", "Source"),
    ("client.kv_rates", "Rates"),
    ("client.kv_language", "Language"),
    ("client.kv_overlay_visible", "Show overlay"),
    ("client.kv_overlay_interact", "Interactive mode"),
    ("client.kv_opacity", "Opacity"),
    ("client.kv_layout_mode", "Layout"),
    ("client.kv_position", "Position"),
    ("client.kv_size", "Size"),
    // client.* — hints / notices / buttons / pills / templates
    ("client.pilots_online", "{0} online"),
    ("client.btn_configure_conn", "Configure connection"),
    ("client.btn_open_web", "Open web view"),
    ("client.ctx_cut", "Cut"),
    ("client.ctx_copy", "Copy"),
    ("client.ctx_paste", "Paste"),
    ("client.ctx_select_all", "Select all"),
    ("client.show", "Show"),
    ("client.hide", "Hide"),
    ("client.cancel", "Cancel"),
    ("client.save_endpoints", "Save endpoints"),
    ("client.mode_standard", "Standard"),
    ("client.mode_compact", "Compact"),
    ("client.interact_hint", "Allow clicking and dragging the overlay"),
    ("client.mock_sc_hint", "Simulate telemetry when SC is closed (restart to apply)"),
    ("client.fleet_hint", "Fleet summary updates live from the relay server."),
    ("client.hint_token", "paste relay token"),
    ("client.hint_callsign", "callsign"),
    ("client.save", "Save"),
    ("client.log_out", "Log out"),
    ("client.record", "Record"),
    ("client.reset_defaults", "Reset defaults"),
    ("client.pill_ok", "OK"),
    ("client.pill_off", "OFF"),
    ("client.pill_token_stored", "token stored"),
    ("client.pill_stored", "stored"),
    ("client.pill_no_token", "no token"),
    ("client.relay_rejected", "Relay rejected the token — paste a valid one and Save."),
    ("client.relay_error", "Relay error: {0}"),
    ("client.saved", "Saved."),
    ("client.press_key", "press a key…"),
    ("client.source_rev", "server · rev {0}"),
    ("client.rates", "{0} Hz / {1} Hz"),
    ("client.read_only", "(server-authored)"),
    ("client.blacklist_hint", "Toggled off = excluded from outgoing relay packets immediately."),
    ("client.resizable", "Resizable"),
    ("client.geometry_hint", "Drag header · resize bottom-right corner"),
    ("client.debug_hint", "Show geometry and alert counters on the overlay"),
    ("client.notice_token_empty", "Paste a relay token before saving."),
    ("client.notice_saved", "Account saved — relay reconnecting."),
    ("client.notice_endpoints_saved", "Endpoints saved (restart to apply relay, SC address, or Mock mode changes)."),
    ("client.notice_sc_pass_sent", "SC passphrase saved and sent."),
    ("client.notice_logged_out", "Logged out — token cleared."),
    ("client.warn_hotkeys_title", "Action required: replace default F-key hotkeys"),
    ("client.warn_hotkeys_body", "The default F-key bindings (F8–F11) overlap with Star Citizen's default F-keys. Rebind them to modifier combos (e.g. CTRL+SHIFT+...) so they don't trigger in-game actions."),
    ("client.warn_hotkeys_btn", "Change hotkeys"),
    ("client.warn_relay_title", "Relay connection not set up"),
    ("client.warn_relay_body", "Paste your relay token and verify the server address in Connection to stream telemetry and receive fleet alerts."),
    ("client.update_title", "Update available"),
    ("client.update_body", "Client ({0}) does not match the connected server ({1}). Download and install the matching release from GitHub?"),
    ("client.update_btn", "Update to {0}"),
    ("client.update_retry", "Retry update"),
    ("client.update_manual", "Open GitHub releases"),
    ("client.update_lookup", "Looking up release {0} on GitHub…"),
    ("client.update_downloading", "Downloading {0}…"),
    ("client.update_verifying", "Verifying SHA-256 checksum…"),
    ("client.update_extracting", "Extracting update…"),
    ("client.update_applying", "Applying update and restarting…"),
    ("client.update_restarting", "Restarting ORB Client…"),
    ("client.update_err_no_release", "No GitHub release found matching server version '{0}'"),
    ("client.update_err_no_asset", "Release {0} has no downloadable client archive for this platform"),
    ("client.update_err_http", "GitHub request failed (HTTP {0})"),
    ("client.update_err_network", "Network error: {0}"),
    ("client.update_err_download_http", "Failed to download {0} (HTTP {1})"),
    ("client.update_err_no_checksum", "Release {0} has no SHA-256 checksum for {1}; auto-update aborted"),
    ("client.update_err_checksum_format", "Invalid SHA-256 checksum file format"),
    ("client.update_err_checksum_mismatch", "SHA-256 checksum mismatch (expected {0}, got {1})"),
    ("client.update_err_extract", "Failed to extract update archive: {0}"),
    ("client.update_err_unsafe_path", "Update archive contains an unsafe file path"),
    ("client.update_err_missing_bin", "Update archive did not contain {0}"),
    ("client.update_err_apply", "Failed to apply update: {0}"),
    // overlay.*
    ("overlay.fleet", "FLEET: {0}"),
    ("overlay.warn_hotkeys_body", "Check ORB client — settings need to be configured"),
    ("overlay.warn_relay_title", "RELAY NOT CONFIGURED"),
    ("overlay.warn_relay_body", "Set up relay connection in Settings ({0})"),
    ("overlay.btn_open_settings", "OPEN SETTINGS"),
    ("overlay.wrong_shard_title", "WRONG SHARD — Op is on Shard {0}"),
    ("overlay.wrong_shard_join", "Join: {0}"),
    ("overlay.wrong_shard_hint", "Switch to Shard {0} to join the operation"),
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

static IT: [(&str, &str); 200] = [
    // common.*
    ("common.comms_help", "Richiesta di assistenza immediata!"),
    ("common.comms_ack", "Ricevuto / In arrivo"),
    ("common.help_queued", "NON ANCORA INVIATO: parte se torna online in 5 min"),
    ("common.help_not_sent", "NON INVIATO: richiama se ti serve ancora aiuto"),
    ("common.help_comms_off", "NON INVIATO: comunicazioni spente nel profilo"),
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
    ("hotkey.reg_title", "Alcuni tasti rapidi globali non sono stati registrati"),
    ("hotkey.reg_hint", "Un'altra applicazione (es. OBS, overlay NVIDIA/AMD, Discord) potrebbe già usare questi tasti. Cambiali in Tasti rapidi."),
    ("hotkey.reg_in_use", "{0} ({1}) — già in uso da un'altra app"),
    ("hotkey.reg_failed", "{0} ({1}) — registrazione fallita (errore {2})"),
    ("hotkey.pill_in_use", "in uso"),
    // window.*
    ("window.title_hud", "ORB HUD"),
    ("window.title_settings", "ORB — Centro di Controllo"),
    // tray.*
    ("tray.tooltip", "ORB — Operational Relay Board"),
    ("tray.open_client", "Apri Centro di Controllo"),
    ("tray.show_overlay", "Mostra overlay"),
    ("tray.hide_overlay", "Nascondi overlay"),
    ("tray.lock_overlay", "Blocca overlay"),
    ("tray.unlock_overlay", "Sblocca overlay"),
    ("tray.reset_overlay", "Ripristina posizione overlay"),
    ("tray.exit", "Chiudi ORB"),
    // client.* — chrome & navigation
    ("client.brand_sub", "Client Telemetria"),
    ("client.nav_overview", "Panoramica"),
    ("client.nav_connection", "Connessione"),
    ("client.nav_overlay", "Overlay"),
    ("client.nav_hotkeys", "Tasti rapidi"),
    ("client.nav_telemetry", "Telemetria"),
    ("client.nav_fleet", "Flotta"),
    ("client.overview_desc", "Connessioni live, stato profilo e controlli rapidi overlay."),
    ("client.connection_desc", "Configura token relay, endpoint e collegamento Star Citizen."),
    ("client.overlay_desc", "Controlla l'HUD tattico trasparente in-game."),
    ("client.hotkeys_desc", "Scorciatoie globali attive anche con Star Citizen in primo piano."),
    ("client.telemetry_desc", "Profilo telemetria server attivo e blacklist locale."),
    ("client.tab_status", "STATO"),
    ("client.tab_settings", "IMPOSTAZIONI"),
    ("client.simple", "Semplice"),
    ("client.advanced", "Avanzato"),
    ("client.hint_settings", "centro controllo"),
    ("client.hint_hud", "mostra/nascondi HUD"),
    ("client.hint_help", "aiuto"),
    // client.* — card / subsection titles
    ("client.card_connection", "Stato connessione"),
    ("client.card_quick_actions", "Azioni rapide"),
    ("client.card_client_service", "Servizio client"),
    ("client.card_fleet", "Flotta"),
    ("client.card_account", "Account relay"),
    ("client.card_sc_link", "Collegamento Star Citizen"),
    ("client.card_hotkeys", "Tasti di scelta e input"),
    ("client.card_telemetry", "Telemetria e profilo"),
    ("client.card_consent", "Consenso profilo richiesto"),
    ("client.card_uri_confirm", "Conferma connessione relay"),
    ("client.uri_confirm_body", "Un link orb:// ha richiesto di cambiare la configurazione relay. Approvare?"),
    ("client.uri_confirm_server", "Server: {0} → {1}"),
    ("client.uri_confirm_token", "Token: {0}"),
    ("client.uri_confirm_applied", "Connessione relay aggiornata dal link orb://."),
    ("client.uri_confirm_stale", "Il link orb:// in attesa è cambiato o è scaduto — controlla la richiesta corrente."),
    ("client.card_overlay", "Aspetto e comportamento"),
    ("client.sub_session", "Sessione"),
    ("client.sub_bindings", "Binding"),
    ("client.sub_profile", "Profilo attivo"),
    ("client.sub_blacklist", "Blacklist invio locale"),
    ("client.sub_geometry", "Geometria"),
    ("client.sub_debug", "Riga di debug"),
    ("client.tag_debug", "DEBUG"),
    ("client.tag_tbd", "TBD"),
    ("client.group_fields", "Campi"),
    ("client.group_categories", "Categorie"),
    // client.* — kv labels
    ("client.kv_sc_grpc", "Star Citizen gRPC"),
    ("client.kv_relay_tls", "ORB Relay TLS"),
    ("client.kv_rtt", "RTT"),
    ("client.kv_fetcher", "fetcher"),
    ("client.kv_throttler", "throttler"),
    ("client.kv_store", "store"),
    ("client.kv_relay_token", "Token relay"),
    ("client.kv_server_addr", "Indirizzo relay"),
    ("client.kv_sc_addr", "Indirizzo SC gRPC"),
    ("client.kv_sc_passphrase", "Passphrase SC"),
    ("client.kv_mock_sc", "Telemetria mock"),
    ("client.kv_callsign", "Callsign"),
    ("client.kv_source", "Sorgente"),
    ("client.kv_rates", "Frequenze"),
    ("client.kv_language", "Lingua"),
    ("client.kv_overlay_visible", "Mostra overlay"),
    ("client.kv_overlay_interact", "Modalità interattiva"),
    ("client.kv_opacity", "Opacità"),
    ("client.kv_layout_mode", "Layout"),
    ("client.kv_position", "Posizione"),
    ("client.kv_size", "Dimensione"),
    // client.* — hints / notices / buttons / pills / templates
    ("client.pilots_online", "{0} online"),
    ("client.btn_configure_conn", "Configura connessione"),
    ("client.btn_open_web", "Apri vista web"),
    ("client.ctx_cut", "Taglia"),
    ("client.ctx_copy", "Copia"),
    ("client.ctx_paste", "Incolla"),
    ("client.ctx_select_all", "Seleziona tutto"),
    ("client.show", "Mostra"),
    ("client.hide", "Nascondi"),
    ("client.cancel", "Annulla"),
    ("client.save_endpoints", "Salva endpoint"),
    ("client.mode_standard", "Standard"),
    ("client.mode_compact", "Compatto"),
    ("client.interact_hint", "Consenti clic e trascinamento sull'overlay"),
    ("client.mock_sc_hint", "Simula telemetria con SC chiuso (riavvia per applicare)"),
    ("client.fleet_hint", "Stato flotta aggiornato dal server relay."),
    ("client.hint_token", "incolla il token relay"),
    ("client.hint_callsign", "callsign"),
    ("client.save", "Salva"),
    ("client.log_out", "Esci"),
    ("client.record", "Registra"),
    ("client.reset_defaults", "Ripristina predefiniti"),
    ("client.pill_ok", "OK"),
    ("client.pill_off", "OFF"),
    ("client.pill_token_stored", "token salvato"),
    ("client.pill_stored", "salvata"),
    ("client.pill_no_token", "nessun token"),
    ("client.relay_rejected", "Il relay ha rifiutato il token — incollane uno valido e Salva."),
    ("client.relay_error", "Errore relay: {0}"),
    ("client.saved", "Salvato."),
    ("client.press_key", "premi un tasto…"),
    ("client.source_rev", "server · rev {0}"),
    ("client.rates", "{0} Hz / {1} Hz"),
    ("client.read_only", "(gestito dal server)"),
    ("client.blacklist_hint", "Disattivato = escluso immediatamente dai pacchetti relay in uscita."),
    ("client.resizable", "Ridimensionabile"),
    ("client.geometry_hint", "Trascina intestazione · ridimensiona dall'angolo"),
    ("client.debug_hint", "Mostra geometria e contatori allarmi sull'overlay"),
    ("client.notice_token_empty", "Incolla un token relay prima di salvare."),
    ("client.notice_saved", "Account salvato — il relay si riconnette."),
    ("client.notice_endpoints_saved", "Endpoint salvati (riavvia per applicare modifiche a relay, indirizzo SC o mock)."),
    ("client.notice_sc_pass_sent", "Passphrase SC salvata e inviata."),
    ("client.notice_logged_out", "Disconnesso — token eliminato."),
    ("client.warn_hotkeys_title", "Azione richiesta: sostituisci i tasti F predefiniti"),
    ("client.warn_hotkeys_body", "I tasti F predefiniti (F8–F11) si sovrappongono ai comandi predefiniti di Star Citizen. Sostituiscili con combinazioni (es. CTRL+SHIFT+...) per evitare conflitti in gioco."),
    ("client.warn_hotkeys_btn", "Cambia tasti rapidi"),
    ("client.warn_relay_title", "Connessione relay non configurata"),
    ("client.warn_relay_body", "Incolla il tuo token relay e verifica l'indirizzo server in Connessione per inviare telemetria e ricevere avvisi flotta."),
    ("client.update_title", "Aggiornamento disponibile"),
    ("client.update_body", "Il client ({0}) non corrisponde al server connesso ({1}). Scaricare e installare la release corrispondente da GitHub?"),
    ("client.update_btn", "Aggiorna a {0}"),
    ("client.update_retry", "Riprova aggiornamento"),
    ("client.update_manual", "Apri release GitHub"),
    ("client.update_lookup", "Ricerca release {0} su GitHub…"),
    ("client.update_downloading", "Download di {0}…"),
    ("client.update_verifying", "Verifica checksum SHA-256…"),
    ("client.update_extracting", "Estrazione aggiornamento…"),
    ("client.update_applying", "Applicazione aggiornamento e riavvio…"),
    ("client.update_restarting", "Riavvio del client ORB…"),
    ("client.update_err_no_release", "Nessuna release GitHub trovata per la versione server '{0}'"),
    ("client.update_err_no_asset", "La release {0} non contiene un archivio client scaricabile per questa piattaforma"),
    ("client.update_err_http", "Richiesta GitHub fallita (HTTP {0})"),
    ("client.update_err_network", "Errore di rete: {0}"),
    ("client.update_err_download_http", "Download di {0} fallito (HTTP {1})"),
    ("client.update_err_no_checksum", "La release {0} non contiene il checksum SHA-256 per {1}; aggiornamento annullato"),
    ("client.update_err_checksum_format", "Formato del file checksum SHA-256 non valido"),
    ("client.update_err_checksum_mismatch", "Checksum SHA-256 non corrispondente (atteso {0}, ottenuto {1})"),
    ("client.update_err_extract", "Estrazione dell'archivio di aggiornamento fallita: {0}"),
    ("client.update_err_unsafe_path", "L'archivio di aggiornamento contiene un percorso file non sicuro"),
    ("client.update_err_missing_bin", "L'archivio di aggiornamento non contiene {0}"),
    ("client.update_err_apply", "Applicazione dell'aggiornamento fallita: {0}"),
    // overlay.*
    ("overlay.fleet", "FLOTTA: {0}"),
    ("overlay.warn_hotkeys_body", "Controlla il client ORB — impostazioni da configurare"),
    ("overlay.warn_relay_title", "RELAY NON CONFIGURATO"),
    ("overlay.warn_relay_body", "Configura la connessione relay in Impostazioni ({0})"),
    ("overlay.btn_open_settings", "APRI IMPOSTAZIONI"),
    ("overlay.wrong_shard_title", "SHARD ERRATO — L'op è su Shard {0}"),
    ("overlay.wrong_shard_join", "Unisciti a: {0}"),
    ("overlay.wrong_shard_hint", "Passa a Shard {0} per unirti all'operazione"),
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