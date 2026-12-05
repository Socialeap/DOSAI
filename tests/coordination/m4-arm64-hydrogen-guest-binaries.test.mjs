import assert from 'node:assert/strict';
import test from 'node:test';
import { hydrogenElfFixture, hydrogenKernelConfigFixture } from '../fixtures/coordination/hydrogen-guest-image-bytes.mjs';
import {
  readHydrogenKernelPageSize, verifyHydrogenGuestElf,
} from '../../tools/local-coordination-pilot/m4-arm64-hydrogen-guest-binaries.mjs';

const rejectedKernel = /Hydrogen guest kernel profile rejected/;
const rejectedElf = /Hydrogen guest ARM64 ELF rejected/;

test('kernel config derives exactly one ARM64 guest page size from generated settings', () => {
  const valid = hydrogenKernelConfigFixture().toString();
  assert.equal(readHydrogenKernelPageSize(Buffer.from(valid)), 4096);
  assert.equal(readHydrogenKernelPageSize(Buffer.from(valid.replace('ARM64_4K_PAGES', 'ARM64_16K_PAGES'))), 16384);
  assert.equal(readHydrogenKernelPageSize(Buffer.from(valid.replace('ARM64_4K_PAGES', 'ARM64_64K_PAGES'))), 65536);
});

test('kernel config rejects missing capabilities, modules, host NICs and alternate boot inputs', async t => {
  const valid = hydrogenKernelConfigFixture().toString();
  for (const [name, input] of [
    ['missing namespace support', valid.replace('CONFIG_NET_NS=y\n', '')],
    ['user namespace delegation', valid + 'CONFIG_USER_NS=y\n'],
    ['filter configured as module', valid.replace('CONFIG_NF_TABLES=y', 'CONFIG_NF_TABLES=m')],
    ['module despite disabled module loading', valid + 'CONFIG_FUSE_FS=m\n'],
    ['missing filesystem compression', valid.replace('CONFIG_SQUASHFS_ZLIB=y\n', '')],
    ['missing virtio control', valid.replace('CONFIG_VIRTIO_VSOCKETS=y\n', '')],
    ['modules enabled', valid.replace('# CONFIG_MODULES is not set', 'CONFIG_MODULES=y')],
    ['host network driver', valid.replace('# CONFIG_VIRTIO_NET is not set', 'CONFIG_VIRTIO_NET=y')],
    ['unconfirmed debug state', valid.replace('# CONFIG_DEBUG_FS is not set\n', '')],
    ['debugger enabled', valid + 'CONFIG_KGDB=y\n'],
    ['interactive console', valid.replace('# CONFIG_VT is not set', 'CONFIG_VT=y')],
    ['built-in command line', valid.replace('CONFIG_CMDLINE=""', 'CONFIG_CMDLINE="init=/other"')],
    ['alternate built-in initramfs', valid.replace('CONFIG_INITRAMFS_SOURCE=""', 'CONFIG_INITRAMFS_SOURCE="alternate.cpio"')],
    ['forced command line', valid + 'CONFIG_CMDLINE_FORCE=y\n'],
    ['big endian', valid + 'CONFIG_CPU_BIG_ENDIAN=y\n'],
    ['ambiguous page size', valid + 'CONFIG_ARM64_64K_PAGES=y\n'],
    ['duplicate setting', valid + '# CONFIG_MODULES is not set\n'],
    ['malformed config assignment', valid + 'CONFIG_MODULES = y\n'],
  ]) await t.test(name, () => assert.throws(() => readHydrogenKernelPageSize(Buffer.from(input)), rejectedKernel));
  assert.throws(() => readHydrogenKernelPageSize(Buffer.alloc(262_145)), rejectedKernel);
});

test('ARM64 fixture ELF has an executable file-backed entry and a non-executable stack', () => {
  for (const pageSize of [4096, 16384, 65536]) {
    assert.doesNotThrow(() => verifyHydrogenGuestElf(hydrogenElfFixture(), pageSize));
  }
});

test('ELF rejects foreign ABIs, unsafe loads, and the dynamic loader surface', async t => {
  for (const [name, mutate] of [
    ['not ELF64', bytes => { bytes[4] = 1; }],
    ['big endian', bytes => { bytes[5] = 2; }],
    ['wrong machine', bytes => bytes.writeUInt16LE(62, 18)],
    ['nonzero architecture flags', bytes => bytes.writeUInt32LE(1, 48)],
    ['dynamic type', bytes => bytes.writeUInt16LE(3, 16)],
    ['program table outside file', bytes => bytes.writeBigUInt64LE(248n, 32)],
    ['invalid program header size', bytes => bytes.writeUInt16LE(55, 54)],
    ['interpreter', bytes => bytes.writeUInt32LE(3, 120)],
    ['dynamic table', bytes => bytes.writeUInt32LE(2, 120)],
    ['missing stack declaration', bytes => bytes.writeUInt32LE(0, 120)],
    ['executable stack', bytes => bytes.writeUInt32LE(7, 124)],
    ['writable executable load', bytes => bytes.writeUInt32LE(7, 68)],
    ['non-executable entry', bytes => bytes.writeUInt32LE(4, 68)],
    ['entry in zero-fill', bytes => bytes.writeBigUInt64LE(240n, 96)],
    ['unaligned entry', bytes => bytes.writeBigUInt64LE(0x4000f1n, 24)],
    ['load larger than image', bytes => bytes.writeBigUInt64LE(257n, 96)],
    ['load larger than memory', bytes => bytes.writeBigUInt64LE(255n, 104)],
    ['non-power-of-two alignment', bytes => bytes.writeBigUInt64LE(3n, 112)],
    ['invalid page offset', bytes => bytes.writeBigUInt64LE(0x400001n, 80)],
    ['overlapping mapped page', bytes => {
      bytes.writeUInt16LE(3, 56);
      bytes.writeUInt32LE(1, 176);
      bytes.writeUInt32LE(6, 180);
      bytes.writeBigUInt64LE(256n, 184);
      bytes.writeBigUInt64LE(0x400100n, 192);
      bytes.writeBigUInt64LE(0n, 208);
      bytes.writeBigUInt64LE(4n, 216);
      bytes.writeBigUInt64LE(4096n, 224);
    }],
  ]) await t.test(name, () => {
    const image = hydrogenElfFixture();
    mutate(image);
    assert.throws(() => verifyHydrogenGuestElf(image, 4096), rejectedElf);
  });
  assert.throws(() => verifyHydrogenGuestElf(hydrogenElfFixture().subarray(0, 175), 4096), rejectedElf);
});
