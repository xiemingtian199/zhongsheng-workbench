import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopDir = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
const version = pkg.version || '1.1.0';

const releaseRoot = path.join(desktopDir, 'release');
const stagingOut = path.join(releaseRoot, `_build-v${version}`);
const versionedDir = path.join(releaseRoot, `众生之门-v${version}-win32-x64`);
const zipPath = path.join(releaseRoot, `众生之门-v${version}-win-x64.zip`);

fs.rmSync(stagingOut, { recursive: true, force: true });

const appPaths = await packager({
  dir: desktopDir,
  out: stagingOut,
  name: '众生之门',
  executableName: '众生之门',
  platform: 'win32',
  arch: 'x64',
  electronVersion: '40.10.2',
  icon: path.join(desktopDir, 'assets', 'icon.ico'),
  overwrite: true,
  asar: true,
  appVersion: version,
  win32metadata: {
    CompanyName: '众生之门工作台',
    FileDescription: '众生之门 · 多 Agent 协作工作台',
    OriginalFilename: '众生之门.exe',
    ProductName: '众生之门',
    InternalName: '众生之门',
  },
  ignore: [
    /^\/release($|\/)/,
    /^\/scripts($|\/)/,
    /^\/package-lock\.json$/,
  ],
});

const builtDir = appPaths[0];
fs.rmSync(versionedDir, { recursive: true, force: true });
fs.renameSync(builtDir, versionedDir);
fs.rmSync(stagingOut, { recursive: true, force: true });

// 生成可直接拷贝分发的绿色压缩包
fs.rmSync(zipPath, { force: true });
execFileSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    `Compress-Archive -Path '${versionedDir}\\*' -DestinationPath '${zipPath}' -Force`,
  ],
  { stdio: 'inherit' }
);

console.log('PACKAGED_DIR:', versionedDir);
console.log('PACKAGED_ZIP:', zipPath);
