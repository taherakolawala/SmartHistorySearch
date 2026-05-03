import { buildTextEmbedding } from "./lib/embeddings.js";

self.addEventListener("message", (event) => {
  const message = event.data || {};

  if (message.type === "EMBED_TEXT") {
    self.postMessage({
      id: message.id,
      ok: true,
      embedding: buildTextEmbedding(message.text || "")
    });
    return;
  }

  if (message.type === "PING") {
    self.postMessage({ id: message.id, ok: true, ready: true });
  }
});
