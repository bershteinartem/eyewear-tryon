<?php
/**
 * Plugin Name: Eyewear Try-On (3D примерка очков)
 * Description: Реалистичная 3D-примерка оправ через камеру, определение формы лица и размера. Работает в браузере покупателя, видео никуда не отправляется.
 * Version: 0.1.0
 * Requires at least: 6.0
 * Requires PHP: 7.4
 * Author: Eyewear Try-On
 * License: GPL-2.0-or-later
 * Text Domain: eyewear-tryon
 */

if (!defined('ABSPATH')) {
	exit;
}

final class Eyewear_TryOn_Plugin {
	const OPT = 'eyewear_tryon_options';
	const META_SHAPE = '_ewt_shape';
	const META_SIZE = '_ewt_size';
	const META_FINISH = '_ewt_finish';
	const META_LENS = '_ewt_lens';
	const META_MODEL = '_ewt_model';
	const META_WIDTH = '_ewt_total_width';

	const SHAPES = array(
		'rectangle' => 'Прямоугольная',
		'square'    => 'Квадратная',
		'round'     => 'Круглая',
		'oval'      => 'Овальная',
		'cat_eye'   => 'Кошачий глаз',
		'aviator'   => 'Авиатор',
		'browline'  => 'Браулайн',
		'wayfarer'  => 'Вайфарер',
	);

	const FINISHES = array(
		'acetate_black'    => array('Чёрный ацетат', '#111111'),
		'acetate_tortoise' => array('Черепаха', '#5a3410'),
		'acetate_havana'   => array('Светлая черепаха', '#c9853a'),
		'acetate_honey'    => array('Мёд (прозрачный)', '#c9792c'),
		'acetate_crystal'  => array('Прозрачный', '#e8e4da'),
		'acetate_burgundy' => array('Бордо', '#5a0b14'),
		'acetate_navy'     => array('Матовый синий', '#232a3e'),
		'metal_gold'       => array('Металл, золото', '#e2b866'),
		'metal_silver'     => array('Металл, серебро', '#cfd0d2'),
		'metal_gunmetal'   => array('Металл, графит', '#4a4b4f'),
		'metal_rose'       => array('Металл, розовое золото', '#e7b39a'),
		'metal_black'      => array('Металл, чёрный', '#1c1c1f'),
	);

	const LENSES = array(
		'clear'              => 'Прозрачные',
		'blue_light'         => 'С фильтром синего света',
		'sun_gray_gradient'  => 'Солнцезащитные, серый градиент',
		'sun_brown_gradient' => 'Солнцезащитные, коричневый градиент',
		'sun_green'          => 'Солнцезащитные, зелёные (G-15)',
	);

	private static $printed_loader = false;

	public static function init() {
		add_action('admin_menu', array(__CLASS__, 'admin_menu'));
		add_action('admin_init', array(__CLASS__, 'register_settings'));
		add_action('add_meta_boxes', array(__CLASS__, 'add_meta_box'));
		add_action('save_post_product', array(__CLASS__, 'save_meta'), 10, 2);
		add_action('rest_api_init', array(__CLASS__, 'register_rest'));
		add_shortcode('eyewear_tryon', array(__CLASS__, 'shortcode'));
		add_action('woocommerce_after_add_to_cart_button', array(__CLASS__, 'auto_button'));
		add_action('wp_footer', array(__CLASS__, 'print_loader'), 50);
	}

	// ------------------------------------------------------------------ settings

	public static function options() {
		$defaults = array(
			'assets_url'  => self::bundled_assets_url(),
			'accent'      => '',
			'label'       => 'Примерить онлайн',
			'auto_button' => '1',
			'catalog_url' => '',
		);
		$saved = get_option(self::OPT, array());
		return wp_parse_args(is_array($saved) ? $saved : array(), $defaults);
	}

	private static function bundled_assets_url() {
		$dir = plugin_dir_path(__FILE__) . 'widget/eyewear-tryon.js';
		return file_exists($dir) ? plugin_dir_url(__FILE__) . 'widget/' : '';
	}

	public static function admin_menu() {
		add_options_page('Примерка очков', 'Примерка очков', 'manage_options', 'eyewear-tryon', array(__CLASS__, 'settings_page'));
	}

	public static function register_settings() {
		register_setting(self::OPT, self::OPT, array(
			'type'              => 'array',
			'sanitize_callback' => array(__CLASS__, 'sanitize_options'),
		));
	}

	public static function sanitize_options($in) {
		$out = array();
		$out['assets_url'] = isset($in['assets_url']) ? esc_url_raw(trailingslashit(trim($in['assets_url']))) : '';
		$accent = isset($in['accent']) ? trim($in['accent']) : '';
		$out['accent'] = preg_match('/^(#[0-9a-fA-F]{3,8}|oklch\([0-9.\s%]+\)|rgb\([0-9,\s]+\))$/', $accent) ? $accent : '';
		$out['label'] = isset($in['label']) ? sanitize_text_field($in['label']) : 'Примерить онлайн';
		$out['auto_button'] = !empty($in['auto_button']) ? '1' : '0';
		$out['catalog_url'] = isset($in['catalog_url']) ? esc_url_raw(trim($in['catalog_url'])) : '';
		delete_transient('ewt_catalog_ids');
		return $out;
	}

	public static function settings_page() {
		if (!current_user_can('manage_options')) {
			return;
		}
		$o = self::options();
		?>
		<div class="wrap">
			<h1>Примерка очков</h1>
			<form method="post" action="options.php">
				<?php settings_fields(self::OPT); ?>
				<table class="form-table" role="presentation">
					<tr>
						<th scope="row"><label for="ewt-assets">Адрес файлов виджета</label></th>
						<td>
							<input id="ewt-assets" class="regular-text" type="url" name="<?php echo esc_attr(self::OPT); ?>[assets_url]" value="<?php echo esc_attr($o['assets_url']); ?>" />
							<p class="description">Папка, где лежат eyewear-tryon.js, models/, mediapipe/ и textures/. По умолчанию копия внутри плагина. Для скорости можно вынести на CDN (Yandex Object Storage, Selectel).</p>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="ewt-accent">Акцентный цвет</label></th>
						<td>
							<input id="ewt-accent" type="text" name="<?php echo esc_attr(self::OPT); ?>[accent]" value="<?php echo esc_attr($o['accent']); ?>" placeholder="#002683" />
							<p class="description">Цвет кнопок виджета. Пусто: нейтральный цвет по умолчанию.</p>
						</td>
					</tr>
					<tr>
						<th scope="row"><label for="ewt-label">Текст кнопки</label></th>
						<td><input id="ewt-label" class="regular-text" type="text" name="<?php echo esc_attr(self::OPT); ?>[label]" value="<?php echo esc_attr($o['label']); ?>" /></td>
					</tr>
					<tr>
						<th scope="row"><label for="ewt-catalog">Готовый каталог 3D-оправ</label></th>
						<td>
							<input id="ewt-catalog" class="regular-text" type="url" name="<?php echo esc_attr(self::OPT); ?>[catalog_url]" value="<?php echo esc_attr($o['catalog_url']); ?>" placeholder="https://euro-optica.ru/sku/catalog.json" />
							<p class="description">catalog.json от генератора каталога (generator/photo/sync.py). Если заполнено, кнопка появляется у всех товаров из этого каталога, а блок «Примерка очков: оправа» в товаре не нужен. Пусто: каталог собирается из блоков в товарах.</p>
						</td>
					</tr>
					<tr>
						<th scope="row">Кнопка в карточке товара</th>
						<td><label><input type="checkbox" name="<?php echo esc_attr(self::OPT); ?>[auto_button]" value="1" <?php checked($o['auto_button'], '1'); ?> /> Показывать «Примерить» рядом с «В корзину» у товаров с заполненной формой оправы</label></td>
					</tr>
				</table>
				<?php submit_button(); ?>
			</form>
			<h2>Как подключить вручную</h2>
			<p>Шорткод: <code>[eyewear_tryon product="ID"]</code>. Без параметра берётся текущий товар.</p>
			<p>Каталог для виджета: <code><?php echo esc_html(rest_url('eyewear-tryon/v1/catalog')); ?></code></p>
			<p>Если стоит плагин кеширования или минификации (WP Rocket, Autoptimize), исключите из обработки <code>eyewear-tryon.js</code>.</p>
		</div>
		<?php
	}

	// ------------------------------------------------------------------ product meta

	public static function add_meta_box() {
		add_meta_box('ewt-frame', 'Примерка очков: оправа', array(__CLASS__, 'render_meta_box'), 'product', 'side');
	}

	public static function render_meta_box($post) {
		wp_nonce_field('ewt_save_meta', 'ewt_nonce');
		$shape = get_post_meta($post->ID, self::META_SHAPE, true);
		$size = get_post_meta($post->ID, self::META_SIZE, true);
		$finish = get_post_meta($post->ID, self::META_FINISH, true);
		$lens = get_post_meta($post->ID, self::META_LENS, true);
		$model = get_post_meta($post->ID, self::META_MODEL, true);
		$width = get_post_meta($post->ID, self::META_WIDTH, true);
		?>
		<p><label for="ewt-shape"><strong>Форма оправы</strong></label><br/>
			<select id="ewt-shape" name="ewt_shape" style="width:100%">
				<option value="">Не участвует в примерке</option>
				<?php foreach (self::SHAPES as $k => $label) : ?>
					<option value="<?php echo esc_attr($k); ?>" <?php selected($shape, $k); ?>><?php echo esc_html($label); ?></option>
				<?php endforeach; ?>
			</select></p>
		<p><label for="ewt-size"><strong>Размер</strong> (как на заушнике)</label><br/>
			<input id="ewt-size" name="ewt_size" type="text" value="<?php echo esc_attr($size); ?>" placeholder="52-18-140" style="width:100%"/></p>
		<p><label for="ewt-width">Общая ширина оправы, мм (если известна)</label><br/>
			<input id="ewt-width" name="ewt_total_width" type="number" min="100" max="170" value="<?php echo esc_attr($width); ?>" style="width:100%"/></p>
		<p><label for="ewt-finish"><strong>Материал и цвет</strong></label><br/>
			<select id="ewt-finish" name="ewt_finish" style="width:100%">
				<?php foreach (self::FINISHES as $k => $f) : ?>
					<option value="<?php echo esc_attr($k); ?>" <?php selected($finish, $k); ?>><?php echo esc_html($f[0]); ?></option>
				<?php endforeach; ?>
			</select></p>
		<p><label for="ewt-lens">Линзы</label><br/>
			<select id="ewt-lens" name="ewt_lens" style="width:100%">
				<?php foreach (self::LENSES as $k => $label) : ?>
					<option value="<?php echo esc_attr($k); ?>" <?php selected($lens, $k); ?>><?php echo esc_html($label); ?></option>
				<?php endforeach; ?>
			</select></p>
		<p><label for="ewt-model">3D-модель (GLB), необязательно</label><br/>
			<input id="ewt-model" name="ewt_model" type="url" value="<?php echo esc_attr($model); ?>" style="width:100%"/><br/>
			<span class="description">Пусто: базовая модель выбранной формы.</span></p>
		<?php
	}

	public static function save_meta($post_id, $post) {
		if (!isset($_POST['ewt_nonce']) || !wp_verify_nonce(sanitize_text_field(wp_unslash($_POST['ewt_nonce'])), 'ewt_save_meta')) {
			return;
		}
		if (defined('DOING_AUTOSAVE') && DOING_AUTOSAVE) {
			return;
		}
		if (!current_user_can('edit_post', $post_id)) {
			return;
		}
		$shape = isset($_POST['ewt_shape']) ? sanitize_key(wp_unslash($_POST['ewt_shape'])) : '';
		update_post_meta($post_id, self::META_SHAPE, array_key_exists($shape, self::SHAPES) ? $shape : '');
		$size = isset($_POST['ewt_size']) ? sanitize_text_field(wp_unslash($_POST['ewt_size'])) : '';
		update_post_meta($post_id, self::META_SIZE, $size);
		$width = isset($_POST['ewt_total_width']) ? absint($_POST['ewt_total_width']) : 0;
		update_post_meta($post_id, self::META_WIDTH, $width ? $width : '');
		$finish = isset($_POST['ewt_finish']) ? sanitize_key(wp_unslash($_POST['ewt_finish'])) : '';
		update_post_meta($post_id, self::META_FINISH, array_key_exists($finish, self::FINISHES) ? $finish : 'acetate_black');
		$lens = isset($_POST['ewt_lens']) ? sanitize_key(wp_unslash($_POST['ewt_lens'])) : '';
		update_post_meta($post_id, self::META_LENS, array_key_exists($lens, self::LENSES) ? $lens : 'clear');
		$model = isset($_POST['ewt_model']) ? esc_url_raw(wp_unslash($_POST['ewt_model'])) : '';
		update_post_meta($post_id, self::META_MODEL, $model);
	}

	// ------------------------------------------------------------------ catalog REST

	public static function register_rest() {
		register_rest_route('eyewear-tryon/v1', '/catalog', array(
			'methods'             => 'GET',
			'callback'            => array(__CLASS__, 'rest_catalog'),
			'permission_callback' => '__return_true',
		));
	}

	private static function parse_size($s) {
		if (!preg_match('/(\d{2})\s*[-□\/xх ]\s*(\d{2})(?:\s*[-□\/xх ]\s*(\d{3}))?/u', (string) $s, $m)) {
			return null;
		}
		$out = array('lensWidth' => (int) $m[1], 'bridge' => (int) $m[2]);
		if (!empty($m[3])) {
			$out['templeLength'] = (int) $m[3];
		}
		return $out;
	}

	public static function product_payload($product_id) {
		$shape = get_post_meta($product_id, self::META_SHAPE, true);
		if (!$shape || !array_key_exists($shape, self::SHAPES)) {
			return null;
		}
		$name = get_the_title($product_id);
		$price = null;
		$url = get_permalink($product_id);
		$image = '';
		if (function_exists('wc_get_product')) {
			$p = wc_get_product($product_id);
			if ($p) {
				$name = $p->get_name();
				$price = (float) wc_get_price_to_display($p);
				$url = $p->get_permalink();
			}
		}
		$finish = get_post_meta($product_id, self::META_FINISH, true);
		if (!array_key_exists($finish, self::FINISHES)) {
			$finish = in_array($shape, array('round', 'aviator'), true) ? 'metal_gold' : 'acetate_black';
		}
		$lens = get_post_meta($product_id, self::META_LENS, true);
		$variant = array(
			'id'     => 'default',
			'name'   => self::FINISHES[$finish][0],
			'swatch' => self::FINISHES[$finish][1],
			'front'  => $finish,
			'lens'   => array_key_exists($lens, self::LENSES) ? $lens : 'clear',
		);
		if (strpos($finish, 'metal_') === 0) {
			$variant['metal'] = $finish;
		}
		$size = self::parse_size(get_post_meta($product_id, self::META_SIZE, true));
		$width = (int) get_post_meta($product_id, self::META_WIDTH, true);
		if ($size && $width) {
			$size['totalWidth'] = $width;
		}
		$out = array(
			'id'       => (string) $product_id,
			'name'     => $name,
			'shape'    => $shape,
			'url'      => $url,
			'currency' => function_exists('get_woocommerce_currency_symbol') ? html_entity_decode(get_woocommerce_currency_symbol(), ENT_QUOTES, 'UTF-8') : '₽',
			'variants' => array($variant),
		);
		if (null !== $price) {
			$out['price'] = $price;
		}
		if ($size) {
			$out['size'] = $size;
		}
		$model = get_post_meta($product_id, self::META_MODEL, true);
		if ($model) {
			$out['model'] = $model;
		}
		return $out;
	}

	public static function rest_catalog() {
		$ids = get_posts(array(
			'post_type'      => 'product',
			'post_status'    => 'publish',
			'fields'         => 'ids',
			'posts_per_page' => 200,
			'meta_query'     => array(array('key' => self::META_SHAPE, 'value' => '', 'compare' => '!=')),
		));
		$products = array();
		foreach ($ids as $id) {
			$p = self::product_payload($id);
			if ($p) {
				$products[] = $p;
			}
		}
		$res = rest_ensure_response(array('products' => $products));
		$res->header('Cache-Control', 'public, max-age=300');
		return $res;
	}

	// ------------------------------------------------------------------ front end

	/** ids of the products in the external catalogue (catalog_url), cached for 10 minutes */
	private static function external_ids() {
		$ids = get_transient('ewt_catalog_ids');
		if (is_array($ids)) {
			return $ids;
		}
		$o = self::options();
		$ids = array();
		$res = wp_remote_get($o['catalog_url'], array('timeout' => 15));
		if (!is_wp_error($res) && 200 === (int) wp_remote_retrieve_response_code($res)) {
			$data = json_decode(wp_remote_retrieve_body($res), true);
			$list = isset($data['products']) && is_array($data['products']) ? $data['products'] : (is_array($data) ? $data : array());
			foreach ($list as $p) {
				if (isset($p['id'])) {
					$ids[(string) $p['id']] = true;
				}
			}
		}
		// a failed fetch is retried in a minute instead of hiding every button for 10
		set_transient('ewt_catalog_ids', $ids, $ids ? 10 * MINUTE_IN_SECONDS : MINUTE_IN_SECONDS);
		return $ids;
	}

	/** does this product take part in the try-on: listed in the external catalogue, or has a frame shape */
	public static function in_tryon($id) {
		$o = self::options();
		if ($o['catalog_url']) {
			return isset(self::external_ids()[(string) $id]);
		}
		return (bool) get_post_meta($id, self::META_SHAPE, true);
	}

	public static function shortcode($atts) {
		$a = shortcode_atts(array('product' => '', 'label' => ''), $atts, 'eyewear_tryon');
		$id = $a['product'] ? absint($a['product']) : get_the_ID();
		if (!$id || !self::in_tryon($id)) {
			return '';
		}
		$o = self::options();
		$label = $a['label'] ? $a['label'] : $o['label'];
		$GLOBALS['ewt_needs_loader'] = true;
		return sprintf('<eyewear-tryon product-id="%s" label="%s"></eyewear-tryon>', esc_attr((string) $id), esc_attr($label));
	}

	public static function auto_button() {
		$o = self::options();
		if ('1' !== $o['auto_button']) {
			return;
		}
		echo self::shortcode(array()); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- escaped in shortcode()
	}

	public static function print_loader() {
		if (empty($GLOBALS['ewt_needs_loader']) || self::$printed_loader) {
			return;
		}
		self::$printed_loader = true;
		$o = self::options();
		if (!$o['assets_url']) {
			echo "<!-- eyewear-tryon: assets URL is not configured -->\n";
			return;
		}
		$config = array(
			'assets'   => $o['assets_url'],
			'catalog'  => $o['catalog_url'] ? $o['catalog_url'] : rest_url('eyewear-tryon/v1/catalog'),
			'wcAjax'   => class_exists('WC_AJAX') ? WC_AJAX::get_endpoint('add_to_cart') : '',
			'cartUrl'  => function_exists('wc_get_cart_url') ? wc_get_cart_url() : '',
		);
		if ($o['accent']) {
			printf("<style>:root{--eyewear-accent:%s}</style>\n", esc_html($o['accent']));
		}
		?>
<script type="module">
const cfg = <?php echo wp_json_encode($config); ?>;
window.EYEWEAR_TRYON_ASSETS = cfg.assets;
const api = (await import(cfg.assets + 'eyewear-tryon.js')).default;
await api.init({
	assetsBase: cfg.assets,
	catalogUrl: cfg.catalog,
	onAddToCart: async ({ productId }) => {
		if (!cfg.wcAjax) { location.href = cfg.cartUrl; return; }
		const body = new URLSearchParams({ product_id: productId, quantity: '1' });
		const res = await fetch(cfg.wcAjax, { method: 'POST', body, credentials: 'same-origin' });
		const data = await res.json().catch(() => null);
		if (!data || data.error) {
			// variable products and items with options need the product page
			if (data && data.product_url) location.href = data.product_url;
			throw new Error('add_to_cart failed');
		}
		if (window.jQuery) window.jQuery(document.body).trigger('added_to_cart', [data.fragments, data.cart_hash]);
	},
});
</script>
		<?php
	}
}

Eyewear_TryOn_Plugin::init();
