"""Stage and check an inert ad hoc-signed app and filter bundle on Apple silicon."""

from hashlib import sha256
import json
from pathlib import Path
import plistlib
import platform
import shutil
import subprocess
import sys
import tempfile

HOST_ID = 'com.socialeap.dosai.hydrogen-peer-fixture'
FILTER_ID = HOST_ID + '.filter'
SOURCE = Path(__file__).resolve().with_suffix('.swift')


class Hold(RuntimeError):
    pass


def require(condition, stage):
    if not condition:
        raise Hold(stage)


def stage(root):
    env = {'PATH': '/usr/bin:/bin', 'HOME': str(root), 'TMPDIR': str(root)}

    def call(*args, expected=0, timeout=20):
        result = subprocess.run(args, env=env, capture_output=True, timeout=timeout)
        require(result.returncode == expected, f'TOOL_REJECTED_{Path(args[0]).name}')
        return result.stdout

    def registration_absent():
        output = call('/usr/bin/systemextensionsctl', 'list').splitlines()
        return not any(FILTER_ID.encode() in line.split() for line in output)

    def make_bundle(contents, bundle_id, name, package_type, filter_rehearsal=False):
        executable = contents / 'MacOS' / name
        executable.parent.mkdir(parents=True, mode=0o700)
        metadata = {
            'CFBundleIdentifier': bundle_id,
            'CFBundleExecutable': name,
            'CFBundleName': name,
            'CFBundlePackageType': package_type,
            'CFBundleVersion': '1',
            'CFBundleShortVersionString': '0.0.1',
            'LSMinimumSystemVersion': '15.0',
            'DOSAIQualificationMode': 'INACTIVE_AD_HOC_REHEARSAL',
        }
        if filter_rehearsal:
            metadata['NetworkExtension'] = {'NEProviderClasses': {
                'com.apple.networkextension.filter-data': 'DOSAIInactiveFilterDataProvider',
            }}
        (contents / 'Info.plist').write_bytes(plistlib.dumps(metadata))
        definitions = ['-D', 'FILTER_REHEARSAL'] if filter_rehearsal else []
        call('/usr/bin/xcrun', '--sdk', 'macosx', 'swiftc', '-target', 'arm64-apple-macos15.0',
             '-warnings-as-errors', '-module-cache-path', str(root / 'cache'), *definitions,
             str(SOURCE), '-o', str(executable), timeout=90)
        require(call('/usr/bin/lipo', '-archs', executable).strip() == b'arm64', 'WRONG_ARCHITECTURE')
        return executable

    require(registration_absent(), 'FIXTURE_EXTENSION_ALREADY_REGISTERED')
    host = root / 'DOSAI Hydrogen Filter Rehearsal.app'
    extension = host / 'Contents/Library/SystemExtensions' / (FILTER_ID + '.systemextension')
    bundles = [
        (host, make_bundle(host / 'Contents', HOST_ID, 'DOSAIHydrogenRehearsal', 'APPL'), 'HOST'),
        (extension, make_bundle(extension / 'Contents', FILTER_ID, 'DOSAIHydrogenFilter', 'SYSX', True), 'FILTER'),
    ]
    for bundle, _, _ in reversed(bundles):
        call('/usr/bin/codesign', '--force', '--sign', '-', '--timestamp=none', bundle)
    call('/usr/bin/codesign', '--verify', '--deep', '--strict', host)

    hashes = {}
    for bundle, executable, role in bundles:
        entitlements = call('/usr/bin/codesign', '-d', '--entitlements', ':-', bundle)
        require(not entitlements.strip() or plistlib.loads(entitlements) == {}, 'UNEXPECTED_ENTITLEMENTS')
        require(not (bundle / 'Contents/embedded.provisionprofile').exists(), 'UNEXPECTED_PROFILE')
        hashes[role.lower()] = sha256(executable.read_bytes()).hexdigest()
        offline = ['/usr/bin/sandbox-exec', '-p', '(version 1) (allow default) (deny network*)', executable]
        expected = f'DOSAI_HYDROGEN_INACTIVE_{role}\n'.encode()
        require(call(*offline, '--describe') == expected, 'INACTIVE_DESCRIPTION_REJECTED')
        for arguments in ((), ('--activate',)):
            require(call(*offline, *arguments, expected=2) == b'HOLD. INACTIVE_REHEARSAL\n',
                    'INACTIVE_ENTRY_REJECTED')
    require(registration_absent(), 'UNEXPECTED_FIXTURE_REGISTRATION')
    return {
        'status': 'AD_HOC_REHEARSAL_SIGNED_AND_VERIFIED',
        'activationPermitted': False,
        'bundle': str(host),
        'architecture': 'arm64',
        'executableSha256': hashes,
    }


def main():
    require(len(sys.argv) == 1 and platform.system() == 'Darwin' and platform.machine() == 'arm64',
            'APPLE_SILICON_REQUIRED')
    root = Path(tempfile.mkdtemp(prefix='dosai-hydrogen-filter-', dir='/private/tmp'))
    try:
        receipt = stage(root)
        shutil.rmtree(root / 'cache')
    except BaseException:
        shutil.rmtree(root)
        raise
    (root / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(json.dumps(receipt, indent=2))


if __name__ == '__main__':
    try:
        main()
    except Hold as error:
        sys.exit(f'HOLD. {error}')
    except (OSError, subprocess.SubprocessError, plistlib.InvalidFileException):
        sys.exit('HOLD. Rehearsal setup or verification failed.')
