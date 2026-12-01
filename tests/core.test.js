// Модульные тесты расчётного ядра и данных. Запуск: node --test tests/
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const C = require('../js/core.js');

function loadData() {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'data.js'), 'utf8'), sandbox);
  return sandbox.window.BENDERY_DATA;
}
const DATA = loadData();
const SCHED = require('../js/schedules.js');
const ROUTES = DATA.routes.map((r) => C.prepareRoute(r, DATA.stops, SCHED.routes[r.id]));
const byId = (id) => ROUTES.find((x) => x.id === id);
const at = (iso) => new Date(iso); // время в UTC; Бендеры = UTC+2 зимой

test('расстояние: 1° широты ≈ 111 км', () => {
  const d = C.distance({ lat: 46, lng: 29 }, { lat: 47, lng: 29 });
  assert.ok(Math.abs(d - 111195) < 200, d);
});

test('темп: 1 км по карте с поправкой ×1,25', () => {
  assert.equal(Math.round(C.walkSeconds(1000, 'normal')), 900); // 1250 м при 5 км/ч
  assert.equal(Math.round(C.walkSeconds(1000, 'run')), 500);    // 9 км/ч
  assert.ok(Math.abs(C.walkSeconds(1000, 'calm') - 1184.2) < 1); // 3,8 км/ч
  assert.equal(C.PACES.calm.kmh, 3.8);
  assert.equal(C.PACES.normal.kmh, 5);
  assert.equal(C.PACES.run.kmh, 9);
});

test('«Я успею?»: три исхода и граница «впритык»', () => {
  assert.equal(C.verdict(600, 300).code, 'ok');
  assert.equal(C.verdict(600, 300).title, 'Успеешь!');
  assert.equal(C.verdict(360, 300).code, 'tight');
  assert.equal(C.verdict(360, 300).title, 'Впритык!');
  assert.equal(C.verdict(300, 300).code, 'tight');
  assert.equal(C.verdict(299, 300).code, 'late');
  assert.equal(C.verdict(299, 300).title, 'Не успеешь');
  assert.equal(C.verdict(300 + C.TIGHT_MARGIN_SEC, 300).code, 'ok');
});

test('часовой пояс Бендер (Europe/Chisinau), независимо от устройства', () => {
  const c = C.cityClock(at('2026-12-01T06:15:00Z')); // зима, UTC+2
  assert.equal(c.hour, 8); assert.equal(c.minute, 15); assert.equal(c.weekday, 2);
  const s = C.cityClock(at('2026-07-01T06:15:00Z')); // лето, UTC+3
  assert.equal(s.hour, 9);
});

test('пробки: утренний пик > день > ночь, определяются автоматически', () => {
  const peak = C.cityTraffic(at('2026-12-01T06:10:00Z')); // 08:10 вторник
  const day = C.cityTraffic(at('2026-12-01T09:00:00Z'));  // 11:00
  const night = C.cityTraffic(at('2026-12-01T01:00:00Z')); // 03:00
  const evening = C.cityTraffic(at('2026-12-01T15:45:00Z')); // 17:45
  assert.equal(peak.period, 'утренний час пик');
  assert.equal(evening.period, 'вечерний час пик');
  assert.equal(night.period, 'ночь');
  assert.ok(peak.value > day.value && day.value > night.value, [peak.value, day.value, night.value].join(' '));
  assert.ok(evening.score >= 6, 'вечерний пик ' + evening.score);
  assert.ok(night.score <= 2, 'ночь ' + night.score);
});

test('пробки: центр загружен сильнее окраины и меняются со временем', () => {
  const t = at('2026-12-01T15:45:00Z');
  let center = 0, edge = 0;
  for (let i = 0; i < 20; i++) {
    const tt = new Date(t.getTime() + i * 60000);
    center += C.congestionAt(46.8238, 29.4846, tt);
    edge += C.congestionAt(46.787, 29.409, tt);
  }
  assert.ok(center > edge, center + ' vs ' + edge);
  const a = C.congestionAt(46.8238, 29.4846, t), b = C.congestionAt(46.8238, 29.4846, new Date(t.getTime() + 4 * 60000));
  assert.notEqual(a.toFixed(4), b.toFixed(4));
});

test('скорость транспорта падает в пробке', () => {
  assert.ok(C.vehicleSpeed('trolleybus', 0.9) < C.vehicleSpeed('trolleybus', 0.1) / 1.8);
});

test('данные: ≥ 3 вида, у каждого маршрута остановки существуют и идут по порядку', () => {
  const types = new Set(ROUTES.map((r) => r.type));
  assert.deepEqual([...types].sort(), ['bus', 'minibus', 'trolleybus']);
  for (const r of ROUTES) {
    assert.ok(r.points.length >= 8, r.id + ' мало точек');
    assert.ok(r.stops.length >= 4, r.id + ' мало остановок');
    for (let i = 1; i < r.stops.length; i++) assert.ok(r.stops[i].d >= r.stops[i - 1].d, r.id + ' порядок ' + r.stops[i].id);
    for (const s of r.stops) assert.ok(DATA.stops[s.id], 'нет остановки ' + s.id);
    const intercity = ['t19a', 'm20'].includes(r.id); // Бендеры — Тирасполь
    for (const p of r.points) assert.ok(p.lat > 46.75 && p.lat < 46.92 && p.lng > 29.39 && p.lng < (intercity ? 29.66 : 29.53), r.id + ' точка вне Бендер');
    assert.ok(SCHED.routes[r.id], r.id + ' без расписания');
  }
});

test('сеть: все действующие маршруты по Решению № 1542 и ничего лишнего', () => {
  const refs = (type) => Array.from(ROUTES.filter((r) => r.type === type), (r) => r.ref).sort();
  assert.deepEqual(refs('trolleybus'), ['1', '19А', '1А', '2', '3', '4', '5', '5А'].sort());
  assert.deepEqual(refs('minibus'), ['1', '3', '4', '5', '6', '6А', '7', '9', '9А', '10', '12', '13', '17', '20', '24'].sort());
  for (const bad of ['2', '8', '11', '14', '25']) assert.ok(!refs('minibus').includes(bad), 'неподтверждённая маршрутка ' + bad);
  assert.deepEqual(Array.from(SCHED.routes.t1a.alias), ['А1']);
});

test('расписание: таблица разбирается без ошибок, рейсы по возрастанию', () => {
  const t = at('2026-12-01T10:00:00Z'); // вторник
  for (const r of ROUTES) {
    const trips = C.tripsForDay(r, t);
    assert.ok(trips.length > 0, r.id + ' нет рейсов во вторник');
    for (let i = 1; i < trips.length; i++) assert.ok(trips[i].dep >= trips[i - 1].dep, r.id);
  }
  // троллейбус № 1: первый 05:41, последний 19:57, 38 рейсов — как в официальной таблице
  const t1 = C.departuresList(byId('t1'), t, 'r');
  assert.equal(t1.length, 38);
  assert.equal(C.fmtHM(t1[0].depMin), '05:41');
  assert.equal(C.fmtHM(t1[t1.length - 1].depMin), '19:57');
  // опечатка «10:00» после 10:44 у № 2 не попала в рейсы
  const t2 = C.departuresList(byId('t2'), t, 'r').map((x) => C.fmtHM(x.depMin));
  assert.ok(!t2.includes('10:00'));
});

test('расписание: дни недели (№ 12 только по будням, № 9А и 17 кроме воскресенья)', () => {
  const sun = at('2026-12-06T10:00:00Z'), sat = at('2026-12-05T10:00:00Z'), tue = at('2026-12-01T10:00:00Z');
  assert.equal(C.tripsForDay(byId('m12'), sun).length, 0);
  assert.equal(C.tripsForDay(byId('m12'), sat).length, 0);
  assert.ok(C.tripsForDay(byId('m12'), tue).length > 0);
  assert.equal(C.tripsForDay(byId('m9a'), sun).length, 0);
  assert.equal(C.tripsForDay(byId('m9a'), sat).length, 5);
  assert.equal(C.tripsForDay(byId('m17'), sun).length, 0);
  // № 7 в выходные — отдельный график на 2 машины
  assert.ok(C.tripsForDay(byId('m7'), sun).length < C.tripsForDay(byId('m7'), tue).length);
  assert.equal(C.scheduleInfo(byId('m12'), sun).runsToday, false);
});

test('интервал по графику: № 13 утром каждые 10 мин, днём 12', () => {
  const r = byId('m13');
  assert.equal(C.currentInterval(r, at('2026-12-01T05:40:00Z'), 'f').median, 10); // 07:40
  assert.equal(C.currentInterval(r, at('2026-12-01T10:00:00Z'), 'f').median, 12); // 12:00
});

test('контрольное время из таблицы: № 1А доходит до поликлиники за 17 мин без пробок', () => {
  const r = byId('t1a');
  const trip = C.tripsForDay(r, at('2026-12-01T03:00:00Z'))[0]; // 05:49, пробок нет
  const idx = r.stops.findIndex((s) => s.id === 'pobedy40');
  const a = C.tripArrival(r, trip, idx, new Date(trip.dep - 60000), 'l');
  assert.ok(Math.abs((a.plannedAt - trip.dep) / 60000 - 17) < 0.6, (a.plannedAt - trip.dep) / 60000);
});

test('машины только на рейсах по графику: ночью никого, днём несколько', () => {
  const r = byId('t5');
  assert.equal(C.activeTrips(r, at('2026-12-01T01:00:00Z')).length, 0); // 03:00
  const day = C.activeTrips(r, at('2026-12-01T08:00:00Z')).length;      // 10:00
  assert.ok(day >= 1 && day <= 4, day);
});

test('позиция на линии: начало, конец, обратный ход', () => {
  const r = ROUTES.find((x) => x.id === 't1');
  const a = C.locate(r, 0), b = C.locate(r, r.length), back = C.locate(r, r.length + 10);
  assert.ok(C.distance(a, r.points[0]) < 1);
  assert.ok(C.distance(b, r.points[r.points.length - 1]) < 1);
  assert.equal(back.forward, false);
});

test('рейс движется по линии, стоит на остановках, прибытие приближается', () => {
  const r = byId('t3');
  const trip = C.tripsForDay(r, at('2026-12-01T08:00:00Z')).find((x) => x.depMin >= 600);
  const v = C.vehicleForTrip(r, trip);
  const t0 = new Date(trip.dep + 60000);
  assert.ok(C.updateVehicle(r, v, t0));
  const s0 = v.s;
  const target = r.stops.length - 1;
  const eta0 = C.etaToStop(r, v, target, t0, 'any').seconds;
  let stopped = false;
  for (let k = 1; k <= 120; k++) { C.updateVehicle(r, v, new Date(t0.getTime() + k * 1000)); if (v.dwell) stopped = true; }
  const t1 = new Date(t0.getTime() + 120000);
  const eta1 = C.etaToStop(r, v, target, t1, 'any').seconds;
  assert.ok(v.s > s0, 'не сдвинулась');
  assert.ok(stopped, 'не постояла на остановке');
  assert.ok(Math.abs(eta0 - eta1 - 120) < 2, eta0 + ' -> ' + eta1);
  assert.equal(C.updateVehicle(r, v, new Date(trip.dep - 1000)), false, 'до отправления машины нет');
});

test('пробки добавляют задержку к графику: в час пик больше, чем днём', () => {
  const r = byId('t4');
  const trips = C.tripsForDay(r, at('2026-12-01T08:00:00Z'));
  const peak = C.buildTrip(r, trips.find((x) => x.depMin >= 17 * 60));
  const noon = C.buildTrip(r, trips.find((x) => x.depMin >= 10 * 60 + 30));
  assert.ok(peak.duration - peak.plannedDuration > 180, 'пик +' + (peak.duration - peak.plannedDuration));
  assert.ok(peak.duration - peak.plannedDuration > noon.duration - noon.plannedDuration);
  assert.ok(Math.abs(peak.plannedDuration - noon.plannedDuration) < 1, 'плановое время одно и то же');
});

test('пробки: внешний источник подключается и отключается', () => {
  const t = at('2026-12-01T15:45:00Z');
  C.setTrafficProvider({ name: 'test', congestionAt: () => 0.11 });
  assert.equal(C.congestionAt(46.82, 29.48, t), 0.11);
  C.setTrafficProvider({ name: 'broken', congestionAt: () => null });
  assert.notEqual(C.congestionAt(46.82, 29.48, t), 0.11);
  C.setTrafficProvider(null);
  assert.equal(C.trafficProviderName(), 'builtin');
  // мост на Парканы утром загружен сильнее, чем окраина
  assert.ok(C.congestionAt(46.8315, 29.4975, at('2026-12-01T06:00:00Z')) > C.congestionAt(46.787, 29.409, at('2026-12-01T06:00:00Z')));
});

test('направление: на промежуточной остановке два направления, на конечной — одно', () => {
  const r = ROUTES.find((x) => x.id === 't2');
  assert.deepEqual(C.stopParamsDir(r, 3).map((p) => p.dir), ['f', 'b']);
  assert.deepEqual(C.stopParamsDir(r, 0).map((p) => p.dir), ['f']);
  assert.deepEqual(C.stopParamsDir(r, r.stops.length - 1).map((p) => p.dir), ['b']);
  const loop = ROUTES.find((x) => x.loop);
  assert.deepEqual(C.stopParamsDir(loop, 2).map((p) => p.dir), ['l']);
});

test('геолокация: «далеко от Бендер» определяется по радиусу', () => {
  assert.ok(C.isNearCity({ lat: 46.83, lng: 29.47 }));
  assert.ok(!C.isNearCity({ lat: 47.0105, lng: 28.8638 })); // Кишинёв
  assert.ok(C.isNearCity(C.DEMO_POINT));
});

test('проверка email и форматирование', () => {
  assert.ok(C.validateEmail('ivan@mail.ru'));
  assert.ok(!C.validateEmail('ivan@mail'));
  assert.ok(!C.validateEmail('ivan mail.ru'));
  assert.equal(C.formatDuration(30), 'меньше минуты');
  assert.equal(C.formatDuration(600), '10 мин');
  assert.equal(C.formatDistance(1234), '1,2 км');
  assert.equal(C.formatDistance(456), '460 м');
});

test('в исходниках нет заглушек «скоро будет»', () => {
  const root = path.join(__dirname, '..');
  for (const f of ['index.html', 'js/app.js', 'js/core.js', 'js/auth.js', 'js/schedules.js', 'styles.css']) {
    const text = fs.readFileSync(path.join(root, f), 'utf8').toLowerCase();
    for (const bad of ['скоро будет', 'todo', 'lorem', 'coming soon']) assert.ok(!text.includes(bad), f + ': ' + bad);
  }
});

test('«Я здесь» → цель: ближайшие остановки к точке пользователя и время пешком до цели', () => {
  const me = C.DEMO_POINT; // Центр, ул. Суворова
  const near = C.nearestStops(me, DATA.stops, null, 3);
  assert.equal(near.length, 3);
  assert.ok(near[0].meters <= near[1].meters && near[1].meters <= near[2].meters);
  assert.ok(near[0].meters < 400, 'у демо-точки в центре есть остановка ближе 400 м');
  // путь до цели считается от точки пользователя, а не от другой остановки
  const target = DATA.stops.pamyatnik;
  const m = C.distance(me, target);
  assert.ok(C.walkSeconds(m, 'run') < C.walkSeconds(m, 'normal') && C.walkSeconds(m, 'normal') < C.walkSeconds(m, 'calm'));
  // «Я успею?» сравнивает путь до цели с прибытием на эту же остановку
  assert.equal(C.verdict(C.walkSeconds(m, 'normal') + 300, C.walkSeconds(m, 'normal')).code, 'ok');
  assert.equal(C.verdict(C.walkSeconds(m, 'normal') - 60, C.walkSeconds(m, 'normal')).code, 'late');
  assert.deepEqual(C.nearestStops(null, DATA.stops), []);
});
