const { withAppBuildGradle, withDangerousMod } = require('expo/config-plugins');
const fs = require('node:fs/promises');
const path = require('node:path');

// This separate, installable variant bundles JS and allows only the USB reverse-loopback preview.
// Distribution builds have neither the marker resource nor the cleartext exception.
module.exports = function withUsbRunner(config) {
  config = withAppBuildGradle(config, (mod) => {
    if (!mod.modResults.contents.includes('buildTypes.create("usbTest")')) {
      mod.modResults.contents += `
android.buildTypes.create("usbTest") {
    initWith android.buildTypes.release
    applicationIdSuffix ".usbtest"
    versionNameSuffix "-usb"
    signingConfig android.signingConfigs.debug
    matchingFallbacks = ["release"]
    resValue "bool", "player_usb_preview", "true"
}
`;
    }
    return mod;
  });
  return withDangerousMod(config, [
    'android',
    async (mod) => {
      const root = path.join(mod.modRequest.platformProjectRoot, 'app/src/usbTest');
      await fs.mkdir(path.join(root, 'res/xml'), { recursive: true });
      await fs.writeFile(
        path.join(root, 'AndroidManifest.xml'),
        `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
      <application android:networkSecurityConfig="@xml/usb_network_security"/>
    </manifest>`,
      );
      await fs.writeFile(
        path.join(root, 'res/xml/usb_network_security.xml'),
        `<network-security-config>
      <base-config cleartextTrafficPermitted="false"/>
      <domain-config cleartextTrafficPermitted="true"><domain includeSubdomains="false">127.0.0.1</domain></domain-config>
    </network-security-config>`,
      );
      return mod;
    },
  ]);
};
