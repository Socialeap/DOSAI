import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const require = createRequire(join(root, 'package.json'));
const project = require('./package.json');
assert.equal(process.version, `v${project.engines.node}`);
assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
const { createPackage, extractFile, getRawHeader, listPackage } = require('@electron/asar');
const { flipFuses, getCurrentFuseWire, FuseV1Options, FuseVersion, FuseState } = require('@electron/fuses');
const plist = require('plist');

const bundleName = 'DOSAI Tagged Dashboard QA';
const bundleId = 'com.socialeap.dosai.tagged-dashboard-qa';
const fixture = join(root, 'tests/fixtures/tagged-dashboard');
const relay = join(root, 'src/main/tagged-handoff');
const out = join(root, 'out');
const sources = new Map([
  ...['dashboard.css', 'dashboard.js', 'index.html', 'main.mjs', 'preload.cjs'].map(name => [name, join(fixture, name)]),
  ...['controller.mjs', 'relay.mjs', 'relay-contract.mjs', 'relay-journal.mjs', 'local-fixture.mjs']
    .map(name => [name, join(relay, name)]),
]);
const manifest = JSON.stringify({ name: 'dosai-tagged-dashboard-qa', version: '0.1.0', type: 'module', main: 'main.mjs' });
const flags = {
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
  [FuseV1Options.WasmTrapHandlers]: true,
};

function command(executable, args) {
  return execFileSync(executable, args, { encoding: 'utf8', timeout: 60_000 });
}

function archiveHeaderHash(archive) {
  return createHash('sha256').update(getRawHeader(archive).headerString).digest('hex');
}

async function verify(bundle) {
  assert.equal(realpathSync(bundle), bundle);
  assert.equal(basename(bundle), `${bundleName}.app`);
  assert.equal(dirname(dirname(bundle)), out);
  assert.match(basename(dirname(bundle)), /^tagged-dashboard-qa\.[a-zA-Z0-9]{6}$/);
  const contents = join(bundle, 'Contents');
  const executable = join(contents, 'MacOS/Electron');
  const archive = join(contents, 'Resources/app.asar');
  const info = plist.parse(readFileSync(join(contents, 'Info.plist'), 'utf8'));
  assert.equal(info.CFBundleIdentifier, bundleId);
  assert.equal(info.CFBundleExecutable, 'Electron');
  assert.equal(command('/usr/bin/lipo', ['-archs', executable]).trim(), 'arm64');
  assert.deepEqual(info.ElectronAsarIntegrity, {
    'Resources/app.asar': { algorithm: 'SHA256', hash: archiveHeaderHash(archive) },
  });
  assert.deepEqual(listPackage(archive).sort(), [...sources.keys(), 'package.json'].map(path => '/' + path).sort());
  for (const [name, path] of sources) assert.deepEqual(extractFile(archive, name), readFileSync(path), name);
  assert.equal(extractFile(archive, 'package.json').toString(), manifest);
  const actual = await getCurrentFuseWire(executable);
  for (const [fuse, on] of Object.entries(flags)) assert.equal(actual[fuse], on ? FuseState.ENABLE : FuseState.DISABLE);
  command('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
  return createHash('sha256').update(readFileSync(archive)).digest('hex');
}

async function packageFixture() {
  const electron = join(dirname(require.resolve('electron/package.json')), 'dist/Electron.app');
  mkdirSync(out, { recursive: true });
  const staging = mkdtempSync(join(out, 'tagged-dashboard-qa.'));
  const bundle = join(staging, `${bundleName}.app`);
  const assets = join(staging, 'assets');
  try {
    mkdirSync(assets);
    for (const [name, input] of sources) {
      if (/\.[cm]?js$/.test(name)) command(process.execPath, ['--check', input]);
      copyFileSync(input, join(assets, name));
    }
    writeFileSync(join(assets, 'package.json'), manifest);
    command('/usr/bin/ditto', [electron, bundle]);
    const contents = join(bundle, 'Contents');
    const original = join(contents, 'Info.plist');
    const info = plist.parse(readFileSync(original, 'utf8'));
    assert.equal(info.CFBundleShortVersionString, project.devDependencies.electron);
    const resources = join(contents, 'Resources');
    const archive = join(resources, 'app.asar');
    await createPackage(assets, archive);
    rmSync(join(resources, 'default_app.asar'));
    Object.assign(info, {
      CFBundleIdentifier: bundleId, CFBundleName: bundleName, CFBundleDisplayName: bundleName,
      ElectronAsarIntegrity: { 'Resources/app.asar': { algorithm: 'SHA256', hash: archiveHeaderHash(archive) } },
    });
    for (const key of ['NSAppTransportSecurity', 'NSAudioCaptureUsageDescription',
      'NSBluetoothAlwaysUsageDescription', 'NSBluetoothPeripheralUsageDescription',
      'NSCameraUsageDescription', 'NSMicrophoneUsageDescription']) delete info[key];
    writeFileSync(original, plist.build(info));
    const executable = join(contents, 'MacOS/Electron');
    await flipFuses(executable, { version: FuseVersion.V1, resetAdHocDarwinSignature: true,
      strictlyRequireAllFuses: true, ...flags });
    command('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle]);
    console.log(`Bundle: ${bundle}\nASAR SHA-256: ${await verify(bundle)}`);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(assets, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
if (args.length === 0) await packageFixture();
else if (args.length === 2 && args[0] === '--verify') console.log(await verify(resolve(args[1])));
else throw new Error('Expected no arguments or --verify <tagged dashboard QA bundle>');
