import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { parseStrictJsonBytes } from '../../src/contracts/strict-json.ts';
import { checkHydrogenBuildRecipeAndSeal } from './m4-arm64-hydrogen-guest-build-inputs.mjs';
import { inspectArm64HydrogenGuestImages } from './m4-arm64-hydrogen-guest-manifest.mjs';

const namespace = 'urn:dosai:proposal:m4-arm64-hydrogen-broker:';
const sha256 = /^[a-f0-9]{64}$/;
const maxBlobBytes = 16 * 1024 * 1024;
const inputRoles = ['sourceManifest', 'sealedSourceBundle', 'buildRecipe', 'toolchainManifest',
  'builderImage', 'defconfig', 'externalParameters'];
const evidenceRoles = ['spdxSbom', 'licenseManifest', 'vulnerabilityDisposition'];
const builderRoles = ['BUILDER_A', 'BUILDER_B'];
const identityFields = ['host', 'instance', 'daemon', 'writer', 'writableDisk', 'writableLayer', 'work', 'output', 'scratch', 'home'];
const profile = Object.freeze({
  builderPlatform: 'linux-amd64', guestPlatform: 'linux-arm64', emulation: false,
  buildrootVersion: '2025.02.16', toolchainProvider: 'source-built-musl',
  imagePullPolicy: 'never', network: 'isolated-loopback', networkProbe: 'denied', sharedCaches: false,
  inputMounts: 'single-sealed-read-only', writer: 'exclusive', cleanWritableRoots: true,
});

function exactKeys(record, fields) {
  return record !== null && typeof record === 'object' && !Array.isArray(record) &&
    Object.keys(record).length === fields.length && fields.every(field => Object.hasOwn(record, field));
}

function sameScalars(record, expected) {
  return exactKeys(record, Object.keys(expected)) && Object.entries(expected).every(([field, value]) => record[field] === value);
}

function digest(bytes, kind) {
  const hash = createHash('sha256');
  if (kind) hash.update(namespace + kind + ':1\0');
  return hash.update(bytes).digest('hex');
}

function snapshot(bytes, limit = 8_192) {
  return Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= limit ? Buffer.from(bytes) : null;
}

function read(bytes, kind, fields) {
  if (!bytes) return null;
  let record;
  try {
    record = parseStrictJsonBytes(bytes);
  } catch {
    return null;
  }
  return exactKeys(record, ['schema_id', 'schema_version', 'scope', ...fields]) && record.schema_version === 1 &&
    record.schema_id === namespace + kind + ':1' && record.scope === 'SYNTHETIC_ONLY' ? record : null;
}

function validPin(pin) {
  return exactKeys(pin, ['sha256', 'sizeBytes']) && typeof pin.sha256 === 'string' && sha256.test(pin.sha256) &&
    Number.isSafeInteger(pin.sizeBytes) && pin.sizeBytes > 0 && pin.sizeBytes <= maxBlobBytes;
}

function pinnedBytes(pin, bytes) {
  return bytes !== null && bytes.length === pin.sizeBytes && digest(bytes) === pin.sha256;
}

function samePins(record, expected) {
  return exactKeys(record, Object.keys(expected)) &&
    Object.entries(expected).every(([role, pin]) => sameScalars(record[role], pin));
}

function sameOutputs(record, expected) {
  return exactKeys(record, ['images', 'components', 'inventoryPins', 'bootArguments', 'kernelConfiguration']) &&
    samePins(record.images, expected.images) && samePins(record.components, expected.components) &&
    samePins(record.inventoryPins, expected.inventoryPins) && sameScalars(record.bootArguments, expected.bootArguments) &&
    sameScalars(record.kernelConfiguration, expected.kernelConfiguration);
}

function distinctBuilders(builders) {
  if (!Array.isArray(builders) || builders.length !== builderRoles.length) return false;
  const identities = new Set();
  for (const [index, builder] of builders.entries()) {
    if (!exactKeys(builder, ['role', 'identity']) || builder.role !== builderRoles[index] ||
        !exactKeys(builder.identity, identityFields)) return false;
    for (const field of identityFields) {
      const value = builder.identity[field];
      if (typeof value !== 'string' || !sha256.test(value) || identities.has(value)) return false;
      identities.add(value);
    }
  }
  return true;
}

// This validates correlation of synthetic files and records. The selected
// manifest digest is external to those records and conveys no approval.
export function inspectArm64HydrogenGuestBuild({
  buildManifestBytes, expectedBuildManifestDigest, inputBytes, supplyChainBytes,
  builderProvenanceBytes, kernelBytes, ...guestInput
} = {}) {
  const manifestBytes = snapshot(guestInput.manifestBytes);
  const imageResult = inspectArm64HydrogenGuestImages({ ...guestInput, manifestBytes });
  const result = (reason, correlation = {}) => Object.freeze({
    ...imageResult, schema_id: namespace + 'guest-build-result:1', reason, ...correlation,
    buildAuthorized: false, provenanceAuthenticated: false, reproducibilityProven: false,
  });
  if (imageResult.reason !== 'SYNTHETIC_BOOT_COMPOSITION_MATCHED') return result(imageResult.reason);

  const boot = parseStrictJsonBytes(manifestBytes);
  const selected = snapshot(buildManifestBytes);
  const build = read(selected, 'guest-build-manifest', [
    'candidateCommit', 'planDigest', 'guestManifestDigest', 'kernelVersion', 'buildAllowed', 'runtimeEligible',
    'profile', 'builders', 'inputs', 'supplyChain', 'outputs',
  ]);
  if (!build || digest(selected, 'guest-build-manifest') !== expectedBuildManifestDigest ||
      build.candidateCommit !== boot.candidateCommit || build.planDigest !== imageResult.planDigest ||
      typeof build.kernelVersion !== 'string' || !/^6\.12\.(?:0|[1-9][0-9]{0,5})$/.test(build.kernelVersion) ||
      build.guestManifestDigest !== imageResult.manifestDigest || build.buildAllowed !== false ||
      build.runtimeEligible !== false || !sameScalars(build.profile, profile) || !distinctBuilders(build.builders) ||
      !exactKeys(build.inputs, inputRoles) || !inputRoles.every(role => validPin(build.inputs[role])) ||
      !exactKeys(build.supplyChain, evidenceRoles) || !evidenceRoles.every(role => validPin(build.supplyChain[role]))) {
    return result('GUEST_BUILD_MANIFEST_REJECTED');
  }
  const buildManifestDigest = expectedBuildManifestDigest;
  if (!exactKeys(inputBytes, inputRoles) || !exactKeys(supplyChainBytes, evidenceRoles)) {
    return result('GUEST_BUILD_INPUTS_REJECTED');
  }
  const inputs = Object.fromEntries(inputRoles.map(role => [role, snapshot(inputBytes[role], maxBlobBytes)]));
  if (!inputRoles.every(role => pinnedBytes(build.inputs[role], inputs[role])) ||
      !evidenceRoles.every(role => pinnedBytes(build.supplyChain[role], snapshot(supplyChainBytes[role], maxBlobBytes)))) {
    return result('GUEST_BUILD_INPUTS_REJECTED');
  }
  const inputError = checkHydrogenBuildRecipeAndSeal(inputs, build);
  if (inputError) return result(inputError);
  if (!sameOutputs(build.outputs, boot) || !pinnedBytes(boot.images.kernel, snapshot(kernelBytes, maxBlobBytes))) {
    return result('GUEST_BUILD_OUTPUTS_REJECTED');
  }

  if (!Array.isArray(builderProvenanceBytes) || builderProvenanceBytes.length !== builderRoles.length) {
    return result('GUEST_BUILD_PROVENANCE_REJECTED');
  }
  const provenanceDigests = [];
  for (const [index, bytes] of builderProvenanceBytes.entries()) {
    const recordBytes = snapshot(bytes);
    const record = read(recordBytes, 'guest-build-provenance', [
      'candidateCommit', 'buildManifestDigest', 'guestManifestDigest', 'kernelVersion', 'role', 'identity',
      'profile', 'inputs', 'outputs', 'supplyChain', 'buildObserved', 'signatureStatus',
    ]);
    const builder = build.builders[index];
    if (!record || record.candidateCommit !== build.candidateCommit || record.buildManifestDigest !== buildManifestDigest ||
        record.guestManifestDigest !== build.guestManifestDigest || record.kernelVersion !== build.kernelVersion ||
        record.role !== builder.role ||
        !sameScalars(record.identity, builder.identity) || !sameScalars(record.profile, profile) ||
        !samePins(record.inputs, build.inputs) || !samePins(record.supplyChain, build.supplyChain) ||
        !sameOutputs(record.outputs, build.outputs) || record.buildObserved !== false || record.signatureStatus !== 'NOT_VERIFIED') {
      return result('GUEST_BUILD_PROVENANCE_REJECTED');
    }
    provenanceDigests.push(digest(recordBytes, 'guest-build-provenance'));
  }
  return result('SYNTHETIC_GUEST_BUILD_PROVENANCE_MATCHED', {
    buildManifestDigest, provenanceDigests: Object.freeze(provenanceDigests),
  });
}
