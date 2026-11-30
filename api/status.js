import { mailboxStatus, sendJson } from "../lib/deliver.js";

export default function handler(req, res) {
  if (req.method !== "GET") {
    sendJson(res, 405, { error: "Use GET." });
    return;
  }
  sendJson(res, 200, mailboxStatus());
}
