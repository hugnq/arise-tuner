// Tune page "parts": only one group of related controls is visible in each sidebar at a time.
// Pure view logic; all controls keep their ids and handlers (hidden by CSS only, never removed).
const KEY_PREFIX = 'arise39081_tune_part_v1_';

function initParts(nav) {
  const scope = nav.dataset.scope;
  const aside = nav.closest('aside');
  if (!aside) return;
  const buttons = Array.from(nav.querySelectorAll('[data-part-btn]'));
  const valid = buttons.map(b => b.dataset.partBtn);
  function select(part, persist) {
    if (!valid.includes(part)) part = valid.includes('tune') ? 'tune' : valid[0];
    aside.dataset.activePart = part;
    buttons.forEach(b => {
      const on = b.dataset.partBtn === part;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (part === 'adv') {
      const adv = document.getElementById('advancedArea');
      if (adv) adv.open = true;
    }
    aside.scrollTop = 0;
    if (persist) { try { localStorage.setItem(KEY_PREFIX + scope, part); } catch (_) { /* ignore */ } }
  }
  buttons.forEach(b => b.addEventListener('click', () => select(b.dataset.partBtn, true)));
  let saved = null;
  try { saved = localStorage.getItem(KEY_PREFIX + scope); } catch (_) { /* ignore */ }
  select(saved || 'tune', false);
}

document.querySelectorAll('.part-tabs').forEach(initParts);
