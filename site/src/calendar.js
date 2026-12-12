// The "Add to calendar" button on a person card. The file is built in the
// browser from the plan as it stands at the playhead; nothing is uploaded.
import { toICS } from './model.js';
import { downloadICS } from './ics.js';

export function addToCalendarButton(ctx) {
  return (personId) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    button.textContent = 'Add to calendar';
    button.addEventListener('click', () => {
      const file = toICS(ctx.data(), personId, ctx.now());
      if (!file) return;
      downloadICS(file.filename, file.text);
      button.textContent = `Saved ${file.filename}`;
      setTimeout(() => { button.textContent = 'Add to calendar'; }, 2500);
    });
    const note = document.createElement('span');
    note.className = 'pc-note';
    note.textContent = 'An .ics file with the events this person is attending, as the plan stands at the time shown.';
    const wrap = document.createElement('div');
    wrap.append(button, note);
    return wrap;
  };
}
