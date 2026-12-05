const release = require('../shared/app-version.cjs');
const origin = new URL(process.env.PLAYER_APP_ORIGIN || 'https://shadow.01aiedu.com');
if (
  origin.protocol !== 'https:' ||
  origin.username ||
  origin.password ||
  origin.search ||
  origin.hash ||
  origin.pathname !== '/'
) {
  throw Error('PLAYER_APP_ORIGIN 必须是可信 HTTPS 站点的源地址。');
}

module.exports = {
  name: '零一玩家',
  slug: 'lingyi-player',
  icon: './icon.png',
  version: release.core,
  platforms: ['ios', 'android'],
  orientation: 'portrait',
  ios: {
    bundleIdentifier: 'com.lingyiplayer.mobile',
    supportsTablet: false,
    buildNumber: '2',
    infoPlist: {
      NSCameraUsageDescription: '你选择拍照时，用相机为当前对话添加一张照片。',
      NSMicrophoneUsageDescription: '你开始语音输入时，用麦克风录入待校对的草稿。',
      NSPhotoLibraryUsageDescription: '你选择相册时，读取你为本次对话选定的照片。',
      NSLocationWhenInUseUsageDescription: '跑步时使用本机定位记录距离和运动轨迹。',
      NSLocationAlwaysAndWhenInUseUsageDescription:
        '仅在你开始跑步后持续记录运动，便于锁屏时保存轨迹，暂停或结束后停止采集。',
      UIBackgroundModes: ['location','fetch'],
      BGTaskSchedulerPermittedIdentifiers: ['com.lingyiplayer.mobile.daily-report'],
    },
  },
  android: {
    package: 'com.lingyiplayer.mobile',
    allowBackup: false,
    versionCode: 2,
    version: release.version,
    permissions: ['android.permission.RECORD_AUDIO'],
    blockedPermissions: [
      'android.permission.SYSTEM_ALERT_WINDOW',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      'android.permission.ACCESS_BACKGROUND_LOCATION',
    ],
  },
  plugins: [
    [
      'expo-location',
      {
        locationAlwaysAndWhenInUsePermission: '在你开始的跑步期间，锁屏后继续记录距离和运动轨迹。',
        isIosBackgroundLocationEnabled: true,
        isAndroidBackgroundLocationEnabled: false,
        isAndroidForegroundServiceEnabled: true,
      },
    ],
    'expo-sqlite',
    './plugins/withUsbRunner',
  ],
  extra: { playerOrigin: origin.origin, shadowVersion: release.version },
};
