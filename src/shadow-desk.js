// Drafts and pending sends survive navigation, and are discarded with the signed-in session.
const empty = Object.freeze({ turns: [], text: '', busy: '', error: '', ready: false });

export function createShadowDesk() {
  let chats = new Map();
  const listeners = new Set();
  const removed = new Set();
  return {
    all: () => chats,
    get: id => chats.get(id) || empty,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    visit(activeId) {
      // Discard settled transcripts when leaving them. The server is their durable source.
      const idle = [...chats].filter(([id, chat]) => id !== activeId && !chat.busy && !chat.text && !chat.media && !chat.attempt);
      if (!idle.length) return;
      chats = new Map(chats);
      for (const [id] of idle) chats.delete(id);
      listeners.forEach(notify => notify());
    },
    forget(ids) {
      chats = new Map(chats);
      for (const id of ids) {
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
