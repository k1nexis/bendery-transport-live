# Android-приложение (APK)

Обёртка — одно окно `WebView` (`app/src/main/java/md/bendery/transport/MainActivity.java`).
Веб-приложение из корня репозитория копируется в APK при сборке (`assets/www`), поэтому
приложение запускается без интернета. Из сети грузятся только тайлы карты OpenStreetMap.

| | |
|---|---|
| Пакет | `md.bendery.transport` |
| Версия | `versionName 1.2.1`, `versionCode 10201` |
| Android | 7.0 и новее (`minSdk 24`, `targetSdk 34`) |
| Разрешения | `INTERNET`, `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION` (запрашиваются при первом «Где я сейчас») |

Как устроено:
- Страница открывается по адресу `https://appassets.androidplatform.net/assets/www/index.html`
  (`WebViewAssetLoader`). Это https-адрес, поэтому работают геолокация, WebCrypto (хеш паролей) и localStorage.
  Аккаунты сохраняются между запусками.
- К User-Agent добавляется `BenderyTransportApp/<версия>`. По этой метке веб-приложение
  не регистрирует service worker (файлы и так внутри APK) и прячет пункт «Установить ярлык».
- «Назад» сначала закрывает то, что открыто поверх карты (меню, окно, подсказку остановки,
  режим «Указать на карте», развёрнутую панель), а потом сворачивает приложение.
- Ссылки на другие сайты (источники, OpenStreetMap) открываются во внешнем браузере.

## Сборка

Нужны JDK 17 и Android SDK (platform 34, build-tools 34). Gradle ставить не нужно: в папке есть `gradlew`.

```bash
cd android
echo "sdk.dir=$ANDROID_HOME" > local.properties
./gradlew assembleDebug                        # отладочная сборка
./gradlew assembleRelease -Pbtl.signing=/вне/репозитория/keystore.properties
# готовый файл: app/build/outputs/apk/release/app-release.apk
```

Файл `keystore.properties` храните **вне репозитория** (`*.jks` и `keystore.properties`
внесены в `.gitignore`):

```properties
storeFile=/полный/путь/bendery-transport-release.jks
storePassword=…
keyAlias=bendery-transport
keyPassword=…
```

Каждый следующий APK подписывайте **тем же ключом**: только тогда он установится поверх
прежнего и аккаунты сохранятся. Если ключ потерять, новую версию придётся ставить после удаления старой.

## Новая версия

1. Поднимите версию веб-приложения (4 места, см. основной README).
2. В `app/build.gradle` поменяйте `versionName` и увеличьте `versionCode`
   (например, 1.2.2 → `10202`).
3. Соберите релиз, затем запустите `python3 tests/android_web_test.py app/build/outputs/apk/release/app-release.apk`
   из корня репозитория.
