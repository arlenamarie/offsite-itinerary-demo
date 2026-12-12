// Common Ground: a low-key way to start conversations. Each prompt comes from
// one person's "ask me about" line. The viewer guesses who; a right guess is a
// connection. The only score is a count kept in this browser. No leaderboard.
import { esc, setHtml, avatar } from './dom.js';

const PROMPTS = 6;
const STORE = 'offsite-demo-connections';

// "Restoring a wooden sailboat, one plank at a time" -> "restoring a wooden sailboat, one plank at a time"
const lowerFirst = (text) => (/^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text);

function readStore() {
  try { return new Set(JSON.parse(localStorage.getItem(STORE) ?? '[]')); } catch { return new Set(); }
}
function writeStore(found) {
  try { localStorage.setItem(STORE, JSON.stringify([...found])); } catch { /* private window: the count just lasts for this visit */ }
}

export function createCommonGround(ctx) {
  let root;
  let found = readStore();
  let open = null;   // person id of the prompt being answered
  let missed = null; // a wrong guess, shown gently until the next tap

  // The same six people every visit, spread across the list.
  const promptPeople = () => {
    const withLines = ctx.data().people.filter((p) => p.askMeAbout);
    const step = Math.max(1, Math.floor(withLines.length / PROMPTS));
    return withLines.filter((_, i) => i % step === 0).slice(0, PROMPTS);
  };

  function draw() {
    const people = ctx.data().people;
    const prompts = promptPeople();
    const made = prompts.filter((p) => found.has(p.id)).length;
    const cards = prompts.map((p) => {
      const line = `Who would you ask about ${esc(lowerFirst(p.askMeAbout))}?`;
      if (found.has(p.id)) {
        return `<article class="card cg cg-done"><p class="cg-q">${line}</p><button type="button" class="cg-answer" data-person="${esc(p.id)}">${avatar(p, 36)}<span><strong>${esc(p.fullName)}</strong><span>${esc(p.title)}. Go and say hello.</span></span></button></article>`;
      }
      if (open === p.id) {
        const picks = people.map((x) => `<button type="button" class="cg-pick${missed === x.id ? ' cg-miss' : ''}" data-guess="${esc(x.id)}" aria-label="${esc(x.fullName)}">${avatar(x, 40)}<span>${esc(x.preferredName)}</span></button>`).join('');
        return `<article class="card cg cg-open"><p class="cg-q">${line}</p>${missed ? '<p class="cg-hint">Not quite. Have another go.</p>' : '<p class="cg-hint">Pick the person you think it is.</p>'}<div class="cg-grid">${picks}</div></article>`;
      }
      return `<article class="card cg"><button type="button" class="cg-ask" data-prompt="${esc(p.id)}"><span class="cg-q">${line}</span><span class="chip">Guess</span></button></article>`;
    }).join('');
    setHtml(root, `<p class="lead">Find out who. ${made} of ${prompts.length} connections made.</p><div class="cards">${cards}</div>${made ? '<button type="button" class="linkish" data-reset>Start again</button>' : ''}<p class="hint">Your count stays in this browser only.</p>`);
  }

  return {
    id: 'common', label: 'Common Ground',
    mount(el) {
      root = el;
      el.addEventListener('click', (e) => {
        const prompt = e.target.closest('[data-prompt]');
        const guess = e.target.closest('[data-guess]');
        if (prompt) { open = prompt.dataset.prompt; missed = null; draw(); }
        else if (guess) {
          if (guess.dataset.guess === open) { found.add(open); writeStore(found); open = null; missed = null; }
          else missed = guess.dataset.guess;
          draw();
        } else if (e.target.closest('[data-reset]')) { found = new Set(); writeStore(found); open = null; missed = null; draw(); }
      });
    },
    render() { draw(); },
  };
}
