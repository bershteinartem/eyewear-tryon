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

## Требования к хостингу ассетов

- HTTPS (камера без него недоступна).
- `.wasm` с `Content-Type: application/wasm`, сжатие brotli/gzip, долгий кеш.
- Если виджет и ассеты на разных доменах: CORS `Access-Control-Allow-Origin` для models/, mediapipe/, textures/.
- Первая загрузка: ~15 КБ скрипт кнопки, по клику ~250 КБ кода, ~4 МБ модель лица, ~9 МБ wasm (≈3 МБ в brotli), 0.2-0.6 МБ на оправу.

## Приватность

Кадры, точки лица и замеры не покидают браузер. Аналитика получает только события (форма лица, размер), если сайт сам на них подпишется. Текст согласия на экране примерки стоит показать юристу (152-ФЗ, биометрия).

## Демо и деплой

- Демо: https://eyewear-tryon-beryl.vercel.app (отладка: `?ewt-debug`, без теней: `?ewt-debug=noshadow`)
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
