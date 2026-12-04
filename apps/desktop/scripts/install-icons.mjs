import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const generated = join(root, "generated/app-icons");

function install(name, destination) {
  const target = join(root, destination);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(generated, name), target);
}

for (const file of readdirSync(generated, { withFileTypes: true })) {
  if (file.isFile()) install(file.name, `apps/desktop/src-tauri/icons/${file.name}`);
}

install("icon.ico", "apps/desktop/assets/window-icon.ico");
install("128x128.png", "apps/client/src/app-icon.png");
install("icon.png", "android/app/src/main/res/drawable-nodpi/app_icon.png");
