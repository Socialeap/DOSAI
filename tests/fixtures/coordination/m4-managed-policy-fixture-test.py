"""Offline tests for the disposable managed-policy fixture and evidence contract."""

import base64
from copy import deepcopy
import hashlib
import importlib.util
from pathlib import Path
import plistlib
import subprocess
import sys
import unittest


ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / "tools/local-coordination-pilot/m4-managed-policy-fixture.py"
spec = importlib.util.spec_from_file_location("managed_policy_fixture", SOURCE)
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)


def matching_observations():
    absent = {
        "profile": "ABSENT", "forced_preference": False, "approval_constraint": "ABSENT",
        "conflicting_thread": "APPLIED_ON_REQUEST",
    }
    return {
        "scope": "OFFLINE_FIXTURE",
        "identity": {
            "app_server_sha256": fixture.APP_SERVER_SHA256,
            "profile_sha256": hashlib.sha256(fixture.profile_bytes()).hexdigest(),
        },
        "before": absent.copy(),
        "installed": {
            "profile": "MATCHED", "forced_preference": True, "approval_constraint": "NEVER_ONLY",
            "compliant_thread": "APPLIED_NEVER", "conflicting_thread": "REJECTED_BY_MANAGED_POLICY",
        },
        "after": absent.copy(),
        "cleanup": {
            "fence_canaries_denied": True, "owned_process_groups_absent": True,
            "temporary_profiles_removed": True, "credentials_absent": True, "inference_requests": 0,
        },
    }


class ManagedPolicyFixtureTest(unittest.TestCase):
    def test_emits_one_removable_user_payload_with_one_forced_requirement(self):
        result = subprocess.run(
            [sys.executable, "-I", "-B", str(SOURCE), "--emit-profile"],
            capture_output=True, check=True, timeout=3,
        )
        self.assertEqual(result.stdout, fixture.profile_bytes())
        self.assertEqual(result.stderr, b"")
        profile = plistlib.loads(result.stdout)
        self.assertEqual(profile["PayloadType"], "Configuration")
        self.assertEqual(profile["PayloadScope"], "User")
        self.assertEqual(profile["TargetDeviceType"], 5)
        self.assertIs(profile["PayloadRemovalDisallowed"], False)
        self.assertEqual(profile["PayloadIdentifier"], fixture.PROFILE_ID)
        payload, = profile["PayloadContent"]
        self.assertEqual(payload["PayloadType"], "com.apple.ManagedClient.preferences")
        self.assertNotEqual(payload["PayloadUUID"], profile["PayloadUUID"])
        self.assertEqual(set(payload["PayloadContent"]), {"com.openai.codex"})
        domains = payload["PayloadContent"]["com.openai.codex"]
        self.assertEqual(set(domains), {"Forced"})
        rule, = domains["Forced"]
        self.assertEqual(set(rule), {"mcx_preference_settings"})
        settings = rule["mcx_preference_settings"]
        self.assertEqual(set(settings), {"requirements_toml_base64"})
        toml = base64.b64decode(settings["requirements_toml_base64"], validate=True)
        self.assertEqual(toml, b'allowed_approval_policies = ["never"]\n')

    def test_rejects_an_install_or_extra_argument(self):
        for arguments in ([], ["--install"], ["--emit-profile", "additional.mobileconfig"]):
            with self.subTest(arguments=arguments):
                result = subprocess.run(
                    [sys.executable, "-I", "-B", str(SOURCE), *arguments],
                    capture_output=True, timeout=3,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, b"")

    def test_matches_both_proven_policy_outcomes_without_admitting_live_work(self):
        for outcome in ("REJECTED_BY_MANAGED_POLICY", "CONSTRAINED_TO_NEVER"):
            with self.subTest(outcome=outcome):
                evidence = matching_observations()
                evidence["installed"]["conflicting_thread"] = outcome
                self.assertEqual(fixture.validate_fixture_observations(evidence), {
                    "status": "FIXTURE_MATCH", "live_launch_permitted": False,
                })

    def test_rejects_drift_and_uncertain_enforcement_or_rollback(self):
        for section, key, replacement in [
            ("identity", "profile_sha256", "0" * 64),
            ("identity", "app_server_sha256", "0" * 64),
            ("before", "profile", "EXISTING"),
            ("before", "forced_preference", True),
            ("before", "conflicting_thread", "REJECTED_BY_MANAGED_POLICY"),
            ("installed", "profile", "ABSENT"),
            ("installed", "forced_preference", 1),
            ("installed", "approval_constraint", "ABSENT"),
            ("installed", "compliant_thread", "APPLIED_ON_REQUEST"),
            ("installed", "conflicting_thread", "APPLIED_ON_REQUEST"),
            ("installed", "conflicting_thread", "UNATTRIBUTED_ERROR"),
            ("after", "profile", "MATCHED"),
            ("after", "forced_preference", True),
            ("after", "approval_constraint", "NEVER_ONLY"),
            ("after", "conflicting_thread", "CONSTRAINED_TO_NEVER"),
            ("cleanup", "fence_canaries_denied", False),
            ("cleanup", "owned_process_groups_absent", False),
            ("cleanup", "temporary_profiles_removed", False),
            ("cleanup", "credentials_absent", False),
            ("cleanup", "inference_requests", 1),
            ("cleanup", "inference_requests", False),
        ]:
            with self.subTest(section=section, key=key, replacement=replacement):
                evidence = matching_observations()
                evidence[section][key] = replacement
                with self.assertRaises(ValueError):
                    fixture.validate_fixture_observations(evidence)

    def test_every_stage_is_required_and_extra_authority_is_rejected(self):
        valid = matching_observations()
        for field in valid:
            with self.subTest(field=field):
                missing = deepcopy(valid)
                del missing[field]
                with self.assertRaises(ValueError):
                    fixture.validate_fixture_observations(missing)
        for value in ([], {**valid, "scope": "LIVE"}, {**valid, "live_launch_permitted": True}):
            with self.subTest(value_type=type(value)):
                with self.assertRaises(ValueError):
                    fixture.validate_fixture_observations(value)


if __name__ == "__main__":
    unittest.main()
