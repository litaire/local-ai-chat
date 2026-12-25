// PDF、Word、Excelを読む別プロセス。壊れたファイルで落ちたり止まったりしても、アプリ本体には影響しない。
import { extractDocument } from "./documents.js";

const port = process.parentPort;
port.on("message", async ({ data: { id, name, bytes } }) => {
  try {
    port.postMessage({ id, text: await extractDocument(name, Buffer.from(bytes)) });
  } catch (error) {
    port.postMessage({ id, error: error?.message || String(error) });
  }
});
