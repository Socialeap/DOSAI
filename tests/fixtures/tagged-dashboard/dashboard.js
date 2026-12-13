const get = id => document.getElementById(id);
let resume = false;

function render({ phase, status, canStart, canResume, canStop, receipts, handoffId, result }) {
  resume = canResume;
  get('start').textContent = resume ? 'Resume rehearsal' : 'Run rehearsal';
  get('start').disabled = !canStart && !canResume;
  get('stop').disabled = !canStop;
  get('state').textContent = phase;
  get('state').dataset.mode = ['checking', 'held', 'blocked'].includes(status) ? 'held' : status;
  get('handoff').textContent = handoffId;
  get('result').hidden = !result;
  get('summary').textContent = result
    ? `${result.batches} batches · ${result.rows} rows · ${result.unique_ids} unique IDs · Duplicate ${result.duplicates.join(', ')}`
    : '';
  get('history').replaceChildren(...receipts.map(text => {
    const entry = document.createElement('li');
    entry.textContent = text;
    return entry;
  }));
}

function held() {
  get('state').textContent = 'Relay unavailable';
}

window.sheet.onUpdate(render);
void window.sheet.view().then(render, held);
get('start').addEventListener('click', () => {
  const request = resume ? window.sheet.resume() : window.sheet.start();
  void request.catch(held);
});
get('stop').addEventListener('click', () => void window.sheet.stop().catch(held));
