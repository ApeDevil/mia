// SPDX-License-Identifier: GPL-3.0-or-later
//! Local clients of the Unix socket: names, scopes and the SHA-256 of their tokens, kept in machine state
//! (`front-clients.json`, written by `mia client add`, tools/front_clients.py). The file holds no token, only its
//! digest. It is read again whenever its size or modification time changes, so adding or removing a client needs
//! no restart.

use mia_core::canonical::{Value, sha256_hex};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::SystemTime;

pub const SCOPES: [&str; 3] = ["read", "edit", "render"];

#[derive(Clone, Debug, PartialEq)]
pub struct Client {
    pub name: String,
    pub scopes: Vec<String>,
}

impl Client {
    pub fn allows(&self, scope: &str) -> bool {
        self.scopes.iter().any(|s| s == scope)
    }
}

pub struct Registry {
    path: PathBuf,
    cached: Mutex<(Option<(u64, SystemTime)>, Vec<(String, Client)>)>,
}

impl Registry {
    pub fn new(path: PathBuf) -> Self {
        Registry { path, cached: Mutex::new((None, Vec::new())) }
    }

    /// The client whose token this is, if any.
    pub fn find(&self, token: &str) -> Option<Client> {
        if token.len() < 32 {
            return None;
        }
        let digest = sha256_hex(token.as_bytes());
        let mut cached = self.cached.lock().unwrap_or_else(|e| e.into_inner());
        let stamp = std::fs::metadata(&self.path).ok().and_then(|m| Some((m.len(), m.modified().ok()?)));
        if stamp != cached.0 {
            let clients = stamp.and_then(|_| std::fs::read(&self.path).ok()).map(|data| parse(&data)).unwrap_or_default();
            *cached = (stamp, clients);
        }
        cached.1.iter().find(|(known, _)| constant_eq(known.as_bytes(), digest.as_bytes())).map(|(_, client)| client.clone())
    }
}

fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// (token digest, client) of every well-formed entry; anything malformed grants nothing.
pub fn parse(data: &[u8]) -> Vec<(String, Client)> {
    let Ok(document) = mia_core::project::json::parse(data) else { return Vec::new() };
    let Some(Value::List(entries)) = field(&document, "clients") else { return Vec::new() };
    let mut clients = Vec::new();
    for entry in entries {
        let (Some(Value::Str(name)), Some(Value::Str(digest)), Some(Value::List(scopes))) =
            (field(entry, "name"), field(entry, "token_sha256"), field(entry, "scopes"))
        else {
            continue;
        };
        let scopes: Vec<String> = scopes
            .iter()
            .filter_map(|s| match s {
                Value::Str(s) if SCOPES.contains(&s.as_str()) => Some(s.clone()),
                _ => None,
            })
            .collect();
        if digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) {
            clients.push((digest.clone(), Client { name: name.clone(), scopes }));
        }
    }
    clients
}

pub fn field<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    match value {
        Value::Object(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_clients_by_token_digest_and_follows_changes() {
        let folder = std::env::temp_dir().join(format!("mia-front-clients-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("front-clients.json");
        let token = "t".repeat(43);
        let write = |scopes: &str| {
            let text = format!(
                "{{\"schema\": 1, \"clients\": [{{\"name\": \"densho\", \"token_sha256\": \"{}\", \"scopes\": [{scopes}]}}, {{\"name\": \"bad\", \"token_sha256\": \"XYZ\", \"scopes\": [\"read\"]}}]}}",
                sha256_hex(token.as_bytes())
            );
            std::fs::write(&path, text).unwrap();
        };
        write("\"read\", \"admin\"");
        let registry = Registry::new(path.clone());
        let client = registry.find(&token).expect("known client");
        assert_eq!(client, Client { name: "densho".into(), scopes: vec!["read".into()] });
        assert!(client.allows("read") && !client.allows("edit") && !client.allows("admin"));
        assert!(registry.find(&"u".repeat(43)).is_none());
        assert!(registry.find("short").is_none());
        std::thread::sleep(std::time::Duration::from_millis(20));
        write("\"read\", \"render\", \"edit\"");
        assert!(registry.find(&token).unwrap().allows("render"));
        std::fs::remove_file(&path).unwrap();
        assert!(registry.find(&token).is_none());
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
