// Run via codex-heavy with pinned Node after building all three bundles.
// Only this unpackaged harness substitutes answers to the two scripted dialogs.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, readFileSync, writeFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { tmpdir } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');

const phases = ['workspace-preview', 'workspace-preview-restore', 'complete', 'restore-and-stop', 'restore-stopped',
  'm1-report', 'm1-completion-restore', 'm1-stop', 'm1-restore', 'm1-unknown', 'm1-unknown-restore'];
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
    if (phase.startsWith('m1-')) {
      assert.ok(['DOSAI · Pair M1', 'DOSAI · Hello! M1 transfer'].includes(options.title));
    } else assert.equal(options.title, 'DOSAI · Hello! offline review');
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
    const panel = `document.querySelector('section[aria-labelledby="hello-title"]')`;
    const workspace = 'document.querySelector(".workspace-overview")';
    const inbox = workspace + '.querySelector(".workspace-inbox")';
    const reviewer = workspace + '.querySelector(".workspace-mac[data-station=gemma-reviewer]")';
    async function waitFor(needle, element = panel) {
      let text;
      for (let attempt = 0; attempt < 120; attempt++) {
        text = await read(element + '?.innerText');
        if (text?.includes(needle)) return text;
        await delay(50);
      }
      assert.fail('Waiting for ' + needle + ' in ' + text);
    }
    async function clickFocused(label, script) {
      // A DOM click cannot activate a macOS window like a native click can.
      // Wait for the app's own window to show, then activate it before input.
      for (let attempt = 0; attempt < 40 && !win.isVisible(); attempt++) await delay(25);
      assert.ok(win.isVisible(), 'DOSAI window did not show before ' + label);
      const needsActivation = !win.isFocused();
      if (needsActivation) {
        app.focus({ steal: true });
        win.focus();
        for (let attempt = 0; attempt < 40 && !win.isFocused(); attempt++) await delay(25);
      }
      assert.ok(win.isFocused(), 'DOSAI window was not focused before ' + label);
      if (needsActivation) console.log('QA reactivated DOSAI before ' + label);
      await read(script);
    }
    const click = index => clickFocused('Hello action ' + index,
      panel + '.querySelectorAll("button")[' + index + '].click()');
    if (phase.startsWith('workspace-preview')) {
      const preview = 'document.querySelector(".spatial-preview")';
      const all = ['local-lead', 'gemma-reviewer', 'researcher', 'designer', 'planner'];
      const hasLayout = async (count) => {
        for (let attempt = 0; attempt < 80; attempt++) {
          const ids = await read('[...' + preview + '.querySelectorAll("[data-area]")].map(row => row.dataset.area)');
          const settled = await read(preview + '.querySelector("canvas")?.dataset.motion === "settled"');
          if (ids.length === count && settled) {
            assert.deepEqual(ids, all.slice(0, count));
            assert.equal(await read(preview + '.dataset.layout'), String(count));
            return;
          }
          await delay(30);
        }
        assert.fail('Workspace preset did not settle at ' + count + ' areas');
      };
      const revisions = () => {
        const db = new DatabaseSync(join(dir, 'workspace-preview', 'roster.sqlite'), { readOnly: true });
        try { return db.prepare('SELECT count(*) AS total FROM checkpoints').get().total; }
        finally { db.close(); }
      };
      async function pressPreview(label, selector) {
        await clickFocused(label, '(() => { const button = document.querySelector(' + JSON.stringify(selector) +
          '); button.focus(); button.click(); })()');
      }

      await pressPreview('open workspace preview', '.preview-trigger');
      if (phase.endsWith('restore')) {
        await hasLayout(5);
        assert.equal(revisions(), 5);
        assert.deepEqual(await read('window.dosai.workspacePreview.getSnapshot()'),
          JSON.parse(readFileSync(join(dir, 'saved-preview'), 'utf8')));
        console.log('Five-area preset restored with the original roster and five saved revisions.');
        await pressPreview('reset demo layout', '.preview-reset');
        await hasLayout(2);
        assert.equal(revisions(), 6);
      } else {
        await hasLayout(2);
        await read(`(() => {
          const canvas = document.querySelector('.preview-canvas');
          window.previewGrowths = 0;
          new MutationObserver(() => {
            if (canvas.dataset.motion === 'growing') window.previewGrowths++;
          }).observe(canvas, { attributes: true, attributeFilter: ['data-motion'] });
        })()`);
        for (const count of [3, 4, 5]) {
          await pressPreview('add demo agent', '.preview-join');
          await hasLayout(count);
          assert.ok(await read('document.activeElement.matches(".preview-join")'));
          assert.ok(await read(preview + '.querySelector("[data-area=local-lead] button").getAttribute("aria-pressed") === "true"'));
        }
        const reducedMotion = await read('matchMedia("(prefers-reduced-motion: reduce)").matches');
        assert.equal(await read('window.previewGrowths'), reducedMotion ? 0 : 3);
        assert.equal(revisions(), 3);
        await read('window.dosai.workspacePreview.join("researcher")');
        assert.equal(revisions(), 3);
        assert.ok(await read('window.dosai.workspacePreview.join("unexpected").then(() => false, () => true)'));
        await pressPreview('select Research study', '[data-area=researcher] button');
        await pressPreview('disconnect Research study', '.preview-presence');
        await waitFor('Demo disconnected', 'document.querySelector("[data-area=researcher]")');
        await hasLayout(5);
        await pressPreview('reconnect Research study', '.preview-presence');
        await waitFor('Demo connected', 'document.querySelector("[data-area=researcher]")');
        await hasLayout(5);
        await read('window.dosai.workspacePreview.setConnected("researcher", true)');
        assert.equal(revisions(), 5);
        assert.equal(await read('window.previewGrowths'), reducedMotion ? 0 : 3);
        assert.ok(await read(preview + '.querySelector("[data-area=researcher] button").getAttribute("aria-pressed") === "true"'));
        console.log(reducedMotion ? 'All four presets used the reduced-motion path.' : 'Three animated joins completed with the original area IDs.');
        console.log('Reconnect kept five areas and repeat requests did not create revisions.');
        writeFileSync(join(dir, 'saved-preview'), JSON.stringify(await read('window.dosai.workspacePreview.getSnapshot()')),
          { flag: 'wx', mode: 0o600 });
      }
      await pressPreview('close workspace preview', '.preview-close');
      assert.ok(await read('!document.querySelector(".spatial-preview").open'));
      assert.deepEqual(approvals, []);
      return;
    }
    if (phase === 'complete') {
      await waitFor('You’re all caught up', inbox);
      await waitFor('Local journal available', workspace);
      await waitFor('M1 unchecked', reviewer);
      assert.ok(await read(workspace + '.querySelector(".workspace-studio img").decode().then(() => true)'));
      assert.ok(await read(workspace + '.scrollWidth <= ' + workspace + '.clientWidth'));
      assert.deepEqual(await read('[...' + workspace + '.querySelectorAll(".workspace-station")]' +
        '.map(button => button.getAttribute("aria-controls"))'), ['mac-local-lead', 'mac-gemma-reviewer']);
      await read(workspace + '.querySelector(".workspace-station").click()');
      assert.equal(await read('document.activeElement.id'), 'mac-local-lead');
      assert.equal(win.webContents.getURL(), 'dosai://app/');
      await read('document.activeElement.blur(); document.querySelector(".workspace").scrollTo(0, 0)');
      assert.ok(await read(inbox + '.querySelector(".workspace-practice-controls button").textContent === "Run review"'));
    }
    if (phase.startsWith('m1-')) {
      // The unpackaged test process is the inert operator. No network or worker.
      const { openM1Store } = await import('../../src/main/hello-review/m1-store.mjs');
      const { parseModelReply } = await import('../../src/main/hello-review/m1-contract.mjs');
      const m1 = 'document.querySelector(".hello-m1")';
      async function see(needle) {
        for (let i = 0; i < 100; i++) {
          if ((await read(m1 + '?.textContent'))?.includes(needle)) return;
          await delay(50);
        }
        assert.fail('Missing dashboard state ' + needle);
      }
      async function press(label) {
        await clickFocused(label, '[...' + m1 + '.querySelectorAll("button")].find(b => !b.disabled && b.innerText === ' +
          JSON.stringify(label) + ').click()');
      }
      const deliveryId = () => read(m1 + '.querySelector("[data-lead-delivery]")?.dataset.leadDelivery ?? null');
      const drawer = 'document.getElementById("team-drawer")';
      const teamReviewer = drawer + '.querySelector("[data-station=gemma-reviewer]")';
      async function openTeam() {
        await read('document.querySelector(".team-trigger").click()');
        assert.ok(await read(drawer + '.matches(":popover-open")'));
      }
      const activity = () => read('[...' + teamReviewer + '.querySelectorAll("[data-activity-id]")]' +
        '.map(row => [row.dataset.activityId, row.textContent])');
      const deliveryCount = () => {
        const db = new DatabaseSync(join(dir, 'hello-m1', 'lead-completions.sqlite'), {
          readOnly: true, allowExtension: false, timeout: 150,
        });
        try { return db.prepare('SELECT count(*) AS n FROM checkpoints').get().n; }
        finally { db.close(); }
      };
      if (phase.endsWith('-restore')) {
        if (phase === 'm1-completion-restore') {
          await see('Local lead received report');
          await waitFor('Report received', reviewer);
          assert.equal(await deliveryId(), readFileSync(join(dir, 'lead-delivery'), 'utf8'));
          await openTeam();
          await waitFor('Hello! report saved', teamReviewer);
          assert.deepEqual(await activity(), JSON.parse(readFileSync(join(dir, 'team-activity'), 'utf8')));
        } else {
          await see(phase === 'm1-restore' ? 'Intake stopped' : 'Outcome unknown');
          assert.equal(await deliveryId(), null);
        }
        assert.equal(deliveryCount(), 1);
        assert.deepEqual(approvals, []);
        assert.ok(await read(m1 + '.scrollWidth <= ' + m1 + '.clientWidth'));
        return;
      }
      if (phase === 'm1-stop') await see('Local lead received report');
      else if (phase === 'm1-unknown') await see('Intake stopped');
      else await see('Double-click DOSAI-Link');
      const store = openM1Store(join(dir, 'hello-m1'));
      try {
        const id = store.arm('standby');
        await see('M4 ready');
        await waitFor('Awaiting pairing', reviewer);
        assert.ok(!(await read(m1 + '.innerText')).includes('s remaining'));
        assert.deepEqual(approvals, []);
        await press('Connect M1');
        await see('Checking M1 identity');
        const link = store.offer(id);
        await see('M1 connected');
        await waitFor('Review the Hello! transfer', inbox);
        await press('Send Hello! to M1');
        await see('Transfer approved');
        if (phase === 'm1-report') await openTeam();
        const assignment = store.claim(link);
        link.close();
        const { assignmentSha256, assignmentId, planSha256 } = assignment;
        store.progress(link, assignmentSha256, 'delivered');
        await see('Double-click DOSAI-Reviewer');
        await waitFor('Open DOSAI-Reviewer on the M1', inbox);
        store.progress(link, assignmentSha256, 'requested');
        await see('Approval requested');
        await waitFor('Review Hello! on the M1', inbox);
        if (phase === 'm1-report') await waitFor('M1 approval requested', teamReviewer);
        assert.deepEqual(await read('[...' + inbox + '.querySelectorAll("[data-inbox-item=hello-m1] button")]' +
          '.map(button => button.getAttribute("aria-controls"))'), ['m1-heading']);
        await see(assignmentSha256);
        store.progress(link, assignmentSha256, 'approved');
        await see('M1 approved · Waiting');
        await waitFor('Waiting for a report', reviewer);
        assert.equal(await read(inbox + '.querySelector("[data-inbox-item=hello-m1]")'), null);
        const bytes = Buffer.from('{"status":"findings","examples":[{"label":"AAA","limit":2}]}');
        const receipt = { assignmentId, assignmentSha256, planSha256, report: parseModelReply(assignment, bytes),
          status: 'COMPLETED', modelLaunchAttempted: true, workerIO: { stdoutBytes: bytes.length, stderrBytes: 0 } };
        if (phase === 'm1-report') {
          store.accept(link, receipt);
          await see('Local lead received report');
          await waitFor('Report received', reviewer);
          await see('stay within the limit');
          const id = await deliveryId();
          assert.match(id, /^[a-f0-9]{64}$/);
          assert.equal(deliveryCount(), 1);
          await waitFor('Hello! report saved', teamReviewer);
          const rows = await activity();
          assert.deepEqual(rows.map(([, label]) => label), [
            'Hello! report saved', 'M1 approval recorded', 'M1 approval requested',
            'Assignment delivered', 'Relay claimed assignment', 'Transfer approved',
          ]);
          assert.equal(new Set(rows.map(([id]) => id)).size, rows.length);
          // Re-establish a synthetic pairing without transferring another assignment.
          const reconnect = store.arm('standby');
          store.request(reconnect);
          const reconnected = store.offer(reconnect);
          try {
            await see('M1 connected');
            await waitFor('Ready for transfer review', reviewer);
            assert.deepEqual(await activity(), rows);
            assert.equal(deliveryCount(), 1);
          } finally { reconnected.close(); }
          await waitFor('Report received', reviewer);
          assert.deepEqual(await activity(), rows);
          writeFileSync(join(dir, 'team-activity'), JSON.stringify(rows), { flag: 'wx', mode: 0o600 });
          writeFileSync(join(dir, 'lead-delivery'), id, { flag: 'wx', mode: 0o600 });
        } else if (phase === 'm1-unknown') {
          store.hold(link.id); // lost relay before a validated result
          await see('Outcome unknown');
          await waitFor('Check the M1 reviewer', inbox);
          assert.equal(await deliveryId(), null);
          assert.throws(() => store.accept(link, receipt));
        } else {
          await press('Stop M1 review');
          await see('Intake stopped');
          await waitFor('Intake stopped', reviewer);
          assert.throws(() => store.accept(link, receipt));
        }
        assert.deepEqual(approvals, ['Pair M1', 'Send to M1']);
      } finally { store.close(); }
      return;
    }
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
    async function checkAdvice() {
      assert.ok(await read(panel + ' .querySelector(".practice-advice summary") !== null'));
      await read(panel + '.querySelector(".practice-advice summary").click()');
      const advice = await waitFor('preserve valid Unicode');
      assert.match(advice, /stay within the limit/);
    }
    if (phase === 'restore-and-stop') await checkAdvice();
    const verifyCards = async (stage, checks, findings) => {
      assert.equal(await read(panel + '.dataset.phase'), stage);
      assert.equal(await read(panel + '.querySelectorAll(".practice-steps .done").length'), checks);
      assert.equal(await read(panel + '.querySelectorAll(".practice-results li").length'), findings);
      assert.equal(await read(panel + '.querySelectorAll(".practice-art").length'), 1);
    };
    if (phase === 'complete') await verifyCards('idle', 0, 0);
    else await verifyCards('complete', 4, 2);
    await click(0);
    await waitFor('Assigning the review');
    await verifyCards('assigning', 1, 0);
    await waitFor('Checking sample labels');
    await verifyCards('reviewing', 2, 0);
    assert.match(await waitFor('Preparing recommendation'), /2 findings/);
    await verifyCards('synthesizing', 3, 2);
    assert.deepEqual(approvals, ['Approve lead', 'Approve reviewer']);
    if (phase === 'complete') {
      const result = await waitFor(ready);
      await verifyCards('complete', 4, 2);
      assert.match(result, /The dots don’t fit/);
      assert.match(result, /An emoji breaks apart/);
      await checkAdvice();
    } else {
      await click(1);
      assert.match(await waitFor(stopped), /2 findings/);
      await verifyCards('stopped', 3, 2);
    }
  }
}
