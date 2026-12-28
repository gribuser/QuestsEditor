use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceFileBytes {
    path: String,
    abs_path: String,
    hash: String,
    bytes: Vec<u8>,
}

#[derive(Serialize)]
pub struct QuestSourcesPayload {
    folder: String,
    lua_files: Vec<SourceFileBytes>,
    csv_file: Option<SourceFileBytes>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileWriteRequest {
    pub path: String,
    pub expected_hash: String,
    pub new_bytes: Vec<u8>,
}

fn fnv1a_hex(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{:016x}", hash)
}

fn to_posix(path: &Path) -> Result<String, String> {
    path.to_str()
        .map(|s| s.replace('\\', "/"))
        .ok_or_else(|| format!("Non-UTF-8 path: {}", path.display()))
}

fn make_source_file(path: &Path, rel: String, bytes: Vec<u8>) -> SourceFileBytes {
    SourceFileBytes {
        path: rel,
        abs_path: to_posix(path).unwrap_or_else(|_| path.to_string_lossy().replace('\\', "/")),
        hash: fnv1a_hex(&bytes),
        bytes,
    }
}

fn display_path(path: &Path, base: &Path) -> String {
    match path.strip_prefix(base) {
        Ok(rel) => to_posix(rel).unwrap_or_else(|_| path.to_string_lossy().into_owned()),
        Err(_) => to_posix(path).unwrap_or_else(|_| path.to_string_lossy().into_owned()),
    }
}

fn collect_lua_files(
    dir: &Path,
    base: &Path,
    out: &mut Vec<SourceFileBytes>,
    seen: &mut HashSet<PathBuf>,
) -> Result<(), String> {
    let entries =
        fs::read_dir(dir).map_err(|e| format!("Failed to list {}: {}", dir.display(), e))?;
    let mut paths: Vec<PathBuf> = entries
        .map(|entry| entry.map(|e| e.path()).map_err(|e| e.to_string()))
        .collect::<Result<Vec<_>, _>>()?;
    paths.sort();

    for path in paths {
        if path.is_dir() {
            collect_lua_files(&path, base, out, seen)?;
        } else if path.extension().map(|ext| ext == "lua").unwrap_or(false) {
            let canonical = path.canonicalize().unwrap_or_else(|_| path.clone());
            if seen.insert(canonical) {
                let rel = display_path(&path, base);
                let bytes = fs::read(&path)
                    .map_err(|e| format!("Failed to read {}: {}", path.display(), e))?;
                out.push(make_source_file(&path, rel, bytes));
            }
        }
    }
    Ok(())
}

fn find_ancestor_file(start: &Path, relative: &str) -> Option<(String, PathBuf)> {
    for dir in start.ancestors() {
        let candidate = dir.join(relative);
        if candidate.is_file() {
            let rel = candidate
                .strip_prefix(dir)
                .ok()
                .and_then(|r| r.to_str())
                .map(|s| s.replace('\\', "/"))
                .unwrap_or_else(|| relative.to_string());
            return Some((rel, candidate));
        }
    }
    None
}

fn find_project_root(start: &Path) -> Option<PathBuf> {
    for dir in start.ancestors() {
        if dir.join("Primitive.uproject").is_file() {
            let canonical = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
            return Some(canonical);
        }
    }
    None
}

#[tauri::command]
fn load_quest_sources(folder_path: String) -> Result<QuestSourcesPayload, String> {
    let folder = PathBuf::from(&folder_path);
    if !folder.is_dir() {
        return Err(format!(
            "Folder does not exist or is not a directory: {}",
            folder_path
        ));
    }

    let mut lua_files = Vec::new();
    let mut seen = HashSet::new();
    collect_lua_files(&folder, &folder, &mut lua_files, &mut seen)?;

    if let Some((rel, framework_file)) =
        find_ancestor_file(&folder, "Content/Lua/190_GameProgress.lua")
    {
        let canonical = framework_file
            .canonicalize()
            .unwrap_or_else(|_| framework_file.clone());
        if seen.insert(canonical) {
            let path = if rel.starts_with("Content/") {
                rel
            } else {
                display_path(&framework_file, &folder)
            };
            let bytes = fs::read(&framework_file).map_err(|e| e.to_string())?;
            lua_files.push(make_source_file(&framework_file, path, bytes));
        }
    }

    lua_files.sort_by(|a, b| a.path.cmp(&b.path));

    let csv_file = find_ancestor_file(&folder, "Content/Localization/NarrativeDialogs.csv")
        .map(|(_, csv_path)| -> Result<SourceFileBytes, String> {
            let rel = display_path(&csv_path, &folder);
            let bytes = fs::read(&csv_path).map_err(|e| e.to_string())?;
            Ok(make_source_file(&csv_path, rel, bytes))
        })
        .transpose()?;

    Ok(QuestSourcesPayload {
        folder: to_posix(&folder)?,
        lua_files,
        csv_file,
    })
}

#[tauri::command]
fn write_files(writes: Vec<FileWriteRequest>) -> Result<usize, String> {
    struct VerifiedWrite {
        canonical: PathBuf,
        new_bytes: Vec<u8>,
    }

    let mut verified: Vec<VerifiedWrite> = Vec::with_capacity(writes.len());

    for w in &writes {
        let raw = PathBuf::from(&w.path);
        let ext_ok = raw
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.eq_ignore_ascii_case("lua") || s.eq_ignore_ascii_case("csv"))
            .unwrap_or(false);
        if !ext_ok {
            return Err(format!(
                "Refusing to write non-Lua/non-CSV file: {}",
                w.path
            ));
        }

        let canonical = raw
            .canonicalize()
            .map_err(|e| format!("Cannot resolve {}: {}", w.path, e))?;
        let project_root = find_project_root(&canonical).ok_or_else(|| {
            format!(
                "{} is outside a Primitive project tree (no Primitive.uproject)",
                w.path
            )
        })?;
        if !canonical.starts_with(&project_root) {
            return Err(format!(
                "Path {} is outside project root {}",
                w.path,
                project_root.display()
            ));
        }

        let current =
            fs::read(&canonical).map_err(|e| format!("Failed to read {}: {}", w.path, e))?;
        let current_hash = fnv1a_hex(&current);
        if current_hash != w.expected_hash {
            return Err(format!(
                "File changed on disk since it was loaded: {}. Nothing was written — use Reload first.",
                w.path
            ));
        }

        verified.push(VerifiedWrite {
            canonical,
            new_bytes: w.new_bytes.clone(),
        });
    }

    for v in &verified {
        let tmp = v.canonical.with_extension(format!(
            "{}.questeditor.tmp",
            v.canonical
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("txt")
        ));
        fs::write(&tmp, &v.new_bytes)
            .map_err(|e| format!("Failed to write temp file {}: {}", tmp.display(), e))?;
        fs::rename(&tmp, &v.canonical).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("Failed to replace {}: {}", v.canonical.display(), e)
        })?;
    }

    Ok(verified.len())
}

#[cfg(test)]
mod tests {
    use super::{FileWriteRequest, fnv1a_hex, load_quest_sources, write_files};
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn loads_quest_lua_files_and_csv_from_quest_folder() {
        let project_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let quest_folder = project_root.join("Content/Lua/200_GameProgress");
        let payload = load_quest_sources(quest_folder.to_string_lossy().to_string())
            .expect("loader should succeed for 200_GameProgress folder");

        assert!(
            payload.lua_files.len() >= 20,
            "expected framework + quest lua files"
        );
        assert!(payload.lua_files.iter().all(|f| f.bytes.len() > 0));
        let paths: Vec<&str> = payload.lua_files.iter().map(|f| f.path.as_str()).collect();
        assert!(paths.contains(&"10_Intro/101_Movement.lua"));
        assert!(paths.contains(&"Content/Lua/190_GameProgress.lua"));
        assert!(payload.csv_file.is_some());
    }

    #[test]
    fn deduplicates_framework_file_when_opening_lua_root() {
        let project_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let lua_root = project_root.join("Content/Lua");
        let payload = load_quest_sources(lua_root.to_string_lossy().to_string())
            .expect("loader should succeed for Content/Lua folder");

        let framework_count = payload
            .lua_files
            .iter()
            .filter(|f| f.path == "190_GameProgress.lua")
            .count();
        assert_eq!(framework_count, 1);
        assert!(payload.csv_file.is_some());
    }

    fn temp_project_dir() -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("questsed-test-{}-{}", std::process::id(), nonce));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("Primitive.uproject"), b"{}").unwrap();
        dir
    }

    #[test]
    fn write_files_checks_hashes_before_writing() {
        let dir = temp_project_dir();
        let a = dir.join("a.lua");
        let b = dir.join("b.csv");
        fs::write(&a, b"old-a").unwrap();
        fs::write(&b, b"old-b").unwrap();

        let ok = write_files(vec![FileWriteRequest {
            path: a.to_string_lossy().to_string(),
            expected_hash: fnv1a_hex(b"old-a"),
            new_bytes: b"new-a".to_vec(),
        }]);
        assert_eq!(ok.unwrap(), 1);
        assert_eq!(fs::read(&a).unwrap(), b"new-a");

        let mixed = write_files(vec![
            FileWriteRequest {
                path: a.to_string_lossy().to_string(),
                expected_hash: fnv1a_hex(b"new-a"),
                new_bytes: b"should-not-write".to_vec(),
            },
            FileWriteRequest {
                path: b.to_string_lossy().to_string(),
                expected_hash: "stale".to_string(),
                new_bytes: b"new-b".to_vec(),
            },
        ]);
        assert!(mixed.is_err());
        assert_eq!(fs::read(&a).unwrap(), b"new-a");
        assert_eq!(fs::read(&b).unwrap(), b"old-b");

        fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![load_quest_sources, write_files])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
