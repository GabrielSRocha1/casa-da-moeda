import { readFileSync } from 'node:fs';

/** Interface do Kiryat Scan: arquivos próprios em ui/ (HTML/CSS/JS/SVG), sem CDN, sem fontes ou scripts externos. */
const load = (f: string): string => readFileSync(new URL(`./ui/${f}`, import.meta.url), 'utf8');
export const APP_HTML = load('index.html');
export const APP_CSS = load('app.css');
export const APP_JS = load('app.js');
export const LOGO_SVG = load('logo.svg');
export const I18N_JS = load('i18n-pt.js');
export const PF_MATH_JS = load('pf-math.js');
export const PORTFOLIO_JS = load('portfolio.js');
export const MK_MATH_JS = load('mk-math.js');
export const MARKET_JS = load('market.js');
export const WALLET_CORE_JS = load('wallet-core.js');
export const WALLET_JS = load('wallet.js');
export const REGISTRY_JS = load('registry.js');
