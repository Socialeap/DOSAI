import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { newcFixture, squashfsFixture } from '../fixtures/coordination/hydrogen-guest-image-bytes.mjs';
import {
  readHydrogenInitramfsInventory, readHydrogenSquashfsInventory,
} from '../../tools/local-coordination-pilot/m4-arm64-hydrogen-guest-inventory.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = path => ({ path, type: 'directory', mode: '0555' });
const file = (path, data) => ({ path, type: 'file', mode: '0555', data: Buffer.from(data) });
const entries = [directory('/sbin'), file('/sbin/worker', 'SYNTHETIC\n'.repeat(540)),
  { ...file('/init', 'FIXTURE'), uid: 17, gid: 3 }, directory('/tmp')];
const rejected = /Hydrogen guest inventory rejected/;

function assertInventory(result, image, role) {
  assert.deepEqual(result, {
    schema_id: 'urn:dosai:proposal:m4-arm64-hydrogen-broker:guest-inventory:1', schema_version: 1,
    scope: 'SYNTHETIC_ONLY', imageRole: role, imageSha256: digest(image), imageSizeBytes: image.length,
    entries: [entries[2], entries[0], entries[1], entries[3]].map(({ path, type, mode, uid = 0, gid = 0, data }) => ({
      path, type, mode, uid, gid, sha256: data ? digest(data) : null, sizeBytes: data?.length ?? 0,
    })),
  });
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.entries) && result.entries.every(Object.isFrozen));
}

test('newc inventories the original bytes, including allowed trailing zero padding', () => {
  const image = Buffer.concat([newcFixture([directory('.'), ...entries]), Buffer.alloc(33)]);
  assertInventory(readHydrogenInitramfsInventory(image), image, 'initramfs');
});

test('file observers receive detached copies of decoded regular file bytes', () => {
  for (const [read, image, role] of [
    [readHydrogenInitramfsInventory, newcFixture(entries), 'initramfs'],
    [readHydrogenSquashfsInventory, squashfsFixture(entries, { compressed: true }), 'immutableRoot'],
  ]) {
    const pristine = Buffer.from(image);
    const observed = new Map();
    const result = read(image, (path, bytes) => {
      observed.set(path, digest(bytes));
      bytes.fill(0);
    });
    assert.deepEqual(observed, new Map(entries.filter(row => row.type === 'file').map(row => [row.path, digest(row.data)])));
    assert.deepEqual(image, pristine);
    assertInventory(result, image, role);
  }
});

test('newc rejects malformed records, aliases and noncanonical trees', () => {
  const good = newcFixture(entries);
  const badHeaders = [
    bytes => bytes.write('070702'),
    bytes => bytes.write('00000000', 6 + 11 * 8),
    bytes => bytes.write('ffffffff', 6 + 6 * 8),
    bytes => { bytes[110 + 'sbin'.length] = 1; },
  ].map(change => {
    const image = Buffer.from(good);
    change(image);
    return image;
  });
  for (const image of [
    ...badHeaders, good.subarray(0, -1), gzipSync(good), Buffer.concat([good, good]),
    newcFixture([file('../escape', 'FIXTURE')]), newcFixture([file('/parent/leaf', 'FIXTURE')]),
    newcFixture([file('/init', 'FIXTURE'), file('./init', 'DUPLICATE')]),
    newcFixture([{ ...file('/init', 'FIXTURE'), links: 2 }]),
    newcFixture([{ ...file('/init', 'FIXTURE'), mode: '4555' }]),
    newcFixture([{ path: '/entry', type: 'symlink', mode: '0777' }]),
    newcFixture([{ ...directory('.'), uid: 5 }]),
  ]) assert.throws(() => readHydrogenInitramfsInventory(image), rejected);
});

test('SquashFS inventories stored and zlib blocks with nested paths, ID lookup and multiple file blocks', () => {
  for (const compressed of [false, true]) {
    const image = squashfsFixture(entries, { compressed });
    const start = Number(image.readBigUInt64LE(64));
    assert.equal(Boolean(image.readUInt16LE(start) & 0x8000), !compressed);
    assertInventory(readHydrogenSquashfsInventory(image), image, 'immutableRoot');
  }
  const raw = squashfsFixture(entries, { compressed: true });
  const padded = Buffer.concat([raw, Buffer.alloc((4096 - raw.length % 4096) % 4096)]);
  assertInventory(readHydrogenSquashfsInventory(padded), padded, 'immutableRoot');
});

test('SquashFS rejects unsupported features, bad references, aliases and uncovered ranges', () => {
  const good = squashfsFixture(entries);
  const inodeStart = Number(good.readBigUInt64LE(64)) + 2;
  const directoryStart = Number(good.readBigUInt64LE(72)) + 2;
  const firstFile = inodeStart + 64;
  const wrong = [
    image => image.writeUInt16LE(4, 20), // xz
    image => image.writeUInt32LE(1, 16), // fragment
    image => image.writeBigUInt64LE(99n, 56), // xattr table
    image => image.writeBigUInt64LE(99n, 88), // export table
    image => image.writeBigUInt64LE(BigInt(image.length + 1), 72),
    image => image.writeBigUInt64LE(0xffffffffn, 32),
    image => image.writeUInt16LE(3, firstFile), // special inode
    image => image.writeUInt16LE(99, firstFile + 4), // UID index
    image => image.writeUInt32LE(0, firstFile + 32), // sparse block
    image => image.writeUInt32LE(97, firstFile + 16), // file data gap/overlap
    image => image.writeUInt32LE(15, 4), // missing reachable inodes
    image => image.writeUInt16LE(0, directoryStart + 12), // root repeated as a child
    image => image.write('..x', directoryStart + 20), // invalid name component
  ];
  for (const mutate of wrong) {
    const image = Buffer.from(good);
    mutate(image);
    assert.throws(() => readHydrogenSquashfsInventory(image), rejected);
  }
  const compressed = squashfsFixture(entries, { compressed: true });
  compressed[96] ^= 0xff;
  for (const image of [compressed, good.subarray(0, -1), Buffer.concat([good, Buffer.from('EXTRA')])]) {
    assert.throws(() => readHydrogenSquashfsInventory(image), rejected);
  }
});
