import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { parseStrictJsonBytes } from '../../src/contracts/strict-json.ts';
import { inspectArm64HydrogenBrokerPreflight } from './m4-arm64-hydrogen-broker-contract.mjs';
import { readHydrogenInitramfsInventory, readHydrogenSquashfsInventory } from './m4-arm64-hydrogen-guest-inventory.mjs';
import { readHydrogenKernelPageSize, verifyHydrogenGuestElf } from './m4-arm64-hydrogen-guest-binaries.mjs';

const namespace = 'urn:dosai:proposal:m4-arm64-hydrogen-broker:';
const bootArguments = 'root=/dev/vda rootfstype=squashfs ro rdinit=/init';
const bootChain = Object.freeze({
  initramfsEntry: '/init', rootDevice: '/dev/vda', rootFilesystem: 'squashfs', rootReadOnly: true,
  rootEntry: '/sbin/dosai-hydrogen-supervisor', alternateInit: false, rescueShell: false, login: false,
});
const kernelProfile = Object.freeze({
  networkStack: 'guest-only', virtualNics: 0, moduleLoading: false, debugInterfaces: false, interactiveConsole: false,
});
const imageRoles = ['kernel', 'initramfs', 'immutableRoot'];
const initramfsLayout = Object.freeze([
  ['/dev', null], ['/init', 'earlyInit'], ['/newroot', null], ['/proc', null], ['/sys', null],
]);
const rootLayout = Object.freeze([
  ['/dev', null],
  ['/etc', null],
  ['/etc/dosai', null],
  ['/etc/dosai/hydrogen-egress-policy.json', 'egressPolicy'],
  ['/proc', null],
  ['/run', null],
  ['/sbin', null],
  ['/sbin/dosai-hydrogen-broker', 'broker'],
  ['/sbin/dosai-hydrogen-connector', 'connector'],
  ['/sbin/dosai-hydrogen-observer', 'observer'],
  ['/sbin/dosai-hydrogen-responder', 'responder'],
  ['/sbin/dosai-hydrogen-supervisor', 'supervisor'],
  ['/sbin/dosai-hydrogen-watchdog', 'watchdog'],
  ['/sys', null],
]);
const componentRoles = ['earlyInit', ...rootLayout.map(([, role]) => role).filter(Boolean)];
const rootExecutables = rootLayout.filter(([, role]) => role !== null && role !== 'egressPolicy').map(([path]) => path);

function exactKeys(record, fields) {
  return record !== null && typeof record === 'object' && !Array.isArray(record) &&
    Object.keys(record).length === fields.length && fields.every(field => Object.hasOwn(record, field));
}

function matches(record, expected) {
  return exactKeys(record, Object.keys(expected)) && Object.entries(expected).every(([key, value]) => record[key] === value);
}

function snapshot(bytes, limit = 8_192) {
  return Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= limit ? Buffer.from(bytes) : null;
}

function read(bytes, kind, fields) {
  if (!bytes) return null;
  let value;
  try {
    value = parseStrictJsonBytes(bytes);
  } catch {
    return null;
  }
  return exactKeys(value, ['schema_id', 'schema_version', 'scope', ...fields]) &&
    value.schema_id === namespace + kind + ':1' && value.schema_version === 1 &&
    value.scope === 'SYNTHETIC_ONLY' ? value : null;
}

function digest(bytes, kind) {
  const hash = createHash('sha256');
  if (kind) hash.update(namespace + kind + ':1\0');
  return hash.update(bytes).digest('hex');
}

function bytePin(record, expectedDigest) {
  return exactKeys(record, ['sha256', 'sizeBytes']) && typeof record.sha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(record.sha256) && (expectedDigest === undefined || record.sha256 === expectedDigest) &&
    Number.isSafeInteger(record.sizeBytes) && record.sizeBytes > 0;
}

function checksBytes(bytes, pin) {
  return bytes !== null && bytes.length === pin.sizeBytes && digest(bytes) === pin.sha256;
}

function checkInventory(bytes, role, image, pin, layout, components) {
  const observed = read(bytes, 'guest-inventory', ['imageRole', 'imageSha256', 'imageSizeBytes', 'entries']);
  if (!observed || bytes.length !== pin.sizeBytes || digest(bytes, 'guest-inventory') !== pin.sha256 ||
      observed.imageRole !== role || observed.imageSha256 !== image.sha256 || observed.imageSizeBytes !== image.sizeBytes ||
      !Array.isArray(observed.entries) || observed.entries.length !== layout.length) return false;
  return layout.every(([path, component], index) => {
    const type = component === null ? 'directory' : 'file';
    const mode = component === 'egressPolicy' ? '0444' : '0555';
    const bytes = component === null ? { sha256: null, sizeBytes: 0 } : components[component];
    return matches(observed.entries[index], { path, type, mode, uid: 0, gid: 0, ...bytes });
  });
}

function inspectComposition({
  planBytes, readbackBytes, nowMs, manifestBytes, bootArgumentsBytes, kernelConfigurationBytes,
  initramfsInventoryBytes, rootInventoryBytes,
}, images) {
  const selectedPlan = snapshot(planBytes);
  const preflight = inspectArm64HydrogenBrokerPreflight({
    planBytes: selectedPlan, readbackBytes: snapshot(readbackBytes), nowMs,
  });
  const result = (reason, correlation = {}) => Object.freeze({
    ...preflight, schema_id: namespace + 'guest-manifest-result:1', reason, ...correlation,
  });
  if (preflight.reason !== 'SYNTHETIC_PREFLIGHT_MATCHED') return result(preflight.reason);
  const plan = parseStrictJsonBytes(selectedPlan);
  const selectedManifest = snapshot(manifestBytes);
  const manifest = read(selectedManifest, 'guest-manifest', [
    'candidateCommit', 'architecture', 'bootProtocol', 'runtimeEligible', 'releaseStatus', 'images',
    'bootArguments', 'kernelConfiguration', 'kernelProfile', 'bootChain', 'inventoryPins', 'components',
  ]);
  if (!manifest || manifest.architecture !== 'arm64' || manifest.bootProtocol !== 'LINUX_DIRECT_BOOT' ||
      manifest.runtimeEligible !== false || manifest.releaseStatus !== 'COMPOSITION_DECLARED_UNVERIFIED' ||
      manifest.candidateCommit !== plan.candidateCommit || digest(selectedManifest, 'guest-manifest') !== plan.pins.artifactManifest ||
      !exactKeys(manifest.images, imageRoles) || !imageRoles.every(role => bytePin(manifest.images[role], plan.pins[role])) ||
      !exactKeys(manifest.components, componentRoles) ||
      !componentRoles.every(role => bytePin(manifest.components[role], plan.pins[role])) ||
      !bytePin(manifest.bootArguments, plan.pins.bootArguments) || !bytePin(manifest.kernelConfiguration) ||
      !matches(manifest.kernelProfile, kernelProfile) || !matches(manifest.bootChain, bootChain) ||
      !exactKeys(manifest.inventoryPins, ['initramfs', 'immutableRoot']) ||
      !['initramfs', 'immutableRoot'].every(role => bytePin(manifest.inventoryPins[role]))) {
    return result('GUEST_MANIFEST_REJECTED');
  }

  const commandLine = snapshot(bootArgumentsBytes, 4_096);
  const kernelConfig = snapshot(kernelConfigurationBytes, 262_144);
  if (!checksBytes(commandLine, manifest.bootArguments) || !commandLine.equals(Buffer.from(bootArguments, 'ascii')) ||
      !checksBytes(kernelConfig, manifest.kernelConfiguration)) {
    return result('BOOT_BYTES_REJECTED');
  }
  const executables = new Map();
  let pageSize;
  if (images) {
    try {
      pageSize = readHydrogenKernelPageSize(kernelConfig);
    } catch {
      return result('KERNEL_PROFILE_REJECTED');
    }
    try {
      const initramfs = readHydrogenInitramfsInventory(images.initramfsBytes, (path, bytes) => {
        if (path === '/init') executables.set(path, bytes);
      });
      const root = readHydrogenSquashfsInventory(images.rootFilesystemBytes, (path, bytes) => {
        if (rootExecutables.includes(path)) executables.set(path, bytes);
      });
      initramfsInventoryBytes = Buffer.from(JSON.stringify(initramfs));
      rootInventoryBytes = Buffer.from(JSON.stringify(root));
    } catch {
      return result('GUEST_IMAGE_REJECTED');
    }
  }
  if (!checkInventory(snapshot(initramfsInventoryBytes), 'initramfs', manifest.images.initramfs,
    manifest.inventoryPins.initramfs, initramfsLayout, manifest.components) ||
      !checkInventory(snapshot(rootInventoryBytes), 'immutableRoot', manifest.images.immutableRoot,
        manifest.inventoryPins.immutableRoot, rootLayout, manifest.components)) {
    return result('BOOT_COMPOSITION_REJECTED');
  }
  if (images) {
    try {
      for (const path of ['/init', ...rootExecutables]) verifyHydrogenGuestElf(executables.get(path), pageSize);
    } catch {
      return result('GUEST_ELF_REJECTED');
    }
  }
  return result('SYNTHETIC_BOOT_COMPOSITION_MATCHED', { manifestDigest: plan.pins.artifactManifest });
}

// Supplied inventories remain source declarations.
export function inspectArm64HydrogenGuestManifest(input = {}) {
  return inspectComposition(input);
}

// Derive both inventories from caller-owned bytes. This path has no fallback
// to supplied metadata, even if one of the archives cannot be read.
export function inspectArm64HydrogenGuestImages({ initramfsBytes, rootFilesystemBytes, ...input } = {}) {
  return inspectComposition(input, { initramfsBytes, rootFilesystemBytes });
}
