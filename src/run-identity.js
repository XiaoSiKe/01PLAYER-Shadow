// An unanswered session request leaves the offline runner alone. A confirmed guest
// (null) must still reach native even if the WebView handshake arrives later.
export function createRunIdentity(getToken, send) {
  let owner, last;
  return {
    confirm(value) { owner = value; },
    sync() {
      const token = getToken();
      if (!token || owner === undefined) return Promise.resolve();
      if (last?.token === token && last.owner === owner) return last.result;
      const delivery = { token, owner };
      last = delivery;
      // Post synchronously so the native command queue sees identity changes in order.
      delivery.result = send(owner === null ? 'forget' : 'bind', owner).catch((error) => {
        if (last === delivery) last = undefined;
        throw error;
      });
      return delivery.result;
    },
  };
}
