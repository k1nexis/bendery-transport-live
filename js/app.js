/*
 * Бендеры Транспорт Live — интерфейс: вход, карта Leaflet, транспорт, «Я успею?».
 * Расчёты — в js/core.js, аккаунты — в js/auth.js, данные маршрутов — в js/data.js.
 */
(function () {
  'use strict';

  var C = window.BTLCore;
  var Auth = window.BTLAuth;
  var DATA = window.BENDERY_DATA;
  var SCHED = window.BENDERY_SCHEDULES || { routes: {}, sources: {} };

  // ---------- время (можно задать ?time=08:15 для проверки часов пик) ----------
  var timeOffsetMs = 0;
  var timeOverridden = false;
  (function () {
    var m = /[?&]time=(\d{1,2}):(\d{2})/.exec(location.search);
    if (!m) return;
    var now = new Date();
    var clock = C.cityClock(now);
    var wantMin = (+m[1]) * 60 + (+m[2]);
    var haveMin = clock.hour * 60 + clock.minute;
    timeOffsetMs = (wantMin - haveMin) * 60000 - clock.second * 1000;
    timeOverridden = true;
  })();
  function now() { return new Date(Date.now() + timeOffsetMs); }

  // ---------- утилиты DOM ----------
  function $(sel, root) { return (root || document).querySelector(sel); }
  // Элемент для записи: если его нет на странице (устаревшая разметка), пишем в «пустышку»,
  // а не роняем всё приложение
  function $s(sel) {
    var n = $(sel);
    if (!n) { console.warn('Нет элемента ' + sel); n = document.createElement('div'); }
    return n;
  }
  // Подписка на событие без падения всего приложения, если элемента нет на странице
  function on(sel, evt, fn, opts) {
    var n = $(sel);
    if (!n) { console.warn('Нет элемента ' + sel + ' — обработчик «' + evt + '» пропущен'); return null; }
    n.addEventListener(evt, fn, opts);
    return n;
  }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') e.className = attrs[k];
      else if (k === 'text') e.textContent = attrs[k];
      else if (k === 'html') e.innerHTML = attrs[k];
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== null && attrs[k] !== undefined) e.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function clockText(d) { var c = C.cityClock(d); return pad(c.hour) + ':' + pad(c.minute); }

  var toastTimer = null;
  function toast(msg, kind, ms, action) {
    var t = $('#toast'); if (!t) return;
    t.textContent = msg; t.className = 'toast' + (kind ? ' ' + kind : ''); t.hidden = false;
    if (action) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'toast-act'; b.textContent = action.label;
      b.addEventListener('click', function () { t.hidden = true; action.fn(); });
      t.appendChild(b);
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, ms || 4500);
  }

  // ---------- данные ----------
  var STOPS = DATA.stops; // id -> {name, lat, lng}
  var ROUTES = DATA.routes.map(function (r) { return C.prepareRoute(r, STOPS, SCHED.routes[r.id]); });

  // Плотность рейсов по часам (будний день) из опубликованных графиков — вход расчёта пробок.
  (function () {
    var counts = new Array(24).fill(0), probe = new Date(Date.UTC(2026, 11, 1, 10, 0)); // вторник
    ROUTES.forEach(function (r) { C.tripsForDay(r, probe).forEach(function (t) { counts[Math.floor(t.depMin / 60) % 24]++; }); });
    var mx = Math.max.apply(null, counts) || 1;
    C.setScheduleDensity(counts.map(function (c) { return c / mx; }));
  })();
  var ROUTE_BY_ID = {};
  ROUTES.forEach(function (r) { ROUTE_BY_ID[r.id] = r; });
  var STOP_ROUTES = {}; // stopId -> [{route, index}]
  ROUTES.forEach(function (r) {
    r.stops.forEach(function (s, i) { (STOP_ROUTES[s.id] = STOP_ROUTES[s.id] || []).push({ route: r, index: i }); });
  });
  var STOP_IDS = Object.keys(STOPS).filter(function (id) { return STOP_ROUTES[id]; })
    .sort(function (a, b) { return STOPS[a].name.localeCompare(STOPS[b].name, 'ru'); });

  function routeLabel(r) { return (r.type === 'bus' ? 'Льготный автобус' : C.TYPES[r.type].label) + ' № ' + r.ref; }
  function routeAliases(r) { var sc = SCHED.routes[r.id]; return (sc && sc.alias) || []; }
  function dirTerminal(r, dir) { return dir === 'l' ? 'по кольцу' : (dir === 'f' ? r.terminalB : r.terminalA); }
  function bullet(r) { return el('span', { class: 'bullet ' + r.type, text: r.ref }); }
  function stopLatLng(id) { return [STOPS[id].lat, STOPS[id].lng]; }

  // ---------- состояние ----------
  var state = {
    user: null,
    prefs: { pace: 'normal', target: null, filter: 'all', route: 'auto' },
    vehicles: [],
    userPos: null,          // «Я здесь»: {lat, lng, accuracy, source: 'gps'|'demo'|'manual', label}
    picking: false,         // режим «Указать на карте»
    highlight: null,        // id маршрута
    pickedVehicle: null,    // id машины, выбранной в списке прибытий
    lastCheck: null,
    sheet: 'half'
  };

  function savePrefs() {
    if (!state.user) return;
    try { localStorage.setItem(Auth.prefsKey(state.user.email), JSON.stringify(state.prefs)); } catch (e) { /* хранилище заполнено */ }
  }
  function loadPrefs() {
    var p = null;
    try { p = JSON.parse(localStorage.getItem(Auth.prefsKey(state.user.email))); } catch (e) { p = null; }
    state.prefs = Object.assign({ pace: 'normal', target: null, filter: 'all', route: 'auto' }, p || {});
    delete state.prefs.current; // v1.1: «текущая остановка» больше не используется
    if (state.prefs.target && !STOPS[state.prefs.target]) state.prefs.target = null;
    if (!C.PACES[state.prefs.pace]) state.prefs.pace = 'normal';
  }

  // =====================================================================
  //  ВХОД И РЕГИСТРАЦИЯ
  // =====================================================================
  // Приложение открыто внутри Android-обёртки (android/, своя метка в User-Agent).
  var IN_ANDROID_APP = /BenderyTransportApp\//.test(navigator.userAgent);
  var authMode = 'login';

  function setAuthMode(mode) {
    authMode = mode;
    $s('#tab-login').setAttribute('aria-selected', String(mode === 'login'));
    $s('#tab-register').setAttribute('aria-selected', String(mode === 'register'));
    $all('[data-only="register"]').forEach(function (n) { n.hidden = mode !== 'register'; });
    $s('#auth-submit').textContent = mode === 'login' ? 'Войти' : 'Создать аккаунт';
    $s('#auth-password').setAttribute('autocomplete', mode === 'login' ? 'current-password' : 'new-password');
    $s('#auth-switch').innerHTML = mode === 'login'
      ? 'Нет аккаунта? <button type="button" class="link" data-mode="register">Зарегистрироваться</button>'
      : 'Уже есть аккаунт? <button type="button" class="link" data-mode="login">Войти</button>';
    clearAuthErrors();
  }

  function clearAuthErrors() {
    ['email', 'password', 'password2', 'form'].forEach(function (f) {
      var e = $('#err-' + f); if (e) e.textContent = '';
      var i = $('#auth-' + f); if (i) i.removeAttribute('aria-invalid');
    });
  }
  function showAuthError(field, msg) {
    var target = $('#err-' + field) || $('#err-form');
    target.textContent = msg;
    var input = $('#auth-' + field);
    if (input) { input.setAttribute('aria-invalid', 'true'); input.focus(); }
  }

  function renderKnownAccounts() {
    var list = Auth.knownAccounts();
    var box = $('#known-accounts'), wrap = $('#known-list');
    wrap.innerHTML = '';
    box.hidden = list.length === 0;
    list.forEach(function (u) {
      wrap.appendChild(el('button', {
        type: 'button', text: u.name ? u.name + ' · ' + u.email : u.email,
        onclick: function () { setAuthMode('login'); $s('#auth-email').value = u.email; $s('#auth-password').value = ''; $s('#auth-password').focus(); }
      }));
    });
  }

  function initAuth() {
    document.addEventListener('click', function (e) {
      var b = e.target.closest('[data-mode]');
      if (b && $('#auth').contains(b)) setAuthMode(b.getAttribute('data-mode'));
    });
    on('#pw-toggle', 'click', function () {
      var i = $('#auth-password');
      var show = i.type === 'password';
      i.type = show ? 'text' : 'password';
      this.textContent = show ? 'Скрыть' : 'Показать';
      this.setAttribute('aria-label', show ? 'Скрыть пароль' : 'Показать пароль');
    });
    on('#auth-form', 'submit', function (e) {
      e.preventDefault();
      clearAuthErrors();
      var email = $s('#auth-email').value.trim();
      var pass = $s('#auth-password').value;
      if (!C.validateEmail(email)) return showAuthError('email', 'Введите корректный email, например ivan@mail.ru');
      if (pass.length < Auth.MIN_PASSWORD) return showAuthError('password', 'Пароль должен быть не короче ' + Auth.MIN_PASSWORD + ' символов');
      if (authMode === 'register' && pass !== $s('#auth-password2').value) return showAuthError('password2', 'Пароли не совпадают');
      var btn = $('#auth-submit');
      btn.disabled = true; btn.textContent = authMode === 'login' ? 'Проверяем…' : 'Создаём…';
      var p = authMode === 'login' ? Auth.login(email, pass) : Auth.register(email, pass, $s('#auth-name').value);
      p.then(function (session) {
        $('#auth-form').reset();
        enterApp(session, authMode === 'register');
      }).catch(function (err) {
        showAuthError(err.field || 'form', err.message || 'Не удалось войти');
      }).then(function () {
        btn.disabled = false; btn.textContent = authMode === 'login' ? 'Войти' : 'Создать аккаунт';
      });
    });
  }

  function showAuth() {
    stopLoops();
    $('#app').hidden = true;
    $('#auth').hidden = false;
    setAuthMode(Auth.knownAccounts().length ? 'login' : 'register');
    renderKnownAccounts();
    document.title = 'Вход — Бендеры Транспорт Live';
  }

  function enterApp(session, isNew) {
    state.user = session;
    loadPrefs();
    $('#auth').hidden = true;
    $('#app').hidden = false;
    document.title = 'Бендеры Транспорт Live';
    var name = session.name || session.email.split('@')[0];
    $s('#avatar-letter').textContent = name.charAt(0).toUpperCase();
    $s('#profile-name').textContent = name;
    $s('#profile-email').textContent = session.email;
    startApp();
    toast(isNew ? 'Аккаунт создан. Добро пожаловать, ' + name + '!' : 'Вы вошли как ' + session.email);
  }

  // =====================================================================
  //  КАРТА
  // =====================================================================
  var map = null, layers = {};

  function initMap() {
    if (map) { setTimeout(function () { map.invalidateSize(); }, 50); return; }
    map = L.map('map', { zoomControl: false, attributionControl: true, minZoom: 11, maxZoom: 19, tap: true })
      .setView([C.CITY_CENTER.lat, C.CITY_CENTER.lng], 14);
    map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');
    // Стандартная карта улиц OpenStreetMap с подписями улиц и районов.
    // Запасной слой — OSM France (тот же стиль данных, другой сервер); переключается
    // автоматически, если основной сервер не отдаёт тайлы.
    var attribution = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">участники OpenStreetMap</a>';
    var osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: attribution });
    var osmfr = L.tileLayer('https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png', {
      subdomains: 'abc', maxZoom: 20, attribution: attribution + ' · сервер <a href="https://www.openstreetmap.fr" target="_blank" rel="noopener">OSM France</a>'
    });
    osm.addTo(map);
    var tileErrors = 0, switched = false;
    osm.on('tileerror', function () {
      tileErrors++;
      if (!switched && tileErrors >= 6 && map.hasLayer(osm)) {
        switched = true; map.removeLayer(osm); osmfr.addTo(map);
        toast('Основной сервер карты не отвечает — переключились на резервный OpenStreetMap.', 'warn');
      }
    });
    L.control.zoom({ position: 'topright', zoomInTitle: 'Приблизить', zoomOutTitle: 'Отдалить' }).addTo(map);
    L.control.layers({ 'Карта улиц OpenStreetMap': osm, 'OpenStreetMap (резервный сервер)': osmfr }, null, { position: 'topright' }).addTo(map);
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);

    map.createPane('routesPane').style.zIndex = 410;
    map.createPane('trafficPane').style.zIndex = 420;
    map.createPane('walkPane').style.zIndex = 430;
    map.createPane('stopsPane').style.zIndex = 450;
    map.createPane('vehiclesPane').style.zIndex = 620;

    layers.routes = L.layerGroup().addTo(map);
    layers.traffic = L.layerGroup().addTo(map);
    layers.walk = L.layerGroup().addTo(map);
    layers.stops = L.layerGroup().addTo(map);
    layers.vehicles = L.layerGroup().addTo(map);
    layers.me = L.layerGroup().addTo(map);

    drawRoutes();
    drawStops();
    map.on('click', function (e) {
      if (state.picking) { setPicking(false); var sg = setMyPosition({ lat: e.latlng.lat, lng: e.latlng.lng, accuracy: 0, source: 'manual' }, true); toast('«Я здесь» — указано на карте.' + (sg ? ' Цель — ближайшая остановка «' + STOPS[sg.id].name + '».' : ' Путь до цели пересчитан.')); openSheet('half'); return; }
      if (state.highlight && !state.lastCheck) setHighlight(null);
    });
  }

  // ---------- маршруты на карте ----------
  var routeLines = {};
  function drawRoutes() {
    ROUTES.forEach(function (r) {
      var latlngs = r.points.map(function (p) { return [p.lat, p.lng]; });
      var casing = L.polyline(latlngs, { pane: 'routesPane', color: '#ffffff', weight: 7, opacity: 0.0, interactive: false });
      var line = L.polyline(latlngs, { pane: 'routesPane', color: C.TYPES[r.type].color, weight: 4, opacity: 0.55, lineJoin: 'round' });
      line.on('click', function (e) {
        L.DomEvent.stopPropagation(e);
        setHighlight(r.id, false);
        L.popup({ maxWidth: 320, autoPanPaddingTopLeft: popupPad() }).setLatLng(e.latlng).setContent(routePopup(r)).openOn(map);
      });
      line.bindTooltip(routeLabel(r) + ': ' + r.name, { sticky: true, direction: 'top', opacity: 0.95 });
      routeLines[r.id] = { line: line, casing: casing };
      casing.addTo(layers.routes); line.addTo(layers.routes);
    });
  }

  function routePopup(r) {
    var wrap = el('div', { class: 'pop' });
    wrap.appendChild(el('h3', {}, [bullet(r), ' ', routeLabel(r)]));
    wrap.appendChild(el('div', { class: 'sub', text: r.name }));
    wrap.appendChild(scheduleBlock(r));
    return wrap;
  }

  /** Отступ автопрокрутки попапов: на ПК слева панель, сверху шапка и фильтры. */
  function popupPad() { return window.innerWidth >= 900 ? L.point(430, 150) : L.point(16, 130); }

  function typeVisible(type) { return state.prefs.filter === 'all' || state.prefs.filter === type; }

  function styleRoutes() {
    ROUTES.forEach(function (r) {
      var o = routeLines[r.id];
      var visible = typeVisible(r.type);
      var hl = state.highlight;
      if (!visible && hl !== r.id) { o.line.setStyle({ opacity: 0, weight: 4 }); o.casing.setStyle({ opacity: 0 }); return; }
      if (hl && hl !== r.id) { o.line.setStyle({ opacity: 0.16, weight: 3 }); o.casing.setStyle({ opacity: 0 }); }
      else if (hl === r.id) { o.line.setStyle({ opacity: 0.95, weight: 6 }); o.casing.setStyle({ opacity: 0.95, weight: 11 }); o.casing.bringToFront(); o.line.bringToFront(); }
      else { o.line.setStyle({ opacity: 0.55, weight: 4 }); o.casing.setStyle({ opacity: 0 }); }
    });
  }

  /** Загрузка участков выделенного маршрута — цветные отрезки поверх линии. */
  function drawTraffic() {
    layers.traffic.clearLayers();
    var r = state.highlight && ROUTE_BY_ID[state.highlight];
    if (!r) return;
    var t = now(), stepM = 250, seg = [], lastColor = null;
    for (var d = 0; d <= r.length; d += stepM) {
      var a = C.locate(r, d), b = C.locate(r, Math.min(r.length, d + stepM));
      var mid = C.locate(r, Math.min(r.length, d + stepM / 2));
      var lvl = C.congestionLevel(C.congestionAt(mid.lat, mid.lng, t));
      // точки внутри отрезка — чтобы цветная линия шла по дороге
      var pts = [[a.lat, a.lng]];
      for (var i = 0; i < r.cum.length; i++) if (r.cum[i] > d && r.cum[i] < d + stepM) pts.push([r.points[i].lat, r.points[i].lng]);
      pts.push([b.lat, b.lng]);
      L.polyline(pts, { pane: 'trafficPane', color: lvl.color, weight: 5, opacity: 0.95, interactive: false, lineCap: 'butt' }).addTo(layers.traffic);
    }
  }

  function setHighlight(routeId, fit) {
    state.highlight = routeId;
    styleRoutes();
    drawTraffic();
    styleVehicles();
    renderRouteList();
    if (routeId && fit) {
      var r = ROUTE_BY_ID[routeId];
      map.flyToBounds(routeLines[r.id].line.getBounds(), { padding: fitPadding(), duration: 0.8, maxZoom: 15 });
    }
  }

  function fitPadding() {
    var desktop = window.innerWidth >= 900;
    return desktop ? [60, 60] : [40, 40];
  }
  function fitOptions(maxZoom) {
    var desktop = window.innerWidth >= 900;
    if (desktop) return { paddingTopLeft: [420, 140], paddingBottomRight: [70, 50], maxZoom: maxZoom || 16, duration: 0.8 };
    var sheet = $('#panel').getBoundingClientRect();
    var bottomPad = Math.max(40, window.innerHeight - sheet.top + 20);
    return { paddingTopLeft: [30, 120], paddingBottomRight: [30, bottomPad], maxZoom: maxZoom || 16, duration: 0.8 };
  }

  // ---------- остановки ----------
  var stopMarkers = {};
  function stopIcon(id) {
    var cls = 'stop-pin';
    if (id === state.prefs.target) cls += ' is-target';
    return L.divIcon({ className: '', html: '<div class="' + cls + '"></div>', iconSize: [14, 14], iconAnchor: [7, 7], popupAnchor: [0, -8] });
  }

  function drawStops() {
    STOP_IDS.forEach(function (id) {
      var m = L.marker(stopLatLng(id), { icon: stopIcon(id), pane: 'stopsPane', title: STOPS[id].name, keyboard: true, riseOnHover: true });
      m.bindPopup(function () { return stopPopup(id); }, { maxWidth: 300, autoPanPaddingTopLeft: popupPad(), autoPanPaddingBottomRight: L.point(20, 40) });
      m.on('popupopen', function () { openPopup = { kind: 'stop', id: id, marker: m }; });
      m.on('popupclose', function () { if (openPopup && openPopup.marker === m) openPopup = null; });
      stopMarkers[id] = m;
    });
    refreshStops();
  }

  function refreshStops() {
    STOP_IDS.forEach(function (id) {
      var m = stopMarkers[id];
      var visible = STOP_ROUTES[id].some(function (x) { return typeVisible(x.route.type); }) || id === state.prefs.target;
      if (visible && !layers.stops.hasLayer(m)) layers.stops.addLayer(m);
      if (!visible && layers.stops.hasLayer(m)) layers.stops.removeLayer(m);
      m.setIcon(stopIcon(id));
      if (id === state.prefs.target) {
        if (!m.getTooltip()) m.bindTooltip('Цель', { permanent: true, direction: 'right', offset: [10, 0], className: 'stop-tag target', opacity: 1 });
      } else if (m.getTooltip()) {
        m.unbindTooltip();
      }
    });
  }

  function flashStop(id) {
    var m = stopMarkers[id]; if (!m) return;
    var node = m.getElement() && m.getElement().querySelector('.stop-pin');
    if (node) { node.classList.remove('is-flash'); void node.offsetWidth; node.classList.add('is-flash'); }
  }

  function stopPopup(id) {
    var wrap = el('div', { class: 'pop' });
    wrap.appendChild(el('h3', { text: STOPS[id].name }));
    var routes = el('div', { class: 'routes' });
    STOP_ROUTES[id].forEach(function (x) { routes.appendChild(bullet(x.route)); });
    wrap.appendChild(routes);
    var list = el('table', { 'data-k': 'arrivals' });
    wrap.appendChild(list);
    fillStopArrivals(list, id);
    if (state.userPos) {
      var wm = C.distance(state.userPos, STOPS[id]);
      wrap.appendChild(el('div', { class: 'sub', text: 'От точки «Я здесь»: ' + C.formatDistance(wm) + ' · пешком ≈ ' + C.formatDuration(C.walkSeconds(wm, state.prefs.pace)) }));
    }
    wrap.appendChild(el('div', { class: 'actions' }, [
      id === state.prefs.target
        ? el('span', { class: 'is-target-tag', text: '✓ Это моя цель' })
        : el('button', { type: 'button', class: 'primary', 'data-act': 'target', text: 'Цель — иду сюда', onclick: function () { setTarget(id, true); map.closePopup(); } }),
      id === state.prefs.target
        ? el('button', { type: 'button', class: 'danger', 'data-act': 'cancel-target', text: 'Отменить цель', onclick: function () { cancelTarget(); map.closePopup(); } })
        : null
    ].filter(Boolean)));
    wrap.appendChild(el('p', { class: 'fine', text: 'По опубликованному графику с автоматическим учётом пробок. Не GPS.' }));
    return wrap;
  }

  function fillStopArrivals(table, id) {
    var arr = arrivalsAt(id, 'auto', 5);
    table.innerHTML = '';
    if (!arr.length) { table.appendChild(el('tr', {}, [el('td', { text: 'В ближайшие 2 часа рейсов по графику нет' })])); return; }
    arr.forEach(function (a) {
      table.appendChild(el('tr', {}, [
        el('td', {}, [bullet(a.route), ' → ' + dirTerminal(a.route, a.dir)]),
        el('td', { class: 'eta-cell', html: esc(C.formatShortEta(a.seconds)) + '<small>' + esc(arrivalNote(a)) + '</small>' })
      ]));
    });
  }

  /** «по графику 08:21» или «график 08:21, +3 мин пробки». */
  function arrivalNote(a) {
    var planned = clockText(new Date(a.plannedAt));
    var d = Math.round(a.delay / 60);
    return d >= 1 ? 'график ' + planned + ' · +' + d + ' мин' : 'по графику ' + planned;
  }

  // ---------- транспорт ----------
  var vehicleMarkers = {};
  var vehicleById = {};
  /** Синхронизирует машины на карте с рейсами, которые сейчас на линии по графику. */
  function syncFleet() {
    var t = now(), alive = {}, changed = false;
    ROUTES.forEach(function (r) {
      C.activeTrips(r, t).forEach(function (trip) {
        alive[trip.id] = true;
        if (vehicleById[trip.id]) return;
        var v = C.vehicleForTrip(r, trip);
        C.updateVehicle(r, v, t);
        vehicleById[v.id] = v;
        state.vehicles.push(v);
        var html = '<div class="veh ' + r.type + '"><div class="veh-arrow"></div><div class="veh-body">' + esc(r.ref) + '</div></div>';
        var pos = C.locate(r, v.s);
        var m = L.marker([pos.lat, pos.lng], {
          icon: L.divIcon({ className: '', html: html, iconSize: [34, 34], iconAnchor: [17, 17], popupAnchor: [0, -16] }),
          pane: 'vehiclesPane', keyboard: false, title: routeLabel(r)
        });
        m.bindPopup(function () { return vehiclePopup(v); }, { maxWidth: 290, autoPanPaddingTopLeft: popupPad() });
        m.on('click', function () { setHighlight(r.id, false); });
        m.on('popupopen', function () { openPopup = { kind: 'vehicle', id: v.id, marker: m }; });
        m.on('popupclose', function () { if (openPopup && openPopup.marker === m) openPopup = null; });
        vehicleMarkers[v.id] = m;
        changed = true;
      });
    });
    state.vehicles = state.vehicles.filter(function (v) {
      if (alive[v.id]) return true;
      var m = vehicleMarkers[v.id];
      if (m) { if (openPopup && openPopup.marker === m) map.closePopup(); layers.vehicles.removeLayer(m); }
      delete vehicleMarkers[v.id]; delete vehicleById[v.id];
      changed = true;
      return false;
    });
    if (changed) { updateCounts(); styleVehicles(); }
  }

  function resetFleet() {
    layers.vehicles.clearLayers();
    vehicleMarkers = {}; vehicleById = {}; state.vehicles = [];
    syncFleet();
  }

  function updateCounts() {
    var counts = { all: 0, trolleybus: 0, minibus: 0, bus: 0 };
    state.vehicles.forEach(function (v) { var t = ROUTE_BY_ID[v.routeId].type; counts[t]++; counts.all++; });
    $all('[data-count]').forEach(function (n) { n.textContent = counts[n.getAttribute('data-count')]; });
  }

  function styleVehicles() {
    state.vehicles.forEach(function (v) {
      var r = ROUTE_BY_ID[v.routeId], m = vehicleMarkers[v.id];
      var visible = typeVisible(r.type) || state.highlight === r.id;
      if (visible && !layers.vehicles.hasLayer(m)) layers.vehicles.addLayer(m);
      if (!visible && layers.vehicles.hasLayer(m)) layers.vehicles.removeLayer(m);
      var node = m.getElement() && m.getElement().querySelector('.veh');
      if (node) {
        node.classList.toggle('is-dim', !!state.highlight && state.highlight !== r.id);
        node.classList.toggle('is-picked', state.pickedVehicle === v.id);
      }
    });
  }

  function renderVehicleMarkers() {
    state.vehicles.forEach(function (v) {
      var m = vehicleMarkers[v.id];
      if (!layers.vehicles.hasLayer(m)) return;
      var r = ROUTE_BY_ID[v.routeId];
      var pos = C.locate(r, v.s);
      m.setLatLng([pos.lat, pos.lng]);
      var root = m.getElement();
      if (!root) return;
      var arrow = root.querySelector('.veh-arrow');
      if (arrow) {
        var prev = v._brg === undefined ? pos.bearing : v._brg;
        var delta = ((pos.bearing - prev + 540) % 360) - 180; // кратчайший поворот
        v._brg = prev + delta;
        arrow.style.transform = 'rotate(' + v._brg.toFixed(1) + 'deg)';
      }
      var veh = root.querySelector('.veh');
      if (veh) veh.classList.toggle('is-stopped', v.dwell > 0);
      if (veh) veh.classList.toggle('is-late', v.delay >= 180);
    });
  }

  function vehiclePopup(v) {
    var r = ROUTE_BY_ID[v.routeId];
    var wrap = el('div', { class: 'pop' });
    wrap.appendChild(el('h3', {}, [bullet(r), ' ', routeLabel(r)]));
    wrap.appendChild(el('div', { class: 'sub', text: r.name }));
    var kv = el('div', { class: 'kv' });
    function row(label, key) { kv.appendChild(el('span', { text: label })); kv.appendChild(el('b', { 'data-k': key })); }
    row('Направление', 'dir'); row('Рейс', 'trip'); row('Скорость', 'speed'); row('Ближайшая остановка', 'next'); row('Прибытие', 'nexteta'); row('Относительно графика', 'delay'); row('Загрузка участка', 'load');
    wrap.appendChild(kv);
    wrap.appendChild(el('div', { class: 'actions' }, [
      el('button', { type: 'button', class: 'primary', text: 'Показать маршрут', onclick: function () { setHighlight(r.id, true); map.closePopup(); } }),
      el('button', { type: 'button', text: 'Выбрать для «Я успею?»', onclick: function () { chooseVehicle(v); map.closePopup(); } })
    ]));
    wrap.appendChild(el('p', { class: 'fine', text: 'Положение рассчитано по графику рейса и пробкам, это не GPS.' }));
    fillVehiclePopup(wrap, v);
    return wrap;
  }

  function fillVehiclePopup(wrap, v) {
    var r = ROUTE_BY_ID[v.routeId], t = now();
    var pos = C.locate(r, v.s);
    var ns = C.nextStop(r, v, t);
    var lvl = C.congestionLevel(C.congestionAt(pos.lat, pos.lng, t));
    function set(k, text) { var n = wrap.querySelector('[data-k="' + k + '"]'); if (n) n.textContent = text; }
    set('dir', '→ ' + C.headingTerminal(r, v));
    set('trip', 'отправление ' + C.fmtHM(v.trip.depMin) + ' от «' + (v.trip.dir === 'b' ? r.terminalB : r.terminalA) + '»');
    set('speed', v.dwell > 0 ? 'стоит на остановке' : Math.round(v.speed * 3.6) + ' км/ч');
    set('next', ns ? ns.stop.name : '—');
    set('nexteta', !ns ? '—' : (ns.here && v.dwell > 0 ? 'стоит здесь' : C.formatShortEta(ns.seconds) + ' · ' + C.formatDistance(ns.meters)));
    var dm = Math.round(v.delay / 60);
    set('delay', dm >= 1 ? 'опаздывает на ' + dm + ' мин из-за пробок' : 'идёт по графику');
    set('load', lvl.label + ' (' + lvl.score + '/10)');
  }

  /** Пользователь выбрал машину в попапе — подставляем её маршрут и ближайшую остановку по ходу. */
  function chooseVehicle(v) {
    var r = ROUTE_BY_ID[v.routeId];
    var dest = walkDest();
    var idx = dest ? indexOnRoute(r, dest) : -1;
    if (idx < 0) {
      // цель не на этом маршруте — ближайшая к «Я здесь» остановка маршрута, иначе следующая по ходу машины
      var pick = null;
      if (state.userPos) r.stops.forEach(function (s) { var d = C.distance(state.userPos, STOPS[s.id]); if (!pick || d < pick.d) pick = { id: s.id, d: d }; });
      if (!pick) { var ns = C.nextStop(r, v, now()); if (ns) pick = { id: ns.stop.id }; }
      if (pick) { setTarget(pick.id, false); toast('Цель — «' + STOPS[pick.id].name + '»: ' + (state.userPos ? 'ближайшая к вам остановка этого маршрута.' : 'следующая по ходу этой машины.')); }
      dest = walkDest(); idx = indexOnRoute(r, dest);
    }
    var eta = C.etaToStop(r, v, idx, now(), 'any');
    state.prefs.route = r.id + ':' + (eta ? eta.dir : 'any');
    state.pickedVehicle = v.id;
    savePrefs();
    renderRouteSelect();
    setHighlight(r.id, false);
    updateTrip();
    openSheet('half');
  }

  function indexOnRoute(r, stopId) {
    for (var i = 0; i < r.stops.length; i++) if (r.stops[i].id === stopId) return i;
    return -1;
  }

  /** Машина рейса: на линии — объект с маркером, ещё не вышел — рейс без маркера. */
  var pendingVehicles = {};
  function vehicleOf(route, trip) {
    if (vehicleById[trip.id]) return vehicleById[trip.id];
    if (Object.keys(pendingVehicles).length > 3000) pendingVehicles = {};
    if (!pendingVehicles[trip.id]) { var v = C.vehicleForTrip(route, trip); v.s = trip.dir === 'b' ? route.length : 0; v.pending = true; pendingVehicles[trip.id] = v; }
    return pendingVehicles[trip.id];
  }

  /** Ближайшие прибытия к остановке по графику (вышедшие и ещё не отправившиеся рейсы). */
  function arrivalsAt(stopId, routeChoice, limit) {
    if (!stopId || !STOP_ROUTES[stopId]) return [];
    var t = now(), out = [];
    var wantRoute = null, wantDir = null;
    if (routeChoice && routeChoice !== 'auto') { var parts = routeChoice.split(':'); wantRoute = parts[0]; wantDir = parts[1]; }
    STOP_ROUTES[stopId].forEach(function (x) {
      var r = x.route;
      if (wantRoute && r.id !== wantRoute) return;
      if (!wantRoute && !typeVisible(r.type)) return;
      C.upcomingArrivals(r, x.index, t, wantDir || 'any', 150).forEach(function (a) {
        out.push({ vehicle: vehicleOf(r, a.trip), route: r, index: x.index, dir: a.dir, seconds: a.seconds, freeSeconds: a.freeSeconds,
          delay: a.delay, plannedAt: a.plannedAt, departed: a.departed });
      });
    });
    out.sort(function (a, b) { return a.seconds - b.seconds; });
    return limit ? out.slice(0, limit) : out;
  }

  // =====================================================================
  //  ГЕОЛОКАЦИЯ
  // =====================================================================
  var meMarker = null, meCircle = null;
  var ME_SOURCES = {
    gps: { title: 'Я здесь', status: 'по GPS' },
    demo: { title: 'Я здесь (демонстрационная точка)', status: 'демонстрационная точка' },
    manual: { title: 'Я здесь (указано на карте)', status: 'указано вручную' }
  };

  function mePopupHtml(pos) {
    var sub = pos.source === 'gps' ? 'Определено по GPS, точность ± ' + Math.round(pos.accuracy) + ' м'
      : pos.source === 'demo' ? esc(pos.label) + ' — настоящие координаты недоступны'
      : 'Указано вами на карте';
    return '<div class="pop"><h3>' + ME_SOURCES[pos.source].title + '</h3><div class="sub">' + sub + '</div>'
      + '<p class="fine">Перетащите точку, если она стоит не там. Путь до цели считается от неё.</p></div>';
  }

  /** Рисует «Я здесь»: точку с подписью и круг точности (для GPS). Точку можно перетащить. */
  function drawMe() {
    var pos = state.userPos;
    layers.me.clearLayers(); meMarker = meCircle = null;
    if (!pos) return;
    if (pos.source !== 'manual') {
      meCircle = L.circle([pos.lat, pos.lng], { radius: Math.max(15, pos.accuracy || 50), color: pos.source === 'demo' ? '#7b4dd6' : '#1c64d8', weight: 1.5, fillOpacity: 0.12, interactive: false }).addTo(layers.me);
    }
    meMarker = L.marker([pos.lat, pos.lng], {
      icon: L.divIcon({ className: '', html: '<div class="me-dot ' + pos.source + '"></div>', iconSize: [22, 22], iconAnchor: [11, 11], popupAnchor: [0, -12] }),
      zIndexOffset: 1000, title: ME_SOURCES[pos.source].title, draggable: true, autoPan: true
    }).addTo(layers.me);
    meMarker.bindTooltip('Я здесь', { permanent: true, direction: 'top', offset: [0, -12], className: 'me-tag ' + pos.source, opacity: 1 });
    meMarker.bindPopup(mePopupHtml(pos), { autoPanPaddingTopLeft: popupPad() });
    meMarker.on('dragstart', function () { if (meCircle) layers.me.removeLayer(meCircle); });
    meMarker.on('dragend', function () { var ll = meMarker.getLatLng(); setMyPosition({ lat: ll.lat, lng: ll.lng, accuracy: 0, source: 'manual' }, false); });
  }

  function renderMeStatus() {
    var box = $('#me-status'); if (!box) return;
    var pos = state.userPos;
    if (!pos) { box.className = 'me-status empty'; box.innerHTML = '<span>Местоположение ещё не определено. Нажмите <b>«Определить, где я»</b>.</span>'; return; }
    var t = pos.source === 'gps' ? 'по GPS, точность ± ' + Math.round(pos.accuracy) + ' м'
      : pos.source === 'demo' ? 'демонстрационная точка: ' + esc(pos.label)
      : 'указано на карте';
    var near = nearestStop(pos);
    box.className = 'me-status ' + pos.source;
    box.innerHTML = '<i class="me-dot-sm ' + pos.source + '"></i><span><b>Я здесь</b> — ' + t
      + (near ? '<small>Ближайшая остановка: «' + esc(STOPS[near.id].name) + '», ' + C.formatDistance(near.d) + '</small>' : '') + '</span>';
  }

  /** Новая точка «Я здесь». Цель не трогаем, если пользователь её уже выбрал. */
  function setMyPosition(pos, fly) {
    state.userPos = pos;
    state.lastCheck = null;
    drawMe(); renderMeStatus();
    var suggested = null;
    if (!state.prefs.target && !state.prefs.targetCleared) {
      var n = nearestStop(pos);
      if (n) { suggested = n; setTarget(n.id, false, true); }
    }
    updateTrip(); hideResult();
    if (fly) map.flyTo([pos.lat, pos.lng], Math.max(map.getZoom(), 16), { duration: 1.1 });
    return suggested;
  }

  function setPicking(on) {
    state.picking = !!on;
    var b = $('#me-pick');
    if (b) {
      b.setAttribute('aria-pressed', String(state.picking));
      b.classList.toggle('is-on', state.picking);
      b.textContent = state.picking ? 'Коснитесь карты…' : 'Указать на карте';
    }
    var m = $('#map'); if (m) m.classList.toggle('is-picking', state.picking);
    if (state.picking) { toast('Коснитесь карты там, где вы сейчас находитесь.'); openSheet('collapsed'); }
  }

  /**
   * «Где я сейчас»: сначала точное определение (GPS), при тайм-ауте или ошибке — быстрое
   * по сети (Wi-Fi/IP, так работают ПК без GPS), при запрете или неудаче — демонстрационная
   * точка в центре с подсказкой «Указать на карте». Кнопка никогда не «молчит».
   */
  var locating = null;
  function locateMe(then) {
    if (locating) { toast('Уже определяю, где вы… Можно не ждать и указать себя на карте.', null, 5000, { label: 'Указать на карте', fn: function () { setPicking(true); } }); return; }
    var btns = [$('#locate-btn'), $('#me-locate')].filter(Boolean);
    var run = locating = { done: false };
    btns.forEach(function (b) { b.classList.add('is-busy'); b.disabled = true; b.setAttribute('aria-busy', 'true'); });
    setPicking(false);
    var box = $('#me-status');
    if (box) { box.className = 'me-status locating'; box.innerHTML = '<i class="spin" aria-hidden="true"></i><span><b>Определяю, где вы…</b><small>Разрешите доступ к местоположению, если браузер спросит. На ПК без GPS это может занять до 20 секунд.</small></span>'; }
    toast('Определяю ваше местоположение…', null, 20000);
    var watchdog = setTimeout(function () { finish(null, 'Браузер не ответил за 20 секунд.'); }, 20000);

    function finish(pos, reason) {
      if (run.done) return;
      run.done = true; locating = null; clearTimeout(watchdog);
      btns.forEach(function (b) { b.classList.remove('is-busy'); b.disabled = false; b.removeAttribute('aria-busy'); });
      if (pos) {
        var s = setMyPosition(pos, true);
        toast('Вы здесь: точность ± ' + Math.round(pos.accuracy) + ' м.' + (s ? ' Цель — ближайшая остановка «' + STOPS[s.id].name + '», ' + C.formatDistance(s.d) + '. Можно выбрать другую.' : ''));
      } else {
        var p = C.DEMO_POINT;
        var d = setMyPosition({ lat: p.lat, lng: p.lng, accuracy: 60, source: 'demo', label: p.label }, true);
        toast(reason + ' Показываем демонстрационную точку «Я здесь»: ' + p.label + '.'
          + (d ? ' Цель — ближайшая остановка «' + STOPS[d.id].name + '».' : '') + ' Укажите себя на карте или перетащите точку.',
          'warn', 12000, { label: 'Указать на карте', fn: function () { setPicking(true); } });
      }
      if (then) then();
    }
    function accept(g) {
      var pos = { lat: g.coords.latitude, lng: g.coords.longitude, accuracy: g.coords.accuracy || 50, source: 'gps' };
      if (!C.isNearCity(pos)) {
        var km = C.distance(pos, C.CITY_CENTER) / 1000;
        return finish(null, 'Вы примерно в ' + (km >= 10 ? Math.round(km) : km.toFixed(1).replace('.', ',')) + ' км от Бендер.');
      }
      finish(pos);
    }
    function deniedText() {
      if (IN_ANDROID_APP) return 'Доступ к местоположению запрещён. Разрешить: «Настройки» Android → «Приложения» → «Бендеры Транспорт» → «Разрешения» → «Местоположение». Также включите геолокацию в шторке телефона.';
      return 'Доступ к местоположению запрещён. Разрешить: значок замка слева от адреса → «Разрешения» → «Расположение»'
        + (/Windows/.test(navigator.userAgent) ? '; в Windows ещё «Параметры» → «Конфиденциальность» → «Расположение».' : '.');
    }

    if (!('geolocation' in navigator)) return finish(null, 'Геолокация недоступна в этом браузере.');
    if (window.isSecureContext === false) return finish(null, 'Геолокация работает только по https.');

    function attempt(high) {
      try {
        navigator.geolocation.getCurrentPosition(accept, function (err) {
          if (run.done) return;
          if (err && err.code === 1) return finish(null, deniedText());
          if (high) return attempt(false); // GPS не ответил — пробуем быстрое определение по сети
          finish(null, err && err.code === 3 ? 'Не удалось определить место вовремя.' : 'Координаты сейчас недоступны (на ПК может быть выключена служба расположения).');
        }, high ? { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 } : { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 });
      } catch (e) { finish(null, 'Геолокация не сработала.'); }
    }
    if (navigator.permissions && navigator.permissions.query) {
      navigator.permissions.query({ name: 'geolocation' }).then(function (st) {
        if (st.state === 'denied') finish(null, deniedText()); else attempt(true);
      }, function () { attempt(true); });
    } else attempt(true);
  }

  function nearestStop(pos) {
    var best = C.nearestStops(pos, STOPS, STOP_IDS.filter(function (id) {
      return STOP_ROUTES[id].some(function (x) { return typeVisible(x.route.type); });
    }), 1)[0];
    return best ? { id: best.id, d: best.meters } : null;
  }

  // =====================================================================
  //  ПОЕЗДКА: «Я здесь» → цель-остановка, темп, «Я успею?»
  // =====================================================================
  function stopOptionLabel(id) {
    var refs = STOP_ROUTES[id].map(function (x) { return x.route.ref; });
    refs = refs.filter(function (v, i) { return refs.indexOf(v) === i; });
    return STOPS[id].name + ' — ' + refs.join(', ');
  }

  function fillStopSelect(sel, placeholder, value) {
    sel.innerHTML = '';
    sel.appendChild(el('option', { value: '', text: placeholder }));
    STOP_IDS.forEach(function (id) { sel.appendChild(el('option', { value: id, text: stopOptionLabel(id) })); });
    sel.value = value || '';
  }

  function setTarget(id, fly, auto) {
    state.prefs.target = id || null;
    state.prefs.targetAuto = !!(id && auto);
    // пользователь сам отменил цель — ближайшую остановку больше не подставляем, пока он не выберет новую
    if (id) state.prefs.targetCleared = false;
    state.pickedVehicle = null;
    state.lastCheck = null;
    $s('#target-stop').value = id || '';
    renderTargetHint();
    savePrefs(); refreshStops(); renderRouteSelect(); updateTrip(); hideResult();
    if (id) {
      flashStop(id);
      if (fly) map.flyTo(stopLatLng(id), Math.max(map.getZoom(), 15), { duration: 0.8 });
    }
  }

  /** «Отменить цель»: цель пуста и не подставляется заново автоматически. */
  function cancelTarget() {
    state.prefs.targetCleared = true;
    setTarget(null);
    toast('Цель отменена. Нажмите остановку на карте, чтобы выбрать новую.');
  }

  function renderTargetHint() {
    var h = $('#target-hint'); if (!h) return;
    var c = $('#clear-target'); if (c) c.hidden = !state.prefs.target;
    h.textContent = !state.prefs.target
      ? state.prefs.targetCleared
        ? 'Цель не выбрана — нажмите остановку на карте → «Цель», или выберите её в списке.'
        : 'Нажмите остановку на карте → «Цель», или выберите из списка. Сначала подставляется ближайшая к вам — её можно поменять.'
      : state.prefs.targetAuto
        ? 'Подставлена ближайшая к вам остановка. Идёте на другую — нажмите её на карте → «Цель».'
        : 'Цель выбрана. Сменить — нажмите другую остановку на карте или выберите в списке.';
  }

  /** Куда идём пешком: остановка-цель. */
  function walkDest() { return state.prefs.target || null; }

  /** Откуда идём: точка «Я здесь». */
  function walkOrigin() {
    var p = state.userPos;
    if (!p) return null;
    return { lat: p.lat, lng: p.lng, kind: p.source, label: p.source === 'demo' ? 'от демонстрационной точки «Я здесь»' : 'от точки «Я здесь»' };
  }

  function walkPlan() {
    var dest = walkDest();
    if (!dest) return null;
    var origin = walkOrigin();
    var meters = origin ? C.distance(origin, STOPS[dest]) : 0;
    return { dest: dest, origin: origin, meters: meters, seconds: C.walkSeconds(meters, state.prefs.pace) };
  }

  function renderRouteSelect() {
    var sel = $('#route-select');
    var dest = walkDest();
    sel.innerHTML = '';
    if (!dest) {
      sel.appendChild(el('option', { value: 'auto', text: 'Сначала выберите цель — остановку' }));
      sel.disabled = true; return;
    }
    sel.disabled = false;
    sel.appendChild(el('option', { value: 'auto', text: 'Любой маршрут — ближайший' }));
    var values = ['auto'];
    STOP_ROUTES[dest].forEach(function (x) {
      C.stopParamsDir(x.route, x.index).forEach(function (p) {
        var v = x.route.id + ':' + p.dir;
        values.push(v);
        sel.appendChild(el('option', { value: v, text: routeLabel(x.route) + ' → ' + dirTerminal(x.route, p.dir) }));
      });
    });
    if (values.indexOf(state.prefs.route) < 0) {
      // маршрут из прошлого выбора есть на остановке, но направление другое — берём любое
      var rid = (state.prefs.route || '').split(':')[0];
      var alt = values.filter(function (v) { return v.split(':')[0] === rid; })[0];
      state.prefs.route = alt || 'auto';
    }
    sel.value = state.prefs.route;
  }

  function renderArrivals() {
    var box = $('#arrivals');
    var dest = walkDest();
    box.innerHTML = '';
    if (!dest) { box.appendChild(el('div', { class: 'empty', text: (state.prefs.targetCleared ? 'Цель не выбрана — нажмите остановку на карте. ' : 'Выберите цель — остановку, ') + 'Здесь появятся машины, которые к ней подходят.' })); return; }
    var list = arrivalsAt(dest, state.prefs.route, 4);
    if (!list.length) {
      box.appendChild(el('div', { class: 'empty', text: state.prefs.filter === 'all' ? 'В ближайшие 2,5 часа рейсов через эту остановку по графику нет.' : 'Нет рейсов вида «' + C.TYPES[state.prefs.filter].plural + '» в ближайшие 2,5 часа. Смените фильтр сверху.' }));
      return;
    }
    if (state.pickedVehicle && !list.some(function (a) { return a.vehicle.id === state.pickedVehicle; })) {
      var picked = arrivalsAt(dest, state.prefs.route).filter(function (a) { return a.vehicle.id === state.pickedVehicle; })[0];
      if (picked) list[list.length - 1] = picked;
    }
    var walk = walkPlan();
    list.forEach(function (a) {
      var catchable = walk ? a.seconds - walk.seconds : 0;
      var color = catchable >= C.TIGHT_MARGIN_SEC ? 'var(--ok)' : (catchable >= 0 ? 'var(--tight)' : 'var(--late)');
      var b = el('button', {
        type: 'button', class: 'arrival' + (state.pickedVehicle === a.vehicle.id ? ' is-picked' : ''),
        onclick: function () {
          state.pickedVehicle = state.pickedVehicle === a.vehicle.id ? null : a.vehicle.id;
          state.prefs.route = a.route.id + ':' + a.dir; savePrefs(); renderRouteSelect();
          setHighlight(a.route.id, false); renderArrivals();
        }
      }, [
        bullet(a.route),
        el('span', { class: 'where', html: '→ ' + esc(dirTerminal(a.route, a.dir)) + '<small>' + esc(arrivalNote(a)) + (a.departed ? '' : ' · ещё не вышел') + '</small>' }),
        el('span', { class: 'eta', html: esc(C.formatShortEta(a.seconds)) + '<small style="color:' + color + '">' + (walk && walk.origin ? (catchable >= 0 ? 'успеваете' : 'не успеть') : '') + '</small>' })
      ]);
      box.appendChild(b);
    });
  }

  function renderWalk() {
    var box = $('#walk-info');
    var w = walkPlan();
    layers.walk.clearLayers();
    if (!w) { box.innerHTML = state.userPos ? 'Выберите цель — остановку, посчитаем время пешком от точки «Я здесь».' : 'Определите, где вы, и выберите цель — посчитаем время пешком.'; return; }
    if (!w.origin) {
      box.innerHTML = 'Нажмите «Определить, где я» или укажите себя на карте — посчитаем путь до «<b>' + esc(STOPS[w.dest].name) + '</b>».';
      return;
    }
    var paces = ['calm', 'normal', 'run'].map(function (p) { return C.PACES[p].label + ' — ' + C.formatDuration(C.walkSeconds(w.meters, p)); }).join(' · ');
    box.innerHTML = 'Пешком ' + esc(w.origin.label) + ' до «' + esc(STOPS[w.dest].name) + '»: <b>' + C.formatDistance(w.meters) + ' · ≈ ' + C.formatDuration(w.seconds) + '</b>'
      + '<br><span class="muted">' + paces + '</span><br><span class="muted" style="font-size:12px">По расстоянию на карте ×1,25 на изгибы улиц, без учёта переходов.</span>';
    var color = state.lastCheck ? { ok: '#2b8a3e', tight: '#e67700', late: '#d6336c' }[state.lastCheck.code] || '#0e2f44' : '#0e2f44';
    L.polyline([[w.origin.lat, w.origin.lng], stopLatLng(w.dest)], { pane: 'walkPane', color: '#fff', weight: 8, opacity: 0.9, interactive: false }).addTo(layers.walk);
    L.polyline([[w.origin.lat, w.origin.lng], stopLatLng(w.dest)], { pane: 'walkPane', color: color, weight: 4, dashArray: '2 9', lineCap: 'round', opacity: 1, interactive: false }).addTo(layers.walk);
  }

  function updateTrip() { renderWalk(); renderArrivals(); }

  function hideResult() { var r = $('#result'); r.hidden = true; r.innerHTML = ''; state.lastCheck = null; }

  /** Главная кнопка «Я успею?» */
  function checkCatch() {
    var dest = walkDest();
    if (!state.userPos && (dest || !state.prefs.targetCleared)) {
      // сначала узнаём «Я здесь», затем считаем
      toast('Определяем, где вы…');
      locateMe(function () { if (state.userPos) checkCatch(); });
      return;
    }
    if (!dest) {
      toast('Выберите цель: нажмите остановку на карте → «Цель» или выберите её в списке.', 'warn');
      openSheet('half'); $s('#target-stop').focus();
      return;
    }
    var walk = walkPlan();
    var all = arrivalsAt(dest, state.prefs.route);
    if (!all.length) { toast('В ближайшие 2,5 часа рейсов к этой остановке по графику нет. Смените маршрут, фильтр или остановку.', 'warn'); return; }
    var chosen = state.pickedVehicle && all.filter(function (a) { return a.vehicle.id === state.pickedVehicle; })[0];
    // не выбрана конкретная машина — сравниваем с ближайшей по выбранному маршруту;
    // если на неё не успеть, подсказки предложат следующую
    if (!chosen) chosen = all[0];
    var v = C.verdict(chosen.seconds, walk.seconds);
    state.lastCheck = { code: v.code, at: now(), vehicleId: chosen.vehicle.id, dest: dest };
    state.pickedVehicle = chosen.vehicle.id;

    var hints = buildHints(v, chosen, walk, all);
    renderResult(v, chosen, walk, hints);

    // подсветка на карте
    setHighlight(chosen.route.id, false);
    renderWalk(); renderArrivals();
    flashStop(dest);
    var pts = [stopLatLng(dest)];
    if (walk.origin) pts.push([walk.origin.lat, walk.origin.lng]);
    if (chosen.departed) { var vp = C.locate(chosen.route, chosen.vehicle.s); pts.push([vp.lat, vp.lng]); }
    map.flyToBounds(L.latLngBounds(pts), fitOptions(16));
  }

  function buildHints(v, chosen, walk, all) {
    var hints = [];
    var r = chosen.route;
    var sameLine = all.filter(function (a) { return a.route.id === r.id && a.dir === chosen.dir && a.vehicle.id !== chosen.vehicle.id && a.seconds > chosen.seconds; });
    var next = sameLine[0];
    if (v.code === 'ok') {
      var calm = C.walkSeconds(walk.meters, 'calm');
      if (state.prefs.pace !== 'calm' && walk.origin && chosen.seconds - calm >= C.TIGHT_MARGIN_SEC) hints.push({ text: 'Можно идти спокойным шагом — запас всё равно будет ' + C.formatDuration(chosen.seconds - calm) + '.' });
      else hints.push({ text: walk.origin ? 'Запас ' + C.formatDuration(v.margin) + '. Выходите без спешки.' : 'Вы у остановки — транспорт подойдёт через ' + C.formatDuration(chosen.seconds) + '.' });
      return hints;
    }
    if (v.code === 'tight') {
      hints.push({ text: 'Запас меньше полутора минут — выходите прямо сейчас.' });
      if (state.prefs.pace !== 'run') {
        var runM = chosen.seconds - C.walkSeconds(walk.meters, 'run');
        hints.push({ text: 'В темпе «Бежащий» запас вырастет до ' + C.formatDuration(runM) + '.', action: { label: 'Бегу!', fn: function () { setPace('run'); checkCatch(); } } });
      }
      if (next) hints.push({ text: 'Подстраховка: следующий № ' + r.ref + ' — через ' + C.formatDuration(next.seconds) + '.' });
      return hints;
    }
    // не успевает
    if (state.prefs.pace !== 'run') {
      var runSec = C.walkSeconds(walk.meters, 'run');
      if (runSec <= chosen.seconds) hints.push({ text: 'Перейдите на темп «Бежащий»: дойдёте за ' + C.formatDuration(runSec) + ' и успеете.', action: { label: 'Бегу!', fn: function () { setPace('run'); checkCatch(); } } });
    }
    var alt = alternativeStop(chosen, walk);
    if (alt) hints.push({
      text: (alt.meters < 40
        ? 'Оставайтесь на остановке «' + STOPS[alt.id].name + '»: этот № ' + r.ref + ' будет там через ' + C.formatDuration(alt.eta) + '.'
        : 'Идите на остановку «' + STOPS[alt.id].name + '» (' + C.formatDistance(alt.meters) + '): этот № ' + r.ref + ' будет там через ' + C.formatDuration(alt.eta) + ', вы дойдёте ' + (alt.walk < 45 ? 'меньше чем за минуту' : 'за ' + C.formatDuration(alt.walk)) + '.'),
      action: { label: 'Сделать целью', fn: function () { setTarget(alt.id, false); state.pickedVehicle = chosen.vehicle.id; checkCatch(); } }
    });
    if (next) {
      var nv = C.verdict(next.seconds, walk.seconds);
      hints.push({
        text: 'Или дождитесь следующего № ' + r.ref + ' → ' + dirTerminal(r, next.dir) + ': через ' + C.formatDuration(next.seconds) + (nv.code !== 'late' ? ' — на него вы успеете.' : '.'),
        action: { label: 'Ждать следующий', fn: function () { state.pickedVehicle = next.vehicle.id; checkCatch(); } }
      });
    }
    if (!alt) {
      var near = nearbyAlternative(walk);
      if (near) hints.push({
        text: 'Другая остановка рядом: «' + STOPS[near.id].name + '» (' + C.formatDistance(near.meters) + ', пешком ' + C.formatDuration(near.walk) + ') — ' + routeLabel(near.a.route) + ' → ' + dirTerminal(near.a.route, near.a.dir) + ' будет там через ' + C.formatDuration(near.a.seconds) + ', успеете.',
        action: { label: 'Цель — «' + STOPS[near.id].name + '»', fn: function () { setTarget(near.id, false); state.pickedVehicle = near.a.vehicle.id; checkCatch(); } }
      });
    }
    var other = all.filter(function (a) { return a.route.id !== r.id && a.seconds - walk.seconds >= 0; })[0];
    if (other && state.prefs.route !== 'auto') hints.push({ text: 'Через эту остановку идёт и ' + routeLabel(other.route) + ' → ' + dirTerminal(other.route, other.dir) + ': через ' + C.formatDuration(other.seconds) + ', успеваете.' });
    if (!hints.length) hints.push({ text: 'Выберите другую остановку поближе или другой маршрут.' });
    return hints;
  }

  /** Ближайшая другая остановка (до 900 м от «Я здесь»), где успеваешь на какой-нибудь рейс в ближайшие 20 мин. */
  function nearbyAlternative(walk) {
    if (!walk.origin) return null;
    var ids = STOP_IDS.filter(function (id) { return id !== walk.dest && STOP_ROUTES[id].some(function (x) { return typeVisible(x.route.type); }); });
    var cands = C.nearestStops(walk.origin, STOPS, ids, 6).filter(function (c) { return c.meters <= 900; });
    for (var i = 0; i < cands.length; i++) {
      var wsec = C.walkSeconds(cands[i].meters, state.prefs.pace);
      var a = arrivalsAt(cands[i].id, 'auto', 6).filter(function (x) { return x.seconds - wsec >= C.TIGHT_MARGIN_SEC && x.seconds <= 1200; })[0];
      if (a) return { id: cands[i].id, meters: cands[i].meters, walk: wsec, a: a };
    }
    return null;
  }

  /** Остановка дальше по ходу этой машины, куда пешком успеть можно. */
  function alternativeStop(chosen, walk) {
    var r = chosen.route, from = walk.origin || STOPS[walk.dest];
    var t = now(), best = null;
    var destIdx = indexOnRoute(r, walk.dest);
    r.stops.forEach(function (s, i) {
      if (s.id === walk.dest) return;
      // только остановки дальше по ходу этой машины в текущем рейсе
      if (chosen.dir === 'f' && i <= destIdx) return;
      if (chosen.dir === 'b' && i >= destIdx) return;
      if (chosen.dir === 'l') { var ahead = (i - destIdx + r.stops.length) % r.stops.length; if (ahead === 0 || ahead > 4) return; }
      var meters = C.distance(from, STOPS[s.id]);
      if (meters > 1600) return;
      var eta = C.etaToStop(r, chosen.vehicle, i, t, chosen.dir);
      if (!eta || eta.seconds <= chosen.seconds) return;
      var wsec = C.walkSeconds(meters, state.prefs.pace);
      var margin = eta.seconds - wsec;
      if (margin < 30) return;
      if (!best || wsec < best.walk) best = { id: s.id, meters: meters, eta: eta.seconds, walk: wsec, margin: margin };
    });
    return best;
  }

  function renderResult(v, chosen, walk, hints) {
    var box = $('#result');
    box.className = 'result ' + v.code;
    box.hidden = false;
    box.innerHTML = '';
    var r = chosen.route;
    var delay = chosen.delay || 0;
    var lead = routeLabel(r) + ' → ' + dirTerminal(r, chosen.dir) + ' на остановке-цели «' + STOPS[walk.dest].name + '»';
    box.appendChild(el('h3', { text: v.title }));
    box.appendChild(el('p', { text: lead }));
    box.appendChild(el('div', { class: 'compare' }, [
      el('div', { html: 'Транспорт прибудет через<b>' + esc(C.formatDuration(chosen.seconds)) + '</b>' + esc('по графику ' + clockText(new Date(chosen.plannedAt))) + (delay >= 60 ? ', с учётом пробок +' + esc(C.formatDuration(delay)) : ', пробки не задерживают') + (chosen.departed ? '' : '. Рейс ещё не вышел') }),
      el('div', { html: 'Вы дойдёте от «Я здесь» за<b>' + esc(walk.origin ? C.formatDuration(walk.seconds) : '0 мин') + '</b>' + esc(walk.origin ? C.formatDistance(walk.meters) + ', ' + C.PACES[state.prefs.pace].label.toLowerCase() + ' темп' : 'вы на остановке') })
    ]));
    var ul = el('ul');
    hints.forEach(function (h) { ul.appendChild(el('li', { text: h.text })); });
    box.appendChild(ul);
    var acts = hints.filter(function (h) { return h.action; });
    if (acts.length) {
      var row = el('div', { class: 'result-actions' });
      acts.forEach(function (h) { row.appendChild(el('button', { type: 'button', text: h.action.label, onclick: h.action.fn })); });
      box.appendChild(row);
    }
    box.appendChild(el('p', { class: 'fine', text: 'Рассчитано в ' + clockText(now()) + ': опубликованный график + автоматический расчёт пробок. Не GPS, не гарантия отправления.' }));
    openSheet('half');
    // прокручиваем только саму панель (scrollIntoView сдвинул бы и шторку с overflow: hidden)
    setTimeout(function () {
      var pane = box.closest('.pane');
      if (pane) pane.scrollTo({ top: Math.max(0, box.offsetTop - pane.offsetTop - 12), behavior: 'smooth' });
    }, 60);
  }

  function setPace(p) {
    state.prefs.pace = p; savePrefs();
    $all('.segmented [data-pace]').forEach(function (b) {
      var on = b.getAttribute('data-pace') === p;
      b.classList.toggle('is-active', on); b.setAttribute('aria-checked', String(on));
    });
    updateTrip();
  }

  // =====================================================================
  //  ПАНЕЛЬ, ФИЛЬТРЫ, СПИСОК МАРШРУТОВ, ПРОФИЛЬ
  // =====================================================================
  function setFilter(f) {
    state.prefs.filter = f; savePrefs();
    $all('.chip[data-filter]').forEach(function (c) {
      var on = c.getAttribute('data-filter') === f;
      c.classList.toggle('is-active', on); c.setAttribute('aria-pressed', String(on));
    });
    if (state.highlight && !typeVisible(ROUTE_BY_ID[state.highlight].type)) setHighlight(null);
    styleRoutes(); refreshStops(); styleVehicles(); renderRouteList(); updateTrip();
  }

  var DAY_NAMES = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
  function daysText(days) {
    var k = days.slice().sort().join(',');
    if (k === '0,1,2,3,4,5,6') return 'ежедневно';
    if (k === '1,2,3,4,5') return 'по будням';
    if (k === '1,2,3,4,5,6') return 'кроме воскресенья';
    if (k === '0,6') return 'по выходным';
    return days.map(function (d) { return DAY_NAMES[d]; }).join(', ');
  }

  /** Краткая строка о расписании для списка маршрутов. */
  function scheduleLine(r, t, n) {
    var si = C.scheduleInfo(r, t);
    if (!si.has) return '';
    if (!si.runsToday) return 'сегодня не ходит (' + si.days.map(daysText).join(' / ') + ')';
    if (!si.next.length && !n) return 'рейсы на сегодня закончились · последний ' + si.last;
    var iv = si.interval ? (si.interval.min === si.interval.max ? si.interval.min : si.interval.min + '–' + si.interval.max) + ' мин' : null;
    return n + ' ' + plural(n, 'машина', 'машины', 'машин') + ' на линии' + (iv ? ' · интервал ' + iv : '') + ' · ' + si.first + '–' + si.last;
  }

  /** Подробное расписание маршрута: интервал, ближайшие отправления, источник. */
  function scheduleBlock(r) {
    var t = now(), si = C.scheduleInfo(r, t), sc = SCHED.routes[r.id] || {};
    var box = el('div', { class: 'sched' });
    if (!si.has) return box;
    var from = r.mode === 'oneway' || r.mode === 'round' || r.mode === 'loop' ? r.terminalA : '';
    var rows = el('div', { class: 'kv' });
    function row(k, v) { rows.appendChild(el('span', { text: k })); rows.appendChild(el('b', { text: v })); }
    row('Дни', si.days.map(daysText).join(' / '));
    if (si.runsToday) {
      row('Первый — последний', si.first + ' — ' + si.last + ' (' + si.count + ' ' + plural(si.count, 'рейс', 'рейса', 'рейсов') + ')');
      if (si.interval) row('Интервал сейчас', (si.interval.min === si.interval.max ? si.interval.min : si.interval.min + '–' + si.interval.max) + ' мин');
      row('Ближайшие от «' + from + '»', si.next.length ? si.next.join(', ') : 'сегодня рейсов больше нет');
      if (r.mode === 'oneway') {
        var back = C.departuresList(r, t, 'b').filter(function (x) { return x.dep >= t.getTime() - 30000; }).slice(0, 4).map(function (x) { return C.fmtHM(x.depMin); });
        row('Ближайшие от «' + r.terminalB + '»', back.length ? back.join(', ') : 'сегодня рейсов больше нет');
      }
    } else {
      row('Сегодня', 'не ходит');
    }
    row('Время в пути по графику', C.formatDuration(r.length / (r.schedAvgKmh / 3.6)) + (r.loop ? ' (круг)' : ' (в одну сторону)'));
    box.appendChild(rows);
    var src = SCHED.sources[sc.source] || {};
    var conf = si.confidence === 'exact' ? 'Полная таблица отправлений.' : 'Опубликованы первый/последний рейс и интервалы — рейсы расставлены по ним.';
    var p = el('p', { class: 'fine' });
    p.appendChild(document.createTextNode(conf + (si.note ? ' ' + si.note : '') + (si.expired ? ' График действовал до ' + si.validUntil.split('-').reverse().join('.') + ' — сверяйтесь с актуальным.' : '') + ' Источник: '));
    p.appendChild(el('a', { href: src.url || '#', target: '_blank', rel: 'noopener', text: src.title || 'bendery.gospmr.org' }));
    p.appendChild(document.createTextNode('. Трасса: ' + r.basis + '.'));
    box.appendChild(p);
    return box;
  }

  function routeMatches(r, q) {
    if (!q) return true;
    q = q.toLowerCase().replace(/ё/g, 'е').replace(/№/g, '').trim();
    var hay = [r.ref, C.TYPES[r.type].label, r.name].concat(routeAliases(r)).concat(r.stops.map(function (s) { return s.name; })).join(' ').toLowerCase().replace(/ё/g, 'е');
    var refs = [r.ref.toLowerCase()].concat(routeAliases(r).map(function (a) { return a.toLowerCase(); }));
    if (/^[0-9]+[аa]?$|^[аa][0-9]+$/.test(q)) return refs.indexOf(q.replace('a', 'а')) >= 0;
    return hay.indexOf(q) >= 0;
  }

  function renderRouteList() {
    var box = $('#route-list');
    if (!box) return;
    box.innerHTML = '';
    var t = now();
    var q = ($('#route-search') && $s('#route-search').value) || '';
    var shown = 0;
    ['trolleybus', 'minibus', 'bus'].forEach(function (type) {
      if (!typeVisible(type)) return;
      var list = ROUTES.filter(function (r) { return r.type === type && routeMatches(r, q); });
      if (!list.length) return;
      box.appendChild(el('div', { class: 'route-group', text: type === 'bus' ? 'Льготные автобусные рейсы' : C.TYPES[type].plural }));
      list.forEach(function (r) {
        shown++;
        var n = state.vehicles.filter(function (v) { return v.routeId === r.id; }).length;
        var sum = 0, k = 0;
        for (var d = 0; d < r.length; d += 400) { var p = C.locate(r, d); sum += C.congestionAt(p.lat, p.lng, t); k++; }
        var lvl = C.congestionLevel(sum / Math.max(1, k));
        var active = state.highlight === r.id;
        box.appendChild(el('button', {
          type: 'button', class: 'route-item' + (active ? ' is-active' : ''), 'data-route': r.id,
          onclick: function () { setHighlight(state.highlight === r.id ? null : r.id, state.highlight !== r.id); }
        }, [
          bullet(r),
          el('span', {}, [
            el('div', { class: 'rname', text: r.name }),
            el('div', { class: 'rmeta', text: scheduleLine(r, t, n) + ' · ' + C.formatDistance(r.length) + (r.loop ? ' (кольцо)' : '') })
          ]),
          el('span', { class: 'rload', style: 'color:' + lvl.color, text: lvl.label })
        ]));
        if (active) box.appendChild(scheduleBlock(r));
      });
    });
    if (!shown) box.appendChild(el('div', { class: 'empty', text: q ? 'Маршрут «' + q + '» не найден. Действующие: троллейбусы 1, 1А, 2, 3, 4, 5, 5А, 19А; маршрутки 1, 3, 4, 5, 6, 6А, 7, 9, 9А, 10, 12, 13, 17, 20, 24.' : 'Нет маршрутов выбранного вида.' }));
  }

  function plural(n, one, few, many) {
    var m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }

  function openSheet(s) {
    if (window.innerWidth >= 900) return;
    state.sheet = s;
    $s('#panel').setAttribute('data-state', s);
    $s('#app').setAttribute('data-sheet', s);
  }

  function initPanel() {
    $all('.ptab').forEach(function (t) {
      t.addEventListener('click', function () {
        var tab = t.getAttribute('data-tab');
        $all('.ptab').forEach(function (x) { var on = x === t; x.classList.toggle('is-active', on); x.setAttribute('aria-selected', String(on)); });
        $all('.pane').forEach(function (p) { p.classList.toggle('is-active', p.getAttribute('data-pane') === tab); });
        if (state.sheet === 'collapsed') openSheet('half');
        if (tab === 'routes') renderRouteList();
      });
    });
    on('#panel-handle', 'click', function () {
      openSheet(state.sheet === 'collapsed' ? 'half' : (state.sheet === 'half' ? 'full' : 'collapsed'));
    });
    // свайп шторки
    var startY = null, startState = null;
    on('#panel-handle', 'touchstart', function (e) { startY = e.touches[0].clientY; startState = state.sheet; }, { passive: true });
    on('#panel-handle', 'touchend', function (e) {
      if (startY === null) return;
      var dy = e.changedTouches[0].clientY - startY; startY = null;
      if (Math.abs(dy) < 24) return;
      var order = ['collapsed', 'half', 'full'], i = order.indexOf(startState);
      openSheet(order[Math.max(0, Math.min(2, i + (dy < 0 ? 1 : -1)))]);
      e.preventDefault();
    });
    on('#panel', 'transitionend', function () { if (map) map.invalidateSize(); });

    $all('.chip[data-filter]').forEach(function (c) { c.addEventListener('click', function () { setFilter(c.getAttribute('data-filter')); }); });
    $all('.segmented [data-pace]').forEach(function (b) { b.addEventListener('click', function () { setPace(b.getAttribute('data-pace')); if (state.lastCheck) checkCatch(); }); });
    on('#target-stop', 'change', function () { setTarget(this.value, true); });
    on('#clear-target', 'click', function () { cancelTarget(); });
    on('#route-select', 'change', function () {
      state.prefs.route = this.value; state.pickedVehicle = null; savePrefs();
      var rid = this.value.split(':')[0];
      setHighlight(this.value === 'auto' ? null : rid, false);
      hideResult(); updateTrip();
    });
    on('#check-btn', 'click', checkCatch);
    on('#route-search', 'input', renderRouteList);
    on('#locate-btn', 'click', function () { locateMe(); });
    on('#me-locate', 'click', function () { locateMe(); });
    on('#me-pick', 'click', function () { setPicking(!state.picking); });

    // профиль
    var menu = $('#profile-menu'), pbtn = $('#profile-btn');
    function closeMenu() { menu.hidden = true; pbtn.setAttribute('aria-expanded', 'false'); }
    pbtn.addEventListener('click', function (e) { e.stopPropagation(); menu.hidden = !menu.hidden; pbtn.setAttribute('aria-expanded', String(!menu.hidden)); });
    document.addEventListener('click', function (e) { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeMenu(); $('#install-dialog').hidden = true; if (state.picking) setPicking(false); } });
    // Кнопка «Назад» в Android-приложении (android/): сначала закрывает то, что открыто
    // поверх карты; возвращает false, когда закрывать нечего, — тогда приложение сворачивается.
    window.BTL_back = function () {
      if (!menu.hidden) { closeMenu(); return true; }
      var dlg = $('#install-dialog');
      if (dlg && !dlg.hidden) { dlg.hidden = true; return true; }
      if (state.picking) { setPicking(false); return true; }
      if (map && map._popup && map.hasLayer(map._popup)) { map.closePopup(); return true; }
      var auth = $('#auth');
      if (auth && !auth.hidden && authMode === 'register') { setAuthMode('login'); return true; }
      if (window.innerWidth < 900 && state.sheet === 'full') { openSheet('half'); return true; }
      return false;
    };
    if (IN_ANDROID_APP) { var mi = $('#menu-install'); if (mi) mi.hidden = true; }
    on('#menu-logout', 'click', function () { closeMenu(); Auth.logout(); state.user = null; showAuth(); });
    on('#menu-switch', 'click', function () { closeMenu(); Auth.logout(); state.user = null; showAuth(); setAuthMode('login'); toast('Выберите аккаунт или войдите в другой.'); });
    on('#menu-help', 'click', function () { closeMenu(); openSheet('full'); $('.ptab[data-tab="help"]').click(); });
    on('#menu-install', 'click', function () { closeMenu(); openInstall(); });
    on('#install-close', 'click', function () { $('#install-dialog').hidden = true; });
    on('#install-dialog', 'click', function (e) { if (e.target === this) this.hidden = true; });
    on('#install-now', 'click', function () {
      if (!deferredInstall) return;
      deferredInstall.prompt();
      deferredInstall.userChoice.then(function (c) {
        if (c.outcome === 'accepted') toast('Ярлык «Бендеры Транспорт» установлен.');
        deferredInstall = null; $('#install-dialog').hidden = true;
      });
    });
    window.addEventListener('resize', function () { if (window.innerWidth >= 900) { $s('#panel').setAttribute('data-state', 'half'); $s('#app').removeAttribute('data-sheet'); } });
  }

  // ---------- установка ярлыка (PWA) ----------
  var deferredInstall = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferredInstall = e; });
  window.addEventListener('appinstalled', function () { toast('Ярлык установлен — открывайте приложение с рабочего стола.'); });
  function isStandalone() { return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true; }
  function openInstall() {
    var d = $('#install-dialog');
    $('#install-now').hidden = !deferredInstall;
    $s('#install-lead').textContent = isStandalone()
      ? 'Приложение уже открыто как ярлык. Его можно добавить и на другие устройства:'
      : 'Добавьте приложение на рабочий стол или главный экран — оно будет открываться отдельным окном, как обычное приложение.';
    d.hidden = false;
  }

  // =====================================================================
  //  ЦИКЛЫ: анимация и обновление данных
  // =====================================================================
  var rafId = null, tickId = null, trafficId = null, lastFrame = 0, openPopup = null;

  function frame(ts) {
    var dtMs = lastFrame ? ts - lastFrame : 16;
    lastFrame = ts;
    var t = now();
    state.vehicles.forEach(function (v) { C.updateVehicle(ROUTE_BY_ID[v.routeId], v, t); });
    renderVehicleMarkers();
    rafId = requestAnimationFrame(frame);
  }

  function tick() {
    var t = now();
    $s('#city-time').textContent = clockText(t);
    syncFleet();
    renderArrivals();
    if (openPopup) {
      var node = openPopup.marker.getPopup() && openPopup.marker.getPopup().getElement();
      if (node) {
        if (openPopup.kind === 'vehicle') {
          var v = state.vehicles.filter(function (x) { return x.id === openPopup.id; })[0];
          if (v) fillVehiclePopup(node, v);
        } else {
          var table = node.querySelector('[data-k="arrivals"]');
          if (table) fillStopArrivals(table, openPopup.id);
        }
      }
    }
  }

  function updateTraffic() {
    var tr = C.cityTraffic(now());
    $s('#traffic-dot').style.background = tr.color;
    $s('#traffic-score').innerHTML = '<span class="tl">Пробки </span>' + tr.score + '/10 · ' + esc(tr.label);
    $s('#traffic-label').textContent = tr.period + (timeOverridden ? ' · время задано' : '') + ' · рассчитано автоматически';
    $('#traffic-chip').title = 'Пробки: ' + tr.label + ' (' + tr.score + '/10), ' + tr.period + '. Приложение рассчитывает загрузку само: время суток и день недели, плотность рейсов по графикам, участки дорог, центр, рынок, мост на Парканы.';
    drawTraffic();
    if ($('.pane[data-pane="routes"]').classList.contains('is-active')) renderRouteList();
  }

  function stopLoops() {
    if (rafId) cancelAnimationFrame(rafId);
    clearInterval(tickId); clearInterval(trafficId);
    rafId = tickId = trafficId = null; lastFrame = 0;
  }

  function startApp() {
    initMap();
    fillStopSelect($('#target-stop'), 'Цель не выбрана — нажмите остановку на карте', state.prefs.target);
    state.userPos = null; setPicking(false); drawMe(); renderMeStatus(); renderTargetHint();
    resetFleet();
    setFilter(state.prefs.filter);
    setPace(state.prefs.pace);
    renderRouteSelect();
    refreshStops();
    state.lastCheck = null; state.pickedVehicle = null; state.highlight = null;
    styleRoutes(); hideResult(); updateTrip(); updateTraffic(); tick();
    stopLoops();
    rafId = requestAnimationFrame(frame);
    tickId = setInterval(tick, 1000);
    trafficId = setInterval(updateTraffic, 15000);
    openSheet(window.innerWidth < 900 ? 'half' : 'half');
    setTimeout(function () {
      map.invalidateSize();
      // центр города (Лазо — Суворова — рынок) в видимой части, не под панелью
      map.fitBounds([[46.808, 29.462], [46.846, 29.492]], Object.assign(fitOptions(15), { animate: false }));
    }, 80);
    $s('#build-info').textContent = 'Данные маршрутов собраны ' + DATA.generated + '. Маршрутов на карте: ' + ROUTES.length + ' (8 троллейбусных, 15 маршрутных такси, 2 льготных автобусных), остановок: ' + STOP_IDS.length + '. Версия приложения ' + APP_VERSION + '.';
  }

  var APP_VERSION = '1.2.2';

  // ---------- запуск ----------
  // Ошибка при запуске не оставляет «мёртвую» страницу: показываем понятное сообщение.
  try {
    initAuth();
    initPanel();
    var session = Auth.current();
    if (session) enterApp(session, false); else showAuth();
  } catch (e) {
    console.error(e);
    if (window.BTL_BOOT) window.BTL_BOOT.banner('Ошибка запуска приложения', 'Попробуйте обновить страницу. Если не поможет — откройте её в другом браузере. (' + (e && e.message || e) + ')');
    else toast('Ошибка запуска приложения: ' + (e && e.message || e) + '. Обновите страницу.', 'warn', 20000);
  }
  window.BTL_VERSION = APP_VERSION;

  // Доступ для автотестов и отладки из консоли
  window.BTL = {
    state: state, routes: ROUTES, stops: STOPS, now: now,
    setTarget: setTarget, setMyPosition: setMyPosition, setPicking: setPicking, setPace: setPace, setFilter: setFilter, check: checkCatch,
    arrivalsAt: arrivalsAt, routePopup: routePopup, schedules: SCHED, walkPlan: walkPlan, locateMe: locateMe, map: function () { return map; }
  };
})();
