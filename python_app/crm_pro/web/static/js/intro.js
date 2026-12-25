// Full-screen intro video shown before the landing page. Any failure just reveals the page.
(function () {
  var box = document.getElementById('intro');
  if (!box || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var video = box.querySelector('video'), sound = document.getElementById('intro-sound');
  var skip = document.getElementById('intro-skip'), rest = [], done = false, timer;
  for (var el = box.nextElementSibling; el; el = el.nextElementSibling) if (!el.inert) { el.inert = true; rest.push(el); }
  function close() {
    if (done) return;
    done = true;
    clearTimeout(timer);
    video.pause();
    rest.forEach(function (el) { el.inert = false; });
    document.documentElement.style.overflow = '';
    box.style.opacity = 0;
    setTimeout(function () { box.remove(); }, 500);
  }
  box.hidden = false;
  document.documentElement.style.overflow = 'hidden';
  skip.focus();
  skip.onclick = close;
  sound.onclick = function () {
    video.muted = !video.muted;
    sound.textContent = video.muted ? 'Sound on' : 'Sound off';
  };
  addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
  video.onended = video.onerror = close;
  timer = setTimeout(close, 12000); // slow network: never trap the visitor on the intro
  video.muted = true;
  var playing = video.play();
  if (playing) playing.catch(close);
})();
