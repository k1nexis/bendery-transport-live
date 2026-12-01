/*
 * Бендеры Транспорт Live — расчётное ядро без зависимостей от DOM и Leaflet.
 * Работает в браузере (window.BTLCore) и в Node.js (require) — для тестов.
 *
 * Важно: движение транспорта и загрузка дорог здесь МОДЕЛИРУЮТСЯ.
 * Это не данные перевозчика и не GPS.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BTLCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CITY_CENTER = { lat: 46.82381, lng: 29.48458 }; // ул. Лазо / Суворова
  var DEMO_POINT = { lat: 46.8262, lng: 29.4846, label: 'Центр, ул. Суворова' };
  var CITY_RADIUS_M = 9000; // дальше — считаем, что пользователь не в Бендерах
  var WALK_DETOUR = 1.25; // по прямой → по улицам (повороты, переходы)
  var TIGHT_MARGIN_SEC = 90; // запас меньше полутора минут — «впритык»

  var PACES = {
    calm: { id: 'calm', label: 'Спокойный', kmh: 3.8 },
    normal: { id: 'normal', label: 'Обычный', kmh: 5 },
    run: { id: 'run', label: 'Бежащий', kmh: 9 }
  };

  var TYPES = {
    trolleybus: { id: 'trolleybus', label: 'Троллейбус', plural: 'Троллейбусы', cruiseKmh: 26, dwellSec: 20, color: '#1c64d8' },
    minibus: { id: 'minibus', label: 'Маршрутка', plural: 'Маршрутки', cruiseKmh: 34, dwellSec: 12, color: '#e8590c' },
    bus: { id: 'bus', label: 'Автобус', plural: 'Автобусы', cruiseKmh: 32, dwellSec: 18, color: '#2b8a3e' }
  };

  // ---------- геометрия ----------
  function toRad(x) { return x * Math.PI / 180; }

  function distance(a, b) {
    var R = 6371000;
    var p1 = toRad(a.lat), p2 = toRad(b.lat);
    var dp = p2 - p1, dl = toRad(b.lng - a.lng);
    var h = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /** n ближайших к точке остановок: [{id, meters}] по прямой, от ближней к дальней. */
  function nearestStops(pos, stops, ids, n) {
    if (!pos) return [];
    var list = (ids || Object.keys(stops)).map(function (id) { return { id: id, meters: distance(pos, stops[id]) }; });
    list.sort(function (a, b) { return a.meters - b.meters; });
    return n ? list.slice(0, n) : list;
  }

  function bearing(a, b) {
    var p1 = toRad(a.lat), p2 = toRad(b.lat), dl = toRad(b.lng - a.lng);
    var y = Math.sin(dl) * Math.cos(p2);
    var x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  /** Подготавливает маршрут: накопленные длины, период рейса. */
  function prepareRoute(raw, stopsById, sched) {
    var pts = raw.line.map(function (p) { return { lat: p[0], lng: p[1] }; });
    var cum = [0];
    for (var i = 1; i < pts.length; i++) cum.push(cum[i - 1] + distance(pts[i - 1], pts[i]));
    var length = cum[cum.length - 1];
    var scale = raw.length ? length / raw.length : 1; // согласуем позиции остановок с пересчитанной длиной
    var stops = raw.stops.map(function (s) {
      var st = stopsById[s.id];
      return { id: s.id, d: Math.min(length, s.d * scale), name: st ? st.name : s.id };
    });
    var route = {
      id: raw.id, type: raw.type, ref: raw.ref, name: raw.name, loop: !!raw.loop,
      basis: raw.basis,
      points: pts, cum: cum, length: length,
      period: raw.loop ? length : 2 * length,
      stops: stops,
      terminalA: stops[0].name, terminalB: stops[stops.length - 1].name
    };
    attachSchedule(route, sched || null);
    return route;
  }

  // ---------- опубликованное расписание ----------
  var DEFAULT_SCHED_KMH = { trolleybus: 15, minibus: 20, bus: 18 }; // если контрольного времени в таблице нет

  function parseHM(t) { var m = /^(\d{1,2}):(\d{2})$/.exec(t); return m ? (+m[1]) * 60 + (+m[2]) : null; }
  function fmtHM(min) { min = Math.round(min); var h = Math.floor(min / 60) % 24, m = min % 60; return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m; }

  /** Список минут от полуночи из точной таблицы или из интервалов по периодам. */
  function expandTimes(spec) {
    if (!spec) return [];
    var out = [];
    if (Array.isArray(spec)) spec.forEach(function (t) { var v = parseHM(t); if (v !== null) out.push(v); });
    else {
      (spec.bands || []).forEach(function (b) {
        var a = parseHM(b[0]), e = parseHM(b[1]);
        for (var t = a; t < e - 0.01; t += b[2]) out.push(Math.round(t));
      });
      (spec.extra || []).forEach(function (t) { var v = parseHM(t); if (v !== null) out.push(v); });
    }
    out.sort(function (x, y) { return x - y; });
    return out.filter(function (v, i) { return i === 0 || v !== out[i - 1]; });
  }

  /**
   * Плановая скорость рейса: по контрольному времени таблицы (run), иначе типовая.
   * Внутри — скорость движения между остановками (стоянки вычитаются из планового времени).
   */
  function attachSchedule(route, sched) {
    route.schedule = sched;
    var dwell = TYPES[route.type].dwellSec;
    var avg = DEFAULT_SCHED_KMH[route.type] / 3.6, calibrated = false;
    if (sched && sched.run) {
      for (var i = 0; i < route.stops.length; i++) {
        if (route.stops[i].id === sched.run.to && route.stops[i].d > 300) {
          avg = route.stops[i].d / (sched.run.min * 60); calibrated = true; break;
        }
      }
    }
    avg = Math.max(8 / 3.6, Math.min(30 / 3.6, avg));
    var n = route.stops.length - 1;
    var oneWay = route.length / avg;
    var moving = Math.max(oneWay * 0.6, oneWay - n * dwell);
    route.schedAvgKmh = avg * 3.6;
    route.schedCalibrated = calibrated;
    route.moveSpeed = route.length / moving;               // м/с на перегонах по плану
    route.dwellSec = Math.min(dwell, (oneWay - moving) / Math.max(1, n));
    route.layoverSec = ((sched && sched.layover) || 4) * 60;
    route.mode = sched ? sched.mode : (route.loop ? 'loop' : 'round');
    route._dayCache = {};
  }

  function dayStartMs(date) {
    var c = cityClock(date);
    return date.getTime() - ((c.hour * 60 + c.minute) * 60 + c.second) * 1000 - (date.getTime() % 1000);
  }

  function isoDate(date) {
    var ms = date.getTime(); var d = new Date(ms + tzOffsetMinutes(ms) * 60000);
    return d.toISOString().slice(0, 10);
  }

  /** Вариант графика на день (будни/выходные) или null, если сегодня маршрут не работает. */
  function variantFor(route, date) {
    var sc = route.schedule; if (!sc) return null;
    var wd = cityClock(date).weekday;
    for (var i = 0; i < sc.variants.length; i++) if (sc.variants[i].days.indexOf(wd) >= 0) return sc.variants[i];
    return null;
  }

  /** Рейсы на сутки: [{id, dep (мс), depMin, dir: 'r'|'f'|'b'|'l'}]. */
  function tripsForDay(route, date) {
    var start = dayStartMs(date), key = String(start);
    if (route._dayCache[key]) return route._dayCache[key];
    var v = variantFor(route, date), out = [];
    if (v) {
      var fDir = route.mode === 'round' ? 'r' : (route.mode === 'loop' ? 'l' : 'f');
      expandTimes(v.f).forEach(function (m) { out.push({ dir: fDir, depMin: m }); });
      if (route.mode === 'oneway') expandTimes(v.b).forEach(function (m) { out.push({ dir: 'b', depMin: m }); });
    }
    out.forEach(function (t) {
      t.dep = start + t.depMin * 60000;
      t.id = route.id + '-' + t.dir + fmtHM(t.depMin).replace(':', '');
      t.routeId = route.id;
    });
    out.sort(function (a, b) { return a.dep - b.dep; });
    route._dayCache = {}; route._dayCache[key] = out;
    return out;
  }

  /** Отправления от начальной остановки (направление f/r/l) в минутах для показа в расписании. */
  function departuresList(route, date, dir) {
    return tripsForDay(route, date).filter(function (t) { return dir ? t.dir === dir : true; });
  }

  /** Интервал между рейсами около заданного времени (минуты) — по таблице. */
  function currentInterval(route, date, dir) {
    var list = tripsForDay(route, date).filter(function (t) { return t.dir === (dir || list0(route)); });
    if (list.length < 2) return null;
    var nowMs = date.getTime(), gaps = [];
    for (var i = 1; i < list.length; i++) {
      var mid = (list[i].dep + list[i - 1].dep) / 2;
      if (Math.abs(mid - nowMs) < 75 * 60000) gaps.push((list[i].dep - list[i - 1].dep) / 60000);
    }
    if (!gaps.length) return null;
    gaps.sort(function (a, b) { return a - b; });
    return { min: gaps[0], max: gaps[gaps.length - 1], median: gaps[Math.floor(gaps.length / 2)] };
  }
  function list0(route) { return route.mode === 'round' ? 'r' : (route.mode === 'loop' ? 'l' : 'f'); }

  /** Сводка расписания маршрута для интерфейса. */
  function scheduleInfo(route, date) {
    var sc = route.schedule;
    if (!sc) return { has: false };
    var trips = tripsForDay(route, date), dir0 = list0(route);
    var first = trips.filter(function (t) { return t.dir === dir0; });
    var nowMs = date.getTime();
    var upcoming = first.filter(function (t) { return t.dep >= nowMs - 30000; }).slice(0, 4).map(function (t) { return fmtHM(t.depMin); });
    var expired = sc.validUntil ? isoDate(date) >= sc.validUntil : false;
    return {
      has: true, runsToday: trips.length > 0, confidence: sc.confidence, note: sc.note || '', source: sc.source,
      count: first.length,
      first: first.length ? fmtHM(first[0].depMin) : null, last: first.length ? fmtHM(first[first.length - 1].depMin) : null,
      next: upcoming, interval: currentInterval(route, date, dir0), expired: expired, validUntil: sc.validUntil || null,
      days: sc.variants.map(function (v) { return v.days; })
    };
  }

  /** Положение по параметру s в периоде рейса. Для маршрутов «туда-обратно» вторая половина — обратный ход. */
  function locate(route, s) {
    var per = route.period;
    s = ((s % per) + per) % per;
    var forward = route.loop || s <= route.length;
    var d = forward ? s : route.period - s;
    var cum = route.cum, pts = route.points;
    var lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (cum[mid] <= d) lo = mid; else hi = mid; }
    var segLen = cum[hi] - cum[lo] || 1;
    var t = Math.max(0, Math.min(1, (d - cum[lo]) / segLen));
    var a = pts[lo], b = pts[hi];
    var pos = { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
    var brg = forward ? bearing(a, b) : bearing(b, a);
    return { lat: pos.lat, lng: pos.lng, bearing: brg, d: d, forward: forward, s: s };
  }

  /**
   * Параметры s, в которых транспорт проходит остановку, с направлением:
   * 'l' — кольцо, 'f' — туда (к последней остановке), 'b' — обратно (к первой).
   * На конечных посадка возможна только в сторону отправления.
   */
  function stopParamsDir(route, stopIndex) {
    var d = route.stops[stopIndex].d;
    if (route.loop) return [{ p: d, dir: 'l' }];
    if (stopIndex === 0) return [{ p: 0, dir: 'f' }];
    if (stopIndex === route.stops.length - 1) return [{ p: route.length, dir: 'b' }];
    return [{ p: d, dir: 'f' }, { p: route.period - d, dir: 'b' }];
  }

  /** Все параметры s, в которых транспорт проходит остановку (по ходу периода). */
  function stopParams(route, stopIndex) {
    var d = route.stops[stopIndex].d;
    if (route.loop) return [d];
    if (stopIndex === 0) return [0];
    if (stopIndex === route.stops.length - 1) return [route.length];
    return [d, route.period - d];
  }

  // ---------- время Бендер ----------
  // Смещение часового пояса Europe/Chisinau кешируется по часам: расчёт ETA
  // вызывает модель тысячи раз в секунду, Intl для каждого вызова слишком медленный.
  var tzFormatter = null, offsetCache = {};
  function tzOffsetMinutes(ms) {
    var bucket = Math.floor(ms / 3600000);
    if (offsetCache[bucket] !== undefined) return offsetCache[bucket];
    var off;
    try {
      if (!tzFormatter) {
        tzFormatter = new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Europe/Chisinau', year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
        });
      }
      var parts = {};
      tzFormatter.formatToParts(new Date(bucket * 3600000)).forEach(function (p) { parts[p.type] = p.value; });
      var asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
      off = Math.round((asUtc - bucket * 3600000) / 60000);
    } catch (e) {
      off = -new Date(ms).getTimezoneOffset();
    }
    offsetCache[bucket] = off;
    return off;
  }

  /** Часы, минуты и день недели по времени Бендер (Europe/Chisinau), независимо от пояса устройства. */
  function cityClock(date) {
    var ms = date.getTime();
    var d = new Date(ms + tzOffsetMinutes(ms) * 60000);
    return { hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(), weekday: d.getUTCDay() };
  }

  // ---------- модель загрузки дорог ----------
  function gauss(x, mu, sigma) { return Math.exp(-((x - mu) * (x - mu)) / (2 * sigma * sigma)); }

  /** Базовая загрузка по времени суток 0..1 (без привязки к участку). */
  function timeOfDayLoad(clock) {
    var h = clock.hour + clock.minute / 60 + (clock.second || 0) / 3600;
    var weekend = clock.weekday === 0 || clock.weekday === 6;
    var base;
    if (weekend) {
      base = 0.1 + 0.3 * gauss(h, 12.5, 3.2) + 0.12 * gauss(h, 18, 1.6);
    } else {
      base = 0.12 + 0.56 * gauss(h, 8.0, 0.95) + 0.22 * gauss(h, 13, 2.2) + 0.68 * gauss(h, 17.75, 1.25);
    }
    if (h < 5.5 || h >= 23) base = Math.min(base, 0.1);
    return Math.max(0.05, Math.min(0.95, base));
  }

  function periodLabel(clock) {
    var h = clock.hour + clock.minute / 60;
    var weekend = clock.weekday === 0 || clock.weekday === 6;
    if (h < 5.5 || h >= 23) return 'ночь';
    if (weekend) return h < 10 ? 'утро выходного дня' : (h < 20 ? 'выходной день' : 'вечер');
    if (h >= 7 && h < 9.5) return 'утренний час пик';
    if (h >= 16.5 && h < 19.25) return 'вечерний час пик';
    if (h < 7) return 'раннее утро';
    if (h < 16.5) return 'день';
    return 'вечер';
  }

  function hash01(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % 100000) / 100000;
  }

  /**
   * Узкие места дорожной сети: центр и рынок, мост через Днестр на Парканы/Тирасполь,
   * перекрёстки Кишинёвская — Бендерского Восстания и Ечина, торговый узел «Солнечный»,
   * центр Тирасполя. weight — добавка к загрузке в час пик, peak — в какой пик узел
   * загружен сильнее ('am' — утро, к центру и мосту; 'pm' — вечер; 'both').
   */
  var HOTSPOTS = [
    { name: 'Центр — ул. Лазо, Суворова, рынок', lat: 46.8240, lng: 29.4840, r: 650, weight: 0.20, peak: 'both' },
    { name: 'Мост через Днестр — Парканы', lat: 46.8315, lng: 29.4975, r: 900, weight: 0.26, peak: 'am' },
    { name: 'Кишинёвская — Бендерского Восстания', lat: 46.8381, lng: 29.4650, r: 420, weight: 0.13, peak: 'pm' },
    { name: 'ТЦ «Солнечный» — Ермакова', lat: 46.8443, lng: 29.4684, r: 420, weight: 0.10, peak: 'pm' },
    { name: 'Ечина — Бендерского Восстания', lat: 46.8079, lng: 29.4627, r: 420, weight: 0.10, peak: 'both' },
    { name: 'Тирасполь — центр, ул. 25 Октября и К. Либкнехта', lat: 46.8400, lng: 29.6159, r: 1500, weight: 0.16, peak: 'both' }
  ];

  // Плотность движения по расписаниям: сколько рейсов всех маршрутов выходит в каждый час
  // (0..1 относительно максимума). Задаётся приложением из опубликованных графиков.
  var scheduleDensity = null;
  function setScheduleDensity(arr) { scheduleDensity = arr && arr.length === 24 ? arr.slice() : null; }

  // Точка подключения внешнего источника пробок (например, API дорожной обстановки с ключом).
  // provider.congestionAt(lat, lng, date) -> число 0..1 или null (тогда работает встроенный расчёт).
  var provider = null;
  function setTrafficProvider(p) { provider = p && typeof p.congestionAt === 'function' ? p : null; }

  /**
   * Загрузка конкретного участка 0..1 — рассчитывается автоматически:
   * время суток и день недели в Бендерах, плотность рейсов по опубликованным графикам,
   * близость к центру и узким местам (мост, рынок, крупные перекрёстки),
   * постоянный «характер» участка и плавные колебания каждые несколько минут.
   */
  function congestionAt(lat, lng, date) {
    if (provider) {
      try { var ext = provider.congestionAt(lat, lng, date); if (typeof ext === 'number' && isFinite(ext)) return Math.max(0, Math.min(1, ext)); }
      catch (e) { /* внешний источник недоступен — считаем сами */ }
    }
    var clock = cityClock(date);
    var base = timeOfDayLoad(clock);
    var h = clock.hour + clock.minute / 60;
    if (scheduleDensity) {
      var hi = Math.floor(h), fr = h - hi;
      var dens = scheduleDensity[hi] * (1 - fr) + scheduleDensity[(hi + 1) % 24] * fr;
      base *= 0.82 + 0.36 * dens;
    }
    var weekend = clock.weekday === 0 || clock.weekday === 6;
    var amPeak = weekend ? 0 : gauss(h, 8.0, 1.0), pmPeak = weekend ? 0.35 * gauss(h, 13, 2.5) : gauss(h, 17.6, 1.3);
    var dc = distance({ lat: lat, lng: lng }, CITY_CENTER);
    var central = Math.max(0, 1 - dc / 2200); // центр сильнее загружен
    var hot = 0;
    for (var i = 0; i < HOTSPOTS.length; i++) {
      var hs = HOTSPOTS[i];
      var dd = Math.abs(lat - hs.lat) * 110540 + Math.abs(lng - hs.lng) * 76000;
      if (dd > hs.r * 1.6) continue;
      var near = Math.max(0, 1 - distance({ lat: lat, lng: lng }, hs) / hs.r);
      var pk = hs.peak === 'am' ? Math.max(amPeak, 0.55 * pmPeak) : (hs.peak === 'pm' ? Math.max(pmPeak, 0.6 * amPeak) : Math.max(amPeak, pmPeak));
      hot = Math.max(hot, near * hs.weight * (0.35 + 0.65 * pk));
    }
    var cellKey = Math.round(lat * 400) + ':' + Math.round(lng * 300); // ячейки ~250 м
    var character = hash01(cellKey) - 0.5;
    var phase = hash01('p' + cellKey) * Math.PI * 2;
    var t = date.getTime() / 60000; // минуты
    var wave = 0.6 * Math.sin(t / 7.3 + phase) + 0.4 * Math.sin(t / 2.9 + phase * 1.7);
    var c = base * (0.52 + 0.36 * central + 0.26 * character) + hot * (0.3 + 0.7 * base) + 0.06 * wave * (0.4 + base);
    if (h < 5.5 || h >= 23) c = Math.min(c, 0.15);
    return Math.max(0.02, Math.min(0.98, c));
  }

  function congestionLevel(c) {
    var score = Math.max(1, Math.min(10, Math.round(c * 10)));
    var label, color;
    if (c < 0.3) { label = 'свободно'; color = '#2f9e44'; }
    else if (c < 0.5) { label = 'умеренно'; color = '#f2b705'; }
    else if (c < 0.68) { label = 'плотно'; color = '#f76707'; }
    else { label = 'пробки'; color = '#e03131'; }
    return { score: score, label: label, color: color };
  }

  /** Общий городской статус для шапки приложения. */
  function cityTraffic(date) {
    var clock = cityClock(date);
    var samples = [
      [46.8238, 29.4846], [46.8285, 29.4879], [46.8155, 29.4799], [46.8390, 29.4792],
      [46.8250, 29.4625], [46.8079, 29.4627], [46.8445, 29.4684], [46.8193, 29.4762]
    ];
    var sum = 0;
    samples.forEach(function (p) { sum += congestionAt(p[0], p[1], date); });
    var c = sum / samples.length;
    var lvl = congestionLevel(c);
    return { value: c, score: lvl.score, label: lvl.label, color: lvl.color, period: periodLabel(clock), clock: clock };
  }

  // ---------- движение по расписанию ----------
  /**
   * Задержка из-за пробок как доля планового времени перегона. Плановое время по таблице
   * уже содержит обычную загрузку, поэтому задержка начинается выше «обычного» уровня.
   */
  function delayFactor(c) { return Math.max(0, c - 0.28) * 0.95; }

  /** Скорость транспорта (м/с) при загрузке участка c — плановая скорость, замедленная пробкой. */
  function vehicleSpeed(type, congestion, route) {
    var base = route ? route.moveSpeed : DEFAULT_SCHED_KMH[type] / 3.6 * 1.25;
    return base / (1 + delayFactor(congestion) * 2.2);
  }

  function tripRange(route, dir) {
    var L = route.length;
    if (dir === 'r') return [0, 2 * L];
    if (dir === 'b') return [L, 2 * L];
    return [0, L];
  }

  /** Параметры остановок (в пространстве периода) внутри рейса, по порядку. */
  function tripStopParams(route, dir) {
    var L = route.length, out = [];
    var fwd = route.stops.map(function (st, i) { return { p: st.d, index: i, dir: route.loop ? 'l' : 'f' }; });
    var back = route.stops.map(function (st, i) { return { p: 2 * L - st.d, index: i, dir: 'b' }; }).reverse();
    if (dir === 'f' || dir === 'l') out = fwd;
    else if (dir === 'b') out = back;
    else out = fwd.slice(0, -1).concat(back);
    if (dir === 'l') out = out.concat([{ p: L, index: 0, dir: 'l', end: true }]);
    return out;
  }

  var tripCache = {};
  var tripCacheDay = null;

  /**
   * Профиль рейса: точки (s, плановое время ts, расчётное время tp) от отправления.
   * tp = ts + задержка из-за пробок на каждом участке в момент, когда машина его проезжает.
   * На конечной кругового рейса часть опоздания «съедает» отстой, как на линии.
   */
  function buildTrip(route, trip) {
    var day = Math.floor(trip.dep / 86400000);
    if (tripCacheDay !== day) { tripCache = {}; tripCacheDay = day; }
    var key = trip.id + '@' + trip.dep;
    if (tripCache[key]) return tripCache[key];
    var range = tripRange(route, trip.dir);
    var stopsP = tripStopParams(route, trip.dir);
    var prof = [{ s: range[0], ts: 0, tp: 0 }];
    var ts = 0, tp = 0, s = range[0], step = 300;
    var vm = route.moveSpeed, dwell = route.dwellSec;
    var marks = stopsP.map(function (x) { return x.p; }).filter(function (p) { return p > range[0] + 1 && p < range[1] - 1; });
    if (trip.dir === 'r') marks.push(route.length);
    marks.push(range[1]);
    marks.sort(function (x, y) { return x - y; });
    marks.forEach(function (target) {
      while (s < target - 0.5) {
        var len = Math.min(step, target - s);
        var mid = locate(route, s + len / 2);
        var c = congestionAt(mid.lat, mid.lng, new Date(trip.dep + tp * 1000));
        var dts = len / vm;
        ts += dts; tp += dts * (1 + delayFactor(c));
        s += len;
        prof.push({ s: s, ts: ts, tp: tp });
      }
      if (target >= range[1] - 0.5) return;
      var stay = dwell;
      if (trip.dir === 'r' && Math.abs(target - route.length) < 1) {
        // отстой на конечной: план — layover, по факту не меньше 1 мин, опоздание частично догоняется
        var late = tp - ts;
        ts += route.layoverSec; tp += Math.max(60, route.layoverSec - late);
        prof.push({ s: s, ts: ts, tp: tp });
        return;
      }
      ts += stay; tp += stay;
      prof.push({ s: s, ts: ts, tp: tp });
    });
    var res = { trip: trip, prof: prof, stopsP: stopsP, range: range, duration: tp, plannedDuration: ts };
    tripCache[key] = res;
    return res;
  }

  /** Положение рейса в момент date: null, если рейс ещё не вышел или уже завершён. */
  function tripState(route, trip, date) {
    var b = buildTrip(route, trip);
    var e = (date.getTime() - trip.dep) / 1000;
    if (e < 0 || e > b.duration) return null;
    var prof = b.prof, lo = 0, hi = prof.length - 1;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (prof[mid].tp <= e) lo = mid; else hi = mid; }
    var A = prof[lo], B = prof[hi];
    var dt = B.tp - A.tp, ds = B.s - A.s;
    var k = dt > 0 ? (e - A.tp) / dt : 1;
    var sNow = A.s + ds * Math.max(0, Math.min(1, k));
    var tsNow = A.ts + (B.ts - A.ts) * Math.max(0, Math.min(1, k));
    return { s: sNow, stopped: ds < 0.5, speed: ds < 0.5 ? 0 : ds / dt, elapsed: e, delay: e - tsNow, built: b };
  }

  /** Время в профиле (плановое и расчётное) при достижении параметра p — момент прибытия. */
  function timeAtParam(b, p, depart) {
    var prof = b.prof;
    if (depart) {
      for (var j = prof.length - 1; j >= 0; j--) if (Math.abs(prof[j].s - p) < 0.5) return { ts: prof[j].ts, tp: prof[j].tp };
    }
    for (var i = 1; i < prof.length; i++) {
      if (prof[i].s >= p - 0.5) {
        var A = prof[i - 1], B = prof[i];
        if (B.s - A.s < 0.5) return { ts: A.ts, tp: A.tp };
        var k = (p - A.s) / (B.s - A.s);
        return { ts: A.ts + (B.ts - A.ts) * k, tp: A.tp + (B.tp - A.tp) * k };
      }
    }
    return { ts: prof[0].ts, tp: prof[0].tp };
  }

  /** Создаёт объект машины для рейса (для маркера на карте). */
  function vehicleForTrip(route, trip) {
    var num = 100 + Math.floor(hash01(trip.id) * 800);
    return { id: trip.id, routeId: route.id, trip: trip, board: (route.type === 'trolleybus' ? '' : 'Б') + num, s: 0, dwell: 0, speed: 0, delay: 0 };
  }

  /** Обновляет положение машины по её рейсу. Возвращает false, если рейс завершён. */
  function updateVehicle(route, v, date) {
    var st = tripState(route, v.trip, date);
    if (!st) return false;
    v.s = st.s; v.dwell = st.stopped ? 1 : 0; v.speed = st.speed; v.delay = st.delay;
    return true;
  }

  /** Рейсы маршрута, которые сейчас на линии. */
  function activeTrips(route, date) {
    var nowMs = date.getTime();
    return tripsForDay(route, date).filter(function (t) {
      if (t.dep > nowMs) return false;
      return nowMs - t.dep <= buildTrip(route, t).duration * 1000;
    });
  }

  /**
   * Прибытие рейса к остановке stopIndex в направлении dir ('f'|'b'|'l'|'any').
   * Возвращает расчётное прибытие (с пробками), плановое по графику и задержку, либо null,
   * если рейс эту остановку уже прошёл или не проходит.
   */
  function tripArrival(route, trip, stopIndex, date, dir) {
    var b = buildTrip(route, trip);
    var nowMs = date.getTime();
    var e = (nowMs - trip.dep) / 1000;
    var sNow = e <= 0 ? b.range[0] : (tripState(route, trip, date) || { s: Infinity }).s;
    for (var i = 0; i < b.stopsP.length; i++) {
      var x = b.stopsP[i];
      if (x.index !== stopIndex || x.end) continue;
      if (dir && dir !== 'any' && x.dir !== dir) continue;
      // на конечной рейса посадки нет
      if (Math.abs(x.p - b.range[1]) < 1) continue;
      if (x.p < sNow - 1) continue;
      var tt = timeAtParam(b, x.p, trip.dir === 'r' && Math.abs(x.p - route.length) < 1);
      var predicted = trip.dep + tt.tp * 1000, planned = trip.dep + tt.ts * 1000;
      var seconds = Math.max(0, (predicted - nowMs) / 1000);
      var delay = Math.max(0, tt.tp - tt.ts);
      return { seconds: seconds, freeSeconds: Math.max(0, seconds - delay), delay: delay, predictedAt: predicted, plannedAt: planned,
        dir: x.dir, param: x.p, meters: Math.max(0, x.p - Math.max(sNow, b.range[0])), departed: e > 0 };
    }
    return null;
  }

  /** Совместимость: прибытие машины (рейса) к остановке. */
  function etaToStop(route, v, stopIndex, date, dir) {
    return tripArrival(route, v.trip, stopIndex, date, dir);
  }

  /** Ближайшие прибытия к остановке по всем рейсам маршрута — уже вышедшим и ещё не отправившимся. */
  function upcomingArrivals(route, stopIndex, date, dir, horizonMin) {
    var nowMs = date.getTime(), horizon = nowMs + (horizonMin || 120) * 60000, out = [];
    tripsForDay(route, date).forEach(function (t) {
      if (t.dep > horizon) return;
      var b = buildTrip(route, t);
      if (t.dep + b.duration * 1000 < nowMs) return;
      var a = tripArrival(route, t, stopIndex, date, dir);
      if (a && a.predictedAt <= horizon) { a.trip = t; out.push(a); }
    });
    out.sort(function (x, y) { return x.seconds - y.seconds; });
    return out;
  }

  /** Направление, в котором машина идёт сейчас: название конечной. */
  function headingTerminal(route, v) {
    if (route.loop) return 'по кольцу';
    return v.s <= route.length ? route.terminalB : route.terminalA;
  }

  /** Ближайшая следующая остановка по ходу рейса. */
  function nextStop(route, v, date) {
    var b = buildTrip(route, v.trip);
    for (var i = 0; i < b.stopsP.length; i++) {
      var x = b.stopsP[i];
      if (x.p < v.s - 1) continue;
      if (x.p <= v.s + 1 && !v.dwell && x.p > b.range[0] + 1) continue;
      var tt = timeAtParam(b, x.p);
      return { index: x.index, stop: route.stops[x.index], meters: Math.max(0, x.p - v.s),
        seconds: Math.max(0, v.trip.dep / 1000 + tt.tp - date.getTime() / 1000), here: Math.abs(x.p - v.s) <= 1 };
    }
    return null;
  }

  // ---------- пешеход и «Я успею?» ----------
  function walkSeconds(meters, paceId) {
    var p = PACES[paceId] || PACES.normal;
    return meters * WALK_DETOUR / (p.kmh / 3.6);
  }

  function verdict(vehicleSec, walkSec) {
    var margin = vehicleSec - walkSec;
    if (margin >= TIGHT_MARGIN_SEC) return { code: 'ok', title: 'Успеешь!', margin: margin };
    if (margin >= 0) return { code: 'tight', title: 'Впритык!', margin: margin };
    return { code: 'late', title: 'Не успеешь', margin: margin };
  }

  function isNearCity(pos) {
    return distance(pos, CITY_CENTER) <= CITY_RADIUS_M;
  }

  function formatDuration(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 45) return 'меньше минуты';
    var m = Math.round(sec / 60);
    if (m < 60) return m + ' мин';
    var h = Math.floor(m / 60), r = m % 60;
    return h + ' ч' + (r ? ' ' + r + ' мин' : '');
  }

  function formatShortEta(sec) {
    if (sec < 40) return 'сейчас';
    return Math.max(1, Math.round(sec / 60)) + ' мин';
  }

  function formatDistance(m) {
    if (m < 950) return Math.round(m / 10) * 10 + ' м';
    return (m / 1000).toFixed(1).replace('.', ',') + ' км';
  }

  function validateEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || '').trim());
  }

  return {
    CITY_CENTER: CITY_CENTER, DEMO_POINT: DEMO_POINT, CITY_RADIUS_M: CITY_RADIUS_M,
    WALK_DETOUR: WALK_DETOUR, TIGHT_MARGIN_SEC: TIGHT_MARGIN_SEC, PACES: PACES, TYPES: TYPES,
    distance: distance, nearestStops: nearestStops, bearing: bearing, prepareRoute: prepareRoute, locate: locate, stopParams: stopParams, stopParamsDir: stopParamsDir,
    cityClock: cityClock, timeOfDayLoad: timeOfDayLoad, periodLabel: periodLabel,
    congestionAt: congestionAt, congestionLevel: congestionLevel, cityTraffic: cityTraffic,
    vehicleSpeed: vehicleSpeed, delayFactor: delayFactor, etaToStop: etaToStop, headingTerminal: headingTerminal, nextStop: nextStop,
    parseHM: parseHM, fmtHM: fmtHM, expandTimes: expandTimes, tripsForDay: tripsForDay, departuresList: departuresList,
    currentInterval: currentInterval, scheduleInfo: scheduleInfo, buildTrip: buildTrip, tripState: tripState,
    vehicleForTrip: vehicleForTrip, updateVehicle: updateVehicle, activeTrips: activeTrips, tripArrival: tripArrival,
    upcomingArrivals: upcomingArrivals, dayStartMs: dayStartMs, isoDate: isoDate,
    setTrafficProvider: setTrafficProvider, trafficProviderName: function () { return provider ? provider.name : 'builtin'; },
    setScheduleDensity: setScheduleDensity, HOTSPOTS: HOTSPOTS,
    walkSeconds: walkSeconds, verdict: verdict, isNearCity: isNearCity,
    formatDuration: formatDuration, formatShortEta: formatShortEta, formatDistance: formatDistance,
    validateEmail: validateEmail, hash01: hash01
  };
});
