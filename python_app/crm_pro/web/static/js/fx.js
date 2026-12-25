// Split confirm: destructive buttons ask again before submitting.
document.addEventListener('click', e => {
  const b = e.target.closest('button.danger[type=submit], button.danger:not([type])');
  if (!b || !b.form || b.dataset.ok) return;
  e.preventDefault();
  const box = document.createElement('span'); box.className = 'fx-split';
  const mk = (text, cls, fn) => { const x = document.createElement('button'); x.type = 'button'; x.textContent = text; x.className = cls; x.onclick = fn; box.append(x); };
  const close = () => { box.remove(); b.hidden = false; };
  mk('Cancel', 'btn tiny ghost', close);
  mk('Confirm', 'btn tiny danger fx-yes', () => { close(); b.dataset.ok = 1; b.form.requestSubmit(b); delete b.dataset.ok; });
  b.hidden = true; b.after(box);
}, true);
// Magnetic buttons (mouse only).
if (matchMedia('(pointer:fine) and (prefers-reduced-motion:no-preference)').matches) {
  document.querySelectorAll('.btn:not(.tiny)').forEach(b => {
    b.addEventListener('pointermove', e => { const r = b.getBoundingClientRect(); b.style.translate = `${(e.clientX - r.left - r.width / 2) * .15}px ${(e.clientY - r.top - r.height / 2) * .3}px`; });
    b.addEventListener('pointerleave', () => { b.style.translate = ''; });
  });
}
