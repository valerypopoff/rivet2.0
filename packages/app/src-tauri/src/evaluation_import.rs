//! Upgrade-only reader for the last desktop evaluation store. No connection is
//! opened on a clean install, and the webview cannot provide a path or SQL.
use serde::Serialize;
use std::ffi::{c_char, c_int, c_void, CString};
use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;
use tauri::{Manager, ResourceId, Webview};

const FILE: &str = "evaluations.sqlite3";
const PAGE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Serialize)]
pub struct LegacyPage {
    version: String,
    total: usize,
    entries: Vec<(String, String)>,
    next: Option<ResourceId>,
}

type PageResult = Result<Option<LegacyPage>, String>;
type Reply = tauri::async_runtime::Sender<PageResult>;

// Only the request channel crosses threads. The read-only connection and its
// live statement stay on their original worker until completion or timeout.
struct ImportCursor(mpsc::SyncSender<Reply>);
impl tauri::Resource for ImportCursor {}

#[tauri::command]
pub async fn read_legacy_evaluations(webview: Webview, after: Option<ResourceId>) -> PageResult {
    let (mut reply, mut result) = tauri::async_runtime::channel(1);
    if let Some(id) = after {
        webview
            .resources_table()
            .get::<ImportCursor>(id)
            .map_err(|_| "Evaluation import expired. Retry the import.")?
            .0
            .try_send(reply)
            .map_err(|_| "Evaluation import is no longer available.")?;
    } else {
        let directory = webview
            .path()
            .app_local_data_dir()
            .map_err(|e| e.to_string())?;
        let (sender, requests) = mpsc::sync_channel(1);
        let id = webview.resources_table().add(ImportCursor(sender));
        tauri::async_runtime::spawn_blocking(move || {
            let last = read_snapshot(&directory, id, PAGE_BYTES, |page| {
                reply
                    .try_send(Ok(Some(page)))
                    .map_err(|_| "Evaluation import cancelled.")?;
                // A closed window or a failed IndexedDB write must not keep a
                // read lock open indefinitely. Only read the next page on demand.
                reply = requests
                    .recv_timeout(Duration::from_secs(60))
                    .map_err(|_| "Evaluation import expired.")?;
                Ok(())
            });
            let _ = webview.resources_table().take::<ImportCursor>(id);
            let _ = reply.try_send(last);
        });
    }
    result
        .recv()
        .await
        .ok_or("Evaluation import interrupted. Retry the import.")?
}

// The previous app may have left committed changes in the write-ahead log.
// Check both files across pages. Never read an immutable copy of just the main file.
fn source_version(directory: &Path) -> Result<Option<String>, String> {
    fn stamp(path: &Path, is_wal: bool) -> Result<Option<String>, String> {
        let info = match path.symlink_metadata() {
            Ok(info) if info.is_file() => info,
            Ok(_) => return Err("Unexpected file type in the legacy evaluation database.".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.to_string()),
        };
        // Opening a checkpointed database can create an empty WAL.
        if is_wal && info.len() == 0 {
            return Ok(None);
        }
        let time = info.modified().map_err(|e| e.to_string())?;
        Ok(Some(format!("{}:{time:?}", info.len())))
    }
    let main = stamp(&directory.join(FILE), false)?;
    let wal = stamp(&directory.join(format!("{FILE}-wal")), true)?;
    match (main, wal) {
        (None, None) => Ok(None),
        (None, Some(_)) => Err("The legacy evaluation database is missing its main file.".into()),
        (Some(main), wal) => Ok(Some(format!("{main}:{wal:?}"))),
    }
}

fn read_snapshot(
    directory: &Path,
    cursor: ResourceId,
    page_bytes: usize,
    mut send: impl FnMut(LegacyPage) -> Result<(), String>,
) -> PageResult {
    let Some(version) = source_version(directory)? else {
        return Ok(None);
    };
    const READ_ONLY: c_int = 1;
    let reader = Reader::open(&directory.join(FILE), READ_ONLY)?;
    let initial = reader.data_version()?;
    // Keep this statement on its result row throughout the scan. Both SELECTs
    // then use the same implicit read transaction, including committed WAL rows.
    let mut metadata = reader.prepare(
        "SELECT COALESCE((SELECT value FROM evaluation_meta WHERE key='webview-evaluations-v1'), ''),
                (SELECT count(*) FROM evaluation_values)"
    )?;
    if !metadata.step()? {
        return Err("Missing evaluation migration metadata.".into());
    }
    let total = metadata
        .text(1)?
        .parse::<usize>()
        .map_err(|_| "Invalid evaluation count.")?;
    let snapshot = match metadata.text(0)?.as_str() {
        "complete" => {
            let mut rows =
                reader.prepare("SELECT key, value FROM evaluation_values ORDER BY rowid")?;
            let mut entries = Vec::new();
            let mut bytes = 0;
            let mut count = 0;
            while rows.step()? {
                let key = rows.text(0)?;
                let value = rows.text(1)?;
                bytes += key.len() + value.len();
                entries.push((key, value));
                count += 1;
                if count < total && (bytes >= page_bytes || entries.len() >= 256) {
                    send(LegacyPage {
                        version: version.clone(),
                        total,
                        entries,
                        next: Some(cursor),
                    })?;
                    entries = Vec::new();
                    bytes = 0;
                }
            }
            if count != total {
                return Err("Incomplete desktop evaluation snapshot.".into());
            }
            Some(LegacyPage {
                version: version.clone(),
                total,
                entries,
                next: None,
            })
        }
        // The previous browser-to-native adoption never committed.
        "" if total == 0 => None,
        _ => {
            return Err(
                "Cannot determine the authoritative evaluation store. Preserve both copies.".into(),
            )
        }
    };
    drop(metadata);
    // Detect commits even if the writer reused WAL space without changing its
    // file timestamp. Also catch file replacement outside the open connection.
    if initial != reader.data_version()? || source_version(directory)?.as_ref() != Some(&version) {
        return Err(
            "The old evaluation database changed. Close other Rivet windows and retry.".into(),
        );
    }
    Ok(snapshot)
}

fn system_library() -> Result<libloading::Library, String> {
    // SAFETY: only the platform library is eligible. Do not search beside the
    // project or use a library path supplied by the caller.
    #[cfg(windows)]
    let library = unsafe {
        use libloading::os::windows::{Library, LOAD_LIBRARY_SEARCH_SYSTEM32};
        Library::load_with_flags("winsqlite3.dll", LOAD_LIBRARY_SEARCH_SYSTEM32)
            .map(libloading::Library::from)
    };
    #[cfg(target_os = "macos")]
    let library = unsafe { libloading::Library::new("/usr/lib/libsqlite3.dylib") };
    #[cfg(not(any(windows, target_os = "macos")))]
    let library = unsafe { libloading::Library::new("libsqlite3.so.0") };
    library.map_err(|e| {
        format!("The system SQLite reader is required to import older evaluations: {e}")
    })
}

type Handle = *mut c_void;
type Open = unsafe extern "C" fn(*const c_char, *mut Handle, c_int, *const c_char) -> c_int;
type Prepare =
    unsafe extern "C" fn(Handle, *const c_char, c_int, *mut Handle, *mut *const c_char) -> c_int;
type Release = unsafe extern "C" fn(Handle) -> c_int;
type Step = unsafe extern "C" fn(Handle) -> c_int;
type ColumnText = unsafe extern "C" fn(Handle, c_int) -> *const u8;
type ColumnBytes = unsafe extern "C" fn(Handle, c_int) -> c_int;

// Own the connection and all its function pointers together. Statements borrow
// it, so neither the handle nor the system library can disappear during a read.
struct Reader {
    connection: Handle,
    close: Release,
    prepare: Prepare,
    finalize: Release,
    step: Step,
    text: ColumnText,
    bytes: ColumnBytes,
    _library: libloading::Library,
}

impl Reader {
    fn open(path: &Path, flags: c_int) -> Result<Self, String> {
        let path = CString::new(path.to_str().ok_or("Invalid evaluation path.")?)
            .map_err(|e| e.to_string())?;
        let library = system_library()?;
        // SAFETY: signatures match the SQLite C ABI. All symbols are resolved
        // before opening a handle, and remain valid for the lifetime of Reader.
        unsafe {
            let symbol_error = |e: libloading::Error| e.to_string();
            let open = *library
                .get::<Open>(b"sqlite3_open_v2")
                .map_err(symbol_error)?;
            let mut reader = Self {
                connection: std::ptr::null_mut(),
                close: *library.get(b"sqlite3_close").map_err(symbol_error)?,
                prepare: *library.get(b"sqlite3_prepare_v2").map_err(symbol_error)?,
                finalize: *library.get(b"sqlite3_finalize").map_err(symbol_error)?,
                step: *library.get(b"sqlite3_step").map_err(symbol_error)?,
                text: *library.get(b"sqlite3_column_text").map_err(symbol_error)?,
                bytes: *library.get(b"sqlite3_column_bytes").map_err(symbol_error)?,
                _library: library,
            };
            let rc = open(
                path.as_ptr(),
                &mut reader.connection,
                flags,
                std::ptr::null(),
            );
            if rc != 0 {
                return Err(format!(
                    "Could not open legacy evaluations read-only ({rc})."
                ));
            }
            Ok(reader)
        }
    }

    fn data_version(&self) -> Result<String, String> {
        let mut query = self.prepare("PRAGMA data_version")?;
        if !query.step()? {
            return Err("Cannot verify the evaluation snapshot.".into());
        }
        query.text(0)
    }

    fn prepare(&self, sql: &str) -> Result<Statement<'_>, String> {
        let sql = CString::new(sql).map_err(|e| e.to_string())?;
        let mut statement = Statement {
            reader: self,
            handle: std::ptr::null_mut(),
        };
        // SAFETY: the SQL is nul-terminated and the borrowed reader owns the connection.
        let rc = unsafe {
            (self.prepare)(
                self.connection,
                sql.as_ptr(),
                -1,
                &mut statement.handle,
                std::ptr::null_mut(),
            )
        };
        if rc != 0 || statement.handle.is_null() {
            return Err(format!("Cannot read legacy evaluation tables ({rc})."));
        }
        Ok(statement)
    }
}

struct Statement<'a> {
    reader: &'a Reader,
    handle: Handle,
}

impl Statement<'_> {
    fn step(&mut self) -> Result<bool, String> {
        // SAFETY: the statement is live, and not shared across threads.
        match unsafe { (self.reader.step)(self.handle) } {
            100 => Ok(true),
            101 => Ok(false),
            rc => Err(format!("Failed while reading legacy evaluations ({rc}).")),
        }
    }

    fn text(&self, index: c_int) -> Result<String, String> {
        // SAFETY: called on a row from step(). Copy the exact UTF-8 bytes before
        // any further step or finalize. Reject NULL and invalid UTF-8, never truncate.
        unsafe {
            let data = (self.reader.text)(self.handle, index);
            if data.is_null() {
                return Err("Unreadable value in legacy evaluation data.".into());
            }
            let length = (self.reader.bytes)(self.handle, index);
            let bytes = std::slice::from_raw_parts(data, length as usize);
            std::str::from_utf8(bytes)
                .map(str::to_owned)
                .map_err(|e| e.to_string())
        }
    }
}

impl Drop for Statement<'_> {
    fn drop(&mut self) {
        // SAFETY: uniquely owned, and finalize accepts NULL on a prepare failure.
        unsafe {
            (self.reader.finalize)(self.handle);
        }
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        // SAFETY: all statements have been finalized. close accepts NULL.
        unsafe {
            (self.close)(self.connection);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    struct Fixture(PathBuf);
    impl Fixture {
        fn new(name: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("rivet-migration-{}-{name}", std::process::id()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn create_legacy_store(&self) -> Reader {
            const READ_WRITE_CREATE: c_int = 2 | 4;
            let db = Reader::open(&self.0.join(FILE), READ_WRITE_CREATE).unwrap();
            for sql in [
                "PRAGMA journal_mode = WAL",
                "CREATE TABLE evaluation_values (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)",
                "CREATE TABLE evaluation_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)",
            ] {
                execute(&db, sql);
            }
            db
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn execute(db: &Reader, sql: &str) {
        let mut statement = db.prepare(sql).unwrap();
        while statement.step().unwrap() {}
    }
    fn read_single(dir: &Fixture) -> PageResult {
        read_snapshot(&dir.0, 1, PAGE_BYTES, |_| panic!("unexpected continuation"))
    }

    const COMPLETE: &str =
        "INSERT INTO evaluation_meta VALUES ('webview-evaluations-v1', 'complete')";

    #[test]
    fn clean_install_and_unfinished_browser_adoption_are_distinct_from_completed_empty_history() {
        let dir = Fixture::new("empty");
        assert!(read_single(&dir).unwrap().is_none());
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0);
        let writer = dir.create_legacy_store();
        assert!(read_single(&dir).unwrap().is_none());
        execute(&writer, COMPLETE);
        drop(writer);
        let bytes = fs::read(dir.0.join(FILE)).unwrap();
        let page = read_single(&dir).unwrap().unwrap();
        assert_eq!(page.total, 0);
        assert!(page.entries.is_empty() && page.next.is_none());
        assert_eq!(fs::read(dir.0.join(FILE)).unwrap(), bytes);
    }

    #[test]
    fn pages_include_committed_wal_rows_and_preserve_exact_text() {
        let dir = Fixture::new("paged");
        let writer = dir.create_legacy_store();
        execute(&writer, COMPLETE);
        execute(&writer, "PRAGMA wal_checkpoint(TRUNCATE)");
        execute(&writer, "INSERT INTO evaluation_values VALUES ('first', 'α' || char(0) || 'β'), ('second', '📚''s')");
        let wal = dir.0.join(format!("{FILE}-wal"));
        let bytes = fs::read(&wal).unwrap();
        assert!(!bytes.is_empty());
        let mut pages = 0;
        let second = read_snapshot(&dir.0, 7, 1, |first| {
            pages += 1;
            assert_eq!(first.total, 2);
            assert_eq!(first.next, Some(7));
            assert_eq!(first.entries, [("first".into(), "α\0β".into())]);
            Ok(())
        })
        .unwrap()
        .unwrap();
        assert_eq!(pages, 1);
        assert_eq!(second.entries, [("second".into(), "📚's".into())]);
        assert!(second.next.is_none());
        assert_eq!(fs::read(&wal).unwrap(), bytes);
    }

    #[test]
    fn a_commit_between_pages_prevents_publication_and_a_retry_reads_the_new_value() {
        let dir = Fixture::new("changed");
        let writer = dir.create_legacy_store();
        execute(&writer, COMPLETE);
        execute(
            &writer,
            "INSERT INTO evaluation_values VALUES ('a','one'),('b','two'),('c','three')",
        );
        let mut pages = 0;
        let result = read_snapshot(&dir.0, 9, 1, |page| {
            if pages == 0 {
                execute(
                    &writer,
                    "UPDATE evaluation_values SET value='new' WHERE key='b'",
                );
            } else {
                assert_eq!(page.entries[0].1, "two");
            }
            pages += 1;
            Ok(())
        });
        assert_eq!(pages, 2);
        assert!(result.err().unwrap().contains("changed"));
        assert_eq!(read_single(&dir).unwrap().unwrap().entries[1].1, "new");
    }

    #[test]
    fn unreadable_or_ambiguous_sources_never_count_as_fresh_installs() {
        let dir = Fixture::new("invalid");
        let writer = dir.create_legacy_store();
        execute(
            &writer,
            "INSERT INTO evaluation_values VALUES ('key', 'value')",
        );
        drop(writer);
        assert!(read_single(&dir).is_err());
        fs::write(dir.0.join(FILE), b"broken").unwrap();
        assert!(read_single(&dir).is_err());
        fs::remove_file(dir.0.join(FILE)).unwrap();
        fs::write(dir.0.join(format!("{FILE}-wal")), b"orphaned").unwrap();
        assert!(read_single(&dir).is_err());
    }
}
