"""Read-only local metadata preflight. Apple validation still gates signing and activation."""

import argparse
from datetime import datetime, timezone
from hashlib import sha1
import json
import os
from pathlib import Path
import plistlib
import re
import stat
import subprocess
import sys

HOST_ID = 'com.socialeap.dosai.hydrogen-peer-fixture'
FILTER_ID = HOST_ID + '.filter'
NETWORK = 'com.apple.developer.networking.networkextension'
FILTER_VALUE = 'content-filter-provider-systemextension'
EXTENSION_INSTALL = 'com.apple.developer.system-extension.install'
TEAM = r'[A-Z0-9]{10}'
DEVELOPER_ID = re.compile(
    rf'^\s*\d+\)\s+([A-Fa-f0-9]{{40}})\s+"Developer ID Application: [^\n"]+ \(({TEAM})\)"\s*$', re.MULTILINE
)
MAX_PROFILE = 2 * 1024 * 1024


class Hold(RuntimeError):
    pass


def require(condition, stage):
    if not condition:
        raise Hold(stage)


def fingerprint_teams(identities):
    return {(fingerprint.upper(), team) for fingerprint, team in DEVELOPER_ID.findall(identities)}


def profile_signers(profile, bundle, team, now):
    role = 'HOST' if bundle == HOST_ID else 'FILTER'
    require(isinstance(profile, dict), f'{role}_PROFILE_FORMAT')
    entitlements = profile.get('Entitlements')
    require(isinstance(entitlements, dict), f'{role}_PROFILE_FORMAT')
    prefixes = profile.get('ApplicationIdentifierPrefix')
    require(isinstance(prefixes, list) and
            any(isinstance(prefix, str) and re.fullmatch(TEAM, prefix) and
                entitlements.get('com.apple.application-identifier') == f'{prefix}.{bundle}'
                for prefix in prefixes), f'{role}_APP_ID_MISMATCH')
    require(profile.get('TeamIdentifier') == [team] and
            entitlements.get('com.apple.developer.team-identifier') == team, f'{role}_TEAM_MISMATCH')
    require(profile.get('ProvisionsAllDevices') is True and not profile.get('ProvisionedDevices') and
            not entitlements.get('get-task-allow') and not entitlements.get('com.apple.security.get-task-allow'),
            f'{role}_DISTRIBUTION_TYPE')
    expiry = profile.get('ExpirationDate')
    require(isinstance(expiry, datetime) and expiry.replace(tzinfo=timezone.utc) > now,
            f'{role}_PROFILE_EXPIRED_OR_MISSING')
    network_values = entitlements.get(NETWORK)
    require(isinstance(network_values, list) and FILTER_VALUE in network_values, f'{role}_FILTER_ENTITLEMENT_MISSING')
    if role == 'HOST':
        require(entitlements.get(EXTENSION_INSTALL) is True, 'HOST_INSTALL_ENTITLEMENT_MISSING')
    certificates = profile.get('DeveloperCertificates')
    require(isinstance(certificates, list) and certificates and
            all(isinstance(cert, bytes) and cert for cert in certificates), f'{role}_CERTIFICATES_MISSING')
    # macOS lists local signing identities by their certificate SHA-1 selector.
    # This is a readback comparison, not a certificate trust assessment.
    return {sha1(cert, usedforsecurity=False).hexdigest().upper() for cert in certificates}


def check_pair(host, filter_profile, identities, team, now):
    require(isinstance(team, str) and re.fullmatch(TEAM, team), 'TEAM_REQUIRED')
    host_certs = profile_signers(host, HOST_ID, team, now)
    filter_certs = profile_signers(filter_profile, FILTER_ID, team, now)
    local = {fingerprint for fingerprint, identity_team in fingerprint_teams(identities) if identity_team == team}
    require(len(local & host_certs & filter_certs) == 1, 'ONE_COMMON_LOCAL_DEVELOPER_ID_REQUIRED')


def security(*args, input_data=None):
    result = subprocess.run(['/usr/bin/security', *args], input=input_data, capture_output=True, timeout=12,
                            env={'PATH': '/usr/bin:/bin'})
    require(result.returncode == 0, 'SECURITY_METADATA_QUERY_FAILED')
    return result.stdout


def decode_profile(path):
    require(path.is_absolute() and path.suffix == '.provisionprofile', 'LOCAL_PROFILE_PATH_REJECTED')
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, 'rb') as source:
        info = os.fstat(source.fileno())
        require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= MAX_PROFILE, 'LOCAL_PROFILE_PATH_REJECTED')
        payload = source.read(MAX_PROFILE + 1)
    require(0 < len(payload) <= MAX_PROFILE, 'LOCAL_PROFILE_SIZE_REJECTED')
    return plistlib.loads(security('cms', '-D', input_data=payload))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--team')
    parser.add_argument('--host-profile', type=Path)
    parser.add_argument('--filter-profile', type=Path)
    args = parser.parse_args()
    identities = security('find-identity', '-v', '-p', 'codesigning').decode()
    print(json.dumps({
        'localDeveloperIDApplicationIdentities': len(fingerprint_teams(identities)),
        'activationPermitted': False,
    }), flush=True)
    require(all((args.team, args.host_profile, args.filter_profile)), 'TEAM_AND_EXPLICIT_PROFILE_PAIR_REQUIRED')
    check_pair(decode_profile(args.host_profile), decode_profile(args.filter_profile),
               identities, args.team, datetime.now(timezone.utc))
    print('LOCAL_SIGNING_METADATA_MATCHED. APPLE_VALIDATION_AND_ACTIVATION_HELD')


if __name__ == '__main__':
    try:
        main()
    except Hold as error:
        sys.exit(f'HOLD. {error}')
    except (OSError, subprocess.SubprocessError, plistlib.InvalidFileException, UnicodeError, ValueError):
        sys.exit('HOLD. LOCAL_SIGNING_METADATA_READ_FAILED')
