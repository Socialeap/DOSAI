import { Buffer } from 'node:buffer';

const builtIn = [
  'ARM64', '64BIT', 'MMU', 'BINFMT_ELF', 'BLK_DEV_INITRD', 'BLOCK', 'SQUASHFS', 'SQUASHFS_ZLIB',
  'VIRTIO', 'VIRTIO_BLK', 'VSOCKETS', 'VIRTIO_VSOCKETS', 'NET', 'INET', 'NET_NS', 'VETH',
  'NETFILTER', 'NF_TABLES', 'NF_TABLES_IPV4',
];
const explicitlyDisabled = ['MODULES', 'DEBUG_FS', 'VT', 'VIRTIO_NET'];
const unavailable = [
  'CPU_BIG_ENDIAN', 'BINFMT_MISC', 'USER_NS', 'KEXEC', 'KEXEC_FILE', 'CRASH_DUMP', 'DEVMEM', 'DEVKMEM',
  'KGDB', 'KPROBES', 'UPROBES', 'FTRACE', 'VIRTIO_CONSOLE', 'SERIAL_8250_CONSOLE',
  'SERIAL_AMBA_PL011_CONSOLE', 'CMDLINE_FORCE', 'CMDLINE_EXTEND', 'INITRAMFS_FORCE',
];
const pageChoices = [['ARM64_4K_PAGES', 4096], ['ARM64_16K_PAGES', 16384], ['ARM64_64K_PAGES', 65536]];

function requireKernel(condition) {
  if (!condition) throw new Error('Hydrogen guest kernel profile rejected.');
}

// Validate only the reviewed config policy. This is parsed data and cannot
// establish which kernel was built or what the kernel enforces on the host.
export function readHydrogenKernelPageSize(bytes) {
  requireKernel(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 262_144);
  const text = Buffer.from(bytes).toString('latin1');
  requireKernel(/^[\x20-\x7e\n]+$/.test(text));
  const symbols = new Map();
  for (const line of text.split('\n')) {
    const assignment = /^CONFIG_([A-Z0-9_]+)=((?:"(?:[^"\\]|\\.)*")|[ymn]|-?[0-9]+|0x[0-9a-fA-F]+)$/.exec(line);
    const disabled = /^# CONFIG_([A-Z0-9_]+) is not set$/.exec(line);
    if (!assignment && !disabled) {
      requireKernel(line === '' || (line.startsWith('#') && !line.startsWith('# CONFIG_')));
      continue;
    }
    const name = (assignment ?? disabled)[1];
    const setting = assignment?.[2] ?? 'n';
    requireKernel(!symbols.has(name) && setting !== 'm');
    symbols.set(name, setting);
  }
  const disabledOrAbsent = key => !symbols.has(key) || symbols.get(key) === 'n';
  const emptyOrAbsent = key => !symbols.has(key) || symbols.get(key) === '""';
  requireKernel(builtIn.every(key => symbols.get(key) === 'y') &&
    explicitlyDisabled.every(key => symbols.get(key) === 'n') && unavailable.every(disabledOrAbsent) &&
    emptyOrAbsent('CMDLINE') && emptyOrAbsent('INITRAMFS_SOURCE'));
  const enabledPages = pageChoices.filter(([key]) => symbols.get(key) === 'y');
  requireKernel(enabledPages.length === 1 && pageChoices.every(([key]) => symbols.get(key) === 'y' || disabledOrAbsent(key)));
  return enabledPages[0][1];
}

const elfHeaderSize = 64;
const programHeaderSize = 56;
const PT_LOAD = 1;
const PT_GNU_STACK = 0x6474e551;
const supportedHeaders = new Set([
  0, PT_LOAD, 4, 6, 7, 0x6474e550, PT_GNU_STACK, 0x6474e552, 0x6474e553,
]);
const PF_X = 1;
const PF_W = 2;
const PF_R = 4;
const u64Limit = 1n << 64n;

function requireElf(condition) {
  if (!condition) throw new Error('Hydrogen guest ARM64 ELF rejected.');
}

// The fixture profile admits static ET_EXEC only. The holder's Python ELF
// reader covers dynamically linked toolchain files and has a different scope.
export function verifyHydrogenGuestElf(bytes, pageSize) {
  requireElf(Buffer.isBuffer(bytes) && bytes.length >= elfHeaderSize && bytes.length <= 16 * 1024 * 1024 &&
    pageChoices.some(([, size]) => size === pageSize));
  const elf = Buffer.from(bytes);
  requireElf(elf.readUInt32BE() === 0x7f454c46 && elf[4] === 2 && elf[5] === 1 && elf[6] === 1 &&
    (elf[7] === 0 || elf[7] === 3) && elf.subarray(8, 16).every(byte => byte === 0) &&
    elf.readUInt16LE(16) === 2 && elf.readUInt16LE(18) === 183 && elf.readUInt32LE(20) === 1 &&
    elf.readUInt32LE(48) === 0 && elf.readUInt16LE(52) === elfHeaderSize &&
    elf.readUInt16LE(54) === programHeaderSize);
  const phoff = elf.readBigUInt64LE(32);
  const count = elf.readUInt16LE(56);
  const entry = elf.readBigUInt64LE(24);
  const length = BigInt(elf.length);
  const page = BigInt(pageSize);
  requireElf(phoff >= BigInt(elfHeaderSize) && phoff % 8n === 0n && count > 0 && count <= 64 &&
    phoff + BigInt(count * programHeaderSize) <= length && entry !== 0n && entry % 4n === 0n);

  let stackSeen = false;
  let entryLoaded = false;
  const ranges = [];
  for (let index = 0; index < count; index++) {
    const at = Number(phoff) + index * programHeaderSize;
    const type = elf.readUInt32LE(at);
    const flags = elf.readUInt32LE(at + 4);
    const offset = elf.readBigUInt64LE(at + 8);
    const address = elf.readBigUInt64LE(at + 16);
    const fileSize = elf.readBigUInt64LE(at + 32);
    const memorySize = elf.readBigUInt64LE(at + 40);
    const align = elf.readBigUInt64LE(at + 48);
    requireElf(supportedHeaders.has(type) && flags <= (PF_R | PF_W | PF_X) && fileSize <= memorySize &&
      offset + fileSize <= length && address + memorySize < u64Limit &&
      (align === 0n || (align & (align - 1n)) === 0n));

    if (type === PT_GNU_STACK) {
      requireElf(!stackSeen && flags === (PF_R | PF_W) && fileSize === 0n && memorySize === 0n);
      stackSeen = true;
    }
    if (type !== PT_LOAD) continue;
    requireElf(memorySize > 0n && (flags & PF_R) !== 0 && (flags & (PF_W | PF_X)) !== (PF_W | PF_X) &&
      offset % page === address % page && (align < 2n || offset % align === address % align));
    const first = address - address % page;
    const last = ((address + memorySize + page - 1n) / page) * page;
    requireElf(last <= u64Limit && ranges.every(range => first >= range.last || last <= range.first));
    ranges.push({ first, last });
    if ((flags & PF_X) !== 0 && address <= entry && entry + 4n <= address + fileSize) entryLoaded = true;
  }
  requireElf(stackSeen && entryLoaded);
}
