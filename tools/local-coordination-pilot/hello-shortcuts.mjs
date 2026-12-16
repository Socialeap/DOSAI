// Preparation only. Render two immutable Finder shortcuts from a verified
// source archive. Neither the app nor the remote mailbox can launch them.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const hash = data => createHash('sha256').update(data).digest('hex');
const runtime = 'ee6fb0e015284d83a91e8ec5213f43a157f8a392b58555301682892ba928c04a';
const tools = 'tools/local-coordination-pilot';
export const companionFiles = Object.freeze([
  'src/contracts/gemma-assignment.ts', 'src/contracts/strict-json.ts', 'src/contracts/review-session.ts',
  'src/main/review/gemma-assignment-store.ts', 'src/main/review/gemma-assignment.ts',
  'src/main/review/gemma-fixture-store.ts', 'src/main/review/report-intake.ts',
  'src/main/tagged-handoff/relay-journal.mjs',
  ...['hello-review', 'hello-review-task', 'm1-contract', 'm1-store'].map(name => 'src/main/hello-review/' + name + '.mjs'),
  ...['gemma-dashboard-relay', 'gemma-assignment-sync', 'gemma-review-preflight', 'run-local-gemma-review',
    'hello-m1-relay', 'hello-m1-worker', 'hello-pairing', 'hello-shortcuts', 'pair-gemma-dashboard']
    .map(name => tools + '/' + name + '.mjs'),
  tools + '/gemma-review-approval.swift',
]);

function check(ok) { if (!ok) throw new Error('Invalid Hello! shortcut pin.'); }
function pin(value) { check(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)); return value; }
function m1(path) { check(typeof path === 'string' && /^\/private\/tmp\/dosai-gemma-pilot\.[a-zA-Z0-9]{8}$/.test(path)); }

const header = `#!/bin/zsh -f
set -eu
set -o pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
hold() { print -u2 "DOSAI paused. Check the dashboard and local preparation."; exit 1; }
`;
const local = `[[ -t 0 && -t 1 && -z \${SSH_CONNECTION-} && -z \${SSH_TTY-} && -z \${NODE_OPTIONS-} && -z \${NODE_PATH-} ]] || hold
`;
function pins(root, manifest) {
  return `p=${root}
[[ $(stat -f %u /dev/console) == $UID && -x "$HOME/.local/bin/codex-heavy" ]] || hold
[[ -d "$p" && ! -L "$p" && $(stat -f '%u:%Lp' "$p") == "$UID:700" ]] || hold
cd "$p/source"
[[ $(pwd -P) == "$p/source" && ! -L ../node-24.18.0 ]] || hold
[[ $(shasum -a 256 ../node-24.18.0 | awk '{print $1}') == ${runtime} ]] || hold
[[ $(shasum -a 256 ${companionFiles.join(' ')} | shasum -a 256 | awk '{print $1}') == ${pin(manifest)} ]] || hold
cd "$p"
`;
}
const hardware = `[[ $(sysctl -n hw.model) == Macmini9,1 ]] || hold
for file in attempt-used result.json assignment.json relay-ended relay-result-ready hello-started; do
  [[ ! -e $file && ! -L $file ]] || hold
done
`;
export function probeScript(stage, manifest, reviewerHash) {
  m1(stage);
  return header + pins(stage, manifest) + hardware + `[[ $(shasum -a 256 DOSAI-Reviewer.command | awk '{print $1}') == ${pin(reviewerHash)} ]] || hold
for file in relay-active relay-assignment.json; do [[ ! -e $file && ! -L $file ]] || hold; done
if pgrep -x llama-completion >/dev/null; then hold; else [[ $? == 1 ]] || hold; fi
freepct=$(/usr/bin/memory_pressure -Q | awk '/System-wide memory free percentage:/ {gsub(/%/,"",$NF);print $NF}')
level=$(sysctl -n kern.memorystatus_vm_pressure_level)
[[ $freepct == <-> && $level == 1 ]] && ((freepct >= 70 && freepct <= 100)) || exit 75
print DOSAI_READY
`;
}

export function createHelloShortcuts(source, operator, stage, appHash) {
  m1(stage);
  check(typeof operator === 'string' && /^\/private\/tmp\/dosai-hello-operator\.[a-zA-Z0-9]{8}$/.test(operator));
  const manifest = hash(companionFiles.map(file => hash(readFileSync(join(source, file))) + '  ' + file + '\n').join(''));
  const gate = '"$HOME/.local/bin/codex-heavy" "$p/node-24.18.0" "$p/source/' + tools + '/';
  const reviewer = header + local + pins(stage, manifest) + hardware + `[[ -f relay-active && ! -L relay-active && -f relay-assignment.json && ! -L relay-assignment.json ]] || hold
[[ $(stat -f %z relay-active) == 64 ]] || hold
digest=$(cat relay-active)
[[ \${#digest} == 64 && "$digest" != *[^0-9a-f]* ]] || hold
mkdir -m 700 hello-started
if ! ${gate}run-local-gemma-review.mjs" --one-native-approved-hello-relay "$p/llama-b13171-bin-macos-arm64.tar.gz"; then
  [[ -e relay-result-ready ]] || mkdir -m 700 "hello-failed-$digest"
  hold
fi
`;
  const link = header + local + pins(operator, manifest) + `app="$HOME/Applications/DOSAI.app"
codesign --verify --deep --strict "$app" || hold
[[ $(shasum -a 256 "$app/Contents/Resources/app.asar" | awk '{print $1}') == ${pin(appHash)} ]] || hold
mkdir -m 700 link-started
print "Leave this window open. Choose Connect M1 in DOSAI when ready."
exec ${gate}pair-gemma-dashboard.mjs" --arm-hello ${stage} ${manifest} ${hash(reviewer)}
`;
  return { link, reviewer, manifest };
}

// Emit into a new private local directory only. Separate reviewed staging
// must verify these hashes at both destinations before exposing Finder aliases.
export function prepareShortcuts(source, output, operator, stage, appHash) {
  const { link, reviewer, manifest } = createHelloShortcuts(source, operator, stage, appHash);
  mkdirSync(output, { mode: 0o700 });
  const options = { flag: 'wx', mode: 0o500 };
  writeFileSync(join(output, 'DOSAI-Link.command'), link, options);
  writeFileSync(join(output, 'DOSAI-Reviewer.command'), reviewer, options);
  return { manifest, linkSha256: hash(link), reviewerSha256: hash(reviewer) };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  check(args.length === 4 && process.versions.node === '24.18.0');
  console.log(JSON.stringify(prepareShortcuts(resolve(import.meta.dirname, '../..'), ...args)));
}
