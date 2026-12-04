import { parentOf } from './navigation';

// Cache the actual component as well as its in-flight request so revisiting a page is synchronous.
function pageModule(load, ownsHeading = false) {
  let pending;
  return {
    Component: null,
    ownsHeading,
    load() {
      if (!pending) pending = load().then(({ default: Component }) => {
        this.Component = Component;
      }).catch(error => {
        pending = undefined;
        throw error;
      });
      return pending;
    },
  };
}

const personal = pageModule(() => import('./PersonalPages'));
const tasks = pageModule(() => import('./TaskList'), true);
const interconnect = pageModule(() => import('./Interconnect'), true);
const operations = pageModule(() => import('./Operations'), true);
const lamp = pageModule(() => import('./LampWorkspace'));
const settings = pageModule(() => import('./ShadowSettings'), true);
const providers = pageModule(() => import('./ModelProviders'), true);
const subscription = pageModule(() => import('./Subscription'), true);

export function pageModuleFor(page) {
  if (page === 'interconnect' || parentOf[page] === 'interconnect') return interconnect;
  if (page === 'operations') return operations;
  if (page === 'tasks') return tasks;
  if (page === 'lamp') return lamp;
  if (['today', 'overview', 'chat', 'inspiration', 'growth', 'ledger'].includes(page)) return null;
  if (page === 'providers') return providers;
  if (page === 'subscription') return subscription;
  if (page === 'settings' || page.startsWith('settings-')) return settings;
  return personal;
}

export function pageIntent(page) {
  const target = pageModuleFor(page);
  if (!target) return;
  const load = () => { void target.load().catch(() => {}); };
  return {
    onClickCapture: load,
    onPointerEnter(event) {
      // Touch scrolling crosses many links. Only a fine pointer can signal intent by hovering.
      if (event.pointerType === 'mouse' && !navigator.connection?.saveData) load();
    },
    onFocus(event) {
      if (event.currentTarget.matches(':focus-visible') && !navigator.connection?.saveData) load();
    },
  };
}
