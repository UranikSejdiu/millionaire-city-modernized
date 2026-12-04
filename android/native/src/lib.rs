use jni::objects::{JClass, JString};
use jni::sys::{jlong, jstring};
use jni::JNIEnv;
use mcity_server::{config, database::Database, repository::SaveRepository, server_app};
use std::path::PathBuf;
use std::ptr;
use std::sync::{Arc, OnceLock};
use tokio::runtime::Runtime;

const PORT: u16 = 41880;
const RELEASE_KEY: &str = "android_release";
static RUNTIME: OnceLock<Runtime> = OnceLock::new();

fn prepare_save(save: &std::path::Path, version: i64) -> Result<SaveRepository, String> {
    let existed = save.is_file();
    let db = Arc::new(Database::open(save)?);
    let repo = SaveRepository::new(db.clone());
    let previous = repo.get_meta(RELEASE_KEY).and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
    if previous > version {
        return Err("This city was last opened by a newer app version.".into());
    }
    if existed && previous != version {
        db.create_backup(&format!("before-android-update-{version}"))?;
    }
    Ok(repo)
}

fn start(root: String, save: String, token: String, version: i64) -> Result<(), String> {
    let save = PathBuf::from(save);
    let repo = prepare_save(&save, version)?;
    config::set_workspace_root(PathBuf::from(root));
    let mut config = config::get_server_config();
    config.embedded = true;
    config.http_port = PORT;
    config.db_path = save;
    config.app_cookie = Some(token);

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|error| error.to_string())?;
    let server = runtime.block_on(server_app::start(config))?;
    if let Err(error) = repo.set_meta(RELEASE_KEY, &version.to_string()) {
        server.stop();
        return Err(error);
    }
    RUNTIME.set(runtime).map_err(|_| "Game server already started.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backs_up_an_old_save_before_upgrading_and_rejects_downgrades() {
        let dir = tempfile::tempdir().unwrap();
        let save = dir.path().join("mcity.sqlite");
        let previous = prepare_save(&save, 4).unwrap();
        previous.set_meta(RELEASE_KEY, "4").unwrap();
        previous.set_meta("test_city", "city before update").unwrap();
        drop(previous);

        let updated = prepare_save(&save, 1001).unwrap();
        assert_eq!(updated.get_meta("test_city").as_deref(), Some("city before update"));
        updated.set_meta(RELEASE_KEY, "1001").unwrap();
        drop(updated);
        assert!(prepare_save(&save, 4).is_err());
        assert!(prepare_save(&save, 1001).is_ok());

        let backups: Vec<_> = std::fs::read_dir(dir.path().join("backups")).unwrap().collect();
        assert_eq!(backups.len(), 1);
        let backup = backups.into_iter().next().unwrap().unwrap().path();
        let backup = SaveRepository::new(Arc::new(Database::open(&backup).unwrap()));
        assert_eq!(backup.get_meta(RELEASE_KEY).as_deref(), Some("4"));
        assert_eq!(backup.get_meta("test_city").as_deref(), Some("city before update"));
    }
}

#[no_mangle]
pub extern "system" fn Java_com_millionairecity_rebuilt_GameRuntime_startServer(
    mut env: JNIEnv<'_>, _class: JClass<'_>, root: JString<'_>, save: JString<'_>,
    token: JString<'_>, version: jlong,
) -> jstring {
    let result = (|| {
        let root = env.get_string(&root).map_err(|e| e.to_string())?.into();
        let save = env.get_string(&save).map_err(|e| e.to_string())?.into();
        let token = env.get_string(&token).map_err(|e| e.to_string())?.into();
        start(root, save, token, version)
    })();
    match result {
        Ok(()) => ptr::null_mut(),
        Err(error) => match env.new_string(error) {
            Ok(message) => message.into_raw(),
            Err(_) => {
                let _ = env.throw_new("java/io/IOException", "Game server failed to start");
                ptr::null_mut()
            }
        },
    }
}
