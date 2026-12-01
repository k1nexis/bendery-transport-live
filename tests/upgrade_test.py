#!/usr/bin/env python3
"""Проверка обновления уже установленного приложения (service worker + кеш браузера).

Сценарий, на котором сломалась v1.2.0: у пользователя открыта/установлена старая версия
со своим service worker; на сайт выкладывается новая; пользователь обновляет страницу.
Старый service worker отдавал новую index.html со СТАРЫМИ скриптами из своего кеша →
«Cannot read properties of null (reading 'addEventListener')», приложение не работало.

Скрипт поднимает локальный сервер с заголовками как у GitHub Pages (Cache-Control: max-age=600),
открывает старую версию в постоянном профиле браузера (service worker и кеши сохраняются),
регистрирует пользователя, затем подменяет файлы на текущую сборку и проверяет:
  * после F5 и после нового визита открывается новая версия, без ошибок JavaScript;
  * не больше одной автоматической перезагрузки;
  * аккаунт и сессия сохранились, «Где я сейчас» и «Я успею?» работают;
  * старые кеши удалены, работает новый service worker.

Запуск из корня репозитория (нужна история git с прошлыми версиями):
    python3 tests/upgrade_test.py                       # с v1.1 (f17a8c6) и с v1.2.0 (3ea3eaa)
    python3 tests/upgrade_test.py --from f17a8c6        # только с одной версии
    python3 tests/upgrade_test.py --control             # плюс контроль: v1.1 → v1.2.0 должна воспроизвести поломку
    python3 tests/upgrade_test.py --repo /путь/к/клону  # если текущая папка не git-репозиторий
"""
import argparse, asyncio, functools, http.server, json, os, shutil, socket, subprocess, sys, tempfile, threading, time
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NEW_VERSION = '1.2.2'
results = []


def check(name, ok, detail=''):
    results.append({'check': name, 'ok': bool(ok), 'detail': str(detail)})
    print(('  ✓ ' if ok else '  ✗ ') + name + (f' — {detail}' if detail != '' else ''))


class Site:
    """Локальный «GitHub Pages»: корень можно подменить на лету, как при выкладке."""
    def __init__(self):
        self.root = None
        site = self
        class H(http.server.SimpleHTTPRequestHandler):
            def __init__(self, *a, **kw): super().__init__(*a, directory=site.root, **kw)
            def end_headers(self):
                self.send_header('Cache-Control', 'max-age=600')  # как у GitHub Pages
                super().end_headers()
            def log_message(self, *a): pass
        s = socket.socket(); s.bind(('127.0.0.1', 0)); self.port = s.getsockname()[1]; s.close()
        self.httpd = http.server.ThreadingHTTPServer(('127.0.0.1', self.port), H)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.base = f'http://localhost:{self.port}/'


def export_ref(repo, ref, dest):
    os.makedirs(dest, exist_ok=True)
    tar = subprocess.run(['git', '-C', repo, 'archive', ref], check=True, capture_output=True).stdout
    subprocess.run(['tar', '-x', '-C', dest], input=tar, check=True)
    return dest


async def wait_version(page, want, timeout=25000):
    try:
        await page.wait_for_function(f'window.BTL_VERSION === "{want}" && !document.querySelector("#app[hidden]")', timeout=timeout)
        return True
    except Exception:
        return False


async def scenario(pw, site, old_dir, new_dir, label, how, expect_ok=True):
    """how: 'reload' — F5 сразу после выкладки; 'revisit' — новый визит, когда HTTP-кеш (10 мин) истёк."""
    print(f'\n{label}: обновление через {"F5" if how == "reload" else "новый визит"}')
    profile = tempfile.mkdtemp(prefix='btl-profile-')
    ctx = await pw.chromium.launch_persistent_context(profile, viewport={'width': 1280, 'height': 800}, locale='ru-RU')
    page = ctx.pages[0] if ctx.pages else await ctx.new_page()
    errors, navs = [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('framenavigated', lambda f: navs.append(f.url) if f == page.main_frame else None)
    try:
        # 1. старая версия: регистрация, работа, service worker берёт страницу под контроль
        site.root = old_dir
        await page.goto(site.base + '?time=08:10')
        await page.wait_for_selector('#auth:not([hidden])', timeout=15000)
        await page.click('#tab-register')
        await page.fill('#auth-name', 'Старый пользователь'); await page.fill('#auth-email', 'old@example.com')
        await page.fill('#auth-password', 'oldpass2026'); await page.fill('#auth-password2', 'oldpass2026')
        await page.click('#auth-submit'); await page.wait_for_selector('#app:not([hidden])', timeout=15000)
        await page.click('#locate-btn'); await page.wait_for_timeout(1500)
        await page.wait_for_function('navigator.serviceWorker && navigator.serviceWorker.ready.then(() => true)', timeout=15000)
        await page.reload(); await page.wait_for_selector('#app:not([hidden])', timeout=15000)
        await page.wait_for_function('navigator.serviceWorker.controller !== null', timeout=15000)
        old_caches = await page.evaluate('caches.keys()')
        old_ver = await page.evaluate('window.BTL_VERSION || "1.1/1.2.0 (без метки)"')
        print(f'  старая версия работает: {old_ver}, кеши {old_caches}')
        errors.clear()

        # 2. выкладка новой версии
        site.root = new_dir
        if how == 'revisit':
            cdp = await ctx.new_cdp_session(page)
            await cdp.send('Network.clearBrowserCache')  # прошло > 10 минут: HTTP-кеш GitHub Pages истёк
        navs.clear()
        if how == 'reload':
            await page.reload()
        else:
            await page.goto('about:blank'); navs.clear(); await page.goto(site.base + '?time=08:10')
        ok = await wait_version(page, NEW_VERSION)
        await page.wait_for_timeout(4000)  # даём время возможной авто-перезагрузке
        ok = ok and await wait_version(page, NEW_VERSION, 10000)
        auto_reloads = max(0, len([u for u in navs if u.startswith(site.base)]) - 1)
        if not expect_ok:
            check(f'{label}: контроль — поломка v1.2.0 воспроизводится (ошибка JavaScript)', bool(errors),
                  (errors[:1] or ['версия не загрузилась'])[0][:120])
            return
        check(f'{label} ({how}): открылась версия {NEW_VERSION}', ok, await page.evaluate('window.BTL_VERSION || null'))
        check(f'{label} ({how}): нет ошибок JavaScript', not errors, '; '.join(errors[:3]))
        check(f'{label} ({how}): не больше одной автоперезагрузки', auto_reloads <= 1, f'{auto_reloads}')
        check(f'{label} ({how}): нет баннера об ошибке', not await page.is_visible('#boot-banner'))
        check(f'{label} ({how}): сессия и аккаунт сохранились', 'old@example.com' in (await page.inner_text('#profile-email')))
        await page.click('#locate-btn')
        await page.wait_for_selector('.me-dot', timeout=25000)
        t = await page.inner_text('#toast')
        check(f'{label} ({how}): «Где я сейчас» работает', bool(t.strip()), t.replace('\n', ' ')[:90])
        await page.click('#check-btn')
        await page.wait_for_selector('#result:not([hidden])', timeout=20000)
        check(f'{label} ({how}): «Я успею?» работает', bool((await page.inner_text('#result')).strip()))
        await page.wait_for_function('navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL.endsWith("sw.js")', timeout=15000)
        # новый service worker удаляет старые кеши при активации; она может закончиться чуть позже загрузки страницы
        for _ in range(60):
            k = await page.evaluate('caches.keys()')
            if f'btl-v{NEW_VERSION}-shell' in k and not any(x.endswith('-shell') and NEW_VERSION not in x for x in k):
                break
            await page.wait_for_timeout(500)
        keys = await page.evaluate('caches.keys()')
        sw = await page.evaluate('''navigator.serviceWorker.getRegistrations().then(rs => rs.map(r => ({ scope: r.scope,
            active: r.active && r.active.state, waiting: !!r.waiting, installing: !!r.installing })))''')
        check(f'{label} ({how}): старые кеши удалены, кеш новой версии на месте',
              f'btl-v{NEW_VERSION}-shell' in keys and not any(k.endswith('-shell') and NEW_VERSION not in k for k in keys), [keys, sw])
        check(f'{label} ({how}): нет ошибок JavaScript после работы', not errors, '; '.join(errors[:3]))
        if how == 'reload' and label.startswith('v1.1'):
            await page.screenshot(path=os.path.join(ROOT, 'docs', 'screenshots', 'upgrade-v1.1-to-v1.2.2.png'))
    finally:
        await ctx.close()
        shutil.rmtree(profile, ignore_errors=True)


async def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--repo', default=ROOT, help='git-репозиторий с историей версий')
    ap.add_argument('--from', dest='refs', action='append', help='коммит прошлой версии (можно несколько)')
    ap.add_argument('--control', action='store_true', help='контроль: v1.1 → v1.2.0 должна сломаться')
    a = ap.parse_args()
    refs = a.refs or ['f17a8c6', '3ea3eaa', '627639f']
    names = {'f17a8c6': 'v1.1', '3ea3eaa': 'v1.2.0', '627639f': 'v1.2.1'}
    work = tempfile.mkdtemp(prefix='btl-upgrade-')
    site = Site()
    try:
        async with async_playwright() as pw:
            for ref in refs:
                old = export_ref(a.repo, ref, os.path.join(work, ref))
                for how in ('reload', 'revisit'):
                    await scenario(pw, site, old, ROOT, f'{names.get(ref, ref)} → {NEW_VERSION}', how)
            if a.control:
                old = export_ref(a.repo, 'f17a8c6', os.path.join(work, 'f17a8c6'))
                broken = export_ref(a.repo, '3ea3eaa', os.path.join(work, '3ea3eaa'))
                await scenario(pw, site, old, broken, 'v1.1 → v1.2.0', 'reload', expect_ok=False)
    finally:
        site.httpd.shutdown()
        shutil.rmtree(work, ignore_errors=True)
    passed = sum(r['ok'] for r in results)
    with open(os.path.join(ROOT, 'docs', 'upgrade-report.json'), 'w', encoding='utf-8') as f:
        json.dump({'run_at': time.strftime('%Y-%m-%d %H:%M:%S'), 'passed': passed, 'total': len(results), 'checks': results}, f, ensure_ascii=False, indent=2)
    print(f'\nИтого: {passed} из {len(results)} проверок пройдено')
    return 0 if passed == len(results) else 1


if __name__ == '__main__':
    sys.exit(asyncio.run(main()))
