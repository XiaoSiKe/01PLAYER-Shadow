import { PermissionsAndroid, Platform } from 'react-native';
import { requireNativeModule } from 'expo';

const device = requireNativeModule('ShadowDelivery');
export async function deliveryCommand(request, origin) {
  if (request.action === 'configure') {
    const { owner, extra } = request;
    if (typeof owner !== 'string' || owner.length > 160 || typeof extra?.background !== 'boolean' ||
        typeof extra?.notifications !== 'boolean') throw Error('后台连接设置无效。');
    return device.configure(origin, owner, extra.background, extra.notifications);
  }
  if (!['permission','authorize'].includes(request.action)) throw Error('通知操作无效。');
  if (Platform.OS === 'ios') return device.permission(request.action === 'authorize');
  if (Platform.Version >= 33) {
    const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (!(await PermissionsAndroid.check(permission))) {
      if (request.action !== 'authorize') return device.wasAsked() ? 'denied' : 'default';
      device.markAsked();
      if (await PermissionsAndroid.request(permission) !== PermissionsAndroid.RESULTS.GRANTED) return 'denied';
    }
  }
  return device.allowed() ? 'granted' : 'denied';
}
