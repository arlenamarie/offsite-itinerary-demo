// Small DOM helpers shared by the views.

export function esc(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Touch the DOM only when the markup actually changes. Playback calls render
// many times a second; most of those calls change nothing in a panel.
const lastHtml = new WeakMap();
export function setHtml(node, html) {
  if (lastHtml.get(node) === html) return false;
  lastHtml.set(node, html);
  node.innerHTML = html;
  return true;
}

export function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

export function avatar(person, size = 28) {
  return `<img class="av" src="avatars/${esc(person.avatar ?? '')}" alt="" width="${size}" height="${size}" loading="lazy">`;
}

// A button showing one person's avatar; the click is handled by delegation.
export function avatarButton(person, size = 28, extra = '') {
  return `<button type="button" class="av-btn${extra}" data-person="${esc(person.id)}" aria-label="${esc(person.fullName)}" title="${esc(person.fullName)}">${avatar(person, size)}</button>`;
}
