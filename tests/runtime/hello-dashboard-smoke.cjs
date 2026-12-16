// Run via codex-heavy with pinned Node after building all three bundles.
// Only this unpackaged harness substitutes answers to the two scripted dialogs.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, readFileSync, writeFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');

const phases = ['complete', 'restore-and-stop', 'restore-stopped'];
if (!process.versions.electron) {
  assert.equal(process.platform, 'darwin');
  assert.equal(process.versions.node, '24.18.0');
  const dir = mkdtempSync(join(tmpdir(), 'dosai-hello-qa-'));
  const token = randomUUID();
  try {
    writeFileSync(join(dir, '.qa'), token, { flag: 'wx', mode: 0o600 });
    for (const phase of phases) {
      const child = spawnSync(require('electron'), [__filename], {
        timeout: 25000, killSignal: 'SIGKILL', encoding: 'utf8',
        env: { HOME: dir, PATH: '/usr/bin:/bin', TMPDIR: tmpdir(), DOSAI_QA: token, DOSAI_PHASE: phase },
      });
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stderr.slice(-2000));
      assert.ok(child.stdout.includes('PASS ' + phase), child.stderr.slice(-1000));
      console.log('PASS', phase);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else {
  const { app, dialog } = require('electron');
  const { HOME: dir, DOSAI_PHASE: phase, DOSAI_QA: token } = process.env;
  assert.ok(!app.isPackaged && phases.includes(phase) && token);
  assert.equal(readFileSync(join(dir, '.qa'), 'utf8'), token);
  app.setPath('userData', dir);
  app.setPath('sessionData', dir);
  // Exercise the production dosai:// allowlist, never the Vite dev server.
  // This tests the built bundles only. It provides no signing or packaging proof.
  Object.defineProperty(app, 'isPackaged', { value: true });
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
  const approvals = [];
  dialog.showMessageBox = async (_parent, options) => {
    assert.equal(options.title, 'DOSAI · Hello! offline review');
    assert.equal(options.defaultId, 0);
    assert.equal(options.cancelId, 0);
    approvals.push(options.buttons[1]);
    return { response: 1 };
  };
  app.once('browser-window-created', (_, win) => {
    win.webContents.once('did-finish-load', () => {
      verify(win).then(() => {
        console.log('PASS', phase);
        app.quit();
      }, error => { console.error(error); app.exit(1); });
    });
  });
  require('../../dist/main/index.cjs');

  async function verify(win) {
    assert.equal(app.getPath('userData'), dir);
    assert.equal(win.webContents.getURL(), 'dosai://app/');
    assert.equal(win.webContents.getLastWebPreferences().sandbox, true);
    assert.equal(win.webContents.getLastWebPreferences().contextIsolation, true);
    const read = script => win.webContents.executeJavaScript(script);
    assert.equal(await read('typeof require + "/" + typeof process'), 'undefined/undefined');
    const panel = 'document.querySelector(".hello-panel")';
    async function waitFor(needle) {
      let text;
      for (let attempt = 0; attempt < 120; attempt++) {
        text = await read(panel + '?.innerText');
        if (text?.includes(needle)) return text;
        await delay(50);
      }
      assert.fail('Waiting for ' + needle + ' in ' + text);
    }
    const click = async index => {
      assert.ok(win.isFocused());
      await read(panel + '.querySelectorAll("button")[' + index + '].click()');
    };
    app.focus({ steal: true });
    win.show();
    win.focus();
    const stopped = 'Stopped · Report saved';
    const ready = 'Recommendation saved';
    const previous = await waitFor(phase === 'complete' ? 'Ready to rehearse' :
      phase === 'restore-and-stop' ? ready : stopped);
    assert.match(previous, /No model calls/);
    assert.match(await read('document.querySelector(".hello-m1").innerText'), /Send Hello! to M1/);
    assert.equal(await read('window.dosai.helloReview.getM1().then(view => view.status)'), 'idle');
    assert.deepEqual(approvals, []);
    assert.ok(await read(panel + '.scrollWidth <= ' + panel + '.clientWidth'));
    if (phase !== 'complete') assert.match(previous, /2 findings/);
    if (phase === 'restore-stopped') {
      await delay(1700);
      assert.equal(await read(panel + '.innerText'), previous);
      assert.doesNotMatch(previous, /Add regression tests/);
      assert.deepEqual(approvals, []);
      return;
    }
    if (phase === 'restore-and-stop') assert.match(previous, /preserve valid Unicode/);
    await click(0);
    await waitFor('Assigning the review');
    await waitFor('Checking sample labels');
    assert.match(await waitFor('Preparing recommendation'), /2 findings/);
    assert.deepEqual(approvals, ['Approve lead', 'Approve reviewer']);
    if (phase === 'complete') {
      const result = await waitFor(ready);
      assert.match(result, /preserve valid Unicode/);
      assert.match(result, /stay within the limit/);
    } else {
      await click(1);
      assert.match(await waitFor(stopped), /2 findings/);
    }
  }
}
