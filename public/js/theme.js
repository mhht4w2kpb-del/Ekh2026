// Light, dark, or following the device. Loaded in <head> before the page paints, so there is no flash.
// The choice is per device (each phone can have its own), so it stays in localStorage, not in the synced settings.
(function () {
  var KEY = 'budget_theme', t = 'auto';
  try { t = localStorage.getItem(KEY) || 'auto'; } catch (e) {}
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  function apply() {
    var light = t === 'light' || (t === 'auto' && !!(mq && mq.matches));
    var root = document.documentElement;
    root.classList.toggle('light', light);
    root.setAttribute('data-theme', t);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', light ? '#f4efe5' : '#090c0b');
    try { window.dispatchEvent(new Event('themechange')); } catch (e) {}
  }
  apply();
  if (mq) {
    var onChange = function () { if (t === 'auto') apply(); };
    if (mq.addEventListener) mq.addEventListener('change', onChange); else if (mq.addListener) mq.addListener(onChange);
  }
  window.budgetTheme = {
    get: function () { return t; },
    isLight: function () { return document.documentElement.classList.contains('light'); },
    set: function (v) { t = v; try { localStorage.setItem(KEY, v); } catch (e) {} apply(); },
  };
})();
