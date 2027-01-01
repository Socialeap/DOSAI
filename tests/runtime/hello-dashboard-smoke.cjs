// Run via codex-heavy with pinned Node after building all three bundles.
// Only this unpackaged harness substitutes answers to the two scripted dialogs.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } = require('node:fs');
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
  let answerJoin;
  const joinPrompts = [];
  dialog.showMessageBox = async (_parent, options) => {
    if (phase.startsWith('workspace-preview')) {
      assert.equal(options.title, 'DOSAI · Team join');
      assert.deepEqual(options.buttons, ['Cancel', 'Approve join']);
      assert.equal(options.defaultId, 0);
      assert.equal(options.cancelId, 0);
      assert.equal(answerJoin, undefined);
      joinPrompts.push(options.message);
      const response = await new Promise(resolve => { answerJoin = resolve; });
      answerJoin = undefined;
      return { response };
    }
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
    async function checkHomeStation(id, attention, target) {
      const button = workspace + '.querySelector(".workspace-station[data-station=' + id + ']")';
      await waitFor(attention, button);
      assert.equal(await read(button + '.dataset.attention'), 'true');
      assert.equal(await read(button + '.getAttribute("aria-controls")'), target);
      const priorApprovals = [...approvals];
      await read(button + '.click()');
      assert.equal(await read('document.activeElement.id'), target);
      assert.equal(win.webContents.getURL(), 'dosai://app/');
      assert.deepEqual(approvals, priorApprovals);
      console.log(id + ': 1 activation from the main workspace to ' + target + '; no approval opened.');
    }
    async function checkWorkArea(id, status, label, target, result) {
      const dialog = 'document.querySelector(".spatial-preview")';
      const card = dialog + '.querySelector("[data-area-task=' + id + ']")';
      await clickFocused('open 3D workspace', 'document.querySelector(".preview-trigger").click()');
      await waitFor('Work areas', dialog);
      await read(dialog + '.querySelector("[data-area=' + id + '] button").click()');
      await waitFor(status, card);
      if (result) await waitFor(result, card);
      const button = card + '.querySelector("button")';
      assert.equal(await read(button + '.getAttribute("aria-controls")'), target);
      assert.ok((await read(button + '.innerText')).startsWith(label));
      const priorApprovals = [...approvals];
      await read(button + '.click()');
      assert.equal(await read(dialog + '.open'), false);
      assert.equal(await read('document.activeElement.id'), target);
      assert.equal(win.webContents.getURL(), 'dosai://app/');
      assert.deepEqual(approvals, priorApprovals);
      console.log(id + ': 1 activation from the selected station to ' + target + '; no approval opened.');
    }
    if (phase.startsWith('workspace-preview')) {
      const preview = 'document.querySelector(".spatial-preview")';
      const team = 'document.querySelector("#team-drawer")';
      const all = ['local-lead', 'gemma-reviewer', 'researcher', 'designer', 'planner'];
      async function until(description, check) {
        for (let attempt = 0; attempt < 90; attempt++) {
          if (await check()) return;
          await delay(30);
        }
        assert.fail('Timed out waiting for ' + description);
      }
      const areas = () => read('[...' + preview + '.querySelectorAll("[data-area]")].map(row => row.dataset.area)');
      async function hasLayout(count) {
        await until(count + '-area layout', async () =>
          (await areas()).length === count && await read(preview + '.querySelector("canvas")?.dataset.motion === "settled"'));
        assert.deepEqual(await areas(), all.slice(0, count));
        assert.equal(await read(preview + '.dataset.layout'), String(count));
      }
      function revisions() {
        const db = new DatabaseSync(join(dir, 'team-roster', 'roster.sqlite'), { readOnly: true });
        try { return db.prepare('SELECT count(*) AS total FROM checkpoints').get().total; }
        finally { db.close(); }
      }
      const snapshot = () => read('window.dosai.teamRoster.getSnapshot()');
      async function press(label, selector) {
        await clickFocused(label, '(() => { const button = document.querySelector(' + JSON.stringify(selector) +
          '); button.focus(); button.click(); })()');
      }
      async function approval(label, selector, role, response, before) {
        await press(label, selector);
        await until('native join sheet', () => answerJoin !== undefined);
        assert.equal(joinPrompts.at(-1), 'Add ' + role + ' to the Team?');
        await before();
        answerJoin(response);
      }
      if (phase.endsWith('restore')) {
        await press('open saved Team roster', '.team-trigger');
        await waitFor('Planning agent', team);
        assert.equal(revisions(), 3);
        assert.deepEqual(await snapshot(), JSON.parse(readFileSync(join(dir, 'saved-team'), 'utf8')));
        await press('close Team', '.team-close');
        await press('open restored 3D workspace', '.preview-trigger');
        await hasLayout(5);
        assert.deepEqual(joinPrompts, []);
        console.log('Approved Team membership restored five work areas without replaying approval.');
      } else {
        // A pre-existing demo roster is inert, even when it lists studio roles.
        mkdirSync(join(dir, 'workspace-preview'), { mode: 0o700 });
        const legacy = join(dir, 'workspace-preview', 'roster.sqlite');
        writeFileSync(legacy, '', { mode: 0o600 });
        const legacyDb = new DatabaseSync(legacy);
        try {
          legacyDb.exec('CREATE TABLE checkpoints (revision INTEGER PRIMARY KEY, snapshot TEXT NOT NULL)');
          legacyDb.prepare('INSERT INTO checkpoints VALUES (?, ?)').run(1, JSON.stringify({
            version: 1, agents: [{ id: 'researcher', connected: true }],
          }));
        } finally { legacyDb.close(); }
        const originalLegacy = readFileSync(legacy);

        await press('open Team', '.team-trigger');
        await waitFor('Review Team join', team);
        assert.equal(revisions(), 0);
        assert.deepEqual((await snapshot()).members, []);
        await approval('review Research agent join', '#team-drawer .team-join', 'Research agent', 0, async () => {
          assert.equal(revisions(), 0);
          assert.equal(await read(team + '.querySelector("[data-station=researcher]")'), null);
        });
        await until('cancelled join to settle', () => read(team + '.querySelector(".team-join").getAttribute("aria-disabled")==="false"'));
        assert.deepEqual((await snapshot()).members, []);
        assert.equal(revisions(), 0);
        await approval('approve Research agent from Team', '#team-drawer .team-join', 'Research agent', 1, async () => {
          assert.deepEqual((await snapshot()).members, []);
          assert.ok(await read('window.dosai.teamRoster.requestJoin("designer").then(() => false, () => true)'));
        });
        await waitFor('Workspace only', team + '.querySelector("[data-station=researcher]")');
        await press('close Team', '.team-close');
        await press('open 3D workspace from Team roster', '.preview-trigger');
        await hasLayout(3);
        await read(`(() => {
          const canvas = document.querySelector('.preview-canvas');
          window.approvedGrowths = 0;
          new MutationObserver(() => {
            if (canvas.dataset.motion === 'growing') window.approvedGrowths++;
          }).observe(canvas, { attributes: true, attributeFilter: ['data-motion'] });
        })()`);
        for (const [i, role] of ['Design agent','Planning agent'].entries()) {
          const previous = i + 3;
          await approval('approve ' + role + ' from the 3D workspace', '.spatial-preview .team-join', role, 1, async () => {
            assert.deepEqual(await areas(), all.slice(0, previous));
            assert.equal(revisions(), previous - 2);
          });
          await hasLayout(previous + 1);
          assert.ok(await read(preview + '.querySelector("[data-area=local-lead] button").getAttribute("aria-pressed") === "true"'));
        }
        const reducedMotion = await read('matchMedia("(prefers-reduced-motion: reduce)").matches');
        assert.equal(await read('window.approvedGrowths'), reducedMotion ? 0 : 2);
        assert.equal(revisions(), 3);
        await read('window.dosai.teamRoster.requestJoin("researcher")');
        assert.ok(await read('window.dosai.teamRoster.requestJoin("unexpected").then(() => false, () => true)'));
        assert.equal(joinPrompts.length, 4);
        assert.equal(revisions(), 3);
        assert.deepEqual(readFileSync(legacy), originalLegacy);
        writeFileSync(join(dir, 'saved-team'), JSON.stringify(await snapshot()), { flag: 'wx', mode: 0o600 });
        console.log('Only approved native joins grew the roster. Cancellation, repeat requests and demo entries added no areas.');
      }
      await press('select the workspace-only Planning table', '.spatial-preview [data-area=planner] button');
      assert.equal(await read(preview + '.querySelector("[data-area-task]")'), null);
      await press('close 3D workspace', '.preview-close');
      assert.ok(await read('!document.querySelector(".spatial-preview").open'));
      await press('open Team after 3D workspace updated', '.team-trigger');
      await waitFor('Planning agent', team);
      assert.deepEqual(await read('[...' + team + '.querySelectorAll("[data-station]")].map(row => row.dataset.station)'), all);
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
      assert.equal(await read(workspace + '.querySelectorAll(".workspace-station[data-attention=false]").length'), 2);
      await read(workspace + '.querySelector(".workspace-station").click()');
      assert.equal(await read('document.activeElement.id'), 'mac-local-lead');
      assert.equal(win.webContents.getURL(), 'dosai://app/');
      await read('document.activeElement.blur(); document.querySelector(".workspace").scrollTo(0, 0)');
      assert.ok(await read(inbox + '.querySelector(".workspace-practice-controls button").textContent === "Run review"'));
      await checkWorkArea('local-lead', 'Visit preferences', 'View task', 'visit-title');
      await checkWorkArea('gemma-reviewer', 'M1 unchecked', 'View task', 'm1-heading');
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
      const leadAction = target => drawer + '.querySelector("[data-station=local-lead] button[aria-controls=' + target + ']")';
      const reportAction = leadAction('hello-lead-report');
      const previousAction = leadAction('hello-previous-report');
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
      async function openSavedHelloReport(previous = false) {
        if (!(await read(drawer + '.matches(":popover-open")'))) await openTeam();
        const action = previous ? previousAction : reportAction;
        assert.equal(await read(action + '?.textContent'), previous ? 'Previous Hello! report' : 'View Hello! report');
        const approvalsBefore = approvals.slice();
        await read(action + '.click()');
        assert.equal(await read('document.activeElement?.id'), previous ? 'hello-previous-report' : 'hello-lead-report');
        assert.equal(await read(drawer + '.matches(":popover-open")'), false);
        const examples = await read(`Array.from(${m1}.querySelectorAll('[aria-label="Hello! report examples"] li'))
          .map(item => [item.querySelector('b').textContent, item.querySelector('p').textContent])`);
        assert.deepEqual(examples, [
          ['Label exceeds the limit', 'Sample label “AAA” · Limit 2'],
          ['An emoji is split', 'Sample label “😀AAAA” · Limit 4'],
        ]);
        assert.deepEqual(approvals, approvalsBefore);
        assert.equal(deliveryCount(), 1);
        if (previous) {
          assert.equal(await deliveryId(), null);
          assert.equal(await read(m1 + '.querySelector("[data-previous-lead-delivery]")?.dataset.previousLeadDelivery'),
            readFileSync(join(dir, 'lead-delivery'), 'utf8'));
        }
      }
      if (phase.endsWith('-restore')) {
        if (phase === 'm1-completion-restore') {
          await see('Local lead received report');
          await waitFor('Report received', reviewer);
          await checkWorkArea('gemma-reviewer', 'Report received', 'View task', 'm1-heading', '2 saved findings');
          assert.equal(await deliveryId(), readFileSync(join(dir, 'lead-delivery'), 'utf8'));
          await openTeam();
          await waitFor('Hello! report saved', teamReviewer);
          assert.deepEqual(await activity(), JSON.parse(readFileSync(join(dir, 'team-activity'), 'utf8')));
          await openSavedHelloReport();
        } else {
          await see(phase === 'm1-restore' ? 'Intake stopped' : 'Outcome unknown');
          assert.equal(await deliveryId(), null);
          assert.equal(await read(reportAction), null);
          await openSavedHelloReport(true);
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
        if (phase === 'm1-report') {
          await checkHomeStation('gemma-reviewer', 'Review the Hello! transfer', 'hello-m1-send');
          await checkWorkArea('gemma-reviewer', 'Ready for transfer review', 'View action', 'hello-m1-send');
        }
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
        if (phase === 'm1-unknown') {
          await openSavedHelloReport(true);
          await openSavedHelloReport(true);
          await waitFor('Review Hello! on the M1', inbox);
        }
        if (phase === 'm1-report') {
          await waitFor('M1 approval requested', teamReviewer);
          await checkHomeStation('gemma-reviewer', 'Review Hello! on the M1', 'm1-heading');
          await checkWorkArea('gemma-reviewer', 'M1 approval requested', 'View action', 'm1-heading');
          await openTeam();
        }
        assert.deepEqual(await read('[...' + inbox + '.querySelectorAll("[data-inbox-item=hello-m1] button")]' +
          '.map(button => button.getAttribute("aria-controls"))'), ['m1-heading']);
        await see(assignmentSha256);
        store.progress(link, assignmentSha256, 'approved');
        await see('M1 approved · Waiting');
        await waitFor('Waiting for a report', reviewer);
        assert.equal(await read(inbox + '.querySelector("[data-inbox-item=hello-m1]")'), null);
        assert.equal(await read(reportAction), null);
        if (phase === 'm1-report') assert.equal(await read(previousAction), null);
        const bytes = Buffer.from('{"status":"findings","examples":[{"label":"AAA","limit":2},{"label":"*AAAA","limit":4}]}');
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
          await openSavedHelloReport();
          await openSavedHelloReport();
          writeFileSync(join(dir, 'team-activity'), JSON.stringify(rows), { flag: 'wx', mode: 0o600 });
          writeFileSync(join(dir, 'lead-delivery'), id, { flag: 'wx', mode: 0o600 });
        } else if (phase === 'm1-unknown') {
          store.hold(link.id); // lost relay before a validated result
          await see('Outcome unknown');
          await waitFor('Check the M1 reviewer', inbox);
          assert.equal(await deliveryId(), null);
          assert.equal(await read(reportAction), null);
          assert.throws(() => store.accept(link, receipt));
        } else {
          await press('Stop M1 review');
          await see('Intake stopped');
          await waitFor('Intake stopped', reviewer);
          assert.equal(await read(reportAction), null);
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
