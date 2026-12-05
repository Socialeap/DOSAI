import { deflateSync } from 'node:zlib';

const align4 = size => (size + 3) & ~3;

export function newcFixture(entries) {
  const records = [...entries, { path: 'TRAILER!!!', mode: '0000' }];
  return Buffer.concat(records.map(({ path, type, mode, uid = 0, gid = 0, data = Buffer.alloc(0), links }, index) => {
    const name = Buffer.from(path.replace(/^\//, '') + '\0');
    const typeBits = type === 'directory' ? 0o040000 : type === 'file' ? 0o100000 : 0;
    const fields = [index + 1, typeBits | Number.parseInt(mode, 8), uid, gid, links ?? 1,
      0, data.length, 0, 0, 0, 0, name.length, 0];
    const header = Buffer.from('070701' + fields.map(value => value.toString(16).padStart(8, '0')).join(''));
    return Buffer.concat([header, name, Buffer.alloc(align4(header.length + name.length) - header.length - name.length),
      data, Buffer.alloc(align4(data.length) - data.length)]);
  }));
}

function storedBlock(data, compressed) {
  const candidate = compressed ? deflateSync(data) : data;
  const encoded = candidate.length < data.length;
  return { encoded, bytes: encoded ? candidate : data };
}

function metadata(data, compressed) {
  if (data.length === 0) return data;
  if (data.length > 8192) throw new Error('Fixture metadata exceeds one block.');
  const { encoded, bytes } = storedBlock(data, compressed);
  const header = Buffer.alloc(2);
  header.writeUInt16LE(bytes.length | (encoded ? 0 : 0x8000));
  return Buffer.concat([header, bytes]);
}

// Minimal SquashFS 4.0 writer for tests only. The byte layout is built in
// memory using basic inodes and a separate UID/GID lookup table.
export function squashfsFixture(entries, { compressed = false } = {}) {
  const blockSize = 4096;
  const nodes = [{ path: '', type: 'directory', mode: '0755' }, ...entries]
    .map((row, index) => ({ uid: 0, gid: 0, data: Buffer.alloc(0), ...row, number: index + 1 }));
  const nodesByPath = new Map(nodes.map(node => [node.path, node]));
  const ids = [...new Set(nodes.flatMap(node => [node.uid, node.gid]))];
  const data = [];
  let imagePosition = 96;
  let inodePosition = 0;

  for (const node of nodes) {
    node.inodeOffset = inodePosition;
    node.inode = Buffer.alloc(32 + (node.type === 'file' ? Math.ceil(node.data.length / blockSize) * 4 : 0));
    inodePosition += node.inode.length;
    node.inode.writeUInt16LE(node.type === 'directory' ? 1 : 2, 0);
    node.inode.writeUInt16LE(Number.parseInt(node.mode, 8), 2);
    node.inode.writeUInt16LE(ids.indexOf(node.uid), 4);
    node.inode.writeUInt16LE(ids.indexOf(node.gid), 6);
    node.inode.writeUInt32LE(node.number, 12);
    if (node.type !== 'file') continue;
    node.inode.writeUInt32LE(imagePosition, 16);
    node.inode.writeUInt32LE(0xffffffff, 20);
    node.inode.writeUInt32LE(node.data.length, 28);
    for (let offset = 0; offset < node.data.length; offset += blockSize) {
      const { encoded, bytes } = storedBlock(node.data.subarray(offset, offset + blockSize), compressed);
      node.inode.writeUInt32LE(bytes.length | (encoded ? 0 : 0x1000000), 32 + offset / blockSize * 4);
      data.push(bytes);
      imagePosition += bytes.length;
    }
  }

  const listings = [];
  let listingPosition = 0;
  for (const node of nodes.filter(node => node.type === 'directory')) {
    const prefix = node.path + '/';
    const children = nodes.filter(child => child.path.startsWith(prefix) && !child.path.slice(prefix.length).includes('/'))
      .sort((left, right) => left.path < right.path ? -1 : 1);
    const parent = nodesByPath.get(node.path.slice(0, node.path.lastIndexOf('/')));
    node.inode.writeUInt32LE(2 + children.filter(child => child.type === 'directory').length, 20);
    node.inode.writeUInt32LE(node.path === '' ? nodes.length + 1 : parent.number, 28);
    let listingLength = 0;
    if (children.length) {
      const run = Buffer.alloc(12);
      run.writeUInt32LE(children.length - 1, 0);
      run.writeUInt32LE(children[0].number, 8);
      const members = children.map(child => {
        const name = Buffer.from(child.path.slice(prefix.length));
        const record = Buffer.alloc(8);
        record.writeUInt16LE(child.inodeOffset, 0);
        record.writeInt16LE(child.number - children[0].number, 2);
        record.writeUInt16LE(child.type === 'directory' ? 1 : 2, 4);
        record.writeUInt16LE(name.length - 1, 6);
        return Buffer.concat([record, name]);
      });
      const listing = Buffer.concat([run, ...members]);
      listings.push(listing);
      listingLength = listing.length;
    }
    node.inode.writeUInt16LE(listingLength + 3, 24);
    node.inode.writeUInt16LE(listingPosition, 26);
    listingPosition += listingLength;
  }

  const inodeTable = metadata(Buffer.concat(nodes.map(node => node.inode)), compressed);
  const directoryTable = metadata(Buffer.concat(listings), compressed);
  const idValues = Buffer.alloc(ids.length * 4);
  ids.forEach((id, index) => idValues.writeUInt32LE(id, index * 4));
  const idTable = metadata(idValues, compressed);
  const idIndex = Buffer.alloc(8);
  const idTablePosition = imagePosition + inodeTable.length + directoryTable.length;
  idIndex.writeBigUInt64LE(BigInt(idTablePosition));

  const header = Buffer.alloc(96);
  header.writeUInt32LE(0x73717368, 0);
  header.writeUInt32LE(nodes.length, 4);
  header.writeUInt32LE(blockSize, 12);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(12, 22);
  header.writeUInt16LE(0x210, 24);
  header.writeUInt16LE(ids.length, 26);
  header.writeUInt16LE(4, 28);
  header.writeBigUInt64LE(BigInt(idTablePosition + idTable.length + idIndex.length), 40);
  header.writeBigUInt64LE(BigInt(idTablePosition + idTable.length), 48);
  header.writeBigUInt64LE(0xffffffffffffffffn, 56);
  header.writeBigUInt64LE(BigInt(imagePosition), 64);
  header.writeBigUInt64LE(BigInt(imagePosition + inodeTable.length), 72);
  header.writeBigUInt64LE(BigInt(idTablePosition), 80);
  header.writeBigUInt64LE(0xffffffffffffffffn, 88);

  return Buffer.concat([header, ...data, inodeTable, directoryTable, idTable, idIndex]);
}

export function hydrogenKernelConfigFixture() {
  return Buffer.from([
    '# Synthetic Linux 6.12 ARM64 profile fixture',
    ...['ARM64', '64BIT', 'MMU', 'BINFMT_ELF', 'BLK_DEV_INITRD', 'BLOCK', 'SQUASHFS', 'SQUASHFS_ZLIB',
      'VIRTIO', 'VIRTIO_BLK', 'VSOCKETS', 'VIRTIO_VSOCKETS', 'NET', 'INET', 'NET_NS', 'VETH',
      'NETFILTER', 'NF_TABLES', 'NF_TABLES_IPV4', 'ARM64_4K_PAGES'].map(name => `CONFIG_${name}=y`),
    ...['MODULES', 'DEBUG_FS', 'VT', 'VIRTIO_NET'].map(name => `# CONFIG_${name} is not set`),
    'CONFIG_CMDLINE=""', 'CONFIG_INITRAMFS_SOURCE=""', '',
  ].join('\n'));
}

// Inert ELF-shaped bytes. The load contains a marker, with no runnable code.
export function hydrogenElfFixture(marker = 'FIXTURE') {
  const bytes = Buffer.alloc(256);
  bytes.writeUInt32BE(0x7f454c46);
  bytes[4] = 2;
  bytes[5] = 1;
  bytes[6] = 1;
  bytes.writeUInt16LE(2, 16);
  bytes.writeUInt16LE(183, 18);
  bytes.writeUInt32LE(1, 20);
  bytes.writeBigUInt64LE(0x4000f0n, 24);
  bytes.writeBigUInt64LE(64n, 32);
  bytes.writeUInt16LE(64, 52);
  bytes.writeUInt16LE(56, 54);
  bytes.writeUInt16LE(2, 56);
  bytes.writeUInt32LE(1, 64);
  bytes.writeUInt32LE(5, 68);
  bytes.writeBigUInt64LE(0x400000n, 80);
  bytes.writeBigUInt64LE(BigInt(bytes.length), 96);
  bytes.writeBigUInt64LE(BigInt(bytes.length), 104);
  bytes.writeBigUInt64LE(0x10000n, 112);
  bytes.writeUInt32LE(0x6474e551, 120);
  bytes.writeUInt32LE(6, 124);
  bytes.writeBigUInt64LE(16n, 168);
  bytes.write(marker, 176);
  return bytes;
}
