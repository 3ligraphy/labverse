#!/usr/bin/env bash
# Runs INSIDE the Docker build box (node:22-bookworm): gets one student's Expo app, makes a real web build of it
# with Expo's own bundler, and writes it to /out/dist plus /out/build.json. Student code (npm scripts, babel /
# metro / tailwind configs) only ever runs in here: the host mounts nothing but /out (and /src read-only for an
# app that came inside a ZIP).
#   REPO=owner/name   clone https://github.com/owner/name (default branch), or
#   /src              a folder with the app files (from the hand-in ZIP)
#   BASE=/preview/<key>   the path the site serves the build from
set -uo pipefail
export CI=1 EXPO_NO_TELEMETRY=1 EXPO_NO_GIT_STATUS=1 NPM_CONFIG_UPDATE_NOTIFIER=false npm_config_fund=false npm_config_audit=false
mkdir -p /out
# the box runs as root, so everything it writes in /out is root's: hand it back to the user who started the build
# (HOST_UID / HOST_GID), on every exit, or the builder cannot delete its own work folder afterwards (EACCES)
give_back() { [ -n "${HOST_UID:-}" ] && chown -R "${HOST_UID}:${HOST_GID:-$HOST_UID}" /out 2>/dev/null; chmod -R u+rwX,go+rX /out 2>/dev/null; true; }
trap give_back EXIT
fail() { node -e 'const fs=require("fs");fs.writeFileSync("/out/build.json",JSON.stringify({ok:false,error:process.argv[1],sha:process.env.SHA||null,root:process.env.ROOT||null,sdk:process.env.SDK||null}))' "$1"; echo "BUILD FAILED: $1"; exit 1; }

cd /work || exit 1
if [ -n "${REPO:-}" ]; then
  git clone --depth 1 --quiet "https://github.com/${REPO}.git" src 2>/out/clone.log || { sleep 5; rm -rf src; git clone --depth 1 --quiet "https://github.com/${REPO}.git" src 2>>/out/clone.log; } || fail "Could not clone github.com/${REPO} (private, renamed or deleted?)"
  SHA=$(git -C src rev-parse HEAD); export SHA
else
  [ -d /src ] || fail "No source: give REPO or mount /src"
  cp -r /src src
fi

# the Expo app: the shallowest folder whose package.json depends on expo (node_modules skipped)
ROOT=$(cd src && find . -name package.json -not -path '*/node_modules/*' -printf '%d %p\n' | sort -n | while read -r _ p; do
  if node -e 'const p=require(require("path").resolve(process.argv[1]));process.exit(((p.dependencies||{}).expo||(p.devDependencies||{}).expo)?0:1)' "$p"; then dirname "$p"; break; fi
done)
[ -n "$ROOT" ] || fail "No Expo app found (no package.json that depends on expo)"
export ROOT
cd "src/$ROOT" || fail "Cannot open $ROOT"
SDK=$(node -e 'const p=require("./package.json");console.log(String((p.dependencies||{}).expo||"").replace(/[^0-9.]/g,""))'); export SDK
echo "app at $ROOT, expo $SDK, base ${BASE}"

# serve from BASE as a single-page app (no server rewrites on the site)
node - <<'EOF'
const fs = require('fs');
const base = process.env.BASE;
const patch = (c) => ({ ...c, experiments: { ...(c.experiments || {}), baseUrl: base }, web: { ...(c.web || {}), output: 'single', bundler: 'metro' } });
if (fs.existsSync('app.json')) {
  const j = JSON.parse(fs.readFileSync('app.json', 'utf8'));
  if (j.expo) j.expo = patch(j.expo); else Object.assign(j, patch(j));
  fs.writeFileSync('app.json', JSON.stringify(j, null, 2));
}
for (const f of ['app.config.js', 'app.config.ts', 'app.config.cjs', 'app.config.mjs']) {
  if (!fs.existsSync(f)) continue;
  fs.renameSync(f, f.replace('app.config', 'app.config.student'));
  fs.writeFileSync('app.config.js', `// wraps the student's config: serve the web build from the preview path
const BASE = ${JSON.stringify(base)};
module.exports = (ctx) => {
  let c = require('./${f.replace('app.config', 'app.config.student')}');
  c = c && c.default ? c.default : c;
  const out = typeof c === 'function' ? c(ctx) : { ...ctx.config, ...c };
  const e = out.expo || out;
  const patched = { ...e, experiments: { ...(e.experiments || {}), baseUrl: BASE }, web: { ...(e.web || {}), output: 'single', bundler: 'metro' } };
  return out.expo ? { ...out, expo: patched } : patched;
};
`);
  break;
}
EOF

# install exactly what the app declares (lockfile when there is one), then the three web packages if missing
if [ -f package-lock.json ]; then npm ci --loglevel=error >/out/install.log 2>&1 || npm install --loglevel=error --legacy-peer-deps >>/out/install.log 2>&1 || fail "npm install failed (see install.log)"
else npm install --loglevel=error --legacy-peer-deps >/out/install.log 2>&1 || fail "npm install failed (see install.log)"; fi
MISSING=$(node -e 'const p=require("./package.json");const d={...p.dependencies,...p.devDependencies};console.log(["react-dom","react-native-web","@expo/metro-runtime"].filter(x=>!d[x]).join(" "))')
if [ -n "$MISSING" ]; then npx --yes expo install $MISSING >>/out/install.log 2>&1 || npm install --legacy-peer-deps $MISSING >>/out/install.log 2>&1; fi

# web fixes the bundler needs, in one wrapper around the student's metro config:
#  - expo-sqlite on web loads a .wasm file: .wasm must be an asset (Expo's documented web setup)
#  - expo-file-system has no web version: its File/Directory classes crash at start-up ("this.validatePath is not a
#    function"), so on web it is swapped for a stand-in that keeps files in the browser's localStorage
if [ -d node_modules/expo-file-system ]; then
  mkdir -p .preview-shims
  cat > .preview-shims/expo-file-system.js <<'SHIM'
// Preview stand-in for expo-file-system on web: files live in localStorage ("fs:" + uri), text or data: URLs.
const P = 'fs:';
const ls = typeof localStorage !== 'undefined' ? localStorage : { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 };
const norm = (u) => { const s = String(u); const m = /^file:\/*/.exec(s); return m ? 'file:///' + s.slice(m[0].length).replace(/\/{2,}/g, '/') : s; };
const join = (...parts) => norm(parts.map((p) => (p && p.uri) || String(p)).map((p, i) => (i ? p.replace(/^\/+/, '') : p.replace(/\/+$/, ''))).join('/'));
const keys = () => { const out = []; for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k && k.startsWith(P)) out.push(k.slice(P.length)); } return out; };
const dirMark = (u) => P + norm(u).replace(/\/?$/, '/');
const b64 = (s) => btoa(unescape(encodeURIComponent(s)));
const unb64 = (s) => decodeURIComponent(escape(atob(s)));
const readRaw = (uri) => ls.getItem(P + norm(uri));
const asText = (v) => (v && v.startsWith('data:') ? unb64(v.split(',')[1] || '') : v ?? '');
async function load(src) {
  const u = (src && src.uri) || String(src);
  const local = readRaw(u);
  if (local !== null) return local;
  const blob = await (await fetch(u)).blob();
  return await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(blob); });
}
export const Paths = {
  get document() { return new Directory('file:///document'); },
  get cache() { return new Directory('file:///cache'); },
  get bundle() { return new Directory('file:///bundle'); },
  join, dirname: (u) => norm(String((u && u.uri) || u).replace(/\/[^/]*\/?$/, '')), basename: (u) => String((u && u.uri) || u).replace(/\/$/, '').split('/').pop(),
  extname: (u) => { const m = /\.[^./]+$/.exec(String((u && u.uri) || u)); return m ? m[0] : ''; },
  get availableDiskSpace() { return 1e9; }, get totalDiskSpace() { return 2e9; },
};
export class File {
  constructor(...parts) { this.uri = join(...parts); }
  get exists() { return readRaw(this.uri) !== null; }
  get name() { return Paths.basename(this.uri); }
  get extension() { return Paths.extname(this.uri); }
  get size() { const v = readRaw(this.uri); return v === null ? null : v.length; }
  get parentDirectory() { return new Directory(Paths.dirname(this.uri)); }
  get md5() { return null; }
  get type() { return null; }
  create() { if (!this.exists) ls.setItem(P + this.uri, ''); }
  write(content) { ls.setItem(P + this.uri, typeof content === 'string' ? content : 'data:application/octet-stream;base64,' + btoa(String.fromCharCode(...new Uint8Array(content)))); }
  textSync() { return asText(readRaw(this.uri)); }
  async text() { return this.textSync(); }
  base64Sync() { const v = readRaw(this.uri) ?? ''; return v.startsWith('data:') ? v.split(',')[1] || '' : b64(v); }
  async base64() { return this.base64Sync(); }
  async bytes() { const s = atob(this.base64Sync()); return Uint8Array.from(s, (c) => c.charCodeAt(0)); }
  delete() { ls.removeItem(P + this.uri); }
  async copy(dest) { const to = dest instanceof Directory ? new File(dest, this.name) : dest; ls.setItem(P + to.uri, await load(this.uri)); return to; }
  move(dest) { const to = dest instanceof Directory ? new File(dest, this.name) : dest; const v = readRaw(this.uri); if (v !== null) { ls.setItem(P + to.uri, v); this.delete(); } this.uri = to.uri; }
  rename(name) { this.move(new File(this.parentDirectory, name)); }
  info() { return { exists: this.exists, uri: this.uri, size: this.size }; }
  static async downloadFileAsync(url, dest) { const to = dest instanceof Directory ? new File(dest, Paths.basename(url)) : dest; ls.setItem(P + to.uri, await load(url)); return to; }
  static async pickFileAsync() { throw new Error('Picking files is not available in the web preview.'); }
}
export class Directory {
  constructor(...parts) { this.uri = join(...parts).replace(/\/?$/, '/'); }
  get exists() { return ls.getItem(dirMark(this.uri)) !== null || keys().some((k) => k.startsWith(this.uri)); }
  get name() { return Paths.basename(this.uri); }
  get parentDirectory() { return new Directory(Paths.dirname(this.uri.replace(/\/$/, ''))); }
  get size() { return null; }
  create() { ls.setItem(dirMark(this.uri), ''); }
  delete() { for (const k of keys()) if (k.startsWith(this.uri)) ls.removeItem(P + k); ls.removeItem(dirMark(this.uri)); }
  list() { const seen = new Set(); const out = []; for (const k of keys()) { if (!k.startsWith(this.uri) || k === this.uri) continue; const rest = k.slice(this.uri.length); const head = rest.split('/')[0]; if (!head || seen.has(head)) continue; seen.add(head); out.push(rest.includes('/') ? new Directory(this.uri, head) : new File(this.uri, head)); } return out; }
  createFile(name) { const f = new File(this, name); f.create(); return f; }
  createDirectory(name) { const d = new Directory(this, name); d.create(); return d; }
  info() { return { exists: this.exists, uri: this.uri }; }
  static async pickDirectoryAsync() { throw new Error('Picking folders is not available in the web preview.'); }
}
// the legacy API (expo-file-system/legacy, and the default export of older SDKs)
export const documentDirectory = 'file:///document/';
export const cacheDirectory = 'file:///cache/';
export const bundleDirectory = 'file:///bundle/';
export const EncodingType = { UTF8: 'utf8', Base64: 'base64' };
export async function readAsStringAsync(uri, o) { const v = readRaw(uri); if (v === null) throw new Error(`File '${uri}' does not exist.`); return o && o.encoding === 'base64' ? new File(uri).base64Sync() : asText(v); }
export async function writeAsStringAsync(uri, data, o) { ls.setItem(P + norm(uri), o && o.encoding === 'base64' ? 'data:application/octet-stream;base64,' + data : data); }
export async function getInfoAsync(uri) { const f = new File(uri); const d = new Directory(uri); return f.exists ? { exists: true, isDirectory: false, uri: f.uri, size: f.size, modificationTime: Date.now() / 1000 } : d.exists ? { exists: true, isDirectory: true, uri: d.uri } : { exists: false, isDirectory: false, uri }; }
export async function makeDirectoryAsync(uri) { new Directory(uri).create(); }
export async function readDirectoryAsync(uri) { return new Directory(uri).list().map((x) => x.name); }
export async function deleteAsync(uri) { new File(uri).delete(); new Directory(uri).delete(); }
export async function copyAsync({ from, to }) { ls.setItem(P + norm(to), await load(from)); }
export async function moveAsync({ from, to }) { await copyAsync({ from, to }); new File(from).delete(); }
export async function downloadAsync(url, uri) { ls.setItem(P + norm(uri), await load(url)); return { uri, status: 200, headers: {} }; }
export async function getFreeDiskStorageAsync() { return 1e9; }
export async function getTotalDiskCapacityAsync() { return 2e9; }
export function createDownloadResumable(url, uri) { return { downloadAsync: () => downloadAsync(url, uri), pauseAsync: async () => {}, resumeAsync: () => downloadAsync(url, uri) }; }
export const StorageAccessFramework = {};
export default { Paths, File, Directory, documentDirectory, cacheDirectory, bundleDirectory, EncodingType, readAsStringAsync, writeAsStringAsync, getInfoAsync, makeDirectoryAsync, readDirectoryAsync, deleteAsync, copyAsync, moveAsync, downloadAsync, getFreeDiskStorageAsync, getTotalDiskCapacityAsync, createDownloadResumable, StorageAccessFramework };
SHIM
fi
node - <<'EOF'
const fs = require('fs');
const sqlite = fs.existsSync('node_modules/expo-sqlite');
const fsShim = fs.existsSync('.preview-shims/expo-file-system.js');
if (!sqlite && !fsShim) process.exit(0);
const body = [
  sqlite ? `config.resolver.assetExts = [...new Set([...(config.resolver.assetExts || []), 'wasm'])];` : '',
  fsShim ? `const shim = require('path').join(__dirname, '.preview-shims/expo-file-system.js');
  const before = config.resolver.resolveRequest;
  config.resolver.resolveRequest = (context, name, platform) => {
    if (platform === 'web' && /^expo-file-system(\\/(next|legacy))?$/.test(name)) return { type: 'sourceFile', filePath: shim };
    return before ? before(context, name, platform) : context.resolveRequest(context, name, platform);
  };` : '',
].join('\n  ');
if (fs.existsSync('metro.config.js')) {
  fs.renameSync('metro.config.js', 'metro.config.student.js');
  fs.writeFileSync('metro.config.js', `// wraps the student's metro config with the preview's web fixes
const student = require('./metro.config.student.js');
const wrap = (config) => { config.resolver = config.resolver || {}; ${body} return config; };
module.exports = typeof student?.then === 'function' ? student.then(wrap) : wrap(student);
`);
} else {
  fs.writeFileSync('metro.config.js', `// added by the preview builder: web fixes
const { getDefaultConfig } = require('expo/metro-config');
const config = getDefaultConfig(__dirname);
${body}
module.exports = config;
`);
}
EOF

npx expo export --platform web --output-dir /out/dist >/out/export.log 2>&1 || fail "expo export failed (see export.log)"
[ -f /out/dist/index.html ] || fail "The web build has no index.html"
node -e 'require("fs").writeFileSync("/out/build.json",JSON.stringify({ok:true,sha:process.env.SHA||null,root:process.env.ROOT,sdk:process.env.SDK}))'
echo "BUILD OK"
