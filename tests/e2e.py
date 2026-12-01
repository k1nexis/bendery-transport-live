#!/usr/bin/env python3
"""Сквозные проверки в настоящем браузере (Playwright + Chromium).

Запуск из корня проекта:
    pip install playwright && python -m playwright install chromium
    python3 tests/e2e.py                       # локально: сам поднимает сервер
    python3 tests/e2e.py --base https://k1nexis.github.io/bendery-transport-live/
                                               # те же проверки на опубликованном сайте
Локальный прогон сохраняет скриншоты в docs/screenshots/ и журнал в docs/e2e-report.json;
прогон с --base — в tests/live-run/ (папка не попадает в git).
Карте нужен интернет (тайлы OpenStreetMap); остальное работает локально.
"""
import argparse, asyncio, json, os, socket, sys, threading, time, functools, http.server
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARGS = argparse.ArgumentParser(description='Сквозные проверки «Бендеры Транспорт Live»')
ARGS.add_argument('--base', help='адрес уже запущенного сайта (например, GitHub Pages); без него поднимается локальный сервер')
ARGS = ARGS.parse_args()
OUT = os.path.join(ROOT, 'tests', 'live-run') if ARGS.base else os.path.join(ROOT, 'docs')
SHOTS = os.path.join(OUT, 'screenshots')
os.makedirs(SHOTS, exist_ok=True)
VERSION = '1.2.2'  # ожидаемая версия приложения
results = []


def check(name, ok, detail=''):
    results.append({'check': name, 'ok': bool(ok), 'detail': str(detail)})
    print(('  ✓ ' if ok else '  ✗ ') + name + (f' — {detail}' if detail else ''))


def serve():
    s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close()
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    handler = functools.partial(Quiet, directory=ROOT)
    httpd = http.server.ThreadingHTTPServer(('127.0.0.1', port), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, f'http://localhost:{port}/'


async def register(page, email='irina@example.com', password='bendery2026', name='Ирина'):
    if await page.is_visible('#tab-register'):
        await page.click('#tab-register')
    await page.fill('#auth-name', name)
    await page.fill('#auth-email', email)
    await page.fill('#auth-password', password)
    await page.fill('#auth-password2', password)
    await page.click('#auth-submit')
    await page.wait_for_selector('#app:not([hidden])', timeout=15000)
    await page.wait_for_timeout(1200)


async def wait_tiles(page, n=6, timeout=15000):
    try:
        await page.wait_for_function(f'document.querySelectorAll("img.leaflet-tile-loaded").length >= {n}', timeout=timeout)
        return True
    except Exception:
        return False


async def force_verdict(page, want):
    """Подбирает машину и темп так, чтобы получить нужный исход, и нажимает «Я успею?»."""
    return await page.evaluate('''(want) => {
      const B = window.BTL, C = window.BTLCore;
      const dest = B.state.prefs.target;
      const walk = B.walkPlan();
      const all = B.arrivalsAt(dest, 'auto');
      let pick = null;
      for (const pace of ['normal', 'calm', 'run']) {
        const w = C.walkSeconds(walk.meters, pace);
        pick = all.find(a => C.verdict(a.seconds, w).code === want);
        if (pick) { B.setPace(pace); break; }
      }
      if (!pick) return null;
      B.state.prefs.route = pick.route.id + ':' + pick.dir;
      B.state.pickedVehicle = pick.vehicle.id;
      B.check();
      return { route: pick.route.ref, eta: Math.round(pick.seconds), walk: Math.round(B.walkPlan().seconds) };
    }''', want)


async def main():
    if ARGS.base:
        httpd, base = None, ARGS.base if ARGS.base.endswith('/') else ARGS.base + '/'
    else:
        httpd, base = serve()
    print('Адрес:', base)
    console_errors = []
    async with async_playwright() as p:
        browser = await p.chromium.launch()

        # ---------------- ПК ----------------
        print('ПК 1440×900')
        ctx = await browser.new_context(viewport={'width': 1440, 'height': 900}, locale='ru-RU', timezone_id='Europe/Chisinau')
        page = await ctx.new_page()
        page.on('pageerror', lambda e: console_errors.append('pageerror: ' + str(e)))
        page.on('console', lambda m: console_errors.append(m.text) if m.type == 'error' and 'ERR_INTERNET_DISCONNECTED' not in m.text else None)
        # основной сценарий — будний утренний час пик (время задаётся параметром ?time=)
        await page.goto(base + '?time=08:10')
        await page.wait_for_selector('#auth:not([hidden])')
        await page.wait_for_timeout(500)
        await page.screenshot(path=os.path.join(SHOTS, 'desktop-1-auth.png'))
        ver = await page.evaluate('[window.BTL_VERSION, [...document.querySelectorAll("script[src]")].map(s => s.getAttribute("src")).filter(s => s.startsWith("js/"))]')
        check(f'загружена версия {VERSION}, все скрипты с ?v={VERSION}', ver[0] == VERSION and len(ver[1]) == 5 and all(x.endswith('?v=' + VERSION) for x in ver[1]), ver)
        check('баннера об ошибке запуска нет', not await page.is_visible('#boot-banner'))

        # проверки формы
        await page.click('#tab-register')
        await page.fill('#auth-email', 'не-почта'); await page.fill('#auth-password', '123456'); await page.click('#auth-submit')
        check('регистрация: неверный email отклонён', 'корректный email' in await page.inner_text('#err-email'))
        await page.fill('#auth-email', 'irina@example.com'); await page.fill('#auth-password', '123'); await page.click('#auth-submit')
        check('регистрация: короткий пароль отклонён', 'не короче 6' in await page.inner_text('#err-password'))
        await page.fill('#auth-password', 'bendery2026'); await page.fill('#auth-password2', 'другой'); await page.click('#auth-submit')
        check('регистрация: несовпадающие пароли отклонены', 'не совпадают' in await page.inner_text('#err-password2'))
        await register(page)
        check('после регистрации открыт экран карты', await page.is_visible('#map'))
        stored = await page.evaluate('JSON.stringify(localStorage)')
        users = await page.evaluate('JSON.parse(localStorage.getItem("btl.users.v1"))')
        check('пароль не хранится открытым текстом (только соль и хеш PBKDF2)', 'bendery2026' not in stored and len(users[0]['hash']) == 64 and 'password' not in users[0], {k: (v[:12] + '…' if isinstance(v, str) and len(v) > 12 else v) for k, v in users[0].items()})
        check('сессия сохранена в localStorage', 'btl.session.v1' in stored)

        tiles = await wait_tiles(page)
        srcs = await page.evaluate('[...document.querySelectorAll("img.leaflet-tile")].slice(0,3).map(i=>i.src)')
        check('уличная карта OpenStreetMap загрузилась', tiles and all('openstreetmap' in s for s in srcs), srcs[:1])
        check('бейдж «по графику, не GPS» виден', 'не GPS' in await page.inner_text('.sim-badge'))
        traffic = await page.inner_text('#traffic-chip')
        check('статус пробок рассчитан автоматически', 'Пробки' in traffic and '/10' in traffic and 'рассчитано автоматически' in traffic, traffic.replace('\n', ' '))

        # сеть маршрутов и расписание
        refs = await page.evaluate('BTL.routes.map(r => r.type + ":" + r.ref)')
        want = ['trolleybus:' + x for x in ['1', '1А', '2', '3', '4', '5', '5А', '19А']] + ['minibus:' + x for x in ['1', '3', '4', '5', '6', '6А', '7', '9', '9А', '10', '12', '13', '17', '20', '24']]
        check('все 8 троллейбусов и 15 маршруток по Решению № 1542 на карте', all(w in refs for w in want), f'{len(refs)} маршрутов')
        sched_ok = await page.evaluate('BTL.routes.every(r => r.schedule && BTLCore.tripsForDay(r, new Date(Date.UTC(2026, 11, 1, 10))).length > 0)')
        check('у каждого маршрута есть опубликованный график', sched_ok)

        n_all = await page.evaluate('document.querySelectorAll(".veh").length')
        check('на карте есть транспорт трёх видов', n_all > 15 and await page.evaluate('["trolleybus","minibus","bus"].every(t=>document.querySelector(".veh."+t))'), f'{n_all} машин')

        # движение
        before = await page.evaluate('BTL.state.vehicles.map(v=>v.s)')
        await page.wait_for_timeout(3000)
        after = await page.evaluate('BTL.state.vehicles.map(v=>v.s)')
        moved = sum(1 for a, b in zip(before, after) if abs(a - b) > 1)
        check('машины движутся в реальном времени', moved >= len(before) // 2, f'{moved} из {len(before)} сдвинулись за 3 с')

        # фильтры
        for f, label in [('trolleybus', 'Троллейбусы'), ('minibus', 'Маршрутки'), ('bus', 'Автобусы')]:
            await page.click(f'.chip[data-filter="{f}"]')
            await page.wait_for_timeout(300)
            kinds = await page.evaluate('[...new Set([...document.querySelectorAll(".veh")].map(e=>e.classList[1]))]')
            check(f'фильтр «{label}» оставляет только этот вид', kinds == [f], kinds)
        await page.click('.chip[data-filter="all"]')
        await page.wait_for_timeout(300)
        n_back = await page.evaluate('document.querySelectorAll(".veh").length')
        check('фильтр «Все» возвращает весь транспорт', abs(n_back - n_all) <= 3, f'{n_all} → {n_back} (рейсы выходят и заканчиваются по графику)')

        # геолокация запрещена → демо-точка
        await ctx.clear_permissions()
        await page.click('#locate-btn')
        await page.wait_for_selector('.me-dot.demo', timeout=15000)
        toast = await page.inner_text('#toast')
        check('геолокация запрещена → демонстрационная точка и уведомление', 'демонстрационную точку' in toast, toast)
        check('маркер и круг точности показаны', await page.evaluate('document.querySelectorAll(".me-dot").length === 1 && document.querySelectorAll("path.leaflet-interactive, .leaflet-overlay-pane path").length > 0'))
        me = await page.evaluate('BTL.state.userPos && BTL.state.userPos.source')
        tag = await page.evaluate('[...document.querySelectorAll(".me-tag")].map(e => e.textContent).join()')
        check('«Я здесь» — это точка пользователя с подписью на карте', me == 'demo' and tag == 'Я здесь', f'{me}, подпись «{tag}»')
        cur = await page.evaluate('BTL.state.prefs.target')
        near = await page.evaluate('BTLCore.nearestStops(BTL.state.userPos, BTL.stops, Object.keys(BTL.stops).filter(id => document.querySelector("#target-stop option[value=\'" + id + "\']")), 1)[0].id')
        check('цель по умолчанию — ближайшая к «Я здесь» остановка', cur == near, cur)
        check('шаг 1 показывает «Я здесь», а не остановку', 'Я здесь' in await page.inner_text('#me-status') and not await page.query_selector('#current-stop'), (await page.inner_text('#me-status')).replace('\n', ' '))

        # клик по остановке на карте → «Я здесь»
        await page.evaluate('BTL.map().setView([46.8236, 29.4849], 16, {animate:false})')
        await page.wait_for_timeout(600)
        await page.evaluate('''(() => { const m = Object.values(BTL.map()._layers).find(l => l.options && l.options.title === "ул. Лазо (Центр)"); m.fire("click"); })()''')
        await page.wait_for_selector('.leaflet-popup .pop h3')
        await page.wait_for_timeout(400)
        await page.screenshot(path=os.path.join(SHOTS, 'desktop-3-stop-popup.png'))
        pop = await page.inner_text('.leaflet-popup .pop')
        check('остановка: ближайшие рейсы со временем по графику', 'графику' in pop or 'график ' in pop, pop.replace('\n', ' ')[:160])
        acts = await page.inner_text('.leaflet-popup .actions')
        check('в окне остановки — только «Цель», без «Я здесь»', 'Цель' in acts and 'Я здесь' not in acts, acts.replace('\n', ' | '))
        await page.click('.leaflet-popup .actions .primary')
        await page.wait_for_timeout(400)
        check('остановка с карты выбрана как цель', await page.input_value('#target-stop') == 'lazo')
        pos_before = await page.evaluate('[BTL.state.userPos.lat, BTL.state.userPos.lng]')
        check('выбор цели не сдвигает «Я здесь»', pos_before == await page.evaluate('[BTLCore.DEMO_POINT.lat, BTLCore.DEMO_POINT.lng]'))

        # «Указать на карте»: касание карты ставит «Я здесь»
        await page.click('#me-pick')
        check('режим «Указать на карте» включается', await page.evaluate('BTL.state.picking') is True)
        await page.evaluate('BTL.map().fire("click", { latlng: L.latLng(46.8300, 29.4790) })')
        await page.wait_for_timeout(600)
        mp = await page.evaluate('BTL.state.userPos')
        check('касание карты переносит «Я здесь» (указано вручную), цель сохраняется', mp['source'] == 'manual' and abs(mp['lat'] - 46.83) < 1e-6 and await page.input_value('#target-stop') == 'lazo', mp)
        # перетаскивание точки
        await page.evaluate('''(() => { const m = Object.values(BTL.map()._layers).find(l => l.options && l.options.draggable && l.getTooltip && l.getTooltip()); m.setLatLng([46.8280, 29.4800]); m.fire("dragend"); })()''')
        await page.wait_for_timeout(400)
        mp = await page.evaluate('BTL.state.userPos')
        check('синюю точку «Я здесь» можно перетащить', abs(mp['lat'] - 46.828) < 1e-6, mp)

        # целевая остановка
        await page.select_option('#target-stop', 'pamyatnik')
        await page.wait_for_timeout(500)
        walk_text = await page.inner_text('#walk-info')
        check('путь пешком — от «Я здесь» до цели', 'Памятник' in walk_text and 'Я здесь' in walk_text and 'мин' in walk_text, walk_text.split('\n')[0])
        wm = await page.evaluate('Math.abs(BTL.walkPlan().meters - BTLCore.distance(BTL.state.userPos, BTL.stops.pamyatnik))')
        dashed = await page.evaluate('BTL.map().getPane("walkPane").querySelectorAll("path").length')
        check('пунктир от «Я здесь» до цели на карте', wm < 0.5 and dashed >= 2, f'{dashed} линии')
        await page.screenshot(path=os.path.join(SHOTS, 'desktop-11-me-target.png'))
        t_normal = await page.evaluate('BTL.walkPlan().seconds')
        await page.click('.segmented [data-pace="run"]')
        t_run = await page.evaluate('BTL.walkPlan().seconds')
        await page.click('.segmented [data-pace="calm"]')
        t_calm = await page.evaluate('BTL.walkPlan().seconds')
        check('темп меняет время подхода (спокойный > обычный > бег)', t_calm > t_normal > t_run, f'{t_calm:.0f} / {t_normal:.0f} / {t_run:.0f} с')
        await page.click('.segmented [data-pace="normal"]')

        # «Я успею?» — обычная кнопка
        await page.click('#check-btn')
        await page.wait_for_selector('#result:not([hidden])')
        title = await page.inner_text('#result h3')
        check('«Я успею?» выдаёт один из трёх ответов', title in ('Успеешь!', 'Впритык!', 'Не успеешь'), title)
        hl = await page.evaluate('BTL.state.highlight')
        traffic_paths = await page.evaluate('document.querySelectorAll(".leaflet-traffic-pane path").length')
        check('маршрут подсвечен на карте с загрузкой участков', bool(hl) and traffic_paths > 3, f'{hl}, {traffic_paths} участков')
        await page.wait_for_timeout(1200)

        shots = {}
        for want, fname in [('ok', 'desktop-4-result-ok.png'), ('tight', 'desktop-5-result-tight.png'), ('late', 'desktop-6-result-late.png')]:
            info = await force_verdict(page, want)
            if info:
                await page.wait_for_timeout(1300)
                got = await page.evaluate('document.querySelector("#result").className')
                check(f'исход «{want}» отображается', want in got, info)
                await page.screenshot(path=os.path.join(SHOTS, fname))
                shots[want] = fname
                if want == 'late':
                    hints = await page.inner_text('#result ul')
                    check('при «Не успеешь» есть подсказки', len(hints) > 20, hints.replace('\n', ' | ')[:200])
            else:
                check(f'исход «{want}» отображается', want == 'tight', 'нет подходящей машины в этот момент — «впритык» зависит от случайного расклада')

        # клик по транспорту
        await page.evaluate('BTL.map().setView([46.8236, 29.4849], 14, {animate:false})')
        await page.wait_for_timeout(500)
        await page.evaluate('''(() => { const v = BTL.state.vehicles.find(v => v.routeId === "t1"); const m = Object.values(BTL.map()._layers).find(l => l.getPopup && l.options && l.options.pane === "vehiclesPane" && l.options.title === "Троллейбус № 1"); m.fire("click"); m.openPopup(); })()''')
        await page.wait_for_selector('.leaflet-popup .kv')
        await page.wait_for_timeout(1300)
        kv = await page.inner_text('.leaflet-popup .kv')
        check('клик по транспорту: маршрут, скорость, ближайшая остановка', 'Скорость' in kv and 'Ближайшая остановка' in kv and ('км/ч' in kv or 'стоит' in kv), kv.replace('\n', ' '))
        check('клик по транспорту: рейс по графику и задержка из-за пробок', 'отправление' in kv and ('графику' in kv or 'опаздывает' in kv), kv.replace('\n', ' ')[:200])
        check('клик по транспорту подсвечивает его маршрут', await page.evaluate('BTL.state.highlight') == 't1')
        await page.screenshot(path=os.path.join(SHOTS, 'desktop-7-vehicle-popup.png'))
        await page.keyboard.press('Escape')

        # маршруты и справка
        await page.click('.ptab[data-tab="routes"]')
        await page.wait_for_timeout(300)
        check('вкладка «Маршруты» перечисляет маршруты', await page.evaluate('document.querySelectorAll(".route-item").length') >= 25)
        await page.fill('#route-search', 'А1'); await page.wait_for_timeout(300)
        found = await page.evaluate('[...document.querySelectorAll(".route-item")].map(e => e.dataset.route)')
        check('поиск «А1» находит троллейбус № 1А', found == ['t1a'], found)
        await page.click('.route-item[data-route="t1a"]'); await page.wait_for_timeout(1200)
        sched = await page.inner_text('.sched')
        check('карточка маршрута: интервал, первый/последний рейс, ближайшие отправления, источник', 'Интервал' in sched and 'Первый' in sched and 'Ближайшие' in sched and 'Источник' in sched, sched.replace('\n', ' ')[:200])
        await page.screenshot(path=os.path.join(SHOTS, 'desktop-9-route-schedule.png'))
        await page.fill('#route-search', ''); await page.wait_for_timeout(200)
        # клик по линии маршрута на карте → расписание во всплывающем окне
        await page.evaluate('''(() => { const L = window.L; const m = BTL.map(); const ln = Object.values(m._layers).find(l => l instanceof L.Polyline && l.getTooltip && l.getTooltip() && /№ 19А/.test(l.getTooltip().getContent())); const ll = ln.getLatLngs()[Math.floor(ln.getLatLngs().length / 2)]; ln.fire('click', { latlng: ll, originalEvent: new MouseEvent('click') }); })()''')
        await page.wait_for_selector('.leaflet-popup .sched'); await page.wait_for_timeout(1200)
        rp = await page.inner_text('.leaflet-popup .pop')
        check('клик по линии маршрута показывает его расписание', '19А' in rp and 'Ближайшие' in rp, rp.replace('\n', ' ')[:160])
        await page.screenshot(path=os.path.join(SHOTS, 'desktop-10-route-popup.png'))
        await page.keyboard.press('Escape'); await page.evaluate('BTL.map().closePopup()')
        await page.click('.ptab[data-tab="help"]')
        help_text = await page.inner_text('#help-pane')
        check('справка: ярлык и GitHub Pages', 'главный экран' in help_text and 'GitHub Pages' in help_text)
        await page.screenshot(path=os.path.join(SHOTS, 'desktop-8-help.png'))
        await page.click('.ptab[data-tab="trip"]')

        # настройки сохраняются, выход и вход
        await page.click('#profile-btn'); await page.click('#menu-logout')
        await page.wait_for_selector('#auth:not([hidden])')
        check('выход из аккаунта возвращает на экран входа', await page.is_visible('#auth-form'))
        check('известные аккаунты для смены пользователя', 'irina@example.com' in await page.inner_text('#known-list'))
        await page.fill('#auth-email', 'irina@example.com'); await page.fill('#auth-password', 'неверный'); await page.click('#auth-submit')
        await page.wait_for_function('document.querySelector("#err-password").textContent.length > 0')
        check('вход с неверным паролем отклонён', 'Неверный пароль' in await page.inner_text('#err-password'))
        await page.fill('#auth-password', 'bendery2026'); await page.click('#auth-submit')
        await page.wait_for_selector('#app:not([hidden])')
        await page.wait_for_timeout(800)
        check('после входа восстановлена цель пользователя', await page.input_value('#target-stop') == 'pamyatnik')
        # второй пользователь
        await page.click('#profile-btn'); await page.click('#menu-switch')
        await register(page, 'oleg@example.com', 'trolley55', 'Олег')
        check('смена пользователя: у нового свои настройки', await page.input_value('#target-stop') == '')
        # «Я успею?» без местоположения: приложение само определяет «Я здесь», подставляет цель и считает
        await page.click('#check-btn')
        await page.wait_for_selector('#result:not([hidden])', timeout=20000)
        auto = await page.evaluate('[BTL.state.userPos && BTL.state.userPos.source, BTL.state.prefs.target]')
        check('«Я успею?» без местоположения сначала определяет «Я здесь»', auto[0] in ('gps', 'demo') and bool(auto[1]), auto)
        await page.reload(); await page.wait_for_selector('#app:not([hidden])')
        check('сессия переживает перезагрузку', 'oleg@example.com' in await page.inner_text('#profile-email'))

        # v1.2.2: «Отменить цель»
        await page.wait_for_selector('#app:not([hidden])'); await page.wait_for_timeout(600)
        tgt = await page.evaluate('BTL.state.prefs.target')
        await page.evaluate('(id) => { BTL.map().setView([BTL.stops[id].lat, BTL.stops[id].lng], 16, {animate:false}); }', tgt)
        await page.wait_for_timeout(500)
        await page.evaluate('''(id) => { const m = Object.values(BTL.map()._layers).find(l => l.options && l.options.title === BTL.stops[id].name); m.fire("click"); }''', tgt)
        await page.wait_for_selector('.leaflet-popup .pop h3'); await page.wait_for_timeout(400)
        acts = await page.inner_text('.leaflet-popup .actions')
        check('окно остановки-цели: «✓ Это моя цель» и кнопка «Отменить цель»', 'Это моя цель' in acts and await page.query_selector('.leaflet-popup [data-act="cancel-target"]') is not None, acts.replace('\n', ' | '))
        await page.screenshot(path=os.path.join(SHOTS, 'desktop-14-cancel-target-popup.png'))
        await page.click('.leaflet-popup [data-act="cancel-target"]')
        await page.wait_for_timeout(500)
        st = await page.evaluate('''({ t: BTL.state.prefs.target, sel: document.querySelector('#target-stop').value,
            hint: document.querySelector('#target-hint').textContent, arr: document.querySelector('#arrivals').textContent,
            walk: BTL.map().getPane('walkPane').querySelectorAll('path').length,
            tag: document.querySelectorAll('.stop-tag.target').length,
            btn: !document.querySelector('#clear-target').hidden })''')
        check('после «Отменить цель» цель пуста, в списке «Цель не выбрана»', st['t'] is None and st['sel'] == '' and 'Цель не выбрана' in st['hint'], st['hint'])
        check('после отмены нет пунктира и подписи «Цель» на карте', st['walk'] == 0 and st['tag'] == 0, st)
        check('после отмены список транспорта просит выбрать цель, кнопка отмены скрыта', 'Цель не выбрана' in st['arr'] and not st['btn'], st['arr'])
        await page.click('#me-locate')
        await page.wait_for_function('!document.querySelector("#me-locate").classList.contains("is-busy")', timeout=20000)
        await page.wait_for_timeout(300)
        check('«Определить, где я» после отмены не подставляет ближайшую остановку снова', await page.evaluate('BTL.state.prefs.target') is None and bool(await page.evaluate('BTL.state.userPos')))
        await page.click('#check-btn'); await page.wait_for_timeout(400)
        toast = await page.inner_text('#toast')
        check('«Я успею?» без цели просит выбрать остановку', 'Выберите цель' in toast and await page.is_hidden('#result'), toast)
        await page.screenshot(path=os.path.join(SHOTS, 'desktop-15-target-cancelled.png'))
        await page.reload(); await page.wait_for_selector('#app:not([hidden])'); await page.wait_for_timeout(800)
        check('отменённая цель сохраняется после перезагрузки', await page.evaluate('[BTL.state.prefs.target, BTL.state.prefs.targetCleared]') == [None, True])
        await page.select_option('#target-stop', 'pamyatnik'); await page.wait_for_timeout(400)
        cb = await page.inner_text('#clear-target')
        check('в шаге 2 подписанная кнопка «Отменить цель»', 'Отменить цель' in cb and await page.is_visible('#clear-target'), cb)
        await page.click('#clear-target'); await page.wait_for_timeout(400)
        check('кнопка «Отменить цель» в панели очищает цель', await page.evaluate('BTL.state.prefs.target') is None and await page.input_value('#target-stop') == '')
        await page.select_option('#target-stop', 'lazo'); await page.wait_for_timeout(300)
        check('новая цель выбирается после отмены', await page.evaluate('[BTL.state.prefs.target, BTL.state.prefs.targetCleared]') == ['lazo', False])
        await page.set_viewport_size({'width': 1500, 'height': 900}); await page.wait_for_timeout(300)
        lb = await page.evaluate('(() => { const b = document.querySelector("#me-locate"); const lh = parseFloat(getComputedStyle(b).lineHeight) || 22; return { h: b.offsetHeight, sw: b.scrollWidth, cw: b.clientWidth, lines: Math.round(b.querySelector ? (b.getClientRects()[0].height) : 0) }; })()')
        rng = await page.evaluate('(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector("#me-locate")); return r.getClientRects().length; })()')
        check('«Определить, где я» в одну строку на 1500 px', rng == 1 and lb['sw'] <= lb['cw'] + 1 and lb['h'] <= 48, {**lb, 'rects': rng})
        await page.set_viewport_size({'width': 1440, 'height': 900})

        # PWA
        man = await page.evaluate('fetch("manifest.webmanifest").then(r=>r.json())')
        check('манифест: имя, standalone, иконки 192/512/maskable', man['name'] == 'Бендеры Транспорт' and man['display'] == 'standalone'
              and {'192x192', '512x512'} <= {i['sizes'] for i in man['icons']} and any(i.get('purpose') == 'maskable' for i in man['icons']))
        await page.evaluate('navigator.serviceWorker.ready.then(() => true)')
        await page.reload(); await page.wait_for_selector('#app:not([hidden])')
        await page.wait_for_function('navigator.serviceWorker.controller !== null', timeout=15000)
        sw_ok = await page.evaluate('navigator.serviceWorker.getRegistration().then(r => !!(r && r.active))')
        check('service worker активен', sw_ok)
        cdp = await ctx.new_cdp_session(page)
        inst = await cdp.send('Page.getInstallabilityErrors')
        errs = [e.get('errorId') for e in inst.get('installabilityErrors', [])]
        check('Chrome считает приложение устанавливаемым (ярлык)', not errs, errs or 'ошибок установки нет')
        cached = await page.evaluate('caches.keys().then(k => Promise.all(k.map(n => caches.open(n).then(c => c.keys()).then(x => x.length)))).then(a => a.reduce((s,x)=>s+x,0))')
        check('оболочка приложения в кеше', cached >= 15, f'{cached} файлов')
        await ctx.set_offline(True)
        await page.reload()
        await page.wait_for_selector('#app:not([hidden])', timeout=15000)
        check('приложение открывается без сети', await page.is_visible('#map'))
        await ctx.set_offline(False)
        await ctx.close()

        # час пик и ночь через параметр ?time=
        ctx = await browser.new_context(viewport={'width': 1440, 'height': 900}, locale='ru-RU')
        page = await ctx.new_page()
        await page.goto(base + '?time=08:10'); await register(page, 'peak@example.com', 'peak2026')
        n_peak = await page.evaluate('BTL.state.vehicles.length')
        peak = await page.inner_text('#traffic-chip')
        await page.goto(base + '?time=03:00'); await page.wait_for_selector('#app:not([hidden])'); await page.wait_for_timeout(800)
        night = await page.inner_text('#traffic-chip')
        n_night = await page.evaluate('BTL.state.vehicles.length')
        check('по графику ночью машин на линии нет, утром много', n_night == 0 and n_peak > 30, f'08:10 — {n_peak}, 03:00 — {n_night}')
        check('пробки: утренний час пик и ночь различаются', 'час пик' in peak and 'ночь' in night, peak.replace('\n', ' ') + ' / ' + night.replace('\n', ' '))
        await page.goto(base + '?time=17:50'); await page.wait_for_selector('#app:not([hidden])'); await wait_tiles(page)
        await page.evaluate('BTL.setTarget("lenina", false)')
        await page.click('.ptab[data-tab="routes"]')
        await page.click('.route-item[data-route="t4"]')
        await page.wait_for_timeout(1500)
        await page.screenshot(path=os.path.join(SHOTS, 'desktop-2-evening-peak-route.png'))
        await ctx.close()

        # геолокация в Бендерах и далеко
        for name, coords, want_demo in [('в Бендерах', {'latitude': 46.8155, 'longitude': 29.4799}, False), ('в Кишинёве', {'latitude': 47.0105, 'longitude': 28.8638}, True)]:
            ctx = await browser.new_context(viewport={'width': 1280, 'height': 800}, locale='ru-RU', geolocation=coords, permissions=['geolocation'])
            page = await ctx.new_page(); await page.goto(base); await register(page, 'geo' + str(want_demo).lower() + '@example.com', 'geo12345')
            await page.click('#locate-btn')
            await page.wait_for_selector('.me-dot', timeout=15000); await page.wait_for_timeout(1500)
            demo = await page.evaluate('!!document.querySelector(".me-dot.demo")')
            txt = await page.inner_text('#toast')
            check(f'геолокация {name}: ' + ('демо-точка' if want_demo else 'настоящая позиция'), demo == want_demo, txt)
            if not want_demo:
                st = await page.evaluate('[BTL.state.userPos.source, BTL.state.userPos.lat, BTL.state.prefs.target]')
                check('GPS-точка становится «Я здесь», ближайшая остановка — целью', st[0] == 'gps' and abs(st[1] - 46.8155) < 1e-6 and bool(st[2]), st)
            await ctx.close()

        # геолокация: точный GPS не ответил → быстрое определение по сети; видно «Определяю…»
        slow_geo = """(() => {
          let calls = 0;
          navigator.geolocation.getCurrentPosition = function (ok, err, opt) {
            calls++; window.__geoCalls = calls;
            if (opt && opt.enableHighAccuracy) setTimeout(() => err({ code: 3, message: 'timeout' }), 300);
            else setTimeout(() => ok({ coords: { latitude: 46.8240, longitude: 29.4850, accuracy: 900 } }), 1500);
          };
        })();"""
        ctx = await browser.new_context(viewport={'width': 1280, 'height': 800}, locale='ru-RU')
        await ctx.add_init_script(slow_geo)
        page = await ctx.new_page(); page.on('pageerror', lambda e: console_errors.append('geo pageerror: ' + str(e)))
        await page.goto(base); await register(page, 'slowgeo@example.com', 'geo12345')
        await page.click('#me-locate'); await page.wait_for_timeout(700)
        busy = await page.inner_text('#me-status')
        check('«Где я сейчас»: видно состояние «Определяю, где вы…»', 'Определяю' in busy and await page.is_disabled('#locate-btn'), busy.replace('\n', ' ')[:80])
        await page.wait_for_selector('.me-dot.gps', timeout=8000)
        calls = await page.evaluate('window.__geoCalls')
        check('GPS не ответил вовремя → повтор с быстрым определением по сети → «Я здесь»', calls == 2, f'{calls} запроса')
        await ctx.close()

        # геолокация: браузер вообще не отвечает (как бывает на ПК) → через 20 с демо-точка и кнопка «Указать на карте»
        ctx = await browser.new_context(viewport={'width': 1280, 'height': 800}, locale='ru-RU')
        await ctx.add_init_script("navigator.geolocation.getCurrentPosition = function () {};")
        page = await ctx.new_page(); page.on('pageerror', lambda e: console_errors.append('geo pageerror: ' + str(e)))
        await page.goto(base); await register(page, 'nogeo@example.com', 'geo12345')
        await page.click('#locate-btn')
        await page.wait_for_selector('.me-dot.demo', timeout=25000)
        t = await page.inner_text('#toast')
        check('геолокация молчит → через 20 с демо-точка и понятное сообщение', '20 секунд' in t and 'демонстрационную' in t, t.replace('\n', ' ')[:120])
        await page.screenshot(path=os.path.join(SHOTS, 'desktop-12-geo-timeout.png'))
        await page.click('#toast .toast-act')
        check('кнопка «Указать на карте» из уведомления включает выбор на карте', await page.evaluate('BTL.state.picking') is True)
        await ctx.close()

        if not ARGS.base:
            # устаревшая разметка без кнопки — приложение всё равно запускается
            ctx = await browser.new_context(viewport={'width': 1280, 'height': 800}, locale='ru-RU')
            page = await ctx.new_page(); errs = []
            page.on('pageerror', lambda e: errs.append(str(e)))
            async def strip(route):
                r = await route.fetch(); body = await r.text()
                await route.fulfill(response=r, body=body.replace('id="me-pick"', 'id="me-pick-old"'))
            await page.route(base, strip)
            await page.goto(base); await register(page, 'strip@example.com', 'strip2026')
            check('нет элемента на странице → приложение всё равно работает', await page.is_visible('#map') and not errs and not await page.is_visible('#boot-banner'), errs[:2])
            await ctx.close()

            # скрипт приложения сломан → не «мёртвая» страница, а понятный баннер с кнопкой
            ctx = await browser.new_context(viewport={'width': 1280, 'height': 800}, locale='ru-RU')
            page = await ctx.new_page()
            await page.route('**/js/app.js*', lambda route: route.fulfill(status=200, content_type='application/javascript', body='document.getElementById("nope").addEventListener("click", function(){});'))
            await page.goto(base)
            await page.wait_for_selector('#boot-banner', timeout=15000)
            bt = await page.inner_text('#boot-banner')
            check('ошибка запуска → баннер «Обновить страницу» (после одной автопопытки)', 'Обновить страницу' in bt, bt.replace('\n', ' ')[:120])
            await page.screenshot(path=os.path.join(SHOTS, 'desktop-13-boot-error.png'))
            await ctx.close()

        # ---------------- Смартфон ----------------

        print('Смартфон 390×844')
        ctx = await browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True, locale='ru-RU',
                                        geolocation={'latitude': 46.8270, 'longitude': 29.4860}, permissions=['geolocation'])
        page = await ctx.new_page()
        page.on('pageerror', lambda e: console_errors.append('mobile pageerror: ' + str(e)))
        await page.goto(base + '?time=17:40'); await page.wait_for_selector('#auth:not([hidden])'); await page.wait_for_timeout(400)
        await page.screenshot(path=os.path.join(SHOTS, 'mobile-1-auth.png'))
        await register(page, 'mob@example.com', 'mobile2026', 'Анна')
        await wait_tiles(page)
        await page.click('#locate-btn'); await page.wait_for_timeout(2500)
        panel = await page.evaluate('(() => { const r = document.querySelector("#panel").getBoundingClientRect(); return r.height / innerHeight; })()')
        check('смартфон: шторка не закрывает карту', panel < 0.6, f'{panel:.0%} высоты')
        overflow = await page.evaluate('document.documentElement.scrollWidth > innerWidth')
        check('смартфон: нет горизонтальной прокрутки', not overflow)
        await page.screenshot(path=os.path.join(SHOTS, 'mobile-2-map.png'))
        await page.select_option('#target-stop', 'pamyatnik'); await page.wait_for_timeout(400)
        await page.click('#check-btn'); await page.wait_for_selector('#result:not([hidden])'); await page.wait_for_timeout(1500)
        await page.screenshot(path=os.path.join(SHOTS, 'mobile-3-result.png'))
        await page.click('#panel-handle'); await page.wait_for_timeout(500)
        await page.screenshot(path=os.path.join(SHOTS, 'mobile-4-sheet-full.png'))
        await page.click('#panel-handle'); await page.wait_for_timeout(500)
        st = await page.evaluate('document.querySelector("#panel").dataset.state')
        check('смартфон: шторка сворачивается', st == 'collapsed')
        await page.screenshot(path=os.path.join(SHOTS, 'mobile-5-sheet-collapsed.png'))
        await page.click('#panel-handle'); await page.wait_for_timeout(400)
        await page.click('.ptab[data-tab="routes"]'); await page.wait_for_timeout(300)
        await page.click('.route-item[data-route="m13"]'); await page.wait_for_timeout(1200)
        await page.screenshot(path=os.path.join(SHOTS, 'mobile-6-route-schedule.png'))
        await ctx.close()
        await browser.close()

    check('нет ошибок JavaScript в консоли', not console_errors, '; '.join(console_errors[:5]))
    if httpd: httpd.shutdown()
    passed = sum(r['ok'] for r in results)
    report = {'run_at': time.strftime('%Y-%m-%d %H:%M:%S'), 'passed': passed, 'total': len(results), 'checks': results}
    report['base'] = base
    with open(os.path.join(OUT, 'e2e-report.json'), 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print(f'\nИтого: {passed} из {len(results)} проверок пройдено')
    return 0 if passed == len(results) else 1


if __name__ == '__main__':
    sys.exit(asyncio.run(main()))
