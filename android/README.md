# Android

The APK runs the PixiJS client and the Rust game server offline. The release application ID is
`com.millionairecity.rebuilt`, and the city database stays at `files/city/mcity.sqlite`.

Build with JDK 21, Gradle 9.4.1, Android SDK 36, NDK 27.1.12297006, Python, and
Rust targets `aarch64-linux-android` and `x86_64-linux-android`. Set `ANDROID_HOME`
to the SDK directory.

```sh
npm ci
npm run build -w @mcity/shared
npm run build:opt -w @mcity/client
python android/build-native.py
python android/stage.py
gradle -p android :app:assembleRelease
```

To produce an update for an existing installation, provide the existing signing identity through
`MCITY_ANDROID_KEYSTORE`, `MCITY_ANDROID_KEY_ALIAS`, `MCITY_ANDROID_STORE_PASSWORD`, and
`MCITY_ANDROID_KEY_PASSWORD`. The APK version follows the desktop version.
The first launch of an upgrade backs up the city database in `files/city/backups`.
`assembleDebug` builds a separate preview application.

Use **Settings → City save** to transfer your city between Android and Windows.
**Export save** opens the Android file picker and writes a portable `.mcity-save` file.
**Import save** accepts that file, an export from the old Ruffle build, or the SQLite
file from a closed copy of the game. Confirming the import backs up the current city
before loading the selected city. The portable file transfers city data and game
settings. The separate profile picture stays on its original device.
