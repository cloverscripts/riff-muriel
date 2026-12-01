// The web part of the Android app (app.js, queue-order.js and the rest) goes into the APK from
// android/app/src/main/assets/public: a copy made by mobile/build.mjs and "cap copy". A build from Android Studio
// doesn't make that copy by itself, so an APK could ship an older one (changes to app.js seemed not to work).
// android/app/build.gradle runs this before every build. CI does the same steps itself (android.yml).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const run = (args) => {
  const r = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status || 1);
};

const cap = join(root, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');
if (!existsSync(cap)) {
  console.error('Muriel: node_modules is missing, run "npm install" in the project folder first');
  process.exit(1);
}
run([join(root, 'mobile', 'build.mjs')]);
// copy only: the native plugins are set up by "npx cap sync android", which is needed only when they change
run([cap, 'copy', 'android']);
