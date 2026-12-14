"""One non-authorizing diagnostic. No launcher, prompt, assignment or credentials."""

import hashlib
import os
import re
import signal
import stat
import sys


PLAN = 'e44c88dd4b423f064a719f2352b15c9d1d363d61d2e92ff99ae05a4450c92f0e'
REQUEST = re.compile(b'DOSAI_GEMMA_ARTIFACT_PROBE_V1 ' + PLAN.encode('ascii') + b' [a-f0-9]{64}\n')
PINS = (
    ('gemma-4-E4B-it-Q4_0.gguf', 4590807392, 'a555b900214b477d8880e7832e0b8925e139b0159640036b09fe472b6f2097f2'),
    ('llama-b13171-bin-macos-arm64.tar.gz', 17281988, '2aabc6be47f7287c30c734c6af2118a765b8e1db17bde84af3a34c134561d84b'),
)


def identity(info):
    return (info.st_dev, info.st_ino, info.st_uid, info.st_mode, info.st_nlink,
            info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def measure(directory, name, length, expected):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1 or
                info.st_mode & 0o077 or info.st_size != length):
            raise ValueError()
        digest = hashlib.sha256()
        remaining = length
        while remaining:
            block = os.read(fd, min(remaining, 1024 * 1024))
            if not block:
                raise ValueError()
            digest.update(block)
            remaining -= len(block)
        if (os.read(fd, 1) or digest.hexdigest() != expected or
                identity(info) != identity(os.fstat(fd))):
            raise ValueError()
        return identity(info)
    finally:
        os.close(fd)


def inspect_stage(stage):
    if (not re.fullmatch(r'/private/tmp/dosai-gemma-pilot\.[a-zA-Z0-9]+', stage) or
            os.path.realpath(stage) != stage):
        raise ValueError()
    directory = os.open(stage, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(directory)
        if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
            raise ValueError()
        measured = {name: measure(directory, name, size, digest) for name, size, digest in PINS}
        for name, expected in measured.items():
            if identity(os.stat(name, dir_fd=directory, follow_symlinks=False)) != expected:
                raise ValueError()
        if identity(os.lstat(stage)) != identity(info):
            raise ValueError()
    finally:
        os.close(directory)


def respond(request, stage):
    if not REQUEST.fullmatch(request):
        raise ValueError()
    inspect_stage(stage)
    return b'ARTIFACTS_MATCH ' + hashlib.sha256(request).hexdigest().encode('ascii') + b'\n'


if __name__ == '__main__':
    signal.alarm(25)
    try:
        if (sys.platform != 'darwin' or os.uname().machine != 'arm64' or
                len(sys.argv) != 3 or sys.argv[1] != '--measure-only'):
            raise ValueError()
        sys.stdout.buffer.write(respond(sys.stdin.buffer.read(256), sys.argv[2]))
    except (ValueError, OSError, KeyboardInterrupt):
        sys.exit('HOLD. Artifact check incomplete.')
