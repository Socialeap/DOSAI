import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';

const maxImageBytes = 16 * 1024 * 1024;
const maxEntries = 256;
const squashHeaderSize = 96;
const metadataBytes = 8_192;
const noTable = 0xffffffffffffffffn;
const componentPattern = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

function requireInventory(condition) {
  if (!condition) throw new Error('Hydrogen guest inventory rejected.');
}

function imageCopy(bytes) {
  requireInventory(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= maxImageBytes);
  return Buffer.from(bytes);
}

function slice(bytes, start, length, limit = bytes.length) {
  requireInventory(Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(length) &&
    length >= 0 && start <= limit && length <= limit - start);
  return bytes.subarray(start, start + length);
}

function zero(bytes) {
  return bytes.every(byte => byte === 0);
}

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function entry(path, type, mode, uid, gid, sizeBytes = 0, sha256 = null) {
  requireInventory(path.length <= 255 && mode <= 0o777);
  return Object.freeze({ path, type, mode: mode.toString(8).padStart(4, '0'), uid, gid, sha256, sizeBytes });
}

function inventory(image, imageRole, entries) {
  entries.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  return Object.freeze({
    schema_id: 'urn:dosai:proposal:m4-arm64-hydrogen-broker:guest-inventory:1', schema_version: 1,
    scope: 'SYNTHETIC_ONLY', imageRole, imageSha256: hash(image), imageSizeBytes: image.length,
    entries: Object.freeze(entries),
  });
}

function rootMode(mode, uid, gid) {
  requireInventory(uid === 0 && gid === 0 && (mode === 0o555 || mode === 0o755));
}

// One raw newc archive. The Linux initramfs format permits additional archive
// variants and concatenation. This fixture profile has one unambiguous tree.
export function readHydrogenInitramfsInventory(bytes, observeFile) {
  const image = imageCopy(bytes);
  const paths = new Map([['', 'directory']]);
  const inodeIds = new Set();
  const entries = [];
  let position = 0;
  let sawRoot = false;
  const align = end => (end + 3) & ~3;

  for (;;) {
    const header = slice(image, position, 110).toString('latin1');
    requireInventory(/^070701[0-9a-fA-F]{104}$/.test(header));
    const [ino, mode, uid, gid, links, , size, devMajor, devMinor, rdevMajor, rdevMinor, nameSize, checksum] =
      header.slice(6).match(/.{8}/g).map(field => Number.parseInt(field, 16));
    requireInventory(nameSize > 1 && nameSize <= 256 && checksum === 0 && rdevMajor === 0 && rdevMinor === 0);
    const nameBytes = slice(image, position + 110, nameSize);
    requireInventory(nameBytes.at(-1) === 0);
    const name = nameBytes.subarray(0, -1).toString('latin1');
    const nameEnd = position + 110 + nameSize;
    const dataStart = align(nameEnd);
    const data = slice(image, dataStart, size);
    const dataEnd = dataStart + size;
    position = align(dataEnd);
    requireInventory(zero(slice(image, nameEnd, dataStart - nameEnd)) && zero(slice(image, dataEnd, position - dataEnd)));
    if (name === 'TRAILER!!!') {
      requireInventory(size === 0 && zero(image.subarray(position)));
      return inventory(image, 'initramfs', entries);
    }

    const identity = `${devMajor}:${devMinor}:${ino}`;
    requireInventory(!inodeIds.has(identity) && entries.length < maxEntries);
    inodeIds.add(identity);
    const type = mode & ~0o777;
    const permissions = mode & 0o777;
    const directory = type === 0o040000;
    requireInventory(directory ? size === 0 && links > 0 : type === 0o100000 && links === 1);
    if (name === '.') {
      requireInventory(directory && !sawRoot && entries.length === 0);
      rootMode(permissions, uid, gid);
      sawRoot = true;
      continue;
    }
    const relative = name.startsWith('./') ? name.slice(2) : name;
    requireInventory(relative.split('/').every(component => componentPattern.test(component)));
    const path = '/' + relative;
    requireInventory(!paths.has(path) && paths.get(path.slice(0, path.lastIndexOf('/'))) === 'directory');
    const row = entry(path, directory ? 'directory' : 'file', permissions, uid, gid, size, directory ? null : hash(data));
    paths.set(row.path, row.type);
    entries.push(row);
    if (!directory && observeFile) observeFile(path, Buffer.from(data));
  }
}

function offset(image, at, limit) {
  const value = image.readBigUInt64LE(at);
  requireInventory(value <= BigInt(limit));
  return Number(value);
}

function inflate(bytes, limit) {
  try {
    const { buffer, engine } = inflateSync(bytes, { maxOutputLength: limit, info: true });
    requireInventory(engine.bytesWritten === bytes.length && buffer.length > 0);
    return buffer;
  } catch {
    throw new Error('Hydrogen guest inventory rejected.');
  }
}

function metadataTable(image, start, end) {
  const blocks = new Map();
  const payloads = [];
  let decoded = 0;
  for (let position = start; position < end;) {
    requireInventory(blocks.size < 32);
    const header = slice(image, position, 2, end).readUInt16LE();
    const size = header & 0x7fff;
    requireInventory(size > 0 && size <= metadataBytes);
    const stored = slice(image, position + 2, size, end);
    const payload = header & 0x8000 ? stored : inflate(stored, metadataBytes);
    blocks.set(position - start, { start: decoded, length: payload.length });
    payloads.push(payload);
    decoded += payload.length;
    position += 2 + size;
  }
  return { data: Buffer.concat(payloads, decoded), blocks };
}

function reference(table, block, within) {
  const span = table.blocks.get(block);
  requireInventory(span && within < span.length);
  return span.start + within;
}

function checkCoverage(ranges, start, end) {
  ranges.sort(([left], [right]) => left - right);
  for (const [first, last] of ranges) {
    requireInventory(first === start && last > first);
    start = last;
  }
  requireInventory(start === end);
}

// Little-endian SquashFS 4.0 with gzip/zlib or stored blocks. The fixture
// profile has basic inodes, no fragments, exports, xattrs or shared data.
export function readHydrogenSquashfsInventory(bytes, observeFile) {
  const image = imageCopy(bytes);
  requireInventory(image.length >= squashHeaderSize && image.readUInt32LE(0) === 0x73717368 &&
    image.readUInt16LE(20) === 1 && image.readUInt16LE(28) === 4 && image.readUInt16LE(30) === 0);
  const inodeCount = image.readUInt32LE(4);
  const blockSize = image.readUInt32LE(12);
  const blockLog = image.readUInt16LE(22);
  const flags = image.readUInt16LE(24);
  const idCount = image.readUInt16LE(26);
  const used = offset(image, 40, image.length);
  requireInventory(inodeCount > 0 && inodeCount <= maxEntries + 1 && idCount > 0 && idCount <= maxEntries &&
    blockLog >= 12 && blockLog <= 20 && blockSize === 2 ** blockLog && image.readUInt32LE(16) === 0 &&
    (flags & ~(0x0001 | 0x0002 | 0x0008 | 0x0010 | 0x0040 | 0x0100 | 0x0200 | 0x0800)) === 0 &&
    image.readBigUInt64LE(56) === noTable && image.readBigUInt64LE(88) === noTable &&
    (used === image.length || (image.length % 1024 === 0 && image.length - used < 4096)) && zero(image.subarray(used)));
  const idIndex = offset(image, 48, used);
  const inodeStart = offset(image, 64, used);
  const directoryStart = offset(image, 72, used);
  requireInventory(idIndex + 8 === used && inodeStart >= squashHeaderSize && inodeStart < directoryStart);
  const idMetadata = offset(image, idIndex, idIndex);
  const fragmentIndex = image.readBigUInt64LE(80);
  requireInventory(directoryStart <= idMetadata && idMetadata < idIndex &&
    (fragmentIndex === noTable || fragmentIndex === BigInt(idMetadata)));
  const ids = metadataTable(image, idMetadata, idIndex);
  requireInventory(ids.blocks.size === 1 && ids.data.length === idCount * 4);
  const inodes = metadataTable(image, inodeStart, directoryStart);
  const directories = metadataTable(image, directoryStart, idMetadata);

  const inodeRanges = [];
  const directoryRanges = [];
  const dataRanges = [];
  const seen = new Set();
  const entries = [];
  let decodedFileBytes = 0;

  function readFile(inode, at, path, mode, uid, gid) {
    const start = inode.readUInt32LE(16);
    const size = inode.readUInt32LE(28);
    decodedFileBytes += size;
    requireInventory(inode.readUInt32LE(20) === 0xffffffff && inode.readUInt32LE(24) === 0 &&
      decodedFileBytes <= maxImageBytes);
    const blockCount = Math.ceil(size / blockSize);
    const blocks = slice(inodes.data, at + 32, blockCount * 4);
    inodeRanges.push([at, at + 32 + blocks.length]);
    const digest = createHash('sha256');
    const payloads = [];
    let position = start;
    let remaining = size;
    for (let index = 0; index < blockCount; index++) {
      const header = blocks.readUInt32LE(index * 4);
      const length = header & 0xffffff;
      const expected = Math.min(remaining, blockSize);
      requireInventory(position >= squashHeaderSize && length > 0 && length <= expected && (header & 0xfe000000) === 0);
      const stored = slice(image, position, length, inodeStart);
      const data = header & 0x1000000 ? stored : inflate(stored, expected);
      requireInventory(data.length === expected);
      digest.update(data);
      if (observeFile) payloads.push(data);
      dataRanges.push([position, position + length]);
      position += length;
      remaining -= expected;
    }
    entries.push(entry(path, 'file', mode, uid, gid, size, digest.digest('hex')));
    if (observeFile) observeFile(path, Buffer.concat(payloads, size));
  }

  function visit(block, within, path, parent, expectedType, expectedNumber) {
    requireInventory(path.length <= 255);
    const at = reference(inodes, block, within);
    const inode = slice(inodes.data, at, 32);
    const type = inode.readUInt16LE(0);
    const mode = inode.readUInt16LE(2);
    const uidIndex = inode.readUInt16LE(4);
    const gidIndex = inode.readUInt16LE(6);
    const number = inode.readUInt32LE(12);
    requireInventory((type === 1 || type === 2) && type === expectedType && number >= 1 && number <= inodeCount &&
      (expectedNumber === undefined || number === expectedNumber) && !seen.has(number) &&
      uidIndex < idCount && gidIndex < idCount && mode <= 0o777);
    seen.add(number);
    const uid = ids.data.readUInt32LE(uidIndex * 4);
    const gid = ids.data.readUInt32LE(gidIndex * 4);
    if (type === 2) return readFile(inode, at, path, mode, uid, gid);

    const declaredParent = inode.readUInt32LE(28);
    requireInventory((path === '' ? declaredParent === 0 || declaredParent === inodeCount + 1 : declaredParent === parent) &&
      inode.readUInt32LE(20) >= 2);
    inodeRanges.push([at, at + 32]);
    if (path === '') rootMode(mode, uid, gid);
    else entries.push(entry(path, 'directory', mode, uid, gid));
    const length = inode.readUInt16LE(24) - 3;
    requireInventory(length >= 0);
    if (length === 0) return;
    const listingAt = reference(directories, inode.readUInt32LE(16), inode.readUInt16LE(26));
    const listing = slice(directories.data, listingAt, length);
    directoryRanges.push([listingAt, listingAt + length]);
    let position = 0;
    let previous = '';
    while (position < listing.length) {
      const run = slice(listing, position, 12);
      position += 12;
      const count = run.readUInt32LE(0) + 1;
      requireInventory(count <= maxEntries);
      for (let index = 0; index < count; index++) {
        const member = slice(listing, position, 8);
        const length = member.readUInt16LE(6) + 1;
        const name = slice(listing, position + 8, length).toString('latin1');
        requireInventory(componentPattern.test(name) && name > previous);
        visit(run.readUInt32LE(4), member.readUInt16LE(0), path + '/' + name, number, member.readUInt16LE(4),
          run.readUInt32LE(8) + member.readInt16LE(2));
        previous = name;
        position += 8 + length;
      }
    }
  }

  const root = image.readBigUInt64LE(32);
  visit(Number(root >> 16n), Number(root & 0xffffn), '', null, 1);
  requireInventory(seen.size === inodeCount);
  checkCoverage(inodeRanges, 0, inodes.data.length);
  checkCoverage(directoryRanges, 0, directories.data.length);
  checkCoverage(dataRanges, squashHeaderSize, inodeStart);
  return inventory(image, 'immutableRoot', entries);
}
