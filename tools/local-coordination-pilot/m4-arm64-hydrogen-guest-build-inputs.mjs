import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { zstdDecompressSync } from 'node:zlib';
import { parseStrictJsonBytes } from '../../src/contracts/strict-json.ts';

const namespace = 'urn:dosai:proposal:m4-arm64-hydrogen-broker:';
const tarBlock = 512;
const maxDecodedBytes = 16 * 1024 * 1024;
const recipeFields = Object.freeze({
  sourceMount: '/inputs', inputMountMode: 'recursive-read-only', sourceWorkspace: '/work/source',
  downloadDirectory: '/work/dl', outputDirectory: '/out', inheritEnvironment: false,
  network: 'isolated-loopback', imagePullPolicy: 'never', writer: 'exclusive', buildAllowed: false,
});
const stages = ['VERIFY_SEAL', 'STAGE_FRESH_WORKSPACE', 'CONFIGURE_DEFCONFIG', 'BUILD_OFFLINE', 'HASH_OUTPUTS', 'VERIFY_CLEANUP'];
const fixedParameters = Object.freeze({
  locale: 'C', timezone: 'UTC', path: '/usr/bin:/bin', home: '/work/home',
  hostname: 'dosai-builder', umask: '0022',
});
const configSettings = Object.freeze({
  BR2_aarch64: 'y', BR2_REPRODUCIBLE: 'y', BR2_TOOLCHAIN_BUILDROOT_MUSL: 'y',
});

function exactKeys(record, keys) {
  return record !== null && typeof record === 'object' && !Array.isArray(record) &&
    Object.keys(record).length === keys.length && keys.every(key => Object.hasOwn(record, key));
}

function matches(record, expected) {
  return exactKeys(record, Object.keys(expected)) && Object.entries(expected).every(([key, value]) => record[key] === value);
}

function read(bytes, kind, keys) {
  if (bytes.length > 8_192) return null;
  const record = parseStrictJsonBytes(bytes);
  return exactKeys(record, ['schema_id', 'schema_version', 'scope', ...keys]) &&
    record.schema_id === namespace + kind + ':1' && record.schema_version === 1 &&
    record.scope === 'SYNTHETIC_ONLY' ? record : null;
}

function checkConfig(bytes) {
  if (bytes.length > 262_144) return false;
  const text = bytes.toString('latin1');
  if (!/^[\x20-\x7e\n]+$/.test(text)) return false;
  const observed = new Map();
  for (const line of text.split('\n')) {
    const setting = /^(BR2_[A-Za-z0-9_]+)=(.+)$/.exec(line);
    const unset = /^# (BR2_[A-Za-z0-9_]+) is not set$/.exec(line);
    if (!setting && !unset) {
      if (line !== '' && !(line.startsWith('#') && !line.startsWith('# BR2_'))) return false;
      continue;
    }
    const name = (setting ?? unset)[1];
    if (observed.has(name)) return false;
    observed.set(name, setting?.[2] ?? 'n');
  }
  return Object.entries(configSettings).every(([key, value]) => observed.get(key) === value) &&
    (!observed.has('BR2_TOOLCHAIN_EXTERNAL') || observed.get('BR2_TOOLCHAIN_EXTERNAL') === 'n');
}

function readRecipe(inputs, build) {
  const recipe = read(inputs.buildRecipe, 'guest-build-recipe', [
    'candidateCommit', 'kernelVersion', 'buildrootVersion', 'controls', 'stages',
  ]);
  const parameters = read(inputs.externalParameters, 'guest-build-parameters', [
    ...Object.keys(fixedParameters), 'sourceDateEpoch', 'parallelism', 'cpuCount', 'memoryBytes', 'processLimit', 'uid', 'gid',
  ]);
  const positive = value => Number.isSafeInteger(value) && value > 0;
  if (!recipe || recipe.candidateCommit !== build.candidateCommit || recipe.kernelVersion !== build.kernelVersion ||
      recipe.buildrootVersion !== build.profile.buildrootVersion || !matches(recipe.controls, recipeFields) ||
      !Array.isArray(recipe.stages) || recipe.stages.length !== stages.length ||
      !stages.every((stage, index) => recipe.stages[index] === stage) || !parameters ||
      !Object.entries(fixedParameters).every(([key, value]) => parameters[key] === value) ||
      !Number.isSafeInteger(parameters.sourceDateEpoch) || parameters.sourceDateEpoch < 0 ||
      parameters.sourceDateEpoch > 0o77777777777 ||
      !['parallelism', 'cpuCount', 'memoryBytes', 'processLimit', 'uid', 'gid'].every(key => positive(parameters[key])) ||
      parameters.uid >= 0xffffffff || parameters.gid >= 0xffffffff || parameters.parallelism > parameters.cpuCount ||
      parameters.parallelism > parameters.processLimit || !checkConfig(inputs.defconfig)) return null;
  return parameters;
}

function octal(field) {
  const text = field.toString('latin1');
  return /^[0-7]+\0$/.test(text) ? Number.parseInt(text, 8) : -1;
}

function zero(bytes) {
  return bytes.every(byte => byte === 0);
}

function tarHeader(header, path, size, epoch) {
  if (header.length !== tarBlock) return false;
  const name = Buffer.from(path, 'ascii');
  if (!header.subarray(0, name.length).equals(name) || !zero(header.subarray(name.length, 100)) ||
      octal(header.subarray(100, 108)) !== 0o444 || octal(header.subarray(108, 116)) !== 0 ||
      octal(header.subarray(116, 124)) !== 0 || octal(header.subarray(124, 136)) !== size ||
      octal(header.subarray(136, 148)) !== epoch || header[156] !== 0x30 || !zero(header.subarray(157, 257)) ||
      header.subarray(257, 265).toString('latin1') !== 'ustar\x0000' || !zero(header.subarray(265))) return false;
  let checksum = 0;
  for (const [index, byte] of header.entries()) checksum += index >= 148 && index < 156 ? 32 : byte;
  return header[155] === 32 && octal(header.subarray(148, 155)) === checksum;
}

function checkBundle(inputs, build, epoch) {
  const expected = [
    ['config/defconfig', 'defconfig'], ['config/external-parameters.json', 'externalParameters'],
    ['config/toolchain-manifest.json', 'toolchainManifest'], ['recipe/build-recipe.json', 'buildRecipe'],
    [`sources/buildroot-${build.profile.buildrootVersion}.tar.xz`], ['sources/guest-source.tar'],
    [`sources/linux-${build.kernelVersion}.tar.xz`], ['sources/patches.tar'], ['sources/toolchain-source.tar'],
  ];
  const lock = read(inputs.sourceManifest, 'guest-source-lock', ['candidateCommit', 'kernelVersion', 'members']);
  if (!lock || lock.candidateCommit !== build.candidateCommit || lock.kernelVersion !== build.kernelVersion ||
      !Array.isArray(lock.members) || lock.members.length !== expected.length) return false;

  const sealed = inputs.sealedSourceBundle;
  if (sealed.length < 4 || sealed.readUInt32LE() !== 0xfd2fb528) return false;
  const { buffer, engine } = zstdDecompressSync(sealed, { maxOutputLength: maxDecodedBytes, info: true });
  if (engine.bytesWritten !== sealed.length || buffer.length % tarBlock !== 0) return false;

  let offset = 0;
  for (const [index, [path, inputRole]] of expected.entries()) {
    const member = lock.members[index];
    if (!exactKeys(member, ['path', 'sizeBytes', 'sha256']) || member.path !== path ||
        !Number.isSafeInteger(member.sizeBytes) || member.sizeBytes <= 0 || member.sizeBytes > maxDecodedBytes ||
        typeof member.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(member.sha256) ||
        !tarHeader(buffer.subarray(offset, offset + tarBlock), path, member.sizeBytes, epoch)) return false;
    const dataAt = offset + tarBlock;
    const dataEnd = dataAt + member.sizeBytes;
    offset = dataAt + Math.ceil(member.sizeBytes / tarBlock) * tarBlock;
    if (offset > buffer.length || !zero(buffer.subarray(dataEnd, offset))) return false;
    const data = buffer.subarray(dataAt, dataEnd);
    if (createHash('sha256').update(data).digest('hex') !== member.sha256 ||
        (inputRole && !data.equals(inputs[inputRole]))) return false;
  }
  return buffer.length - offset >= 2 * tarBlock && zero(buffer.subarray(offset));
}

// Inputs are the same digest-checked snapshots used by the build manifest.
// Nested source archives remain opaque. This contract opens no files and has
// no process-launch or staging path.
export function checkHydrogenBuildRecipeAndSeal(inputs, build) {
  let parameters;
  try {
    parameters = readRecipe(inputs, build);
  } catch {
    return 'GUEST_BUILD_RECIPE_REJECTED';
  }
  if (!parameters) return 'GUEST_BUILD_RECIPE_REJECTED';
  try {
    return checkBundle(inputs, build, parameters.sourceDateEpoch) ? null : 'GUEST_SEALED_SOURCE_REJECTED';
  } catch {
    return 'GUEST_SEALED_SOURCE_REJECTED';
  }
}
