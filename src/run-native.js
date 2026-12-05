import { newKey } from './api';

// Calls are confined to the signed app's top-frame WebView. A browser gets a hand-recording UI.
export function isNativeRunner() {
  return (
    typeof window !== 'undefined' &&
    window.top === window &&
    typeof window.ReactNativeWebView?.postMessage === 'function' &&
    Boolean(window.__lingyiRunToken)
  );
}

export function runNative(action, owner, extra = {}) {
  return deviceRequest('lingyi-run-v1', action, owner, extra);
}

export function deviceRequest(kind, action, owner = '', extra = {}) {
  if (!isNativeRunner())
    return Promise.reject(Error('锁屏跑步记录需要在零一玩家手机 App 内打开。'));
  const id = newKey();
  return new Promise((resolve, reject) => {
    const receive = (event) => {
      const reply = event.detail;
      if (reply?.id !== id) return;
      clearTimeout(timer);
      window.removeEventListener('lingyi-run-reply', receive);
      if (reply.error) reject(Error(reply.error));
      else resolve(reply.value);
    };
    const timer = setTimeout(
      () => {
        window.removeEventListener('lingyi-run-reply', receive);
        reject(Error('未收到本机回应，请重试。'));
      },
      ['start','resume','authorize'].includes(action) ? 180000 : 30000,
    );
    window.addEventListener('lingyi-run-reply', receive);
    window.ReactNativeWebView.postMessage(
      JSON.stringify({
        kind,
        token: window.__lingyiRunToken,
        id,
        action,
        owner,
        extra,
      }),
    );
  });
}
