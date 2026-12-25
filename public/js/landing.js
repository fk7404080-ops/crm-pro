(function () {
  var q = function (s) { return document.querySelector(s); };
  var all = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var clamp = function (v) { return Math.max(0, Math.min(1, v)); };
  var still = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // Bars inside 3D dashboard preview
  var barsHost = q('.bars');
  if (barsHost) {
    [35, 52, 44, 68, 58, 80, 64, 92, 75, 100].forEach(function (h) {
      var i = document.createElement('i');
      i.dataset.h = h;
      barsHost.appendChild(i);
    });
  }

  // Odometer number reels
  var reelsStarted = false;
  function reels() {
    if (reelsStarted) return;
    reelsStarted = true;
    all('[data-n]').forEach(function (b) {
      var t = (+b.dataset.n).toLocaleString('en-US');
      b.textContent = '';
      b.setAttribute('aria-label', t);
      var k = 0;
      t.split('').forEach(function (ch) {
        if (ch === ',') {
          b.appendChild(document.createTextNode(','));
          return;
        }
        var col = document.createElement('i');
        for (var n = 0; n < 40; n++) {
          var s = document.createElement('span');
          s.textContent = String(n % 10);
          col.appendChild(s);
        }
        b.appendChild(col);
        col.style.transitionDuration = (still ? 0 : 2 + k++ * 0.5) + 's';
        col.dataset.to = String(30 + Number(ch));
      });
    });

    var kpiGrid = q('.k');
    if (kpiGrid) {
      var animateKpis = function () {
        kpiGrid.querySelectorAll('i').forEach(function (c) {
          c.style.transform = 'translateY(' + (-c.dataset.to * 1.3) + 'em)';
        });
      };
      if (typeof IntersectionObserver !== 'undefined') {
        new IntersectionObserver(function (entries) {
          entries.forEach(function (v) {
            if (v.isIntersecting) animateKpis();
          });
        }, { threshold: 0.6 }).observe(kpiGrid);

        new IntersectionObserver(function (entries) {
          if (!entries[0].isIntersecting) {
            kpiGrid.querySelectorAll('i').forEach(function (c) {
              var d = c.style.transitionDuration;
              c.style.transitionDuration = '0s';
              c.style.transform = '';
              void c.offsetHeight;
              c.style.transitionDuration = d;
            });
          }
        }).observe(kpiGrid);
      } else {
        animateKpis();
      }
    }
  }

  var heroStarted = false;
  function startHero() {
    if (heroStarted) return;
    heroStarted = true;
    document.body.classList.add('go');
    all('header h1 span').forEach(function (s, i) {
      s.style.transitionDelay = i * 0.09 + 's';
    });
    all('.bars i').forEach(function (b, i) {
      b.style.transitionDelay = (0.35 + i * 0.06) + 's';
      b.style.height = b.dataset.h + '%';
    });
    reels();
  }

  var introEl = document.getElementById('intro');
  if (window.__crmIntroDone || !introEl || introEl.hidden || still) {
    setTimeout(startHero, still ? 0 : 80);
  } else {
    window.addEventListener('crm:introDone', startHero, { once: true });
  }

  // Hero particle constellation canvas (resizes only on viewport change, pauses offscreen)
  var cv = q('header canvas');
  var heroHeader = q('header');
  var ctx = cv && cv.getContext ? cv.getContext('2d') : null;
  if (ctx) {
    var dots = [];
    for (var di = 0; di < 32; di++) {
      dots.push([Math.random(), Math.random(), (Math.random() - 0.5) * 0.00055, (Math.random() - 0.5) * 0.00055]);
    }
    var cw = 0, ch = 0, heroVisible = true, canvasRaf = 0;
    var sizeCanvas = function () {
      var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      cw = cv.clientWidth || 0;
      ch = cv.clientHeight || 0;
      cv.width = Math.round(cw * dpr);
      cv.height = Math.round(ch * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    var drawCanvas = function () {
      canvasRaf = 0;
      if (!cw || !ch) return;
      ctx.clearRect(0, 0, cw, ch);
      ctx.fillStyle = 'rgba(186,230,253,0.52)';
      for (var i = 0; i < dots.length; i++) {
        var d = dots[i];
        d[0] = (d[0] + d[2] + 1) % 1;
        d[1] = (d[1] + d[3] + 1) % 1;
        ctx.fillRect(d[0] * cw, d[1] * ch, 2.5, 2.5);
      }
      ctx.lineWidth = 1;
      for (var a = 0; a < dots.length; a++) {
        var da = dots[a];
        var ax = da[0] * cw, ay = da[1] * ch;
        for (var b = a + 1; b < dots.length; b++) {
          var db = dots[b];
          var dx = ax - db[0] * cw;
          var dy = ay - db[1] * ch;
          var distSq = dx * dx + dy * dy;
          if (distSq < 16900) {
            ctx.strokeStyle = 'rgba(186,230,253,' + ((1 - Math.sqrt(distSq) / 130) * 0.28).toFixed(3) + ')';
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(db[0] * cw, db[1] * ch);
            ctx.stroke();
          }
        }
      }
      if (!still && heroVisible && !document.hidden) {
        canvasRaf = requestAnimationFrame(drawCanvas);
      }
    };
    var startCanvas = function () {
      if (!canvasRaf && heroVisible && !document.hidden) {
        if (still) drawCanvas();
        else canvasRaf = requestAnimationFrame(drawCanvas);
      }
    };
    sizeCanvas();
    window.addEventListener('resize', sizeCanvas, { passive: true });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && canvasRaf) {
        cancelAnimationFrame(canvasRaf);
        canvasRaf = 0;
      } else {
        startCanvas();
      }
    });
    if (typeof IntersectionObserver !== 'undefined' && heroHeader) {
      new IntersectionObserver(function (entries) {
        heroVisible = entries[0].isIntersecting;
        if (heroVisible) startCanvas();
        else if (canvasRaf) {
          cancelAnimationFrame(canvasRaf);
          canvasRaf = 0;
        }
      }).observe(heroHeader);
    }
    startCanvas();
  }

  // Scroll-driven pipeline transformation (coalesced into rAF, layout cached on resize)
  var st = q('#stage');
  var story = q('#story');
  if (st && story) {
    var stages = ['New', 'Contacted', 'Proposal', 'Won'];
    var names = [
      'Acme Traders', 'Blue Peak', 'Nova Foods', 'Kiran & Co',
      'Zenith Ltd', 'Orbit Labs', 'Mehran Mills', 'Delta Tech',
      'Sora Retail', 'Indus Cargo', 'Lotus Care', 'Peak Auto'
    ];
    var cards = names.map(function (n, i) {
      var d = document.createElement('div');
      d.className = 'c';
      d.textContent = n;
      var s = document.createElement('small');
      s.textContent = 'Rs ' + (55 + i * 31) + 'k';
      d.appendChild(s);
      st.appendChild(d);
      return d;
    });
    var cols = stages.map(function (n) {
      var d = document.createElement('div');
      d.className = 'col';
      d.textContent = n;
      st.appendChild(d);
      return d;
    });
    var caps = [
      ['Leads everywhere.', 'Sticky notes, inboxes, spreadsheets. Nobody knows what is next.'],
      ['One pipeline.', 'Each lead lands in a stage, assigned to the right person.'],
      ['Deals that close.', 'Follow-ups happen on time and wins are counted.']
    ];
    var dashEl = q('#dash');
    var capH = q('#cap h2');
    var capP = q('#cap p');
    var lastCap = -1;
    var metrics = { W: 0, H: 0, cw: 0, gap: 0, x0: 0, storyH: 1 };

    function measureStory() {
      metrics.W = st.clientWidth;
      metrics.H = st.clientHeight;
      metrics.storyH = Math.max(1, story.offsetHeight - metrics.H);
      metrics.cw = Math.min(170, metrics.W * 0.215);
      metrics.gap = Math.min(30, metrics.W * 0.02);
      metrics.x0 = (metrics.W - 4 * metrics.cw - 3 * metrics.gap) / 2;
      cards.forEach(function (d) { d.style.width = metrics.cw + 'px'; });
      cols.forEach(function (d, i) {
        var cx = metrics.x0 + i * (metrics.cw + metrics.gap);
        var cy = metrics.H * 0.45 - 32;
        d.style.transform = 'translate3d(' + cx + 'px,' + cy + 'px,0)';
      });
    }

    var lastDashProg = -1;
    function renderScroll() {
      scrollRaf = 0;
      var W = metrics.W, H = metrics.H, cw = metrics.cw, gap = metrics.gap, x0 = metrics.x0;
      var rTop = story.getBoundingClientRect().top;
      var p = still ? 0.9 : clamp(-rTop / metrics.storyH);
      var e = clamp((p - 0.1) / 0.6);
      var k = e * e * (3 - 2 * e);

      var capIdx = p < 0.3 ? 0 : p < 0.72 ? 1 : 2;
      if (capIdx !== lastCap) {
        lastCap = capIdx;
        if (capH) capH.textContent = caps[capIdx][0];
        if (capP) capP.textContent = caps[capIdx][1];
      }

      if (rTop < H + 80 && rTop > -(story.offsetHeight + 80)) {
        for (var i = 0; i < cards.length; i++) {
          var d = cards[i];
          var rx = ((i * 0.618) % 1) * (W - cw);
          var ry = H * 0.34 + ((i * 0.377) % 1) * (H * 0.55);
          var tx = x0 + (i % 4) * (cw + gap);
          var ty = H * 0.45 + Math.floor(i / 4) * 76;
          d.style.transform =
            'translate3d(' + (rx + (tx - rx) * k).toFixed(1) + 'px,' + (ry + (ty - ry) * k).toFixed(1) + 'px,0) rotate(' + (((i % 5) - 2) * 14 * (1 - k)).toFixed(2) + 'deg)';
          d.classList.toggle('won', i % 4 === 3 && p > 0.72);
        }
        var kStr = k.toFixed(3);
        for (var ci = 0; ci < cols.length; ci++) {
          cols[ci].style.opacity = kStr;
        }
      }

      if (!still && dashEl) {
        var prog = clamp(window.scrollY / 450);
        if (prog !== lastDashProg) {
          lastDashProg = prog;
          dashEl.style.transform = 'rotateX(' + (16 * (1 - prog)).toFixed(2) + 'deg) scale(' + (0.96 + 0.04 * prog).toFixed(4) + ')';
        }
      }
    }

    var scrollRaf = 0;
    function scheduleScroll() {
      if (!scrollRaf) scrollRaf = requestAnimationFrame(renderScroll);
    }

    measureStory();
    renderScroll();
    window.addEventListener('scroll', scheduleScroll, { passive: true });
    window.addEventListener('resize', function () {
      measureStory();
      scheduleScroll();
    }, { passive: true });
  }

  // Reveal feature cards on scroll
  var io = typeof IntersectionObserver !== 'undefined'
    ? new IntersectionObserver(function (entries) {
      entries.forEach(function (v) {
        if (v.isIntersecting) {
          v.target.classList.remove('hide');
          io.unobserve(v.target);
        }
      });
    }, { threshold: 0.12 })
    : null;
  all('.t').forEach(function (t) {
    if (io) io.observe(t);
    else t.classList.remove('hide');
  });

  // Marquee items (built via DOM nodes rather than innerHTML)
  var mqInner = q('.mq div');
  if (mqInner) {
    var mqItems = ['Leads', 'Pipeline', 'Follow-ups', 'Invoices', 'Complaints', 'Surveys'];
    for (var rpt = 0; rpt < 4; rpt++) {
      mqItems.forEach(function (txt) {
        var sp = document.createElement('span');
        sp.textContent = txt;
        mqInner.appendChild(sp);
      });
    }
  }

  // Ambient cursor glow (desktop fine pointer only, rAF-throttled)
  var glow = q('#glow');
  if (glow) {
    var finePointer = !still && (!window.matchMedia || window.matchMedia('(pointer: fine)').matches);
    if (!finePointer) {
      glow.style.display = 'none';
    } else {
      var gx = -500, gy = -500, glowRaf = 0;
      window.addEventListener('pointermove', function (e) {
        gx = e.clientX;
        gy = e.clientY;
        if (!glowRaf) {
          glowRaf = requestAnimationFrame(function () {
            glowRaf = 0;
            glow.style.transform = 'translate3d(' + gx + 'px,' + gy + 'px,0)';
          });
        }
      }, { passive: true });
    }
  }

  window.requestAnimationFrame(function () {
    window.requestAnimationFrame(function () {
      document.documentElement.classList.remove('theme-preload');
    });
  });
})();
