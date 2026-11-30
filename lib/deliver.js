import nodemailer from "nodemailer";
import { oneLine, personalize, textToHtml, validEmail } from "./people.js";

export class PrivacyError extends Error {}

export function formatAddress(name, email) {
  const clean = oneLine(name);
  if (!clean) return email;
  const safe = /[",<>]/.test(clean) ? `"${clean.replaceAll('"', "")}"` : clean;
  return `${safe} <${email}>`;
}

export function resolveSettings(override = {}) {
  const fromEnv = (process.env.SMTP_SECURITY || "starttls").toLowerCase();
  const security = ["starttls", "ssl", "none"].includes(fromEnv) ? fromEnv : "starttls";
  const base = {
    host: process.env.SMTP_HOST || "",
    port: Number(process.env.SMTP_PORT || 587),
    security,
    user: process.env.SMTP_USER || "",
    password: process.env.SMTP_PASSWORD || "",
    fromEmail: (process.env.SMTP_FROM || "").toLowerCase(),
    fromName: process.env.SMTP_FROM_NAME || "",
  };
  const chosenSecurity = override.security || base.security;
  return {
    host: oneLine(override.host || base.host),
    port: Number(override.port || base.port || 587),
    security: ["starttls", "ssl", "none"].includes(chosenSecurity) ? chosenSecurity : "starttls",
    user: oneLine(override.user ?? base.user),
    password: override.password ? String(override.password) : base.password,
    fromEmail: oneLine(override.fromEmail || base.fromEmail).toLowerCase(),
    fromName: oneLine(override.fromName || base.fromName).slice(0, 100),
  };
}

export function settingsProblem(settings) {
  if (!settings.host) return "Add the outgoing mailbox before sending.";
  if (!Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535) {
    return "The mailbox port needs to be between 1 and 65535.";
  }
  if (!validEmail(settings.fromEmail)) return "Add the From address companies should see.";
  return null;
}

export function mailboxStatus() {
  const host = process.env.SMTP_HOST || "";
  const from = (process.env.SMTP_FROM || "").toLowerCase();
  return {
    configured: Boolean(host && validEmail(from)),
    host: host || null,
    from: validEmail(from) ? from : null,
    fromName: process.env.SMTP_FROM_NAME || null,
    lock: Boolean(process.env.ACCESS_CODE),
    needsCode: Boolean(process.env.VERCEL) && !process.env.ACCESS_CODE,
  };
}

export function authorize(accessCode) {
  const expected = process.env.ACCESS_CODE || "";
  if (process.env.VERCEL && !expected) {
    const error = new Error("Set ACCESS_CODE in the Vercel project before sending.");
    error.status = 403;
    throw error;
  }
  if (expected && String(accessCode || "") !== expected) {
    const error = new Error("The access code does not match.");
    error.status = 403;
    throw error;
  }
}

export function buildMessage({ settings, company, subject, body, attachment, others }) {
  const text = personalize(body, company);
  const mail = {
    from: formatAddress(settings.fromName, settings.fromEmail),
    to: formatAddress(company.name, company.email),
    subject: oneLine(personalize(subject, company)).slice(0, 200),
    text,
    html: textToHtml(text),
    disableFileAccess: true,
    disableUrlAccess: true,
  };
  if (attachment?.data) {
    mail.attachments = [{
      filename: oneLine(attachment.filename || "resume.pdf").slice(0, 180) || "resume.pdf",
      content: attachment.data,
      contentType: attachment.contentType || "application/octet-stream",
    }];
  }
  assertPrivate(mail, company.email, others);
  return mail;
}

export function assertPrivate(mail, onlyEmail, others = []) {
  const only = onlyEmail.toLowerCase();
  const to = String(mail.to || "").toLowerCase();
  const addressed = to === only || to.endsWith(`<${only}>`);
  if (!addressed || mail.cc || mail.bcc) {
    throw new PrivacyError("Refusing to send because this copy would show another company.");
  }
  const headerBlob = `${mail.from}\n${mail.to}\n${mail.subject}`.toLowerCase();
  for (const other of others) {
    const email = String(other || "").toLowerCase();
    if (!email || email === only) continue;
    const pattern = new RegExp(`(?<![a-z0-9._%+\\-])${escapeRegExp(email)}(?![a-z0-9._%+\\-])`);
    if (pattern.test(headerBlob)) {
      throw new PrivacyError("Refusing to send because another company's address is in the header.");
    }
  }
}

export function safeError(error, password = "") {
  let text = String(error?.message || error || "Not sent").replace(/\s+/g, " ").trim();
  if (password) text = text.split(password).join("••••");
  if (text.length > 300) text = `${text.slice(0, 300)}…`;
  return text || "Not sent";
}

export function decodeAttachment(attachment) {
  if (!attachment) return null;
  const raw = String(attachment.dataBase64 || "");
  if (!raw) return null;
  const data = Buffer.from(raw, "base64");
  if (!data.length) {
    const error = new Error("That resume file is empty.");
    error.status = 400;
    throw error;
  }
  if (data.length > 3 * 1024 * 1024) {
    const error = new Error("Keep the resume at 3 MB or smaller so Vercel can accept it.");
    error.status = 400;
    throw error;
  }
  const contentType = String(attachment.contentType || "application/octet-stream").split(";")[0].trim().toLowerCase();
  return {
    filename: oneLine(attachment.filename || "resume.pdf").replace(/[/\\]/g, "").slice(0, 180) || "resume.pdf",
    contentType: /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(contentType) ? contentType : "application/octet-stream",
    data,
  };
}

export function createTransport(settings) {
  return nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.security === "ssl",
    requireTLS: settings.security === "starttls",
    auth: settings.user ? { user: settings.user, pass: settings.password || "" } : undefined,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
    tls: settings.security === "none" ? { rejectUnauthorized: false } : undefined,
  });
}

export async function deliverBatch({ settings, companies, subject, body, attachment, transport }) {
  const problem = settingsProblem(settings);
  if (problem) {
    const error = new Error(problem);
    error.status = 400;
    throw error;
  }
  if (!Array.isArray(companies) || companies.length === 0) {
    const error = new Error("Add at least one company.");
    error.status = 400;
    throw error;
  }
  if (companies.length > 8) {
    const error = new Error("Send up to 8 companies in each batch.");
    error.status = 400;
    throw error;
  }
  if (!oneLine(subject) || !String(body || "").trim()) {
    const error = new Error("Add a subject and a message before sending.");
    error.status = 400;
    throw error;
  }
  const cleaned = [];
  const seen = new Set();
  for (const company of companies) {
    const email = oneLine(company?.email).toLowerCase();
    if (!validEmail(email)) {
      const error = new Error("One of the company addresses is not usable.");
      error.status = 400;
      throw error;
    }
    if (seen.has(email)) continue;
    seen.add(email);
    cleaned.push({ name: oneLine(company?.name).slice(0, 100), email });
  }
  const file = decodeAttachment(attachment);
  const sender = transport || createTransport(settings);
  const results = [];
  let blocked = "";
  for (const company of cleaned) {
    if (blocked) {
      results.push({ email: company.email, ok: false, error: blocked });
      continue;
    }
    try {
      const others = cleaned.filter((item) => item.email !== company.email).map((item) => item.email);
      const mail = buildMessage({
        settings,
        company,
        subject,
        body,
        attachment: file,
        others,
      });
      await sender.sendMail(mail);
      results.push({ email: company.email, ok: true });
    } catch (error) {
      const message = safeError(error, settings.password);
      results.push({ email: company.email, ok: false, error: message });
      if (isConnectionError(error)) blocked = message;
    }
  }
  return results;
}

function isConnectionError(error) {
  const code = error?.code || "";
  return ["ECONNECTION", "EAUTH", "ETIMEDOUT", "ESOCKET", "EDNS"].includes(code);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function readJson(req) {
  if (req.body != null && req.body !== "") {
    if (typeof req.body === "string") return JSON.parse(req.body);
    if (typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function sendJson(res, status, payload) {
  if (typeof res.status === "function" && typeof res.json === "function") {
    res.status(status).json(payload);
    return;
  }
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}
