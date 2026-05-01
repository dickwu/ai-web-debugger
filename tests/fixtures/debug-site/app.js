// Debug Site Fixture — app.js
// Emits one of each console level so the debugger can capture them.
console.log('app.js loaded');
console.info('Fixture info message');
console.warn('Fixture warn message');
console.error('Fixture error message');
console.debug('Fixture debug message');
console.log('Structured log', { source: 'app.js', version: 1, ok: true });

document.addEventListener('DOMContentLoaded', function () {
  // --- Trigger OK ---
  var btnOk = document.getElementById('trigger-ok');
  if (btnOk) {
    btnOk.addEventListener('click', function () {
      fetch('/api/ok')
        .then(function (res) { return res.json(); })
        .then(function (data) { console.log('api/ok response', data); })
        .catch(function (err) { console.error('api/ok error', err); });
    });
  }

  // --- Trigger Fail ---
  var btnFail = document.getElementById('trigger-fail');
  if (btnFail) {
    btnFail.addEventListener('click', function () {
      fetch('/api/fail')
        .then(function (res) {
          if (!res.ok) {
            console.error('api/fail returned non-2xx', res.status);
          }
          return res.json();
        })
        .then(function (data) { console.log('api/fail body', data); })
        .catch(function (err) { console.error('api/fail fetch error', err); });
    });
  }

  // --- Trigger Slow ---
  var btnSlow = document.getElementById('trigger-slow');
  if (btnSlow) {
    btnSlow.addEventListener('click', function () {
      fetch('/api/slow')
        .then(function (res) { return res.json(); })
        .then(function (data) { console.log('api/slow response', data); })
        .catch(function (err) { console.error('api/slow error', err); });
    });
  }

  // --- Trigger Secret ---
  var btnSecret = document.getElementById('trigger-secret');
  if (btnSecret) {
    btnSecret.addEventListener('click', function () {
      fetch('/api/secret')
        .then(function (res) { return res.json(); })
        .then(function (data) { console.log('api/secret response', data); })
        .catch(function (err) { console.error('api/secret error', err); });
    });
  }

  // --- Request Geolocation permission ---
  var btnPerm = document.getElementById('request-permission');
  if (btnPerm) {
    btnPerm.addEventListener('click', function () {
      if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          function (pos) { console.log('Geolocation granted', pos.coords); },
          function (err) { console.warn('Geolocation denied or unavailable', err.message); }
        );
      } else {
        console.warn('Geolocation not supported');
      }
    });
  }

  // --- Login form submit (POST to /api/fail) ---
  var form = document.getElementById('login-form');
  if (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var formData = new FormData(form);
      fetch('/api/fail', {
        method: 'POST',
        body: new URLSearchParams(formData),
      })
        .then(function (res) {
          console.log('login form response status', res.status);
          return res.json();
        })
        .then(function (data) { console.error('Login failed (expected)', data); })
        .catch(function (err) { console.error('Login fetch error', err); });
    });
  }
});
