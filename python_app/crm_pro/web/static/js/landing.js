(function () {
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var story = document.getElementById('story'), board = document.getElementById('board');
  var bar = document.getElementById('bar'), caps = document.querySelectorAll('.cap');
  var COLS = ['New', 'Contacted', 'Proposal', 'Won'];
  var NAMES = [['Acme Traders', 'Rs 240k'], ['Blue Peak', 'Rs 90k'], ['Nova Foods', 'Rs 310k'], ['Kiran & Co', 'Rs 55k'],
               ['Zenith Ltd', 'Rs 180k'], ['Orbit Labs', 'Rs 420k'], ['Mehran Mills', 'Rs 130k'], ['Delta Tech', 'Rs 260k'],
               ['Sora Retail', 'Rs 75k'], ['Indus Cargo', 'Rs 205k'], ['Lotus Care', 'Rs 98k'], ['Peak Auto', 'Rs 350k']];
  var cards = [], labels = [];
  var seed = 7; function rnd() { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; }

  COLS.forEach(function (c) {
    var l = document.createElement('div'); l.className = 'col-label'; l.textContent = c; board.appendChild(l); labels.push(l);
  });
  NAMES.forEach(function (n, i) {
    var d = document.createElement('div');
    d.className = 'card' + (i % 4 === 3 ? ' won' : '');
    var dot = document.createElement('i');
    var title = document.createElement('b');
    title.textContent = n[0];
    var amt = document.createElement('span');
    amt.textContent = n[1];
    d.appendChild(dot);
    d.appendChild(title);
    d.appendChild(amt);
    board.appendChild(d); cards.push({ el: d, col: i % 4, row: Math.floor(i / 4), rx: rnd(), ry: rnd(), rr: rnd() });
  });

  var W, H, cw, mobile;
  function measure() {
    W = board.clientWidth; H = board.clientHeight; mobile = W < 720;
    cw = mobile ? Math.min(150, (W - 40) / 2.1) : Math.min(190, (W - 160) / 4.6);
    board.style.setProperty('--cw', cw + 'px');
  }
  function ease(t) { return t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
  function clamp(v) { return Math.max(0, Math.min(1, v)); }

  function layout(p) {
    var t = ease(clamp(p / .42));
    var win = ease(clamp((p - .66) / .3));
    var topPad = mobile ? H * .5 : H * .5;
    var gx = mobile ? 14 : (W - cw * 4) / 5;
    var rowH = mobile ? 62 : 78;
    labels.forEach(function (l, i) {
      var x = mobile ? (i % 2 ? W / 2 + cw / 2 + 7 : W / 2 - cw / 2 - 7) : gx * (i + 1) + cw * i + cw / 2;
      var y = mobile ? topPad - 22 + (i > 1 ? 0 : 0) : topPad - 28;
      l.style.left = x + 'px'; l.style.top = y + 'px'; l.style.opacity = mobile ? 0 : clamp((t - .6) * 2.5);
    });
    cards.forEach(function (c) {
      var tx, ty;
      if (mobile) {
        var k = cards.indexOf(c), col = k % 2, row = Math.floor(k / 2);
        tx = col ? W / 2 + 7 : W / 2 - cw - 7; ty = topPad + row * 58;
      } else {
        tx = gx * (c.col + 1) + cw * c.col; ty = topPad + c.row * rowH;
      }
      var sx = c.rx * (W - cw), sy = H * .18 + c.ry * (H * .72), sr = (c.rr - .5) * 40;
      var x = sx + (tx - sx) * t, y = sy + (ty - sy) * t, r = sr * (1 - t);
      var lift = c.el.classList.contains('won') ? win * -8 : 0;
      c.el.style.transform = 'translate(' + x + 'px,' + (y + lift) + 'px) rotate(' + r + 'deg)';
      c.el.style.opacity = c.el.classList.contains('won') ? .55 + .45 * win : (1 - .15 * win);
    });
  }
  function update() {
    var r = story.getBoundingClientRect(), total = story.offsetHeight - window.innerHeight;
    var p = reduce ? .98 : clamp(-r.top / total);
    layout(p); bar.style.height = (p * 100) + '%';
    var idx = p < .34 ? 0 : p < .68 ? 1 : 2;
    caps.forEach(function (c, i) { c.classList.toggle('on', i === idx); });
  }
  var ticking = false;
  function onScroll() { if (!ticking) { ticking = true; requestAnimationFrame(function () { update(); ticking = false; }); } }
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', function () { measure(); update(); });
  measure(); update();
  window.requestAnimationFrame(function () {
    window.requestAnimationFrame(function () {
      document.documentElement.classList.remove("theme-preload");
    });
  });
})();
