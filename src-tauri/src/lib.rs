use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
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
pub struct PoLanguageFiles {
    lang: String,
    po_files: Vec<SourceFileBytes>,
}

#[derive(Serialize)]
pub struct CatalogItem {
    name: String,
    id: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogAvatar {
    iconset: i64,
    x: i64,
    y: i64,
    data_url: String,
}

#[derive(Serialize)]
pub struct QuestSourcesPayload {
    folder: String,
    lua_files: Vec<SourceFileBytes>,
    csv_file: Option<SourceFileBytes>,
    po_languages: Vec<PoLanguageFiles>,
    catalog: Vec<CatalogItem>,
    avatars: Vec<DialogAvatar>,
}

fn parse_avatar_xy(stem: &str) -> Option<(i64, i64)> {
    let (xs, ys) = stem.split_once('_')?;
    if xs.is_empty() || ys.is_empty() {
        return None;
    }
    Some((xs.parse::<i64>().ok()?, ys.parse::<i64>().ok()?))
}

fn load_dialog_avatars(folder: &Path) -> Vec<DialogAvatar> {
    let base = folder.join("Data").join("Icons").join("Iconsets");
    let mut out = Vec::new();
    if !base.is_dir() {
        return out;
    }
    let mut set_dirs: Vec<(i64, PathBuf)> = Vec::new();
    if let Ok(rd) = fs::read_dir(&base) {
        for entry in rd.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            if let Some(name) = entry.file_name().to_str() {
                if let Ok(iconset) = name.parse::<i64>() {
                    set_dirs.push((iconset, path));
                }
            }
        }
    }
    set_dirs.sort_by_key(|(id, _)| *id);

    for (iconset, dir) in set_dirs {
        if let Ok(rd) = fs::read_dir(&dir) {
            for entry in rd.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                let fname = match entry.file_name().to_str() {
                    Some(s) => s.to_string(),
                    None => continue,
                };
                if !fname.to_ascii_lowercase().ends_with(".png") {
                    continue;
                }
                let stem = &fname[..fname.len() - 4];
                let Some((x, y)) = parse_avatar_xy(stem) else {
                    continue;
                };
                if let Ok(bytes) = fs::read(&path) {
                    out.push(DialogAvatar {
                        iconset,
                        x,
                        y,
                        data_url: format!("data:image/png;base64,{}", STANDARD.encode(&bytes)),
                    });
                }
            }
        }
    }
    out.sort_by_key(|a| (a.iconset, a.x, a.y));
    out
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

fn find_project_root(start: &Path) -> Option<PathBuf> {
    for dir in start.ancestors() {
        if dir.join("Primitive.uproject").is_file() {
            let canonical = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
            return Some(canonical);
        }
    }
    None
}

fn is_ident(s: &str) -> bool {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' => {}
        _ => return false,
    }
    s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn extract_id_from_line(line: &str) -> Option<i64> {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i + 2 <= bytes.len() {
        if bytes[i] == b'I' && bytes[i + 1] == b'D' {
            let prev_ok = i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
            let mut j = i + 2;
            while j < bytes.len() && (bytes[j] == b' ' || bytes[j] == 9) {
                j += 1;
            }
            if prev_ok && j < bytes.len() && bytes[j] == b'=' {
                j += 1;
                while j < bytes.len() && (bytes[j] == b' ' || bytes[j] == 9) {
                    j += 1;
                }
                let start = j;
                while j < bytes.len() && bytes[j].is_ascii_digit() {
                    j += 1;
                }
                if j > start {
                    return std::str::from_utf8(&bytes[start..j])
                        .ok()?
                        .parse::<i64>()
                        .ok();
                }
            }
        }
        i += 1;
    }
    None
}

fn item_header_name(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.starts_with("--") {
        return None;
    }
    let eq = trimmed.find('=')?;
    let left = trimmed[..eq].trim();
    if !is_ident(left) {
        return None;
    }
    let right = trimmed[eq + 1..].trim();
    let rb = right.as_bytes();
    if rb.len() > 2 && rb[0] == b'T' && rb[1].is_ascii_uppercase() && right.contains(":New(") {
        return Some(left.to_string());
    }
    None
}

fn extract_catalog(lua_dir: &Path) -> Vec<CatalogItem> {
    let mut files: Vec<PathBuf> = match fs::read_dir(lua_dir) {
        Ok(entries) => entries
            .filter_map(|e| e.ok().map(|x| x.path()))
            .filter(|p| p.is_file() && p.extension().map(|x| x == "lua").unwrap_or(false))
            .collect(),
        Err(_) => return Vec::new(),
    };
    files.sort();

    let mut out: Vec<CatalogItem> = Vec::new();
    let mut seen_names = HashSet::new();

    for f in files {
        let content = match fs::read_to_string(&f) {
            Ok(c) => c,
            Err(_) => continue, // non-UTF8 top-level Lua file skipped safely
        };
        let lines: Vec<&str> = content.lines().collect();
        for idx in 0..lines.len() {
            if let Some(name) = item_header_name(lines[idx]) {
                if seen_names.contains(&name) {
                    continue;
                }
                let mut found_id = extract_id_from_line(lines[idx]);
                if found_id.is_none() {
                    for look in (idx + 1)..lines.len().min(idx + 60) {
                        if item_header_name(lines[look]).is_some()
                            || lines[look].contains("ProducibleItemsTables")
                        {
                            break;
                        }
                        let lt = lines[look].trim_start();
                        if lt.starts_with("--") {
                            continue;
                        }
                        if let Some(id) = extract_id_from_line(lines[look]) {
                            found_id = Some(id);
                            break;
                        }
                    }
                }
                if let Some(id) = found_id {
                    seen_names.insert(name.clone());
                    out.push(CatalogItem { name, id });
                }
            }
        }
    }

    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

#[derive(Serialize)]
pub struct ProductionSourcesPayload {
    folder: String,
    lua_files: Vec<SourceFileBytes>,
}

#[tauri::command]
fn load_production_sources(folder_path: String) -> Result<ProductionSourcesPayload, String> {
    let folder = PathBuf::from(&folder_path);
    if !folder.is_dir() {
        return Err(format!("Folder does not exist or is not a directory: {}", folder_path));
    }
    let lua_dir = folder.join("Lua");
    if !lua_dir.is_dir() {
        return Err(format!("Selected Content folder has no Lua directory: {}", lua_dir.display()));
    }
    let mut paths: Vec<PathBuf> = fs::read_dir(&lua_dir)
        .map_err(|e| format!("Failed to list {}: {}", lua_dir.display(), e))?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .map(|ext| ext.eq_ignore_ascii_case("lua"))
                    .unwrap_or(false)
        })
        .collect();
    paths.sort();
    let mut lua_files = Vec::with_capacity(paths.len());
    for path in paths {
        let bytes = fs::read(&path).map_err(|e| format!("Failed to read {}: {}", path.display(), e))?;
        let rel = display_path(&path, &folder);
        lua_files.push(make_source_file(&path, rel, bytes));
    }
    Ok(ProductionSourcesPayload {
        folder: to_posix(&folder)?,
        lua_files,
    })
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

    let quests_dir = folder.join("Lua").join("200_GameProgress");
    if !quests_dir.is_dir() {
        return Err(format!(
            "Selected folder must be the project Content folder containing Lua/200_GameProgress (missing {} )",
            quests_dir.display()
        ));
    }

    let mut lua_files = Vec::new();
    let mut seen = HashSet::new();
    collect_lua_files(&quests_dir, &folder, &mut lua_files, &mut seen)?;

    lua_files.sort_by(|a, b| a.path.cmp(&b.path));

    let csv_path = folder.join("Localization").join("NarrativeDialogs.csv");
    let csv_file = if csv_path.is_file() {
        let rel = display_path(&csv_path, &folder);
        let bytes = fs::read(&csv_path).map_err(|e| e.to_string())?;
        Some(make_source_file(&csv_path, rel, bytes))
    } else {
        None
    };

    let mut po_languages: Vec<PoLanguageFiles> = Vec::new();
    let loc_prim_dir = folder.join("Localization").join("Primitive");
    if loc_prim_dir.is_dir() {
        let mut lang_dirs: Vec<PathBuf> = fs::read_dir(&loc_prim_dir)
            .map_err(|e| e.to_string())?
            .map(|entry| entry.map(|e| e.path()).map_err(|e| e.to_string()))
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .filter(|p| p.is_dir())
            .collect();
        lang_dirs.sort();
        for lang_dir in lang_dirs {
            let lang = match lang_dir.file_name().and_then(|s| s.to_str()) {
                Some(name) if !name.eq_ignore_ascii_case("en") => name.to_string(),
                _ => continue,
            };
            let mut po_paths: Vec<PathBuf> = fs::read_dir(&lang_dir)
                .map_err(|e| e.to_string())?
                .map(|entry| entry.map(|e| e.path()).map_err(|e| e.to_string()))
                .collect::<Result<Vec<_>, _>>()?
                .into_iter()
                .filter(|p| {
                    p.extension()
                        .map(|ext| ext.eq_ignore_ascii_case("po"))
                        .unwrap_or(false)
                })
                .collect();
            po_paths.sort();
            let mut po_files = Vec::new();
            for po_path in po_paths {
                let rel = display_path(&po_path, &folder);
                let bytes = fs::read(&po_path).map_err(|e| e.to_string())?;
                po_files.push(make_source_file(&po_path, rel, bytes));
            }
            if !po_files.is_empty() {
                po_languages.push(PoLanguageFiles { lang, po_files });
            }
        }
    }

    let catalog = extract_catalog(&folder.join("Lua"));

    let avatars = load_dialog_avatars(&folder);

    Ok(QuestSourcesPayload {
        folder: to_posix(&folder)?,
        lua_files,
        csv_file,
        po_languages,
        catalog,
        avatars,
    })
}

#[tauri::command]
fn write_files(writes: Vec<FileWriteRequest>) -> Result<HashMap<String, String>, String> {
    struct VerifiedWrite {
        canonical: PathBuf,
        reported_path: String,
        new_bytes: Vec<u8>,
    }

    let mut verified: Vec<VerifiedWrite> = Vec::with_capacity(writes.len());

    for w in &writes {
        let raw = PathBuf::from(&w.path);
        let ext_ok = raw
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| {
                s.eq_ignore_ascii_case("lua")
                    || s.eq_ignore_ascii_case("csv")
                    || s.eq_ignore_ascii_case("po")
            })
            .unwrap_or(false);
        if !ext_ok {
            return Err(format!("Refusing to write non-Lua/CSV/PO file: {}", w.path));
        }

        let is_new_file = w.expected_hash.is_empty();
        let (canonical, project_root) = if is_new_file {
            if raw.exists() {
                return Err(format!(
                    "File already exists on disk: {}. Nothing was written — use Reload first.",
                    w.path
                ));
            }
            let parent_raw = raw
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .ok_or_else(|| format!("New file has no parent folder: {}", w.path))?;
            let canonical_parent = parent_raw.canonicalize().map_err(|e| {
                format!("Cannot resolve parent folder {}: {}", parent_raw.display(), e)
            })?;
            let pr = find_project_root(&canonical_parent).ok_or_else(|| {
                format!(
                    "{} is outside a Primitive project tree (no Primitive.uproject)",
                    w.path
                )
            })?;
            let file_name = raw
                .file_name()
                .ok_or_else(|| format!("Invalid new file path: {}", w.path))?;
            (canonical_parent.join(file_name), pr)
        } else {
            let c = raw
                .canonicalize()
                .map_err(|e| format!("Cannot resolve {}: {}", w.path, e))?;
            let pr = find_project_root(&c).ok_or_else(|| {
                format!(
                    "{} is outside a Primitive project tree (no Primitive.uproject)",
                    w.path
                )
            })?;
            (c, pr)
        };

        if !canonical.starts_with(&project_root) {
            return Err(format!(
                "Path {} is outside project root {}",
                w.path,
                project_root.display()
            ));
        }

        if !is_new_file {
            let current =
                fs::read(&canonical).map_err(|e| format!("Failed to read {}: {}", w.path, e))?;
            let current_hash = fnv1a_hex(&current);
            if current_hash != w.expected_hash {
                return Err(format!(
                    "File changed on disk since it was loaded: {}. Nothing was written — use Reload first.",
                    w.path
                ));
            }
        }

        verified.push(VerifiedWrite {
            canonical,
            reported_path: w.path.clone(),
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

    let mut hashes = HashMap::new();
    for v in &verified {
        hashes.insert(v.reported_path.clone(), fnv1a_hex(&v.new_bytes));
    }
    Ok(hashes)
}

#[cfg(test)]
mod tests {
    use super::{
        FileWriteRequest, fnv1a_hex, load_dialog_avatars, load_production_sources, load_quest_sources,
        parse_avatar_xy, write_files,
    };
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn loads_from_content_root_with_hardcoded_subpaths() {
        let project_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let content_folder = project_root.join("Content");
        let payload = load_quest_sources(content_folder.to_string_lossy().to_string())
            .expect("loader should succeed for Content folder");

        assert!(
            payload.lua_files.len() >= 20,
            "expected framework + quest lua files"
        );
        assert!(payload.lua_files.iter().all(|f| f.bytes.len() > 0));
        let paths: Vec<&str> = payload.lua_files.iter().map(|f| f.path.as_str()).collect();
        assert!(paths.contains(&"Lua/200_GameProgress/10_Intro/101_Movement.lua"));
        assert!(paths.iter().all(|p| p.starts_with("Lua/200_GameProgress/")));
        assert!(!paths.contains(&"Lua/190_GameProgress.lua"));
        let csv = payload
            .csv_file
            .expect("csv must be found under Localization/");
        assert_eq!(csv.path, "Localization/NarrativeDialogs.csv");
    }

    #[test]
    fn load_production_sources_reads_top_level_lua_only() {
        let project_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let payload = load_production_sources(project_root.join("Content").to_string_lossy().to_string())
            .expect("production sources load");
        assert!(payload.lua_files.len() >= 15);
        assert!(payload.lua_files.iter().all(|f| {
            f.path.starts_with("Lua/") && !f.path["Lua/".len()..].contains('/')
        }));
        assert!(payload.lua_files.iter().any(|f| f.path == "Lua/50_HardcodedSoilRelated.lua"));
        assert!(payload.lua_files.iter().any(|f| f.path == "Lua/30_BaseClasses.lua"));
        assert!(!payload.lua_files.iter().any(|f| f.path.contains("200_GameProgress")));
    }

    #[test]
    fn loads_dialog_avatars_sorted_with_data_urls() {
        assert_eq!(parse_avatar_xy("0_1"), Some((0, 1)));
        assert_eq!(parse_avatar_xy("100_12"), Some((100, 12)));
        assert_eq!(parse_avatar_xy("bad"), None);
        assert_eq!(parse_avatar_xy("1_2_3"), None);
        let project_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let payload = load_quest_sources(
            project_root.join("Content").to_string_lossy().to_string(),
        )
        .expect("content load");
        let avatars = payload.avatars;
        assert!(avatars.iter().any(|a| a.iconset == 5
            && a.x == 0
            && a.y == 1
            && a.data_url.starts_with("data:image/png;base64,")));
        assert!(avatars
            .windows(2)
            .all(|w| (w[0].iconset, w[0].x, w[0].y) <= (w[1].iconset, w[1].x, w[1].y)));
    }

    #[test]
    fn rejects_folder_without_quest_subfolder() {
        let dir = temp_project_dir();
        let res = load_quest_sources(dir.to_string_lossy().to_string());
        assert!(res.is_err());
        assert!(res.err().unwrap().contains("Lua/200_GameProgress"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn extracts_catalog_items_with_ids() {
        let project_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let content_folder = project_root.join("Content");
        let payload = load_quest_sources(content_folder.to_string_lossy().to_string())
            .expect("loader should succeed for Content folder");

        assert!(
            payload.catalog.len() > 80,
            "expected many catalog items, got {}",
            payload.catalog.len()
        );
        let iron = payload
            .catalog
            .iter()
            .find(|c| c.name == "IronIngot")
            .expect("IronIngot in catalog");
        assert_eq!(iron.id, 94);
        let cradle = payload
            .catalog
            .iter()
            .find(|c| c.name == "Cradle_BaseClass")
            .expect("Cradle_BaseClass in catalog");
        assert!(cradle.id > 0);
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
        let hashes = ok.unwrap();
        assert_eq!(hashes.len(), 1);
        assert_eq!(
            hashes.get(&a.to_string_lossy().to_string()).unwrap(),
            &fnv1a_hex(b"new-a")
        );

        let second = write_files(vec![FileWriteRequest {
            path: a.to_string_lossy().to_string(),
            expected_hash: hashes
                .get(&a.to_string_lossy().to_string())
                .unwrap()
                .clone(),
            new_bytes: b"new-a-2".to_vec(),
        }]);
        let hashes2 = second.unwrap();
        assert_eq!(fs::read(&a).unwrap(), b"new-a-2");

        let mixed = write_files(vec![
            FileWriteRequest {
                path: a.to_string_lossy().to_string(),
                expected_hash: hashes2
                    .get(&a.to_string_lossy().to_string())
                    .unwrap()
                    .clone(),
                new_bytes: b"should-not-write".to_vec(),
            },
            FileWriteRequest {
                path: b.to_string_lossy().to_string(),
                expected_hash: "stale".to_string(),
                new_bytes: b"new-b".to_vec(),
            },
        ]);
        assert!(mixed.is_err());
        assert_eq!(fs::read(&a).unwrap(), b"new-a-2");
        assert_eq!(fs::read(&b).unwrap(), b"old-b");

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn write_files_creates_new_file_and_rejects_clobber() {
        let dir = temp_project_dir();
        let new_file = dir.join("new_quest.lua");
        let path_str = new_file.to_string_lossy().to_string();

        let res = write_files(vec![FileWriteRequest {
            path: path_str.clone(),
            expected_hash: String::new(),
            new_bytes: b"-- created".to_vec(),
        }])
        .expect("new file write should succeed");
        assert!(new_file.is_file());
        assert_eq!(fs::read(&new_file).unwrap(), b"-- created");
        assert!(res.contains_key(&path_str));

        let clobber = write_files(vec![FileWriteRequest {
            path: path_str.clone(),
            expected_hash: String::new(),
            new_bytes: b"-- clobber".to_vec(),
        }]);
        assert!(clobber.is_err());
        assert_eq!(fs::read(&new_file).unwrap(), b"-- created");

        fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![load_quest_sources, write_files, load_production_sources])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
