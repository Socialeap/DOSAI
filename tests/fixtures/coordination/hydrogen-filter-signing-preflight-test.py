from copy import deepcopy
from datetime import datetime, timedelta, timezone
from hashlib import sha1
from pathlib import Path
import runpy
import unittest

CHECK = runpy.run_path(str(Path(__file__).with_name('hydrogen-filter-signing-preflight.py')))
TEAM = 'TEAM000001'
NOW = datetime(2026, 12, 5, tzinfo=timezone.utc)
CERT = b'synthetic certificate A'
OTHER = b'synthetic certificate B'


def identity(cert=CERT, team=TEAM, kind='Developer ID Application'):
    return f'  1) {sha1(cert, usedforsecurity=False).hexdigest()} "{kind}: Fixture ({team})"\n'


def profile(bundle):
    entitlements = {
        'com.apple.application-identifier': f'{TEAM}.{bundle}',
        'com.apple.developer.team-identifier': TEAM,
        CHECK['NETWORK']: [CHECK['FILTER_VALUE']],
    }
    if bundle == CHECK['HOST_ID']:
        entitlements[CHECK['EXTENSION_INSTALL']] = True
    return {
        'TeamIdentifier': [TEAM],
        'ApplicationIdentifierPrefix': [TEAM],
        'ProvisionsAllDevices': True,
        'ExpirationDate': NOW + timedelta(days=1),
        'Entitlements': entitlements,
        'DeveloperCertificates': [CERT],
    }


class PreflightTest(unittest.TestCase):
    def setUp(self):
        self.host = profile(CHECK['HOST_ID'])
        self.filter = profile(CHECK['FILTER_ID'])

    def check(self, identities=None):
        CHECK['check_pair'](self.host, self.filter, identity() if identities is None else identities, TEAM, NOW)

    def test_accepts_one_common_developer_id(self):
        self.check()
        self.check(identity() + identity(OTHER))

    def test_rejects_alternate_or_unavailable_signer(self):
        for identities in ('', identity(OTHER), identity(team='TEAM000002'), identity(kind='Apple Development')):
            with self.subTest(identities=identities):
                with self.assertRaisesRegex(CHECK['Hold'], 'ONE_COMMON_LOCAL_DEVELOPER_ID_REQUIRED'):
                    self.check(identities)

    def test_rejects_disjoint_or_ambiguous_profile_certificates(self):
        self.filter['DeveloperCertificates'] = [OTHER]
        with self.assertRaisesRegex(CHECK['Hold'], 'ONE_COMMON_LOCAL_DEVELOPER_ID_REQUIRED'):
            self.check(identity() + identity(OTHER))
        self.host['DeveloperCertificates'] = [CERT, OTHER]
        self.filter['DeveloperCertificates'] = [CERT, OTHER]
        with self.assertRaisesRegex(CHECK['Hold'], 'ONE_COMMON_LOCAL_DEVELOPER_ID_REQUIRED'):
            self.check(identity() + identity(OTHER))

    def test_rejects_reversed_or_wildcard_bundle_id(self):
        self.host, self.filter = self.filter, self.host
        with self.assertRaisesRegex(CHECK['Hold'], 'HOST_APP_ID_MISMATCH'):
            self.check()
        self.host = profile(CHECK['HOST_ID'])
        self.host['Entitlements']['com.apple.application-identifier'] = TEAM + '.com.socialeap.dosai.*'
        with self.assertRaisesRegex(CHECK['Hold'], 'HOST_APP_ID_MISMATCH'):
            self.check()

    def test_rejects_mismatched_team(self):
        self.filter['TeamIdentifier'] = ['TEAM000002']
        with self.assertRaisesRegex(CHECK['Hold'], 'FILTER_TEAM_MISMATCH'):
            self.check()

    def test_rejects_missing_capabilities(self):
        baseline = deepcopy(self.host)
        del self.host['Entitlements'][CHECK['EXTENSION_INSTALL']]
        with self.assertRaisesRegex(CHECK['Hold'], 'HOST_INSTALL_ENTITLEMENT_MISSING'):
            self.check()
        self.host = baseline
        self.filter['Entitlements'][CHECK['NETWORK']] = ['content-filter-provider']
        with self.assertRaisesRegex(CHECK['Hold'], 'FILTER_FILTER_ENTITLEMENT_MISSING'):
            self.check()

    def test_rejects_expired_or_debug_profile(self):
        self.filter['ExpirationDate'] = NOW
        with self.assertRaisesRegex(CHECK['Hold'], 'FILTER_PROFILE_EXPIRED_OR_MISSING'):
            self.check()
        self.filter = profile(CHECK['FILTER_ID'])
        self.filter['Entitlements']['get-task-allow'] = True
        with self.assertRaisesRegex(CHECK['Hold'], 'FILTER_DISTRIBUTION_TYPE'):
            self.check()


if __name__ == '__main__':
    unittest.main()
