import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright-core';

export function launchBrowser({ trustedSpki } = {}) {
  if (!trustedSpki && process.env.PLAYER_WEBKIT === '1') return webkit.launch();
  const paths = process.platform === 'win32'
    ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
        .filter(Boolean).map(root => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome'];
  const executablePath = process.env.CHROME_PATH || paths.find(existsSync);
  const args = trustedSpki ? ['--ignore-certificate-errors-spki-list=' + trustedSpki] : [];
  return chromium.launch({ executablePath, args });
}
