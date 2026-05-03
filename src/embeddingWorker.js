import { buildTextEmbedding } from "./lib/embeddings.js";

const ENGINE_NAME = "lightweight local";

self.addEventListener("message", (event) => {
  const message = event.data || {};

  if (message.type === "EMBED_TEXT") {
    self.postMessage({
      id: message.id,
      ok: true,
      engine: ENGINE_NAME,
      embedding: buildTextEmbedding(message.text || "")
    });
    return;
  }

  if (message.type === "PING") {
    self.postMessage({ id: message.id, ok: true, ready: true, engine: ENGINE_NAME });
  }
});
