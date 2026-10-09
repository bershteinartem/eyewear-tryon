import { DEMO_CATALOG, parseCatalog, parseSizeString, type Product } from './catalog';
import { ICONS } from './icons';
import { TryOnModal, type WidgetEventType } from './modal';
import { RU } from './strings';
import { STYLES } from './styles';

export type { Product } from './catalog';

export interface InitOptions {
  /** URL that contains models/, mediapipe/ and textures/ (default: next to this script) */
  assetsBase?: string;
  catalog?: unknown;
  catalogUrl?: string;
  tier?: 'high' | 'low';
  onAddToCart?: (e: { productId: string; variantId: string; product: Product }) => void | Promise<void>;
  /** origins allowed to control the widget through postMessage (iframe mode) */
  allowedOrigins?: string[];
}

type Listener = (detail: unknown) => void;

const VERSION = '0.1.0';
const listeners = new Map<string, Set<Listener>>();
let modal: TryOnModal | null = null;
let initPromise: Promise<void> | null = null;
let options: InitOptions = {};

function defaultAssetsBase(): string {
  const g = (window as { EYEWEAR_TRYON_ASSETS?: string }).EYEWEAR_TRYON_ASSETS;
  if (g) return g.endsWith('/') ? g : g + '/';
  // directory of this script (string ops on purpose: bundlers rewrite `new URL(x, import.meta.url)`)
  const self = import.meta.url;
  return self.slice(0, self.lastIndexOf('/') + 1);
}

function emit(type: WidgetEventType, detail?: unknown): void {
  listeners.get(type)?.forEach((fn) => {
    try {
      fn(detail);
    } catch (e) {
      console.error(e);
    }
  });
  window.dispatchEvent(new CustomEvent(`eyewear-tryon:${type}`, { detail }));
  if (window.parent !== window) {
    window.parent.postMessage({ source: 'eyewear-tryon', v: 1, type, payload: detail }, '*');
  }
}

function ensureHost(): ShadowRoot {
  let host = document.querySelector('eyewear-tryon-host') as HTMLElement | null;
  if (!host) {
    host = document.createElement('eyewear-tryon-host');
    document.body.appendChild(host);
  }
  return host.shadowRoot ?? host.attachShadow({ mode: 'open' });
}

async function init(opts: InitOptions = {}): Promise<void> {
  options = { ...options, ...opts };
  initPromise = (async () => {
    let catalog: Product[] = DEMO_CATALOG;
    if (options.catalog) catalog = parseCatalog(options.catalog);
    else if (options.catalogUrl) {
      const res = await fetch(options.catalogUrl, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`eyewear-tryon: catalog request failed (${res.status})`);
      catalog = parseCatalog(await res.json());
    }
    if (!catalog.length) catalog = DEMO_CATALOG;
    const assetsBase = (options.assetsBase ?? defaultAssetsBase()).replace(/\/?$/, '/');
    if (modal) {
      modal.updateConfig({ assetsBase, tier: options.tier, onAddToCart: options.onAddToCart });
      modal.setCatalog(catalog);
    } else modal = new TryOnModal(ensureHost(), { assetsBase, catalog, tier: options.tier, onAddToCart: options.onAddToCart, emit });
  })();
  return initPromise;
}

async function open(opts: { productId?: string; mode?: 'camera' | 'photo' } = {}): Promise<void> {
  if (!initPromise) await init();
  else await initPromise;
  modal!.open(opts.productId, opts.mode);
}

const api = {
  version: VERSION,
  init,
  open,
  close: () => modal?.close(),
  setCatalog: (catalog: unknown) => modal?.setCatalog(parseCatalog(catalog)),
  on(type: WidgetEventType, fn: Listener): () => void {
    let set = listeners.get(type);
    if (!set) listeners.set(type, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  },
  parseSize: parseSizeString,
};

declare global {
  interface Window {
    EyewearTryOn: typeof api;
  }
}

/** <eyewear-tryon product-id="…" catalog-url="…" assets-base="…" label="…"></eyewear-tryon> renders a trigger button. */
class EyewearTryOnElement extends HTMLElement {
  static get observedAttributes() {
    return ['label'];
  }

  connectedCallback(): void {
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${STYLES}</style><button class="trigger" part="button">${ICONS.glasses}<span></span></button>`;
    root.querySelector('span')!.textContent = this.getAttribute('label') ?? RU.trigger;
    root.querySelector('button')!.addEventListener('click', () => {
      void open({ productId: this.getAttribute('product-id') ?? undefined });
    });
    // let an explicit EyewearTryOn.init() in the same task win over attribute-based setup
    setTimeout(() => {
      if (!initPromise) {
        void init({
          catalogUrl: this.getAttribute('catalog-url') ?? undefined,
          assetsBase: this.getAttribute('assets-base') ?? undefined,
        });
      }
    }, 0);
  }

  attributeChangedCallback(): void {
    const span = this.shadowRoot?.querySelector('span');
    if (span) span.textContent = this.getAttribute('label') ?? RU.trigger;
  }
}

if (!customElements.get('eyewear-tryon')) customElements.define('eyewear-tryon', EyewearTryOnElement);
if (!customElements.get('eyewear-tryon-host')) customElements.define('eyewear-tryon-host', class extends HTMLElement {});

// iframe mode: the parent page can drive the widget with postMessage
window.addEventListener('message', (e) => {
  const d = e.data as { source?: string; type?: string; productId?: string; mode?: 'camera' | 'photo' };
  if (!d || d.source !== 'eyewear-tryon-host') return;
  const allowed = options.allowedOrigins;
  if (allowed && !allowed.includes(e.origin)) return;
  if (d.type === 'open') void open({ productId: d.productId, mode: d.mode });
  if (d.type === 'close') modal?.close();
});

window.EyewearTryOn = api;
export default api;
