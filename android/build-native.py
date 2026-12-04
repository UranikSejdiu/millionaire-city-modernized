"""Cross-compile the embedded Android runtime with the project's NDK."""

import os
from pathlib import Path
import subprocess
import sys

ANDROID = Path(__file__).resolve().parent
SDK = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
if not SDK:
    raise SystemExit("Set ANDROID_HOME to the installed Android SDK.")

HOSTS = {"win32": "windows-x86_64", "linux": "linux-x86_64", "darwin": "darwin-x86_64"}
host = HOSTS.get(sys.platform)
if host is None:
    raise SystemExit(f"Unsupported Android build host: {sys.platform}.")

ndk = Path(SDK) / "ndk/27.1.12297006/toolchains/llvm/prebuilt" / host / "bin"
suffix = ".exe" if sys.platform == "win32" else ""
clang = ndk / f"clang{suffix}"
ar = ndk / f"llvm-ar{suffix}"
if not clang.is_file():
    raise SystemExit(f"Install Android NDK 27.1.12297006. Missing {clang}.")

for target in ("x86_64-linux-android", "aarch64-linux-android"):
    key = target.replace("-", "_")
    api = f"--target={target}29"
    env = os.environ.copy()
    env.update({
        f"CC_{key}": str(clang),
        f"AR_{key}": str(ar),
        f"CFLAGS_{key}": api,
        f"CARGO_TARGET_{key.upper()}_LINKER": str(clang),
        f"CARGO_TARGET_{key.upper()}_RUSTFLAGS": f"-C link-arg={api} -C link-arg=-Wl,-z,max-page-size=16384",
    })
    subprocess.run(
        ["cargo", "build", "--locked", "--manifest-path", str(ANDROID / "native/Cargo.toml"),
         "--release", "--target", target],
        env=env, check=True,
    )
