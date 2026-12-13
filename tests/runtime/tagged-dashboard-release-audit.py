from contextlib import closing
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time


ROOT = Path(__file__).resolve().parents[2]
if not __debug__ or len(sys.argv) != 2:
    raise RuntimeError("Run the audit with assertions enabled and one tagged QA bundle path.")
BUNDLE = Path(sys.argv[1]).resolve(strict=True)
EXECUTABLE = BUNDLE / "Contents" / "MacOS" / "Electron"
ARCHIVE_DIGEST = subprocess.check_output(
    ["node", str(ROOT / "scripts/package-tagged-dashboard-qa.mjs"), "--verify", str(BUNDLE)],
    cwd=ROOT, text=True, timeout=30,
).strip()
DECLINED = "DOSAI tagged fixture declined with empty journals."
LATE_READBACK = "DOSAI tagged fixture delivered its delayed readback."
RESTORED = "DOSAI tagged fixture restored the stopped dashboard."
HANDOFF_ID = "DM-0DE47F5A510C4A9FB5E1D5F5A34637A8"
EXPECTED = {"handoff_id": HANDOFF_ID, "batches": 2, "rows": 6, "unique_ids": 5, "duplicates": ["F-202"]}


def read_head(path):
    if not path.exists():
        return None
    try:
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)) as store:
            row = store.execute("SELECT revision, snapshot FROM checkpoints ORDER BY revision DESC LIMIT 1").fetchone()
    except sqlite3.OperationalError as error:
        if "no such table: checkpoints" in str(error):
            return None
        raise
    return (row[0], json.loads(row[1])) if row else None


def cleanup(process, marker):
    if process.poll() is None:
        for mode in (signal.SIGTERM, signal.SIGKILL):
            processes = subprocess.check_output(["/bin/ps", "-axo", "pid=,command="], text=True, timeout=3)
            for line in processes.splitlines():
                pid, _, argv = line.strip().partition(" ")
                if argv.strip().startswith(f"{EXECUTABLE} ") and marker in argv.split():
                    try:
                        os.kill(int(pid), mode)
                    except ProcessLookupError:
                        pass
            try:
                process.wait(timeout=3)
                return
            except subprocess.TimeoutExpired:
                pass
        process.kill()
        process.wait(timeout=3)


with tempfile.TemporaryDirectory(prefix="dosai-tagged-native.", dir="/private/tmp") as temporary:
    home = Path(temporary)
    (home / "tmp").mkdir(mode=0o700)
    root = home / "profile"
    env = {"HOME": str(home), "CFFIXED_USER_HOME": str(home), "TMPDIR": str(home / "tmp")}
    marker = "--dosai-qa-scope=" + home.name

    def snapshot():
        return (read_head(root / "rehearsal.sqlite"), read_head(root / "fixture.sqlite"))

    def run(phase, inspect):
        log = home / (phase + ".log")
        log.touch(mode=0o600)
        command = ["/usr/bin/open", "-n", "-W", "-a", str(BUNDLE), "--stdout", str(log),
                   "--stderr", str(log)]
        for key, value in env.items():
            command.extend(["--env", key + "=" + value])
        command.extend(["--args", marker])
        with subprocess.Popen(command, cwd=ROOT) as process:
            print(f"{phase}: app launched in disposable profile.", flush=True)
            deadline = time.monotonic() + 150
            try:
                while process.poll() is None and time.monotonic() < deadline:
                    inspect(log.read_text(errors="replace"))
                    time.sleep(0.15)
                if process.poll() is None:
                    raise TimeoutError(f"{phase}: app was left open.")
                if process.returncode != 0:
                    print(log.read_text(errors="replace")[-2400:], flush=True)
                    raise RuntimeError(f"{phase}: app exited with status {process.returncode}")
                inspect(log.read_text(errors="replace"))
                return log.read_text(errors="replace")
            finally:
                cleanup(process, marker)

    stopped = None
    declined_seen = False
    late_seen = False

    def inspect_first(log):
        global stopped, declined_seen, late_seen
        latest = snapshot()
        entry, fixture = latest
        if DECLINED in log and not declined_seen:
            declined_seen = True
            print("PASS: Native Cancel left both journals empty.", flush=True)
        if entry and entry[1]["status"] == "stopped" and stopped is None:
            assert declined_seen, "Verify native Cancel before Start"
            assert LATE_READBACK not in log, "Stop must be observed before the late reply"
            assert fixture is not None
            assert entry[1]["pending"]["kind"] == "follow"
            assert [r["kind"] for r in entry[1]["receipts"]] == ["assign", "audit", "write", "read"]
            assert entry[1]["approvalCount"] == 1
            assert len(fixture[1]["sheets"]) == 1
            stopped = latest
            print("Stop saved four receipts before the late readback.", flush=True)
        if LATE_READBACK in log and not late_seen:
            assert stopped is not None and latest == stopped
            late_seen = True
            print("PASS: Valid delayed readback returned after Stop; both journals are identical.", flush=True)

    print("Click Run rehearsal and Cancel. Run again, Start, and click Stop when the result appears.", flush=True)
    print("Quit after the guard observes the delayed readback. On relaunch check the result, then quit again.", flush=True)
    run("first launch", inspect_first)
    assert declined_seen and stopped and late_seen and snapshot() == stopped

    def inspect_relaunch(log):
        assert LATE_READBACK not in log
        assert snapshot() == stopped

    assert RESTORED in run("relaunch", inspect_relaunch), "Stopped dashboard did not render after relaunch"
    relay, fixture = stopped
    tagged = next(item for item in fixture[1]["operations"] if item["ticket"]["kind"] == "audit")
    assert tagged["ticket"]["handoffId"] == HANDOFF_ID and tagged["value"] == EXPECTED
    print(json.dumps({
        "asarSha256": ARCHIVE_DIGEST,
        "cancelLeftJournalsEmpty": declined_seen,
        "handoffId": tagged["ticket"]["handoffId"],
        "status": relay[1]["status"],
        "approvalCount": relay[1]["approvalCount"],
        "receipts": [receipt["kind"] for receipt in relay[1]["receipts"]],
        "result": tagged["value"],
        "lateReadbackObserved": late_seen,
        "unchangedAfterRelaunch": True,
    }, sort_keys=True), flush=True)
    print("PASS: The stopped result and audit receipts survived relaunch without new work.", flush=True)
