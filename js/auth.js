/*
 * Локальные аккаунты «Бендеры Транспорт Live».
 * Пользователи и активная сессия хранятся в localStorage этого браузера.
 * Пароль не сохраняется: хранится только соль и хеш PBKDF2-SHA-256 (WebCrypto).
 * Это защита от случайного просмотра хранилища, а не серверная авторизация.
 */
(function (root) {
  'use strict';

  var USERS_KEY = 'btl.users.v1';
  var SESSION_KEY = 'btl.session.v1';
  var ITERATIONS = 150000;
  var MIN_PASSWORD = 6;

  function readUsers() {
    try { return JSON.parse(localStorage.getItem(USERS_KEY)) || []; } catch (e) { return []; }
  }
  function writeUsers(list) { localStorage.setItem(USERS_KEY, JSON.stringify(list)); }

  function normalizeEmail(email) { return String(email || '').trim().toLowerCase(); }

  function bufToHex(buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  function hexToBuf(hex) {
    var out = new Uint8Array(hex.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  function cryptoAvailable() {
    return !!(root.crypto && root.crypto.subtle && root.crypto.getRandomValues);
  }

  function derive(password, saltBytes, iterations) {
    var enc = new TextEncoder();
    return root.crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
      .then(function (key) {
        return root.crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: iterations }, key, 256);
      })
      .then(bufToHex);
  }

  function safeEqual(a, b) {
    if (a.length !== b.length) return false;
    var r = 0;
    for (var i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return r === 0;
  }

  function fail(message, field) { var e = new Error(message); e.field = field; return Promise.reject(e); }

  function validate(email, password) {
    if (!root.BTLCore.validateEmail(email)) return { message: 'Введите корректный email, например ivan@mail.ru', field: 'email' };
    if (String(password || '').length < MIN_PASSWORD) return { message: 'Пароль должен быть не короче ' + MIN_PASSWORD + ' символов', field: 'password' };
    return null;
  }

  function startSession(user) {
    var session = { email: user.email, name: user.name || '', at: new Date().toISOString() };
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    return session;
  }

  var Auth = {
    MIN_PASSWORD: MIN_PASSWORD,
    cryptoAvailable: cryptoAvailable,

    register: function (email, password, name) {
      var err = validate(email, password);
      if (err) return fail(err.message, err.field);
      if (!cryptoAvailable()) return fail('Браузер не даёт доступ к шифрованию. Откройте приложение по https:// или через http://localhost', 'form');
      var norm = normalizeEmail(email);
      var users = readUsers();
      if (users.some(function (u) { return u.email === norm; })) return fail('Аккаунт с таким email уже есть — войдите', 'email');
      var salt = new Uint8Array(16); root.crypto.getRandomValues(salt);
      return derive(password, salt, ITERATIONS).then(function (hash) {
        var user = { email: norm, name: String(name || '').trim().slice(0, 40), salt: bufToHex(salt), hash: hash, iterations: ITERATIONS, createdAt: new Date().toISOString() };
        users.push(user); writeUsers(users);
        return startSession(user);
      });
    },

    login: function (email, password) {
      if (!root.BTLCore.validateEmail(email)) return fail('Введите корректный email', 'email');
      if (!password) return fail('Введите пароль', 'password');
      if (!cryptoAvailable()) return fail('Браузер не даёт доступ к шифрованию. Откройте приложение по https:// или через http://localhost', 'form');
      var norm = normalizeEmail(email);
      var user = readUsers().filter(function (u) { return u.email === norm; })[0];
      if (!user) return fail('Аккаунт не найден. Зарегистрируйтесь — это займёт минуту', 'email');
      return derive(password, hexToBuf(user.salt), user.iterations || ITERATIONS).then(function (hash) {
        if (!safeEqual(hash, user.hash)) throw Object.assign(new Error('Неверный пароль'), { field: 'password' });
        return startSession(user);
      });
    },

    logout: function () { localStorage.removeItem(SESSION_KEY); },

    current: function () {
      try {
        var s = JSON.parse(localStorage.getItem(SESSION_KEY));
        if (!s || !s.email) return null;
        var exists = readUsers().some(function (u) { return u.email === s.email; });
        return exists ? s : null;
      } catch (e) { return null; }
    },

    knownAccounts: function () {
      return readUsers().map(function (u) { return { email: u.email, name: u.name || '' }; });
    },

    prefsKey: function (email) { return 'btl.prefs.v1.' + normalizeEmail(email); }
  };

  root.BTLAuth = Auth;
})(typeof self !== 'undefined' ? self : this);
