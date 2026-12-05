import { deliveryCommand } from './delivery';
import { providerPage } from '../shared/provider-route';
import { averagePace, formatPace } from '../shared/run-pace';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as Haptics from 'expo-haptics';
import { command, lastOwner, restoreForeground, usbPreview } from './recorder';

const origin = usbPreview ? 'http://127.0.0.1:4186' : Constants.expoConfig.extra.playerOrigin;
const address = origin + '/player/';
const publicInfoLinks = new Set([
  'https://club.01aiedu.com/',
  'https://github.com/XiaoSiKe/01PLAYER-Shadow/issues',
  'https://semver.org/lang/zh-CN/',
]);
function trusted(url) {
  try {
    const u = new URL(url);
    return u.origin === origin && ['/player/', '/player/index.html'].includes(u.pathname);
  } catch {
    return false;
  }
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#fafafa' },
  content: { flex: 1 },
  panel: { padding: 24, gap: 14 },
  title: { fontSize: 26, fontWeight: '700', color: '#151515' },
  text: { fontSize: 16, color: '#242424' },
  metric: { fontSize: 32, fontWeight: '700', color: '#101010', fontVariant: ['tabular-nums'] },
  button: {
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderColor: '#181818',
    borderWidth: 1,
    borderRadius: 8,
  },
  primary: { backgroundColor: '#181818' },
  light: { color: '#fff' },
  center: { textAlign: 'center', fontSize: 16 },
});
function Button({ children, onPress, disabled, primary }) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, primary && styles.primary, disabled && { opacity: 0.55 }]}
    >
      <Text style={[styles.center, { color: '#181818' }, primary && styles.light]}>{children}</Text>
    </Pressable>
  );
}
function Offline({ retry }) {
  const [state, setState] = useState(null),
    [error, setError] = useState(''),
    [busy, working] = useState(false);
  const owner = lastOwner();
  const refresh = useCallback(async () => {
    if (owner)
      try {
        setState(await command('status', owner));
      } catch (e) {
        setError(e.message);
      }
  }, [owner]);
  useEffect(() => {
    void refresh();
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [refresh]);
  async function act(action) {
    working(true);
    setError('');
    try {
      setState(await command(action, owner));
    } catch (e) {
      setError(e.message);
    } finally {
      working(false);
    }
  }
  const run = state?.active;
  return (
    <ScrollView contentContainerStyle={styles.panel}>
      <Text style={styles.title}>离线跑步</Text>
      <Text style={styles.text}>
        {owner
          ? '记录保存在这台手机。联网并进入原账号后会继续同步。'
          : '首次使用请联网登录零一玩家。'}
      </Text>
      {run && (
        <>
          <Text style={styles.text}>{run.status === 'paused' ? '已暂停' : '正在跑步'}</Text>
          <Text style={styles.metric}>{(run.distanceMeters / 1000).toFixed(2)} 公里</Text>
          <Text style={styles.text}>
            有效用时 {Math.floor(run.activeSeconds / 60)} 分 {run.activeSeconds % 60} 秒
          </Text>
          <Text style={styles.text}>当前配速 {formatPace(run.currentPace)} · 平均 {formatPace(averagePace(run.activeSeconds, run.distanceMeters))} / 公里</Text>
          <Button
            disabled={busy}
            onPress={() => act(run.status === 'running' ? 'pause' : 'resume')}
          >
            {run.status === 'running' ? '暂停' : '继续'}
          </Button>
          <Button
            disabled={busy}
            primary
            onPress={() =>
              Alert.alert('结束这次跑步？', '将保存到本机，联网后同步。', [
                { text: '继续保留', style: 'cancel' },
                { text: '结束并保存', onPress: () => act('finish') },
              ])
            }
          >
            结束跑步
          </Button>
        </>
      )}
      {owner && state && !run && (
        <Button disabled={busy} primary onPress={() => act('start')}>
          开始跑步
        </Button>
      )}
      {state?.pendingCount > 0 && (
        <Text style={styles.text}>{state.pendingCount} 场已保存，等待同步。</Text>
      )}
      {Boolean(state?.locationNotice) && <Text style={styles.text}>{state.locationNotice}</Text>}
      {Boolean(error) && (
        <Text accessibilityRole="alert" style={styles.text}>
          {error}
        </Text>
      )}
      <Button onPress={retry}>重新连接零一玩家</Button>
    </ScrollView>
  );
}
async function reachable() {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 5000);
  try {
    const response = await fetch(address + '?native_probe=' + Date.now(), {
      method: 'HEAD',
      credentials: 'omit',
      cache: 'no-store',
      signal: abort.signal,
    });
    return response.ok && (!response.url || trusted(response.url));
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}
function Shell() {
  const web = useRef(null),
    token = useRef(Crypto.randomUUID()).current;
  const [offline, setOffline] = useState(false),
    [attempt, setAttempt] = useState(0);
  const permitted = `window.top===window && location.origin===${JSON.stringify(origin)} && (location.pathname==='/player/'||location.pathname==='/player/index.html')`;
  const hello = `if (${permitted}) {
    window.__shadowDelivery = ${JSON.stringify(Platform.OS)};
    window.__shadowVersion = ${JSON.stringify(Constants.expoConfig.extra.shadowVersion)};
    window.__lingyiRunToken = ${JSON.stringify(token)};
    window.__lingyiOpenProvider = provider => window.ReactNativeWebView.postMessage(
      JSON.stringify({ kind: 'lingyi-provider-browser', provider, token: ${JSON.stringify(token)} })
    );
    window.__lingyiTaskSelection = () => window.ReactNativeWebView.postMessage(
      JSON.stringify({ kind: 'lingyi-task-selection', token: ${JSON.stringify(token)} })
    );
    window.dispatchEvent(new Event('lingyi-run-ready'));
  } true;`;
  const retry = () => {
    setAttempt((n) => n + 1);
    setOffline(false);
  };
  const blocked = useRef(false);
  async function message(event) {
    const { url, data } = event.nativeEvent;
    // Modern Android reports the sender origin without a path. Independently require
    // the trusted top-level navigation and the capability injected into that page.
    const fromPlayer = trusted(url) || url === origin || url === origin + '/';
    if (!fromPlayer || blocked.current || typeof data !== 'string' || data.length > 2048) return;
    let request;
    try {
      request = JSON.parse(data);
    } catch {
      return;
    }
    if (!request || request.token !== token) return;
    if (request.kind === 'lingyi-provider-browser') {
      const page = providerPage(request.provider);
      if (!page) return;
      const url = address + '#' + page;
      if (!origin.startsWith('https://')) {
        Alert.alert('授权需要 HTTPS', '请在使用 HTTPS 的 Shadow 实例中连接。');
        return;
      }
      try { await Linking.openURL(url); }
      catch { Alert.alert('请在系统浏览器打开', url); }
      return;
    }
    if (request.kind === 'lingyi-task-selection') {
      try {
        if (Platform.OS === 'android') await Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Clock_Tick);
        else await Haptics.selectionAsync();
      } catch {
        // Some devices or system settings disable haptics.
      }
      return;
    }
    if (
      !['lingyi-run-v1','shadow-delivery'].includes(request.kind) ||
      typeof request.id !== 'string' ||
      request.id.length > 80
    )
      return;
    const reply = { id: request.id };
    try {
      reply.value = request.kind === 'shadow-delivery' ? await deliveryCommand(request, origin) :
        await command(request.action, request.owner, request.extra);
    } catch (e) {
      reply.error = e.message || '本机操作未完成，请重试。';
    }
    const js = `if (${permitted} && window.__lingyiRunToken===${JSON.stringify(token)}) {
      window.dispatchEvent(new CustomEvent('lingyi-run-reply',{detail:${JSON.stringify(reply)}}));
    } true;`;
    if (!blocked.current) web.current?.injectJavaScript(js);
  }
  useEffect(() => {
    void restoreForeground().catch(() => {});
    const change = AppState.addEventListener('change', (state) => {
      if (state === 'active') void restoreForeground().catch(() => {});
      if (state === 'active')
        web.current?.injectJavaScript(
          "window.dispatchEvent(new Event('lingyi-run-foreground')); true;",
        );
    });
    return () => change.remove();
  }, []);
  useEffect(() => {
    let live = true;
    if (!offline) {
      // A cached WebView shell may load successfully without reaching the account service.
      if (lastOwner())
        reachable().then((ok) => {
          if (live && !ok) setOffline(true);
        });
      return () => {
        live = false;
      };
    }
    const timer = setInterval(async () => {
      if ((await reachable()) && live) retry();
    }, 12000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [offline, attempt]);
  if (offline) return <Offline retry={retry} />;
  return (
    <WebView
      key={attempt}
      ref={web}
      style={styles.content}
      source={{ uri: address }}
      originWhitelist={[origin]}
      onShouldStartLoadWithRequest={(req) => trusted(req.url)}
      onNavigationStateChange={(nav) => {
        blocked.current = !trusted(nav.url);
      }}
      onOpenWindow={({nativeEvent: {targetUrl}}) => {
        if (!blocked.current && publicInfoLinks.has(targetUrl))
          Linking.openURL(targetUrl).catch(() => Alert.alert('请在系统浏览器打开', targetUrl));
      }}
      javaScriptCanOpenWindowsAutomatically={false}
      allowFileAccess={false}
      allowUniversalAccessFromFileURLs={false}
      mixedContentMode="never"
      thirdPartyCookiesEnabled={false}
      sharedCookiesEnabled={false}
      javaScriptEnabled
      injectedJavaScriptBeforeContentLoaded={hello}
      injectedJavaScript={hello}
      onLoadEnd={() => web.current?.injectJavaScript(hello)}
      onMessage={message}
      onError={() => setOffline(true)}
      onHttpError={({ nativeEvent: e }) => {
        if (trusted(e.url) && e.statusCode >= 400) setOffline(true);
      }}
      onRenderProcessGone={() => setOffline(true)}
      onContentProcessDidTerminate={() => setOffline(true)}
      renderError={() => <View />}
    />
  );
}
export default function App() {
  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.screen}>
        <Shell />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
