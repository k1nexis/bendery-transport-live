#!/usr/bin/env python3
"""Проверка веб-части Android-приложения в Chromium (без эмулятора).

Берёт файлы прямо из собранного APK (assets/www), отдаёт их по тому же пути, что и
WebView (/assets/www/index.html), и открывает с User-Agent Android WebView + меткой
«BenderyTransportApp/1.2.1», которую ставит android/…/MainActivity.java.

    python3 tests/android_web_test.py путь/к/bendery-transport-1.2.1.apk

Что не проверяет: сам Java-код обёртки (запрос разрешения Android, кнопка «Назад»
системы, открытие ссылок в браузере) — для этого нужен эмулятор или телефон.
"""
import asyncio, functools, http.server, json, os, socket, sys, tempfile, threading, zipfile
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APK = sys.argv[1]
SHOTS = os.path.join(ROOT, 'docs', 'screenshots')
os.makedirs(SHOTS, exist_ok=True)
UA = ('Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36 BenderyTransportApp/1.2.1')
results = []


def check(name, ok, detail=''):
    results.append({'check': name, 'ok': bool(ok), 'detail': str(detail)})
    print(('  ✓ ' if ok else '  ✗ ') + name + (f' — {detail}' if detail else ''))


def serve(root):
    s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close()
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    httpd = http.server.ThreadingHTTPServer(('127.0.0.1', port), functools.partial(Quiet, directory=root))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return f'http://localhost:{port}/assets/www/index.html'


async def register(page, email, password):
    await page.click('#tab-register')
    await page.fill('#auth-name', 'Андроид')
    await page.fill('#auth-email', email)
    await page.fill('#auth-password', password)
    await page.fill('#auth-password2', password)
    await page.click('#auth-submit')
    await page.wait_for_selector('#app:not([hidden])', timeout=15000)
    await page.wait_for_timeout(1200)


async def main():
    tmp = tempfile.mkdtemp()
    with zipfile.ZipFile(APK) as z:
        names = [n for n in z.namelist() if n.startswith('assets/www/')]
        z.extractall(tmp, names)
    check('в APK есть веб-приложение', 'assets/www/index.html' in names and 'assets/www/js/app.js' in names, f'{len(names)} файлов')
    check('в APK нет service worker, тестов и инструментов', not any(n.endswith('sw.js') or '/tests/' in n or '/tools/' in n for n in names))
    url = serve(tmp)
    errors = []
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        ctx = await browser.new_context(user_agent=UA, viewport={'width': 412, 'height': 860}, device_scale_factor=2,
                                        is_mobile=True, has_touch=True, locale='ru-RU',
                                        geolocation={'latitude': 46.8236, 'longitude': 29.4849, 'accuracy': 25},
                                        permissions=['geolocation'])
        page = await ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.goto(url)
        await page.wait_for_selector('#auth:not([hidden])', timeout=15000)
        await page.wait_for_timeout(2500)
        check('страница из APK запускается, версия 1.2.1', await page.evaluate('window.BTL_VERSION') == '1.2.1')
        check('нет баннера ошибки запуска', not await page.is_visible('#boot-banner'))
        regs = await page.evaluate('navigator.serviceWorker ? navigator.serviceWorker.getRegistrations().then(r => r.length) : 0')
        check('в приложении service worker не регистрируется', regs == 0, f'регистраций: {regs}')
        await page.screenshot(path=os.path.join(SHOTS, 'android-1-login.png'))

        await register(page, 'android@example.com', 'android2026')
        check('регистрация и вход работают (WebCrypto в https-контексте)', await page.is_visible('#map'))
        check('пункт «Установить ярлык» скрыт в приложении', await page.evaluate('document.getElementById("menu-install").hidden'))
        try:
            await page.wait_for_function('document.querySelectorAll("img.leaflet-tile-loaded").length >= 6', timeout=20000)
            tiles = True
        except Exception:
            tiles = False
        check('тайлы OpenStreetMap грузятся из сети', tiles)
        await page.wait_for_timeout(1500)
        await page.screenshot(path=os.path.join(SHOTS, 'android-2-map.png'))

        await page.click('#locate-btn')
        await page.wait_for_selector('.me-dot', timeout=15000)
        await page.wait_for_timeout(1800)
        src = await page.evaluate('BTL.state.userPos && BTL.state.userPos.source')
        check('«Где я сейчас»: при разрешённой геолокации — настоящая позиция', src == 'gps', src)
        await page.screenshot(path=os.path.join(SHOTS, 'android-3-where-am-i.png'))

        # «Назад»: то же выражение, что вызывает MainActivity.onBackPressed
        BACK = "(window.BTL_back && window.BTL_back()) ? '1' : '0'"
        await page.click('#profile-btn')
        r1 = await page.evaluate(BACK)
        check('«Назад» закрывает меню профиля', r1 == '1' and await page.evaluate('document.getElementById("profile-menu").hidden'))
        await page.evaluate('''(() => { const m = BTL.map(); const id = BTL.state.prefs.target || Object.keys(BTL.stops)[0];
            const s = BTL.stops[id]; L.popup().setLatLng([s.lat, s.lng]).setContent('x').openOn(m); })()''')
        r2 = await page.evaluate(BACK)
        await page.wait_for_timeout(400)  # Leaflet убирает подсказку с плавным исчезанием
        check('«Назад» закрывает подсказку на карте', r2 == '1' and await page.evaluate('!document.querySelector(".leaflet-popup")'))
        await page.click('#me-pick')
        r3 = await page.evaluate(BACK)
        check('«Назад» выключает режим «указать на карте»', r3 == '1' and not await page.evaluate('BTL.state.picking'))
        r4 = await page.evaluate(BACK)
        check('когда закрывать нечего, «Назад» отдаёт управление Android (свернуть приложение)', r4 == '0', r4)

        await page.reload()
        await page.wait_for_selector('#app:not([hidden])', timeout=15000)
        check('после перезапуска аккаунт и вход сохраняются (localStorage)', await page.is_visible('#map'))
        ext = await page.evaluate('[...document.querySelectorAll("a[href^=\'http\']")].filter(a => !a.href.startsWith(location.origin)).map(a => a.target)')
        check('внешние ссылки помечены для открытия вне приложения', len(ext) > 0 and all(t == '_blank' for t in ext), f'{len(ext)} ссылок')
        await ctx.close()

        # отказ в доступе к геопозиции (как после «Запретить» в окне Android)
        ctx = await browser.new_context(user_agent=UA, viewport={'width': 412, 'height': 860}, is_mobile=True, has_touch=True, locale='ru-RU')
        page = await ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.goto(url); await register(page, 'deny@example.com', 'android2026')
        await page.click('#locate-btn')
        await page.wait_for_selector('.me-dot.demo', timeout=25000)
        toast = await page.inner_text('#toast')
        check('«Где я сейчас»: при отказе — демо-точка и подсказка про настройки Android', 'демонстрационную точку' in toast and 'Настройки» Android' in toast, toast[:120])
        await ctx.close()
        await browser.close()
    check('ни одной ошибки JavaScript', not errors, '; '.join(errors)[:200])
    ok = sum(r['ok'] for r in results)
    print(f'\nИтого: {ok} из {len(results)} проверок пройдено')
    with open(os.path.join(ROOT, 'docs', 'android-web-report.json'), 'w', encoding='utf-8') as f:
        json.dump(results, f, ensure_ascii=False, indent=1)
    sys.exit(0 if ok == len(results) else 1)

asyncio.run(main())
