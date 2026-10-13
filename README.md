# Eyewear Try-On

Встраиваемый виджет 3D-примерки очков для сайтов оптик: очки садятся в реальном размере, двигаются вместе с головой, виджет определяет форму лица и советует форму и ширину оправы. Всё считается в браузере покупателя, видео и замеры никуда не отправляются.

## Быстрый старт

```bash
npm install
npm run assets        # копирует wasm MediaPipe в public/mediapipe/wasm
npm run dev           # http://localhost:5173 демо-магазин, /pages/debug.html отладка
npm test              # 37 unit-тестов: калибровка, посадка, фильтр позы, форма лица, каталог, дужки
npm run build         # dist/widget: виджет + модели + MediaPipe, готово к выгрузке
npm run package:wp    # dist/eyewear-tryon-wp.zip: плагин WordPress/WooCommerce с виджетом внутри
npm run models        # пересобрать 3D-оправы в Blender (нужен /Applications/Blender.app)
```

Модель лица `public/mediapipe/face_landmarker.task` лежит в репозитории (Apache-2.0). Для обновления: https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task

## Как устроено

```
generator/            Blender: параметрический генератор оправ → GLB (8 форм, реальные мм, шарниры, носоупоры)
src/core/tracking     MediaPipe Face Landmarker, One Euro фильтр, проекция камеры (FOV 63° как в MediaPipe)
src/core/calibration  размер головы по радужке (11.7 мм), персональная модель головы в мм
src/core/fitting      посадка: нос, вертекс 12 мм, пантоскоп, разворот заушников к ушам
src/core/render       three.js: видео-фон, окклюдеры (лицо, затылок, уши), PBR-материалы, свет по коже, тени
src/core/faceShape    замеры лица, 7 форм (мягкая классификация), размер S/M/L, PD, ранжирование оправ
src/widget            <eyewear-tryon>, экраны, JS API, iframe-режим
wp-plugin/            плагин WordPress + WooCommerce
```

Ключевая идея размера: матрица MediaPipe считает все головы «средними». Виджет на 2-3 секунды калибрует реальный масштаб по диаметру радужки и строит персональную модель головы в миллиметрах. После этого оправа 140 мм выглядит ровно на 140 мм, а не растягивается по лицу.

## Встраивание на любой сайт

Выложите папку `dist/widget` на свой домен или CDN (нужен HTTPS) и добавьте:

```html
<script type="module" src="https://cdn.example.ru/eyewear/eyewear-tryon.js"></script>
<eyewear-tryon product-id="sku-123" catalog-url="/api/tryon-catalog.json"></eyewear-tryon>
```

Или из кода:

```js
import EyewearTryOn from 'https://cdn.example.ru/eyewear/eyewear-tryon.js';
await EyewearTryOn.init({
  catalogUrl: '/api/tryon-catalog.json',
  onAddToCart: async ({ productId, variantId }) => { /* положить в корзину сайта */ },
});
EyewearTryOn.open({ productId: 'sku-123' });          // или mode: 'camera' | 'photo'
EyewearTryOn.on('faceShape', (d) => console.log(d));  // open, close, ready, faceShape,
                                                       // sizeRecommendation, productChange,
                                                       // addToCart, screenshot, error
```

Те же события приходят как `window` CustomEvent `eyewear-tryon:<type>`.

Оформление под сайт: CSS-переменные `--eyewear-accent`, `--eyewear-accent-ink`, `--eyewear-font`, `--eyewear-radius`, `--eyewear-z`.

### Формат каталога

```json
{ "products": [{
  "id": "sku-123",
  "name": "Вайфарер, чёрный",
  "shape": "wayfarer",
  "price": 7200,
  "url": "https://shop.ru/p/sku-123",
  "size": "52-20-145",
  "model": "https://cdn.example.ru/models/sku-123.glb",
  "variants": [
    { "id": "black", "name": "Чёрный", "swatch": "#111", "front": "acetate_black" },
    { "id": "sun", "name": "Солнцезащитные", "swatch": "#333", "front": "acetate_black", "lens": "sun_gray_gradient" }
  ]
}]}
```

- `shape`: rectangle, square, round, oval, cat_eye, aviator, browline, wayfarer
- `front` / `temples` / `metal`: acetate_black, acetate_tortoise, acetate_havana, acetate_honey, acetate_crystal, acetate_burgundy, acetate_navy, metal_gold, metal_silver, metal_gunmetal, metal_rose, metal_black
- `lens`: clear, blue_light, sun_gray_gradient, sun_brown_gradient, sun_green
- `size` строкой («52-18-140», «52□18 140») или объектом `{ lensWidth, bridge, templeLength, totalWidth }`
- `model` необязателен: без него берётся базовая модель формы

### iframe (Tilda, строгий CSP)

```html
<iframe src="https://cdn.example.ru/eyewear/embed.html?product=sku-123&catalog=https://shop.ru/catalog.json&origin=https://shop.ru"
        allow="camera; fullscreen" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe>
```

Виджет шлёт родителю `postMessage({ source: 'eyewear-tryon', v: 1, type, payload })`, принимает `{ source: 'eyewear-tryon-host', type: 'open', productId }`.

### WordPress + WooCommerce

1. Плагины → Добавить → Загрузить `dist/eyewear-tryon-wp.zip` (около 15 МБ).
2. В товаре заполнить блок «Примерка очков: оправа»: форма, размер, материал, линзы.
3. Кнопка «Примерить онлайн» появится рядом с «В корзину». Шорткод: `[eyewear_tryon product="ID"]`.
4. Настройки → Примерка очков: акцентный цвет, текст кнопки, адрес файлов (можно вынести на CDN).
5. Если стоит WP Rocket или Autoptimize, исключите `eyewear-tryon.js` из минификации.

«В корзину» работает через `?wc-ajax=add_to_cart`. Проверено в WordPress Playground с WooCommerce.

## Синхронизация с каталогом магазина (Еврооптика)

```bash
npm run sync -- --limit 40                   # обойти каталог, собрать 40 новых оправ, опубликовать
npm run sync -- --publish-only --reject 58228  # снять оправу после просмотра листа проверки
npm run sync -- --no-crawl --ids 63587 --approve 63587  # собрать, несмотря на предупреждения
npm run sync -- --single --limit 500         # и товары с одним фото (фронт из других источников, 3/4 или базовая модель)
generator/.venv/bin/python generator/tests/pairs_eval.py  # точность восстановления по 3/4 на парах
```

`generator/photo/sync.py` за один запуск:

1. Обходит публичный WooCommerce Store API (`/wp-json/wc/store/v1/products`, категории «Оправы» и «Солнцезащитные очки»). API отдаёт только товары в наличии, поэтому проданная оправа пропадает из каталога примерки при следующем запуске. Модель остаётся в кеше и при возврате товара не пересобирается.
2. Размечает товар сам (`generator/photo/auto.py`): ищет среди фото фронтальный снимок, выравнивает серый фон, снимает контур линзы в мм по напечатанному размеру, определяет конструкцию (металл, ацетат, браулайн), цвет (слова «Цвет»/«Главный цвет» с сайта, иначе цвет ободка с фото) и класс формы для советов.
3. Собирает модели одним запуском Blender (`build.py --spec`), сжимает их и рисует миниатюры.
4. Пишет `public/sku/catalog.json` и лист проверки `assets-src/sync/qa-*.jpg` (фото товара рядом с моделью). Сомнительные товары уходят в `assets-src/sync/needs_review.json`.

Пересобирается только то, у чего изменились фото, размер, материал или цвет (`model_hash`). Страница пилота: `/pages/catalog.html`.

### Три уровня точности (13.10.2026)

Каждая оправа с размером на сайте получает модель. В каталоге это поле `modelSource`:

| Уровень | Откуда геометрия | `approximateModel` |
|---|---|---|
| `exact` | фронтальное фото: своё, другого цвета той же модели на сайте или ритейлера (`sources.py`, только для замеров, не публикуется) | false |
| `reconstructed` | своё фото 3/4, выпрямленное (`generator/photo/threequarter.py`) | false |
| `base` | базовая модель формы по размеру, цвет со своего фото | true, виджет показывает оговорку |

Восстановление по 3/4: ширина ближней линзы берётся по напечатанному размеру A, угол поворота оценивается по видимой длине заушника (длина тоже напечатана), затем снимается перекос от съёмки сверху и берётся выпуклая оболочка (контуры линз выпуклые). Последний шаг: привязка к трём ближайшим реальным фронтам из библиотеки `assets-src/sync/lens-library.json`, она пополняется после каждой сборки точных моделей. Проверка на 51 отложенной паре «3/4 + фронт» (`generator/tests/pairs_eval.py`): ошибка контура линзы в среднем 1.06 мм (80% меньше 1.6 мм), ошибка высоты линзы в среднем 1.6 мм (меньше 2 мм у 57%). Для сравнения: фронтальное фото на ручных эталонах расходится на 0.1-0.6 мм.

Маска оправы: порог по цвету фона, а если он не справляется (прозрачный пластик, солнцезащитные линзы, цветной фон), SAM 2 (`generator/photo/segment.py`, `facebook/sam2.1-hiera-small`, PyTorch на MPS, 1-2 с на фото; выключается `EWT_USE_SAM=0`). На ручных эталонах SAM точен до 0.1-0.6 мм, но теряет тонкий металл, поэтому он запасной, а не основной.

Если замер с фронта сомнительный (мост не сходится с размером, линзы разные), оправа не публикуется как точная: берётся восстановление по 3/4 или базовая модель, а товар попадает в `needs_review.json` (`--approve` после ручной проверки).

Автопроверка (`generator/photo/silhouette.py`): после сборки каждая модель рендерится (`generator/silhouette_render.py`, Blender Workbench, без линз) под углом фото 3/4 этого товара, и ближняя линза на рендере сравнивается с фото: форма проёма, пропорции, ширина ободка сверху и снизу. Восстановленная по 3/4 модель со штрафом выше `PENALTY_MAX = 1.0` (или без замера) становится примерной; точная модель со штрафом выше 2.0 остаётся, но попадает в очередь проверки. Порог подобран 13.10.2026: все 19 моделей, забракованных вручную, не проходят; из 84 хороших проходят 64.

Пометки в виджете по уровню: примерная модель (`approximateModel`) — «Модель примерная: размер настоящий, форма приблизительная»; восстановленная по фото, прошедшая автопроверку (`modelSource: "reconstructed"`) — «Модель построена по фото товара, форма может немного отличаться»; точная — без пометки.

### Запуск по изменению каталога

Вебхука от магазина нет, поэтому `generator/photo/watch.py` каждые 15 минут (launchd, `~/Library/LaunchAgents/ru.eyewear.watch.plist`, лог `assets-src/sync/watch.log`) делает 2 запроса к Store API: число товаров по категориям и id 20 новейших. Отпечаток изменился, или прошли сутки с прошлого полного обновления → `scripts/catalog-update.sh`: обход, сборка нового и изменённого, автопроверка, публикация и, если каталог примерки изменился, выкладка на Vercel (`EWT_DEPLOY=0` отключает). `sync.py` берёт файловую блокировку, поэтому параллельные запуски идут по очереди. Когда магазин поставит плагин, вебхук WooCommerce (product.updated) может вызывать тот же скрипт.

Качество модели: у точных ацетатных оправ передняя часть получает свою текстуру, вырезанную из фронтального фото (`generator/photo/texture.py` → `public/sku/tex/<id>.jpg`, поле `variant.texture`). Это настоящий рисунок черепахи и декор вместо пресета. Цвет заушника берётся с фото 3/4, у двухцветных оправ он идёт в `variant.templesColor`.

Ограничения:
- полуободковые и безободковые оправы: у проёма нет замкнутого края, они получают базовую модель;
- если фронт снят чуть сверху, дужки видны над ободком (примерно у каждой четвёртой ацетатной оправы). Явные случаи срезаются автоматически, остальные видно на листе проверки, их снимают через `--reject`;
- класс формы приблизительный (на 25 размеченных вручную: 14 точно, 21 по семейству). На модель он не влияет, только на советы;
- двухцветный металл (ободок одного цвета, мост другого) собирается одним цветом;
- фото ритейлеров находятся почти только для Götti (пилот: 1 из 40), поэтому веб-поиск по умолчанию ограничен `WEB_BRANDS`;
- весь каталог: около 4700 моделей по 0.2-0.4 МБ, это 1-1.5 ГБ, выкладываются вместе с сайтом на Vercel (`vercel deploy --prebuilt --archive=tgz`).

## Требования к хостингу ассетов

- HTTPS (камера без него недоступна).
- `.wasm` с `Content-Type: application/wasm`, сжатие brotli/gzip, долгий кеш.
- Если виджет и ассеты на разных доменах: CORS `Access-Control-Allow-Origin` для models/, mediapipe/, textures/.
- Первая загрузка: ~15 КБ скрипт кнопки, по клику ~250 КБ кода, ~4 МБ модель лица, ~9 МБ wasm (≈3 МБ в brotli), 0.2-0.6 МБ на оправу.

## Приватность

Кадры, точки лица и замеры не покидают браузер. Аналитика получает только события (форма лица, размер), если сайт сам на них подпишется. Текст согласия на экране примерки стоит показать юристу (152-ФЗ, биометрия).

## Демо и деплой

- Демо: https://eyewear-tryon-beryl.vercel.app (отладка: `?ewt-debug`)
- Код: https://github.com/bershteinartem/eyewear-tryon (приватный)
- Vercel не связан с GitHub, выкладка вручную: `npx vercel build --prod && npx vercel deploy --prebuilt --prod`
- `vercel.json` собирает `npm run assets && npm run build:site` в `dist/site`. `public/dev` (тестовые фото лиц) в сборку не попадает.

## Отладка с телефона

`?ewt-debug` показывает панель: частота камеры, время работы на кадр, режим маски волос, ступень качества, тени. Кнопка «Поделиться логом» сохраняет телеметрию последних 10 секунд (JSON), её можно проиграть на Mac через `pages/replay.html`.

## Что проверено и что нет

Проверено:
- 37 unit-тестов: калибровка восстанавливает размер головы с точностью до 2%, посадка всех 8 оправ, SO(3)-фильтр позы, скрытие заушника за ухом;
- повтор двух видео с поворотами до ±57°: дрожь в покое 0.25-0.29 мм, задержка на поворотах 1.5 мм;
- iPhone 16/17 в Safari: 29 к/с без записи экрана, трекинг стабильный;
- 7 оправ построены по фото реальных товаров Еврооптики (мост сходится с заявленным в пределах 0.7 мм), авиатор по форме RB 3025;
- рендер в Chromium и WebKit, живой режим с подменённой камерой, плагин в WordPress + WooCommerce, включая «В корзину».

Не проверено: Android, слабые телефоны, точность размера и PD против замеров оптика.
