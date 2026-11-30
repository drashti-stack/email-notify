import { authorize, deliverBatch, readJson, resolveSettings, sendJson } from "../lib/deliver.js";

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Use POST." });
    return;
  }
  try {
    const body = await readJson(req);
    authorize(req.headers["x-access-code"] || body.accessCode);
    const results = await deliverBatch({
      settings: resolveSettings(body.smtp || {}),
      companies: body.companies,
      subject: body.subject,
      body: body.body,
      attachment: body.attachment,
    });
    sendJson(res, 200, { results });
  } catch (error) {
    const status = error.status || (error instanceof SyntaxError ? 400 : 500);
    const message = status === 500
      ? "Something went wrong while sending."
      : error.message;
    sendJson(res, status, { error: message });
  }
}
