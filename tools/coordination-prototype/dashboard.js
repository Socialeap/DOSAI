(function mountDashboard() {
  'use strict';

  const { assignRole, createSession, defaultRoles, names, sampleAgents } = globalThis.dosaiCoordinationPrototype;
  const byId = id => document.getElementById(id);
  const graph = byId('graph');
  const activity = byId('activity');
  const run = byId('run');
  const stop = byId('stop');
  const status = byId('session-status');
  const acknowledgeBoth = byId('ack-both');
  const project = globalThis.dosaiProject;

  const titles = { lead: 'Lead engineer', review: 'Review specialist', test: 'Test specialist' };
  const states = {
    pending: 'Waiting for assignment', assigned: 'Assigned', reviewing: 'Working',
    delivered: 'Result sent', complete: 'Done',
  };
  const edgeLabels = { assignment: 'Assignment sent', progress: 'Progress to lead', result: 'Result to lead' };
  const outcomes = { idle: 'Ready', running: 'In progress', complete: 'Both results received',
    stopped: 'Session stopped', blocked: 'Session blocked' };
  const pause = () => new Promise(resolve => setTimeout(resolve, 750));
  let roles = defaultRoles;
  let session;
  let savedProject;
  let managed = false;

  const nodes = Object.keys(names).map(agent => {
    const card = byId('agent-' + agent);
    const role = byId('role-' + agent);
    for (const [value, title] of Object.entries(titles)) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = title;
      role.append(option);
    }
    role.addEventListener('change', () => {
      if (nodeRoleLocked()) return;
      roles = assignRole(roles, agent, role.value);
      session = undefined;
      if (savedProject) renderProject(savedProject);
      else renderIdle();
    });
    const slot = Object.keys(defaultRoles).find(key => defaultRoles[key] === agent);
    return { agent, card, role, slot, state: byId('state-' + agent), name: byId('name-' + agent) };
  });

  function nodeRoleLocked() {
    return project ? managed || graph.dataset.phase !== 'idle' : session?.snapshot().phase === 'running';
  }

  function agentLabel(agent) {
    if (savedProject?.profileLabels) return savedProject.profileLabels[agent];
    if (managed && savedProject.reviewerModel === 'gemini-4-hydrogen' && agent === 'carbon') {
      return 'Antigravity Hydrogen';
    }
    return names[agent];
  }

  function render({ phase, states: tasks, events, waitingToResumeTask }) {
    const configured = Boolean(savedProject?.profileLabels);
    const running = phase === 'running';
    graph.dataset.phase = phase;
    status.textContent = outcomes[phase];
    run.disabled = running;
    stop.disabled = !running;

    for (const node of nodes) {
      const role = configured ? node.slot : Object.keys(roles).find(key => roles[key] === node.agent);
      const label = agentLabel(configured ? roles[role] : node.agent);
      node.name.textContent = label ?? '';
      node.role.ariaLabel = label ? 'Role for ' + label : 'Role';
      node.card.dataset.role = role;
      node.role.value = role;
      node.role.disabled = running;
      if (phase === 'idle') node.state.textContent = 'Ready';
      else if (phase === 'blocked' || phase === 'stopped') node.state.textContent = 'Stopped';
      else if (role === 'lead') node.state.textContent = phase === 'complete' ? 'Review complete' : 'Coordinating';
      else if (role === waitingToResumeTask) node.state.textContent = 'Waiting to resume';
      else node.state.textContent = states[tasks[role] ?? 'pending'];
    }

    for (const task of ['review', 'test']) {
      const event = events.findLast(message => message.task === task);
      const link = byId('link-' + task);
      link.dataset.direction = !event || phase === 'blocked' || phase === 'stopped'
        ? 'none' : event.type === 'assignment' ? 'lead' : 'specialist';
      byId('label-' + task).textContent = event ? edgeLabels[event.type] : 'Waiting';
    }

    activity.replaceChildren(...events.map(event => {
      const item = document.createElement('li');
      const direction = document.createElement('strong');
      direction.textContent = agentLabel(event.from) + ' → ' + agentLabel(event.to);
      item.append(direction, event.text);
      return item;
    }));
  }

  function renderIdle() {
    render({ phase: 'idle', states: {}, events: [] });
  }

  function renderProject(saved) {
    if (!saved) {
      projectError();
      return;
    }
    savedProject = saved;
    const clientCheck = saved.mode === 'client-check';
    managed = clientCheck || saved.mode === 'managed-review';
    document.body.dataset.pairedReview = String(managed && Boolean(saved.profileLabels) && Boolean(saved.tasks.test));
    if (managed || saved.phase !== 'idle') roles = saved.roles;
    render({
      phase: saved.phase,
      states: Object.fromEntries(Object.entries(saved.tasks).map(([task, item]) => [task, item.status])),
      events: saved.events,
      waitingToResumeTask: saved.waitingToResumeTask,
    });
    const receipts = byId('context-receipts');
    receipts.hidden = !saved.contextReceipts?.length;
    receipts.replaceChildren(...(saved.contextReceipts ?? []).map(receipt => {
      const item = document.createElement('li');
      item.textContent = 'Context read for ' + agentLabel(receipt.reviewer) + ' · ' + receipt.id + '#' + receipt.section;
      item.title = 'Source SHA-256 ' + receipt.sourceSha256 + ' · Catalog SHA-256 ' + receipt.catalogSha256;
      return item;
    }));
    for (const node of nodes) node.role.disabled = managed || saved.phase !== 'idle';
    run.disabled = saved.active || ['complete', 'stopped'].includes(saved.phase);
    if (clientCheck) {
      document.body.dataset.reviewMode = 'managed';
      document.body.dataset.clientCheck = 'true';
      byId('project-board').hidden = true;
      byId('mode').textContent = 'Client startup check';
      run.textContent = 'Check connections';
      run.disabled = saved.active || saved.phase !== 'idle';
      stop.textContent = 'Stop';
      stop.disabled = !saved.active;
      if (saved.notice) status.textContent = saved.notice;
      if (saved.workersReady) {
        byId('state-codex').textContent = 'Identity verified · stdio ready';
        byId('state-carbon').textContent = saved.googleAcp ? 'Identity verified · ACP ready' : 'Harness verified and stopped';
      }
    } else if (managed) {
      document.body.dataset.reviewMode = 'managed';
      byId('mode').textContent = saved.profileLabels
        ? (saved.tasks.test ? 'Offline two-reviewer session' : 'Offline role-based review') :
        saved.reviewerModel ? 'Offline Hydrogen review' : 'Offline managed review';
      run.textContent = saved.resumeReviewer ? 'Resume review' : 'Run review';
      run.disabled = Boolean(saved.active || saved.stopPending || saved.legacyInbox ||
        (!saved.resumeReviewer && saved.phase !== 'idle') || saved.contextReceipts === null);
      stop.disabled = !saved.stopPending && !saved.active && saved.phase !== 'running' &&
        !(saved.phase === 'complete' && saved.leadInbox?.pending);
      stop.textContent = saved.stopPending ? 'Retry Stop' : 'Stop session';
      if (saved.notice) status.textContent = saved.notice;
      else if (saved.phase === 'running' && !saved.active) {
        status.textContent = saved.resumeReviewer
          ? 'Review interrupted. Resume ' + agentLabel(saved.resumeReviewer) + ' or Stop.'
          : 'Review interrupted. Stop to close.';
      }
      else if (saved.phase === 'complete') status.textContent = 'Review received and saved';
    } else {
      run.textContent = saved.phase === 'running' && !saved.active ? 'Resume demo' : 'Run demo';
      if (saved.phase === 'running' && !saved.active) status.textContent = 'Saved session ready to resume';
      if (saved.phase === 'complete') status.textContent = 'Both results saved';
    }
    const inbox = saved.leadInbox?.items.length === 2 ? saved.leadInbox : undefined;
    if (saved.deliveryUnconfirmed && !saved.active && saved.phase === 'complete') {
      byId('state-codex').textContent = 'Delivery unconfirmed';
    }
    byId('project-title').textContent = inbox ? 'Lead inbox · ' + agentLabel(roles.lead) : 'Shared checklist';
    byId('project-revision').textContent = inbox ? inbox.pending + ' pending' : saved.revision ? 'Update ' + saved.revision : '';
    if (inbox && saved.phase === 'complete' && !saved.notice) {
      status.textContent = inbox.pending ? 'Both findings saved together' : 'Both findings acknowledged';
      byId('state-codex').textContent = inbox.pending ? 'Awaiting acknowledgment' : 'Review complete';
    }
    const canAcknowledge = saved.phase === 'complete' &&
      !saved.active && !saved.stopPending && !saved.legacyInbox && !saved.deliveryUnconfirmed;
    acknowledgeBoth.hidden = saved.phase !== 'complete' || inbox?.pending !== 2;
    acknowledgeBoth.disabled = acknowledgeBoth.hidden || !canAcknowledge;
    for (const [task, item] of Object.entries(saved.tasks)) {
      byId('done-' + task).checked = item.status === 'complete';
      byId('note-' + task).textContent = item.note || (item.status === 'pending' ? 'Waiting for assignment' : '');
      const finding = inbox?.items.find(entry => entry.task === task);
      const owner = byId('owner-' + task);
      owner.dataset.acknowledged = String(Boolean(finding?.acknowledged));
      owner.textContent = agentLabel(roles[task]) + (finding?.acknowledged ? ' · Acknowledged' : '');
      const button = byId('ack-' + task);
      button.hidden = !acknowledgeBoth.hidden || !finding || finding.acknowledged || saved.phase !== 'complete';
      button.disabled = button.hidden || !canAcknowledge;
      button.ariaLabel = 'Acknowledge ' + agentLabel(roles[task]) + ' finding';
    }
  }

  function projectError() {
    status.textContent = savedProject
      ? 'Saved project unavailable. Showing the last confirmed update.'
      : 'Saved project unavailable.';
    run.disabled = true;
    acknowledgeBoth.disabled = true;
    for (const task of ['review', 'test']) byId('ack-' + task).disabled = true;
  }

  acknowledgeBoth.addEventListener('click', () => {
    if (!project || acknowledgeBoth.hidden || acknowledgeBoth.disabled) return;
    const pending = savedProject.leadInbox.items.filter(item => !item.acknowledged);
    acknowledgeBoth.disabled = true;
    void project.acknowledge(pending.map(item => item.deliveryId)).then(renderProject).catch(projectError);
  });

  for (const task of ['review', 'test']) {
    const button = byId('ack-' + task);
    button.addEventListener('click', () => {
      const item = savedProject?.leadInbox?.items.find(entry => entry.task === task);
      if (!item || item.acknowledged || button.disabled) return;
      button.disabled = true;
      void project.acknowledge(item.deliveryId).then(renderProject).catch(projectError);
    });
  }

  run.addEventListener('click', () => {
    if (project) {
      run.disabled = true;
      const operation = savedProject?.resumeReviewer ? project.resume() : managed ? project.run() : project.run(roles);
      void operation.then(renderProject).catch(projectError);
      return;
    }
    session = createSession({ roles, agents: sampleAgents(roles, pause), onUpdate: render });
    void session.start();
  });
  stop.addEventListener('click', () => {
    if (project) void project.stop().then(renderProject).catch(projectError);
    else session?.stop();
  });
  if (project) {
    document.body.dataset.mode = 'project';
    byId('mode').textContent = 'Offline project demo';
    byId('project-board').hidden = false;
    run.disabled = true;
    project.subscribe(renderProject);
    void project.view().then(renderProject).catch(projectError);
  } else renderIdle();
})();
