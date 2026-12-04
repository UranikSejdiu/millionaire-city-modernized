use crate::http::{json, with_header, Resp};
use crate::repository::{
    get_profile_container, is_legacy_broken_game_config, is_legacy_broken_universe, tags, Res,
    SaveRepository, DEFAULT_SYNC, DEFAULT_USER_ID,
};
use crate::util::{iso_now, random_hex};
use axum::http::{HeaderMap, StatusCode};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const FORMAT: &str = "millionaire-city-local-save";
const SAVE_TAGS: &[&str] = &[
    tags::UNIVERSE, tags::CUSTOMIZER, tags::FRIENDS, tags::NEIGHBORS, tags::HELP,
    tags::UPGRADES, tags::UNLOCKED, tags::LIMITED_EDITION, tags::STORAGE,
    tags::COLLECTIBLES, tags::COLLECTIBLE_PENDING, tags::DAILY_BONUS, tags::PARTNERS,
    tags::WELCOME, tags::INVESTMENTS, tags::GAME_CONFIG, tags::FAN,
];
const META_KEYS: &[&str] = &["save_schema_version", "game_config_defaults_version"];
const INVALID_SAVE: &str = "This file is not a compatible Millionaire City save.";
pub const PATH: &str = "/local/save-transfer";
pub const MAX_BYTES: usize = 16 * 1024 * 1024;
pub(crate) const REQUIRE_SIGNATURE: &str = "save_transfer_requires_signed_packets";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct CitySave {
    format: String,
    version: u32,
    exported_at: String,
    player: String,
    documents: BTreeMap<String, Value>,
    #[serde(default)]
    metadata: BTreeMap<String, String>,
}

impl CitySave {
    fn new(player: String) -> Self {
        Self {
            format: FORMAT.into(),
            version: 1,
            exported_at: iso_now(),
            player,
            documents: BTreeMap::new(),
            metadata: BTreeMap::new(),
        }
    }

    fn from_database(bytes: &[u8], temp_root: &Path) -> Res<Self> {
        // Open a private copy as read-only. SQLite can create temporary WAL bookkeeping
        // for a WAL-mode database, so keep every file inside the temporary directory.
        let dir = tempfile::tempdir_in(temp_root).map_err(|e| e.to_string())?;
        let database = dir.path().join("city.sqlite");
        std::fs::write(&database, bytes).map_err(|e| e.to_string())?;
        let conn = Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| e.to_string())?;
        conn.execute_batch("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON;")
            .map_err(|e| e.to_string())?;
        let name: String = conn.query_row("SELECT name FROM users WHERE id = ?1", [DEFAULT_USER_ID], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let mut save = Self::new(name);
        let mut read_doc = conn.prepare("SELECT json FROM save_documents WHERE user_id = ?1 AND tag = ?2")
            .map_err(|e| e.to_string())?;
        for tag in SAVE_TAGS {
            let raw: Option<String> = read_doc.query_row(params![DEFAULT_USER_ID, tag], |r| r.get(0))
                .optional().map_err(|e| e.to_string())?;
            if let Some(raw) = raw {
                save.documents.insert((*tag).into(), serde_json::from_str(&raw).map_err(|e| e.to_string())?);
            }
        }
        let mut read_meta = conn.prepare("SELECT value FROM meta WHERE key = ?1").map_err(|e| e.to_string())?;
        for key in META_KEYS {
            if let Some(value) = read_meta.query_row([key], |r| r.get(0)).optional().map_err(|e| e.to_string())? {
                save.metadata.insert((*key).into(), value);
            }
        }
        Ok(save)
    }

    fn parse(bytes: &[u8], temp_root: &Path) -> Res<Self> {
        let mut save: Self = if bytes.starts_with(b"SQLite format 3\0") {
            Self::from_database(bytes, temp_root).map_err(|_| INVALID_SAVE.to_string())?
        } else {
            serde_json::from_slice(bytes).map_err(|_| INVALID_SAVE.to_string())?
        };
        if save.format != FORMAT || save.version != 1 || save.player.trim().is_empty()
            || save.player.chars().count() > 32 || save.player.chars().any(char::is_control)
            || chrono::DateTime::parse_from_rfc3339(&save.exported_at).is_err()
        {
            return Err(INVALID_SAVE.into());
        }
        save.documents.retain(|tag, _| SAVE_TAGS.contains(&tag.as_str()));
        if save.documents.values().any(|doc| !doc.is_object())
            || save.documents.get(tags::UNIVERSE).is_none_or(is_legacy_broken_universe)
            || save.documents.get(tags::GAME_CONFIG).is_none_or(is_legacy_broken_game_config)
        {
            return Err(INVALID_SAVE.into());
        }
        save.metadata.retain(|key, value| {
            META_KEYS.contains(&key.as_str()) && (1..=4).contains(&value.len())
                && value.bytes().all(|byte| byte.is_ascii_digit())
        });
        Ok(save)
    }

    fn city_name(&self) -> String {
        self.documents.get(tags::UNIVERSE).and_then(get_profile_container)
            .and_then(|profile| profile.get("cityname")).and_then(Value::as_str)
            .map(|name| name.trim().chars().filter(|ch| !ch.is_control()).take(40).collect::<String>())
            .filter(|name| !name.is_empty()).unwrap_or_else(|| "Unnamed city".into())
    }

    fn capture(repo: &SaveRepository) -> Res<Self> {
        let user = repo.ensure_default_user()?;
        let mut save = Self::new(user.name);
        for tag in SAVE_TAGS {
            if let Some(doc) = repo.get_optional_document(user.id, tag)? {
                save.documents.insert((*tag).into(), doc);
            }
        }
        for key in META_KEYS {
            if let Some(value) = repo.get_meta(key) {
                save.metadata.insert((*key).into(), value);
            }
        }
        Ok(save)
    }

    fn restore(self, repo: &SaveRepository) -> Res<()> {
        let backup = repo.database.create_backup("before-save-import")?;
        let now = iso_now();
        let mut conn = repo.database.conn();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM save_documents WHERE user_id = ?1", [DEFAULT_USER_ID]).map_err(|e| e.to_string())?;
        for (tag, doc) in &self.documents {
            tx.execute(
                "INSERT INTO save_documents (user_id, tag, json, updated_at) VALUES (?1, ?2, ?3, ?4)",
                params![DEFAULT_USER_ID, tag, doc.to_string(), now],
            ).map_err(|e| e.to_string())?;
        }
        for key in META_KEYS {
            if let Some(value) = self.metadata.get(*key) {
                tx.execute("INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?1, ?2, ?3)",
                    params![key, value, now]).map_err(|e| e.to_string())?;
            } else {
                tx.execute("DELETE FROM meta WHERE key = ?1", [key]).map_err(|e| e.to_string())?;
            }
        }
        tx.execute("UPDATE users SET name = ?1 WHERE id = ?2", params![self.player, DEFAULT_USER_ID])
            .map_err(|e| e.to_string())?;
        tx.execute("INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?1, '1', ?2)",
            params![REQUIRE_SIGNATURE, now]).map_err(|e| e.to_string())?;
        tx.execute("UPDATE sessions SET token = ?1, sync = ?2, updated_at = ?3 WHERE user_id = ?4",
            params![random_hex(16), DEFAULT_SYNC, now, DEFAULT_USER_ID]).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        repo.clear_cache();
        println!("[mcity] Backed up the previous city before import to {}.", backup.display());
        Ok(())
    }
}

struct Pending {
    token: String,
    ticket: String,
    expires: Instant,
    save: CitySave,
}

#[derive(Default)]
pub struct SaveTransfer(Mutex<Option<Pending>>);

impl SaveTransfer {
    pub fn handle(&self, repo: &SaveRepository, headers: &HeaderMap, bytes: &[u8]) -> Resp {
        let reply = |status, body| with_header(json(status, &body), "cache-control", "no-store");
        let bad_request = |message: &str| reply(StatusCode::BAD_REQUEST, json!({ "message": message }));
        let header = |name| headers.get(name).and_then(|value| value.to_str().ok()).unwrap_or("");
        let token = header("x-mcity-session");
        if token.is_empty() || !repo.get_session(DEFAULT_USER_ID).is_some_and(|session| session.token == token) {
            return reply(StatusCode::FORBIDDEN, json!({ "message": "Reopen your city before transferring a save." }));
        }
        match header("x-mcity-save-action") {
            "export" => match CitySave::capture(repo).and_then(|save| serde_json::to_value(save).map_err(|e| e.to_string())) {
                Ok(save) => reply(StatusCode::OK, save),
                Err(error) => {
                    eprintln!("[mcity] Save export failed: {error}");
                    reply(StatusCode::INTERNAL_SERVER_ERROR, json!({ "message": "Could not export your city." }))
                }
            },
            "preview" => {
                let mut pending = self.0.lock().unwrap_or_else(|p| p.into_inner());
                *pending = None;
                let temp_root = repo.database.db_path.parent().unwrap_or(Path::new("."));
                match CitySave::parse(bytes, temp_root) {
                    Ok(save) => {
                        let city = save.city_name();
                        let ticket = random_hex(16);
                        *pending = Some(Pending { token: token.into(), ticket: ticket.clone(),
                            expires: Instant::now() + Duration::from_secs(300), save });
                        reply(StatusCode::OK, json!({ "ticket": ticket, "city": city }))
                    }
                    Err(message) => bad_request(&message),
                }
            }
            "import" => {
                let mut pending = self.0.lock().unwrap_or_else(|p| p.into_inner());
                let valid = pending.as_ref().is_some_and(|p| {
                    p.token == token && p.ticket.as_bytes() == bytes && Instant::now() < p.expires
                });
                if !valid {
                    return bad_request("Choose the save file again before importing.");
                }
                match pending.take().expect("validated pending save").save.restore(repo) {
                    Ok(()) => reply(StatusCode::OK, json!({ "ok": true })),
                    Err(error) => {
                        eprintln!("[mcity] Save import failed: {error}");
                        reply(StatusCode::INTERNAL_SERVER_ERROR, json!({ "message": "Import failed. Your current city was kept." }))
                    }
                }
            }
            _ => bad_request("Unknown save transfer action."),
        }
    }
}
