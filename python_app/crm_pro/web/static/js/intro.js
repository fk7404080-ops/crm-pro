// Full-screen intro video shown before revealing the landing page, with sound enabled by default.
(function () {
  var box = document.getElementById('intro');
  function signalReady() {
    window.__crmIntroDone = true;
    window.dispatchEvent(new CustomEvent('crm:introDone'));
  }
  if (!box) {
    signalReady();
    return;
  }
  var video = box.querySelector('video');
  var bar = document.getElementById('intro-progress');
  var replay = document.getElementById('replayIntro');
  var done = false;
  var timer = null;

  function lockScroll() {
    document.documentElement.style.overflow = 'hidden';
  }
  function unlockScroll() {
    document.documentElement.style.overflow = '';
  }

  function close() {
    if (done) return;
    done = true;
    clearTimeout(timer);
    timer = null;
    clearStall();
    window.removeEventListener('pointerdown', unlockAudioOnGesture);
    window.removeEventListener('touchstart', unlockAudioOnGesture);
    window.removeEventListener('keydown', unlockAudioOnGesture);
    if (video) video.pause();
    unlockScroll();
    box.style.opacity = '0';
    box.style.pointerEvents = 'none';
    signalReady();
    setTimeout(function () {
      if (done) box.hidden = true;
    }, 460);
  }

  function scheduleSafety(ms) {
    clearTimeout(timer);
    timer = setTimeout(close, ms);
  }

  var stallTimer = null;

  function clearStall() {
    if (stallTimer) {
      clearTimeout(stallTimer);
      stallTimer = null;
    }
  }

  function unlockAudioOnGesture() {
    if (done || !video) return;
    window.removeEventListener('pointerdown', unlockAudioOnGesture);
    window.removeEventListener('touchstart', unlockAudioOnGesture);
    window.removeEventListener('keydown', unlockAudioOnGesture);
    video.defaultMuted = false;
    video.muted = false;
    video.removeAttribute('muted');
    video.volume = 1;
    var p = video.play();
    if (p && p.catch) p.catch(function () {});
  }

  function playMutedFallback() {
    if (done || !video) return;
    clearStall();
    video.defaultMuted = true;
    video.muted = true;
    video.setAttribute('muted', '');
    var mutedAttempt = video.play();
    if (mutedAttempt && mutedAttempt.catch) {
      mutedAttempt.catch(close);
    }
    window.addEventListener('pointerdown', unlockAudioOnGesture, { once: true, passive: true });
    window.addEventListener('touchstart', unlockAudioOnGesture, { once: true, passive: true });
    window.addEventListener('keydown', unlockAudioOnGesture, { once: true });
  }

  function playWithSound() {
    if (!video) return close();
    clearStall();
    video.defaultMuted = false;
    video.muted = false;
    video.removeAttribute('muted');
    video.volume = 1;
    var attempt;
    try {
      attempt = video.play();
    } catch (e) {
      playMutedFallback();
      return;
    }
    if (attempt && attempt.catch) {
      attempt.catch(playMutedFallback);
    }
    stallTimer = setTimeout(function () {
      if (!done && video && video.paused) {
        playMutedFallback();
      }
    }, 400);
  }

  function startPlayback() {
    done = false;
    box.hidden = false;
    box.style.opacity = '1';
    box.style.pointerEvents = '';
    if (bar) bar.style.width = '0%';
    lockScroll();
    scheduleSafety(11000);
    if (!video) return close();
    video.currentTime = 0;
    playWithSound();
  }

  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    box.hidden = true;
    unlockScroll();
    done = true;
    signalReady();
  } else {
    lockScroll();
    scheduleSafety(11000);
    playWithSound();
  }

  if (video) {
    video.addEventListener('loadedmetadata', function () {
      if (!done && isFinite(video.duration) && video.duration > 0) {
        scheduleSafety(Math.min(Math.ceil(video.duration * 1000) + 2200, 14000));
      }
    });
    video.addEventListener('timeupdate', function () {
      if (bar && isFinite(video.duration) && video.duration > 0) {
        bar.style.width = Math.min(100, (video.currentTime / video.duration) * 100) + '%';
      }
    });
    video.addEventListener('ended', close);
    video.addEventListener('error', close);
  }

  if (replay) {
    replay.addEventListener('click', startPlayback);
  }
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !done) close();
  });
})();
