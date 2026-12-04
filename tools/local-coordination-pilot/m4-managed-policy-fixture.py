"""Build the fixed test profile and check synthetic qualification observations."""

import base64
import hashlib
import plistlib
import sys


PROFILE_ID = "com.socialeap.dosai.test.codex-managed-policy-v1"
PROFILE_UUID = "295C1A82-66B4-4A08-8941-673A02209CD0"
PAYLOAD_UUID = "D2A7A2FF-6253-4BC0-A943-78D2C4C00CD2"
DOMAIN = "com.openai.codex"
REQUIREMENTS_KEY = "requirements_toml_base64"
REQUIREMENTS = b'allowed_approval_policies = ["never"]\n'
APP_SERVER_SHA256 = "b6d4ae3a01f5a044d80deba107b27e995944d012a8132cee8a4f3e05c2fd2448"


def profile_bytes():
    return plistlib.dumps({
        "PayloadType": "Configuration",
        "PayloadIdentifier": PROFILE_ID,
        "PayloadUUID": PROFILE_UUID,
        "PayloadVersion": 1,
        "PayloadDisplayName": "DOSAI disposable Codex policy test v1",
        "PayloadScope": "User",
        "TargetDeviceType": 5,
        "PayloadRemovalDisallowed": False,
        "PayloadContent": [{
            "PayloadType": "com.apple.ManagedClient.preferences",
            "PayloadIdentifier": f"{PROFILE_ID}.preferences",
            "PayloadUUID": PAYLOAD_UUID,
            "PayloadVersion": 1,
            "PayloadContent": {
                DOMAIN: {
                    "Forced": [{
                        "mcx_preference_settings": {
                            REQUIREMENTS_KEY: base64.b64encode(REQUIREMENTS).decode("ascii"),
                        },
                    }],
                },
            },
        }],
    }, fmt=plistlib.FMT_XML)


def exact_fields(actual, expected):
    return type(actual) is dict and actual.keys() == expected.keys() and all(
        type(actual[key]) is type(value) and actual[key] == value
        for key, value in expected.items()
    )


def validate_fixture_observations(observation):
    """Check rehearsal data only. A matching record confers no run authority."""
    if type(observation) is not dict or observation.keys() != {
        "scope", "identity", "before", "installed", "after", "cleanup",
    } or observation["scope"] != "OFFLINE_FIXTURE":
        raise ValueError("Invalid fixture observation.")

    no_test_policy = {
        "profile": "ABSENT",
        "forced_preference": False,
        "approval_constraint": "ABSENT",
        "conflicting_thread": "APPLIED_ON_REQUEST",
    }
    cleanup = {
        "fence_canaries_denied": True,
        "owned_process_groups_absent": True,
        "temporary_profiles_removed": True,
        "credentials_absent": True,
        "inference_requests": 0,
    }
    identity = {
        "app_server_sha256": APP_SERVER_SHA256,
        "profile_sha256": hashlib.sha256(profile_bytes()).hexdigest(),
    }
    if not exact_fields(observation["identity"], identity):
        raise ValueError("Fixture identity did not match.")
    if not exact_fields(observation["before"], no_test_policy):
        raise ValueError("Fixture baseline did not match.")
    if not exact_fields(observation["after"], no_test_policy):
        raise ValueError("Fixture rollback did not match.")
    if not exact_fields(observation["cleanup"], cleanup):
        raise ValueError("Fixture cleanup did not match.")

    installed = observation["installed"]
    if type(installed) is not dict or installed.get("conflicting_thread") not in (
        "REJECTED_BY_MANAGED_POLICY", "CONSTRAINED_TO_NEVER",
    ) or not exact_fields(installed, {
        "profile": "MATCHED",
        "forced_preference": True,
        "approval_constraint": "NEVER_ONLY",
        "compliant_thread": "APPLIED_NEVER",
        "conflicting_thread": installed["conflicting_thread"],
    }):
        raise ValueError("Forced policy enforcement did not match.")
    return {"status": "FIXTURE_MATCH", "live_launch_permitted": False}


if __name__ == "__main__":
    if sys.argv[1:] != ["--emit-profile"]:
        raise SystemExit("Use --emit-profile to emit the fixed, unsigned test fixture.")
    sys.stdout.buffer.write(profile_bytes())
