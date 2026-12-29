// The two checksum-pinned T3 sources are compiled as app code.
// Only the test document is injected. The app accepts no code or file inputs.

export function bindOriginal(document) {
  const form = document.querySelector('#visit-form');
  const visitWindow = document.querySelector('#visit-window');
  const feedback = document.querySelector('#visit-feedback');

  form.addEventListener('submit', (event) => {
    event.preventDefault();

    if (visitWindow.value === '') {
      feedback.textContent = 'Choose a visit window before saving.';
      return;
    }

    feedback.textContent = 'Preference saved.';
  });
}

export function bindPatched(document) {
  const form = document.querySelector('#visit-form');
  const visitWindow = document.querySelector('#visit-window');
  const feedback = document.querySelector('#visit-feedback');

  form.addEventListener('submit', (event) => {
    event.preventDefault();

    if (visitWindow.value === '') {
      feedback.textContent = 'Choose a visit window before saving.';
      visitWindow.focus();
      return;
    }

    feedback.textContent = 'Preference saved.';
  });
}
