import { providerPage } from '../shared/provider-route.js';

// OAuth must begin and finish in the same browser session.
export function openProviderBrowser(provider) {
  if (window.top !== window || !window.ReactNativeWebView) return false;
  const page = providerPage(provider);
  if (!page) throw Error('未知的授权服务。');
  if (typeof window.__lingyiOpenProvider !== 'function')
    throw Error('请在系统浏览器使用同一 Shadow 账号打开 ' + new URL('/player/#' + page, location.origin).href);
  window.__lingyiOpenProvider(provider);
  return true;
}
