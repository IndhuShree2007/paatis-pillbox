// =====================================================================
// public/api.js — Clean Authenticated Fetch Client + Live SSE Connector
// =====================================================================
const API = {
  async req(path, opts = {}) {
    const res = await fetch(path, {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.payload = data;
      throw err;
    }
    return data;
  },
  get(p) { return this.req(p, { method: "GET" }); },
  post(p, b = {}) { return this.req(p, { method: "POST", body: JSON.stringify(b) }); },
  put(p, b = {}) { return this.req(p, { method: "PUT", body: JSON.stringify(b) }); },
  del(p) { return this.req(p, { method: "DELETE" }); }
};
