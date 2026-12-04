"""Validate and stamp the game version in a disposable Actions checkout."""
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1] / "apps/desktop/src-tauri"


def parts(value):
    if not re.fullmatch(r"(?:0|[1-9][0-9]{0,3})(?:\.(?:0|[1-9][0-9]{0,2})){2}", value):
        raise SystemExit(f"Expected a numeric game version such as 0.2.2, got {value!r}")
    major, minor, patch = map(int, value.split("."))
    code = major * 1000000 + minor * 1000 + patch - 999
    if not 0 < code <= 2100000000:
        raise SystemExit("Version is outside the Android versionCode range")
    return major, minor, patch


def stamp(version, root=ROOT):
    config = root / "tauri.conf.json"
    data = json.loads(config.read_text(encoding="utf-8"))
    current = data["version"]
    if parts(version) < parts(current):
        raise SystemExit("Refusing to downgrade the game")
    data["version"] = version
    for name in ("Cargo.toml", "Cargo.lock"):
        path = root / name
        text = path.read_text(encoding="utf-8")
        marker = f'name = "millionaire-city"\nversion = "{current}"'
        if text.count(marker) != 1:
            raise SystemExit(f"Version mismatch in {name}")
        path.write_text(text.replace(marker, marker.replace(current, version)), encoding="utf-8")
    config.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    version = sys.argv[1]
    stamp(version)
    if "--check-tags" in sys.argv:
        for tag in sys.stdin.read().splitlines():
            if re.fullmatch(r"v?[0-9]+\.[0-9]+\.[0-9]+", tag) and parts(tag.removeprefix("v")) >= parts(version):
                raise SystemExit(f"Choose a newer version. {tag} already exists as a tag or release.")
