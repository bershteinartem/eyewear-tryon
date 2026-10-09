export const RU = {
  trigger: 'Примерить онлайн',
  introTitle: 'Примерка очков',
  introLead: 'Посмотрите оправу на себе в реальном размере и узнайте, какие формы вам идут.',
  introPoints: [
    'Очки садятся по размеру вашего лица и двигаются вместе с головой',
    'Подскажем форму лица и ширину оправы',
    'Если носите очки, снимите их на пару секунд для замера',
  ],
  privacy: 'Видео обрабатывается прямо на устройстве. Изображение и замеры лица никуда не отправляются.',
  startCamera: 'Включить камеру',
  uploadPhoto: 'Загрузить фото',
  loadingTitle: 'Готовим примерку',
  loadingSteps: {
    engine: 'Загружаем 3D-движок',
    face: 'Загружаем модель лица',
    camera: 'Включаем камеру',
    frame: 'Загружаем оправу',
  },
  hints: {
    searching: 'Поместите лицо в рамку',
    turned: 'Посмотрите прямо в камеру',
    tilted: 'Держите голову ровно',
    blink: 'Не моргайте пару секунд',
    far: 'Подойдите чуть ближе',
    expression: 'Нейтральное выражение лица, без улыбки',
    none: 'Отлично, держите так',
    done: 'Готово',
  },
  lost: 'Не видим лицо. Повернитесь к камере',
  close: 'Закрыть',
  recalibrate: 'Замерить заново',
  hideGlasses: 'Без очков (удерживайте)',
  screenshot: 'Снимок',
  addToCart: 'В корзину',
  addedToCart: 'Товар в корзине',
  saved: 'Снимок сохранён',
  approxModel: '3D-модель передаёт форму оправы. Цвет и детали могут отличаться от товара.',
  facePrefix: 'Лицо',
  faceUnknown: 'Форма лица',
  fit: 'вам идёт',
  sizeNote: (w: number, bucket: string) => `Ширина оправы ≈ ${w} мм · ${bucket}`,
  /** the frame is shown in the wearer's size; say so when the product's own size differs */
  fitNote: (shown: number, product: number) =>
    `Показано в вашем размере ≈\u00a0${shown}\u00a0мм. У этой модели ${product}\u00a0мм, ищите размер ${product > shown ? 'поуже' : 'пошире'}.`,
  sheet: {
    faceTitle: 'Форма лица',
    between: (a: string, b: string) => `Между: ${a} и ${b}`,
    honest:
      'Форму лица даже стилисты определяют по-разному, поэтому это ориентир. Окончательно решает примерка: смотрите, в чём вам нравится себя видеть.',
    sizeTitle: 'Размер',
    frameWidth: 'Ширина оправы',
    lensWidth: 'Ширина линзы',
    bridge: 'Мост',
    temple: 'Заушник',
    pd: 'Межзрачковое (PD)',
    pdNote: 'PD ориентировочный, для заказа линз измерьте его у оптика.',
    scaleFallback: 'Не удалось точно замерить размер, показываем средние значения. Подойдите ближе к камере и замерьте заново.',
    shapesTitle: 'Чаще всего вам подойдут',
    ok: 'Понятно',
  },
  errors: {
    denied: {
      title: 'Нет доступа к камере',
      text: 'Разрешите доступ к камере в настройках браузера для этого сайта и попробуйте ещё раз. Или загрузите фото анфас.',
    },
    nocamera: { title: 'Камера не найдена', text: 'Подключите камеру или загрузите фото анфас.' },
    insecure: { title: 'Камера недоступна', text: 'Примерка работает только на защищённой странице (https).' },
    inapp: {
      title: 'Откройте сайт в браузере',
      text: 'Встроенный браузер приложения не даёт доступ к камере. Откройте страницу в Safari или Chrome.',
    },
    webgl: { title: 'Браузер не поддерживает 3D', text: 'Обновите браузер или откройте страницу на другом устройстве.' },
    load: { title: 'Не удалось загрузить примерку', text: 'Проверьте интернет и попробуйте ещё раз.' },
    noface: { title: 'Лицо не найдено', text: 'Выберите фото анфас при хорошем освещении, лицо целиком в кадре.' },
    retry: 'Попробовать снова',
    copyLink: 'Скопировать ссылку',
    copied: 'Ссылка скопирована',
  },
} as const;

export type ErrorKind = keyof typeof RU.errors & ('denied' | 'nocamera' | 'insecure' | 'inapp' | 'webgl' | 'load' | 'noface');

export function formatPrice(price: number | string | undefined, currency = '₽'): string {
  if (price === undefined || price === '') return '';
  if (typeof price === 'string') return price;
  return `${new Intl.NumberFormat('ru-RU').format(price)} ${currency}`;
}
