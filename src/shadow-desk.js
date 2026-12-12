// Drafts and pending sends survive navigation, and are discarded with the signed-in session.
const empty = Object.freeze({ turns: [], text: '', busy: '', error: '', ready: false });

export function createShadowDesk() {
  let chats = new Map();
  let activeId = null;
  const listeners = new Set();
  const removed = new Set();
  return {
    all: () => chats,
    get: id => chats.get(id) || empty,
    active: () => activeId,
    activate(id) {
      if (activeId === id) return;
      activeId = id;
      listeners.forEach(notify => notify());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    visit(visibleId) {
      // Discard settled transcripts when leaving them. The server is their durable source.
      const idle = [...chats].filter(([id, chat]) => id !== visibleId && id !== activeId && !chat.busy && !chat.text && !chat.media && !chat.attempt && !chat.queuedEntries?.length);
      if (!idle.length) return;
      chats = new Map(chats);
      for (const [id] of idle) chats.delete(id);
      listeners.forEach(notify => notify());
    },
    forget(ids) {
      chats = new Map(chats);
      for (const id of ids) {
        if (id === activeId) activeId = null;
        removed.add(id);
        chats.get(id)?.controller?.abort();
        chats.delete(id);
      }
      listeners.forEach(notify => notify());
    },
    update(id, changes) {
      if (removed.has(id)) return;
      chats = new Map(chats);
      chats.set(id, { ...(chats.get(id) || empty), ...changes });
      listeners.forEach(notify => notify());
    },
  };
}

// Only the empty composer slot is local to a module. History and in-flight turns
// still use the session's real conversation IDs.
export function pageDraftDesk(desk, page) {
  const draftKey = 'page:' + page;
  return {
    ...desk,
    get: id => desk.get(id ?? draftKey),
    update: (id, changes) => desk.update(id ?? draftKey, changes),
    visit: id => desk.visit(id ?? draftKey),
  };
}
