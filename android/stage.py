"""Package the optimized web build, game assets and Rust libraries for Gradle."""

from pathlib import Path
from shutil import copyfile
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
ANDROID = ROOT / "android"
STAGING = ANDROID / "app/build"
CLIENT = ROOT / "apps/client/dist"
TARGETS = {"arm64-v8a": "aarch64-linux-android", "x86_64": "x86_64-linux-android"}

if not (CLIENT / "index.html").is_file():
    raise SystemExit("Build the optimized web client before staging the APK.")

for abi, target in TARGETS.items():
    library = ANDROID / f"native/target/{target}/release/libmcity_android.so"
    dest = STAGING / "game-libs" / abi / library.name
    dest.parent.mkdir(parents=True, exist_ok=True)
    copyfile(library, dest)

payload = STAGING / "game-assets/game.zip"
payload.parent.mkdir(parents=True, exist_ok=True)
temp = payload.with_suffix(".tmp")
with ZipFile(temp, "w") as bundle:
    for directory in (ROOT / "assets", CLIENT):
        for file in sorted(directory.rglob("*")):
            if file.is_file():
                method = ZIP_DEFLATED if file.suffix in {".html", ".xml", ".json", ".js", ".css"} else ZIP_STORED
                bundle.write(file, file.relative_to(ROOT).as_posix(), method)
temp.replace(payload)
