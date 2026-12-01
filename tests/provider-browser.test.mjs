import test from 'node:test';
import assert from 'node:assert/strict';
import { providerPage } from '../shared/provider-route.js';
import { openProviderBrowser } from '../src/provider-browser.js';

test('OAuth opens only the two fixed Shadow pages in the system browser for a native session', t => {
  const calls=[];
  const window={};
  Object.assign(window,{top:window});
  const previous=globalThis.window, previousLocation=globalThis.location;
  globalThis.window=window; globalThis.location=new URL('https://shadow.example/player/');
  t.after(()=>{if(previous===undefined) delete globalThis.window; else globalThis.window=previous;
    if(previousLocation===undefined) delete globalThis.location; else globalThis.location=previousLocation;});
  assert.equal(openProviderBrowser('whoop'),false);
  window.ReactNativeWebView={};
  assert.throws(()=>openProviderBrowser('feishu'),/https:\/\/shadow.example\/player\/#interconnect-feishu/);
  window.__lingyiOpenProvider=id=>calls.push(providerPage(id));
  assert.equal(openProviderBrowser('whoop'),true); assert.equal(openProviderBrowser('feishu'),true);
  for(const bad of ['https://evil.example','__proto__','constructor',null]) {
    assert.equal(providerPage(bad),null);
    assert.throws(()=>openProviderBrowser(bad));
  }
  assert.deepEqual(calls,['interconnect-whoop','interconnect-feishu']);
});
