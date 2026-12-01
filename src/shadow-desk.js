// Drafts and pending sends survive navigation, and are discarded with the signed-in session.
const empty = Object.freeze({ turns: [], text: '', busy: '', error: '', ready: false });

export function createShadowDesk() {
  let chats = new Map();
  const listeners = new Set();
  return {
    all: () => chats,
    get: id => chats.get(id) || empty,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    visit(activeId) {
      // Discard settled transcripts when leaving them. The server is their durable source.
      const idle = [...chats].filter(([id, chat]) => id !== activeId && !chat.busy && !chat.text && !chat.attempt);
      if (!idle.length) return;
      chats = new Map(chats);
      for (const [id] of idle) chats.delete(id);
      listeners.forEach(notify => notify());
    },
    update(id, changes) {
      chats = new Map(chats);
      chats.set(id, { ...(chats.get(id) || empty), ...changes });
      listeners.forEach(notify => notify());
    },
  };
}
