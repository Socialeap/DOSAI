import { createHash } from 'node:crypto';
import { zstdCompressSync } from 'node:zlib';

const schema = kind => ({ schema_id: `urn:dosai:proposal:m4-arm64-hydrogen-broker:${kind}:1`,
  schema_version: 1, scope: 'SYNTHETIC_ONLY' });
const encode = record => Buffer.from(JSON.stringify(record));

function tarMember({ path, data, type = '0' }, epoch) {
  const header = Buffer.alloc(512);
  const putNumber = (number, start, digits) => header.write(number.toString(8).padStart(digits, '0'), start);
  header.write(path, 0);
  putNumber(0o444, 100, 7);
  putNumber(0, 108, 7);
  putNumber(0, 116, 7);
  putNumber(data.length, 124, 11);
  putNumber(epoch, 136, 11);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write('ustar\x0000', 257);
  putNumber(header.reduce((sum, byte) => sum + byte, 0), 148, 6);
  header[154] = 0;
  return Buffer.concat([header, data, Buffer.alloc((512 - data.length % 512) % 512)]);
}

export function hydrogenSealedBuildSourceFixture({ candidateCommit, kernelVersion, buildrootVersion }, edits = {}) {
  const recipe = {
    ...schema('guest-build-recipe'), candidateCommit, kernelVersion, buildrootVersion,
    controls: { sourceMount: '/inputs', inputMountMode: 'recursive-read-only', sourceWorkspace: '/work/source',
      downloadDirectory: '/work/dl', outputDirectory: '/out', inheritEnvironment: false,
      network: 'isolated-loopback', imagePullPolicy: 'never', writer: 'exclusive', buildAllowed: false },
    stages: ['VERIFY_SEAL', 'STAGE_FRESH_WORKSPACE', 'CONFIGURE_DEFCONFIG', 'BUILD_OFFLINE', 'HASH_OUTPUTS', 'VERIFY_CLEANUP'],
  };
  const parameters = {
    ...schema('guest-build-parameters'), locale: 'C', timezone: 'UTC', path: '/usr/bin:/bin', home: '/work/home',
    hostname: 'dosai-builder', umask: '0022', sourceDateEpoch: 1_800_000_000, parallelism: 1, cpuCount: 2,
    memoryBytes: 512 * 1024 * 1024, processLimit: 128, uid: 1_001, gid: 1_001,
  };
  edits.recipe?.(recipe);
  edits.parameters?.(parameters);
  const buildRecipe = encode(recipe);
  const externalParameters = encode(parameters);
  const config = 'BR2_aarch64=y\nBR2_REPRODUCIBLE=y\nBR2_TOOLCHAIN_BUILDROOT_MUSL=y\n';
  const defconfig = Buffer.from(edits.defconfig ? edits.defconfig(config) : config);
  const toolchainManifest = Buffer.from('FIXTURE_TOOLCHAIN_MANIFEST');
  const members = [
    ['config/defconfig', defconfig], ['config/external-parameters.json', externalParameters],
    ['config/toolchain-manifest.json', toolchainManifest], ['recipe/build-recipe.json', buildRecipe],
    [`sources/buildroot-${buildrootVersion}.tar.xz`, Buffer.from('FIXTURE_BUILDROOT')],
    ['sources/guest-source.tar', Buffer.from('FIXTURE_GUEST_SOURCE')],
    [`sources/linux-${kernelVersion}.tar.xz`, Buffer.from('FIXTURE_KERNEL_SOURCE')],
    ['sources/patches.tar', Buffer.from('FIXTURE_PATCH_SET')],
    ['sources/toolchain-source.tar', Buffer.from('FIXTURE_TOOLCHAIN_SOURCE')],
  ].map(([path, data]) => ({ path, data }));
  edits.members?.(members);
  const sourceLock = {
    ...schema('guest-source-lock'), candidateCommit, kernelVersion,
    members: members.map(({ path, data }) => ({ path, sizeBytes: data.length,
      sha256: createHash('sha256').update(data).digest('hex') })),
  };
  edits.sourceLock?.(sourceLock);
  const tar = Buffer.concat([...members.map(member => tarMember(member, parameters.sourceDateEpoch)), Buffer.alloc(1_024)]);
  edits.tar?.(tar);
  const sealedSourceBundle = zstdCompressSync(edits.tarBytes ? edits.tarBytes(tar) : tar);
  return { sourceManifest: encode(sourceLock), sealedSourceBundle, buildRecipe, toolchainManifest, defconfig, externalParameters };
}
