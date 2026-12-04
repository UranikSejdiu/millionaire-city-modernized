//! Download the published Windows installer and verify it before handing it to Windows.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    ffi::{c_void, OsString},
    fs::{self, File},
    io::{self, Read},
    os::windows::{ffi::OsStrExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager};

const REPO: &str = "UranikSejdiu/millionaire-city-modernized";
const VERSION: &str = env!("CARGO_PKG_VERSION");
const LIMIT: u64 = 1024 * 1024 * 1024;
const NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone)]
struct Release {
    version: String,
    url: String,
    notes: String,
    size: u64,
    digest: String,
}

#[derive(Default)]
struct State {
    busy: bool,
    release: Option<Release>,
    ready: bool,
}

pub struct Updater {
    state: Mutex<State>,
    directory: PathBuf,
}

impl Updater {
    pub fn new(directory: PathBuf) -> Self {
        Self { state: Mutex::new(State::default()), directory }
    }

    pub fn initialization_script() -> String {
        format!(r#"
            if (location.origin.startsWith("http://127.0.0.1:")) {{
                let status = JSON.stringify({{version: "{VERSION}", state: "idle"}});
                const navigate = (action) => location.assign("/__mcity_native_update/" + action);
                window.addEventListener("mcity-native-update", event => {{ status = event.detail; }});
                window.MillionaireCityUpdates = {{
                    getStatus: () => status,
                    check: () => navigate("check"),
                    download: () => navigate("download"),
                    install: () => navigate("install")
                }};
            }}
        "#)
    }

    pub fn dispatch(self: &Arc<Self>, app: &AppHandle, action: &str) {
        let (operation, release) = {
            let mut state = self.state.lock().unwrap();
            if state.busy {
                return;
            }
            let operation = match action {
                "check" => Operation::Check,
                "download" if state.release.is_some() => Operation::Download,
                "install" if state.ready => Operation::Install,
                _ => return,
            };
            state.busy = true;
            (operation, state.release.clone())
        };
        let updater = Arc::clone(self);
        let app = app.clone();
        thread::spawn(move || {
            match operation {
                Operation::Check => updater.check(&app),
                Operation::Download => updater.download(&app, &release.unwrap()),
                Operation::Install => updater.install(&app, &release.unwrap()),
            }
            updater.state.lock().unwrap().busy = false;
        });
    }

    fn check(&self, app: &AppHandle) {
        self.report(app, "checking", "Checking for updates…", 0);
        match fetch_release() {
            Ok(release) => {
                let available = release.is_some();
                {
                    let mut state = self.state.lock().unwrap();
                    state.release = release;
                    state.ready = false;
                }
                if available {
                    self.report(app, "available", "An update is ready to download.", 0);
                } else {
                    self.report(app, "current", "You have the latest version.", 0);
                }
            }
            Err(_) => {
                let ready = self.state.lock().unwrap().ready && self.installer().is_file();
                self.report(app, if ready { "ready" } else { "error" },
                    "Could not check for updates. Try again when you're online.", 0);
            }
        }
    }

    fn installer(&self) -> PathBuf {
        self.directory.join("Millionaire-City-update.exe")
    }

    fn download(&self, app: &AppHandle, release: &Release) {
        self.state.lock().unwrap().ready = false;
        self.report(app, "downloading", "Downloading update…", 0);
        let partial = self.directory.join("download.part");
        let result = (|| -> io::Result<()> {
            fs::create_dir_all(&self.directory)?;
            remove_if_present(&partial)?;
            let mut child = curl()?
                .args(["--location", "--max-redirs", "3", "--max-time", "1800", "--max-filesize"])
                .arg(release.size.to_string())
                .arg("--output").arg(&partial).arg(&release.url)
                .stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
            let mut previous = 0;
            loop {
                if let Some(exit) = child.try_wait()? {
                    if !exit.success() {
                        return Err(io::Error::other("Installer download failed"));
                    }
                    break;
                }
                let bytes = fs::metadata(&partial).map(|m| m.len()).unwrap_or(0);
                let percent = (100 * bytes.min(release.size) / release.size) as u32;
                if percent > previous {
                    self.report(app, "downloading", "Downloading update…", percent);
                    previous = percent;
                }
                thread::sleep(Duration::from_millis(350));
            }
            self.report(app, "verifying", "Verifying update…", 100);
            verify(&partial, release)?;
            let installer = self.installer();
            remove_if_present(&installer)?;
            fs::rename(&partial, installer)
        })();
        if result.is_ok() {
            self.state.lock().unwrap().ready = true;
            self.report(app, "ready", "Download complete. The game will close when the installer opens.", 100);
        } else {
            let _ = remove_if_present(&partial);
            self.report(app, "available", "Download or verification failed. Try downloading again.", 0);
        }
    }

    fn install(&self, app: &AppHandle, release: &Release) {
        let installer = self.installer();
        self.report(app, "verifying", "Verifying update…", 100);
        if verify(&installer, release).is_err() {
            self.state.lock().unwrap().ready = false;
            self.report(app, "available", "The cached installer could not be verified. Download it again.", 0);
            return;
        }
        match open_installer(&installer, release) {
            Ok(()) => app.exit(0),
            Err(_) => self.report(app, "ready", "Windows could not open the installer. Try again.", 100),
        }
    }

    fn report(&self, app: &AppHandle, status: &str, message: &str, progress: u32) {
        let release = self.state.lock().unwrap().release.clone();
        let (latest, notes, size) = release.map_or((None, None, None), |release|
            (Some(release.version), Some(release.notes), Some(release.size)));
        let payload = json!({
            "version": VERSION, "state": status, "message": message, "progress": progress,
            "latest": latest, "notes": notes, "size": size,
        }).to_string();
        if let Some(window) = app.get_webview_window("main") {
            let literal = serde_json::to_string(&payload).expect("JSON string");
            let _ = window.eval(format!("window.dispatchEvent(new CustomEvent('mcity-native-update', {{detail: {literal}}}));"));
        }
    }
}

enum Operation { Check, Download, Install }

fn curl() -> io::Result<Command> {
    let root = std::env::var_os("SystemRoot").ok_or_else(|| io::Error::other("Missing Windows system directory"))?;
    let mut command = Command::new(PathBuf::from(root).join("System32").join("curl.exe"));
    command.creation_flags(NO_WINDOW).args([
        "--disable", "--fail", "--silent", "--show-error", "--globoff",
        "--proto", "=https", "--proto-redir", "=https",
        "--connect-timeout", "10", "--user-agent", "Millionaire-City-Updater",
    ]);
    Ok(command)
}

fn version_parts(version: &str) -> Option<[u32; 3]> {
    let mut parts = version.split('.');
    let mut result = [0; 3];
    for (i, value) in result.iter_mut().enumerate() {
        let part = parts.next()?;
        let max_digits = if i == 0 { 4 } else { 3 };
        if part.is_empty() || part.len() > max_digits ||
            (part.len() > 1 && part.starts_with('0')) || !part.bytes().all(|c| c.is_ascii_digit()) {
            return None;
        }
        *value = part.parse().ok()?;
    }
    parts.next().is_none().then_some(result)
}

fn fetch_release() -> io::Result<Option<Release>> {
    let releases = format!("https://github.com/{REPO}/releases/");
    let latest = curl()?.args(["--max-time", "18", "--output", "NUL", "--write-out", "%{redirect_url}"])
        .arg(format!("{releases}latest")).output()?;
    let redirect = String::from_utf8_lossy(&latest.stdout);
    let tag_prefix = format!("{releases}tag/");
    let tag = if latest.status.success() {
        redirect.strip_prefix(tag_prefix.as_str())
    } else {
        None
    }.ok_or_else(|| io::Error::other("Could not resolve the latest GitHub release"))?;
    let version = tag.strip_prefix('v').and_then(version_parts)
        .ok_or_else(|| io::Error::other("Unexpected latest release tag"))?;
    if version <= version_parts(VERSION).expect("valid package version") {
        return Ok(None);
    }
    let output = curl()?.args([
        "--location", "--max-redirs", "3", "--max-time", "18", "--max-filesize", "524288",
    ]).arg(format!("{releases}download/{tag}/update.json")).output()?;
    if !output.status.success() || output.stdout.len() > 524288 {
        return Err(io::Error::other("Could not retrieve release metadata"));
    }
    let release: Value = serde_json::from_slice(&output.stdout)?;
    if release["tag_name"].as_str() != Some(tag) {
        return Err(io::Error::other("Release manifest does not match the published tag"));
    }
    parse_release(&release, VERSION)
}

fn parse_release(release: &Value, installed_version: &str) -> io::Result<Option<Release>> {
    let invalid = || io::Error::other("Invalid update release metadata");
    let tag = release["tag_name"].as_str().ok_or_else(invalid)?;
    let version = tag.strip_prefix('v').ok_or_else(invalid)?;
    if version_parts(version).ok_or_else(invalid)? <= version_parts(installed_version).ok_or_else(invalid)? {
        return Ok(None);
    }
    let name = format!("Millionaire-City-{version}-Windows-x64-setup.exe");
    let url = format!("https://github.com/{REPO}/releases/download/{tag}/{name}");
    let asset = release["assets"].as_array().and_then(|assets|
        assets.iter().find(|asset| asset["name"].as_str() == Some(name.as_str()))).ok_or_else(invalid)?;
    if asset["browser_download_url"].as_str() != Some(url.as_str()) || asset["state"].as_str() != Some("uploaded") {
        return Err(invalid());
    }
    let digest = asset["digest"].as_str().and_then(|s| s.strip_prefix("sha256:")).filter(|s|
        s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))).ok_or_else(invalid)?;
    let size = asset["size"].as_u64().filter(|n| (1..=LIMIT).contains(n)).ok_or_else(invalid)?;
    let notes = release["body"].as_str().unwrap_or("").trim().chars().take(24000).collect();
    Ok(Some(Release { version: version.to_owned(), url, notes, size, digest: digest.to_owned() }))
}

fn verify(path: &Path, release: &Release) -> io::Result<()> {
    let mut file = File::open(path)?;
    if file.metadata()?.len() != release.size {
        return Err(io::Error::other("Installer size does not match release"));
    }
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        let length = file.read(&mut buffer)?;
        if length == 0 {
            break;
        }
        hash.update(&buffer[..length]);
    }
    if format!("{:x}", hash.finalize()) != release.digest {
        return Err(io::Error::other("Installer SHA-256 does not match release"));
    }
    Ok(())
}

fn remove_if_present(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(
        hwnd: *mut c_void, operation: *const u16, file: *const u16,
        parameters: *const u16, directory: *const u16, show: i32,
    ) -> isize;
}

fn open_installer(path: &Path, release: &Release) -> io::Result<()> {
    // Preserve Windows' handling of files from the internet when opening the installer.
    let mut zone: OsString = path.as_os_str().to_owned();
    zone.push(":Zone.Identifier");
    fs::write(PathBuf::from(zone), format!("[ZoneTransfer]\r\nZoneId=3\r\nHostUrl={}\r\n", release.url))?;
    let file: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let operation: Vec<u16> = "open".encode_utf16().chain([0]).collect();
    // Both strings are live and NUL-terminated for the call. The other parameters are optional.
    let result = unsafe {
        ShellExecuteW(std::ptr::null_mut(), operation.as_ptr(), file.as_ptr(),
            std::ptr::null(), std::ptr::null(), 1)
    };
    if result <= 32 {
        return Err(io::Error::other(format!("Windows did not open the installer ({result})")));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_the_scoped_windows_asset_for_a_newer_release() {
        let name = "Millionaire-City-0.10.0-Windows-x64-setup.exe";
        let release = json!({
            "tag_name": "v0.10.0",
            "assets": [{
                "name": name, "state": "uploaded", "size": 1024,
                "browser_download_url": format!("https://github.com/{REPO}/releases/download/v0.10.0/{name}"),
                "digest": format!("sha256:{}", "a".repeat(64)),
            }]
        });
        assert_eq!(parse_release(&release, "0.9.9").unwrap().unwrap().version, "0.10.0");
        assert!(parse_release(&release, "0.10.0").unwrap().is_none());
        let mut modified = release;
        modified["assets"][0]["browser_download_url"] = json!("https://unrelated.example/installer.exe");
        assert!(parse_release(&modified, "0.9.9").is_err());
    }
}
