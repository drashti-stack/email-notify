import { useEffect, useMemo, useState } from "react";
import { parsePeople, personalize } from "../lib/people.js";

const DRAFT_KEY = "resume-send:draft";
const LIST_KEY = "resume-send:companies";
const SMTP_KEY = "resume-send:smtp";
const CODE_KEY = "resume-send:code";

const SAMPLE = {
  subject: "Resume for {{company}}",
  body: "Hello,\n\nI am applying to {{company}}. My resume is attached.\n\nThank you for taking a look. Please reply to this email if you would like to talk.\n",
};

const EMPTY_SMTP = {
  host: "",
  port: 587,
  security: "starttls",
  user: "",
  password: "",
  fromEmail: "",
  fromName: "",
};

function uid() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function fileToPayload(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export default function App() {
  const [companies, setCompanies] = useState(() => loadJson(LIST_KEY, []));
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [bulk, setBulk] = useState("");
  const [filter, setFilter] = useState("");
  const [subject, setSubject] = useState(() => loadJson(DRAFT_KEY, SAMPLE).subject || "");
  const [letter, setLetter] = useState(() => loadJson(DRAFT_KEY, SAMPLE).body || "");
  const [file, setFile] = useState(null);
  const [hot, setHot] = useState(false);
  const [smtp, setSmtp] = useState(() => ({ ...EMPTY_SMTP, ...loadJson(SMTP_KEY, EMPTY_SMTP), password: "" }));
  const [accessCode, setAccessCode] = useState(() => sessionStorage.getItem(CODE_KEY) || "");
  const [serverMail, setServerMail] = useState(null);
  const [previewOn, setPreviewOn] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [modal, setModal] = useState(null);
  const [progress, setProgress] = useState([]);
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState("");

  useEffect(() => {
    localStorage.setItem(LIST_KEY, JSON.stringify(companies));
  }, [companies]);

  useEffect(() => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ subject, body: letter }));
  }, [subject, letter]);

  useEffect(() => {
    const { password, ...rest } = smtp;
    localStorage.setItem(SMTP_KEY, JSON.stringify(rest));
  }, [smtp]);

  useEffect(() => {
    sessionStorage.setItem(CODE_KEY, accessCode);
  }, [accessCode]);

  useEffect(() => {
    fetch("/api/status")
      .then((response) => response.json())
      .then((payload) => setServerMail(payload))
      .catch(() => setServerMail(null));
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(""), 4200);
    return () => clearTimeout(timer);
  }, [toast]);

  const visible = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return companies;
    return companies.filter((company) => `${company.name} ${company.email}`.toLowerCase().includes(query));
  }, [companies, filter]);

  const selected = companies.find((company) => company.id === selectedId) || companies[0];
  const mailboxReady = Boolean(serverMail?.configured || smtp.host.trim());
  const preview = selected
    ? {
        to: selected.name ? `${selected.name} <${selected.email}>` : selected.email,
        subject: personalize(subject, selected) || "(no subject)",
        text: personalize(letter, selected),
      }
    : null;

  function addCompanies(incoming, skipped = []) {
    const seen = new Set(companies.map((company) => company.email));
    const added = [];
    const extraSkipped = [...skipped];
    for (const person of incoming) {
      if (seen.has(person.email)) {
        extraSkipped.push({ reason: "Already on the list." });
        continue;
      }
      if (companies.length + added.length >= 1000) {
        extraSkipped.push({ reason: "The list holds 1000 companies." });
        continue;
      }
      seen.add(person.email);
      added.push({ id: uid(), name: person.name, email: person.email });
    }
    if (added.length) setCompanies([...companies, ...added]);
    if (!added.length) setToast(extraSkipped[0]?.reason || "Add an email address.");
    else if (extraSkipped.length) setToast(`Added ${added.length}. Skipped ${extraSkipped.length}.`);
    else setToast(added.length === 1 ? `Added ${added[0].email}.` : `Added ${added.length} companies.`);
  }

  function onAdd(event) {
    event.preventDefault();
    const { people, skipped } = parsePeople(name.trim() ? `${name} <${email}>` : email);
    addCompanies(people, skipped);
    if (people.length) {
      setName("");
      setEmail("");
    }
  }

  function onBulk() {
    const { people, skipped } = parsePeople(bulk);
    if (!people.length && !skipped.length) {
      setToast("Add one company per line.");
      return;
    }
    addCompanies(people, skipped);
    if (people.length) setBulk("");
  }

  async function onFile(next) {
    if (!next) return;
    if (next.size > 3 * 1024 * 1024) {
      setToast("Keep the resume at 3 MB or smaller.");
      return;
    }
    const dataBase64 = await fileToPayload(next);
    setFile({
      filename: next.name,
      contentType: next.type || "application/octet-stream",
      dataBase64,
      size: next.size,
    });
    setToast(`Attached ${next.name}.`);
  }

  function useSample() {
    if (subject.trim() || letter.trim()) {
      setToast("Clear the subject and message first if you want the sample.");
      return;
    }
    setSubject(SAMPLE.subject);
    setLetter(SAMPLE.body);
  }

  function askSend() {
    if (!companies.length) {
      setToast("Add at least one company.");
      return;
    }
    if (!subject.trim() || !letter.trim()) {
      setToast("Add a subject and a message before sending.");
      return;
    }
    if (!mailboxReady) {
      setToast("Add the outgoing mailbox, or set it in the Vercel environment.");
      return;
    }
    if (serverMail?.needsCode) {
      setToast("Set ACCESS_CODE in Vercel before this site can send.");
      return;
    }
    if (serverMail?.lock && !accessCode.trim()) {
      setToast("Enter the access code before sending.");
      return;
    }
    setProgress([]);
    setModal("confirm");
  }

  async function sendAll() {
    setSending(true);
    setModal("sending");
    const collected = [];
    const headers = { "Content-Type": "application/json" };
    if (accessCode.trim()) headers["x-access-code"] = accessCode.trim();
    const smtpPayload = smtp.host.trim()
      ? {
          host: smtp.host.trim(),
          port: Number(smtp.port || 587),
          security: smtp.security,
          user: smtp.user.trim(),
          password: smtp.password,
          fromEmail: smtp.fromEmail.trim(),
          fromName: smtp.fromName.trim(),
        }
      : {};
    try {
      for (let index = 0; index < companies.length; index += 5) {
        const batch = companies.slice(index, index + 5);
        const response = await fetch("/api/send", {
          method: "POST",
          headers,
          body: JSON.stringify({
            subject,
            body: letter,
            companies: batch.map(({ name: companyName, email: companyEmail }) => ({
              name: companyName,
              email: companyEmail,
            })),
            attachment: file
              ? { filename: file.filename, contentType: file.contentType, dataBase64: file.dataBase64 }
              : null,
            smtp: smtpPayload,
          }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          batch.forEach((company) => collected.push({
            email: company.email,
            ok: false,
            error: payload.error || "Not sent",
          }));
        } else {
          collected.push(...(payload.results || []));
        }
        setProgress([...collected]);
      }
      setModal("done");
    } catch (error) {
      setToast(error.message || "The send stopped.");
      setModal("done");
    } finally {
      setSending(false);
    }
  }

  const sentCount = progress.filter((item) => item.ok).length;
  const failedCount = progress.filter((item) => item.ok === false).length;
  const fileLabel = file
    ? `${file.filename} · ${file.size > 1024 * 1024 ? `${(file.size / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(file.size / 1024))} KB`}`
    : "PDF or Word, up to 3 MB";

  return (
    <div className="page">
      <header className="hero">
        <div>
          <p className="eyebrow">Job application</p>
          <h1>The same resume, <em>a private email</em> for every company.</h1>
          <p className="lede">Write the letter once, attach the resume once, and add each company on its own. Every message lists only that company.</p>
        </div>
        <div className="stats">
          <div className="stat"><span>Companies</span><strong>{companies.length}</strong></div>
          <div className="stat"><span>Resume</span><strong>{file ? file.filename : "Not attached"}</strong></div>
          <div className="stat">
            <span>Mailbox</span>
            <strong>{serverMail?.configured ? serverMail.host : smtp.host.trim() || "Not ready"}</strong>
          </div>
        </div>
      </header>

      <main className="layout">
        <section className="panel" aria-labelledby="companies-title">
          <div className="panel-head">
            <h2 id="companies-title">Companies</h2>
            <p>{companies.length === 1 ? "1 company" : `${companies.length} companies`}</p>
          </div>
          <form className="add-form" onSubmit={onAdd}>
            <label>
              Company <span className="optional">optional</span>
              <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Northwind" maxLength={100} />
            </label>
            <label>
              Email
              <input value={email} onChange={(event) => setEmail(event.target.value)} type="email" required placeholder="careers@northwind.example" spellCheck="false" />
            </label>
            <button className="primary" type="submit">Add</button>
          </form>
          <details className="fold">
            <summary>Add several at once</summary>
            <p className="hint">One company per line. Each line still gets its own email.</p>
            <textarea className="bulk" value={bulk} onChange={(event) => setBulk(event.target.value)} placeholder={"Northwind, careers@northwind.example\njobs@acme.example"} spellCheck="false" />
            <button className="ghost" type="button" onClick={onBulk}>Add each line</button>
          </details>
          <label>
            Find
            <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Company or email" />
          </label>
          <ul className="companies">
            {visible.length === 0 && (
              <li className="empty">{companies.length ? "No company matches that search." : "No companies yet. Add the first hiring address."}</li>
            )}
            {visible.map((company) => (
              <li key={company.id}>
                <div className="avatar" aria-hidden="true">{(company.name || company.email).slice(0, 1).toUpperCase()}</div>
                <div className="who">
                  <strong>{company.name || company.email}</strong>
                  <span>{company.name ? company.email : "Added on its own"}</span>
                </div>
                <button className="text" type="button" onClick={() => setCompanies((current) => current.filter((item) => item.id !== company.id))}>Remove</button>
              </li>
            ))}
          </ul>
          {companies.length > 0 && (
            <button className="text" type="button" onClick={() => setModal("clear")}>Remove every company</button>
          )}
        </section>

        <section className="panel" aria-labelledby="letter-title">
          <div className="panel-head">
            <h2 id="letter-title">Application</h2>
            <button className="text" type="button" onClick={useSample}>Use sample wording</button>
          </div>
          <label>
            Subject
            <input value={subject} onChange={(event) => setSubject(event.target.value)} maxLength={200} placeholder="Resume for {{company}}" />
          </label>
          <label>
            Message
            <textarea value={letter} onChange={(event) => setLetter(event.target.value)} placeholder={"Hello,\n\nI am applying to {{company}}. My resume is attached."} />
          </label>
          <p className="hint"><code>{"{{company}}"}</code> becomes that company’s name. <code>{"{{email}}"}</code> becomes its address. The list is never inserted.</p>

          <div
            className={hot ? "drop hot" : "drop"}
            onDragOver={(event) => { event.preventDefault(); setHot(true); }}
            onDragLeave={() => setHot(false)}
            onDrop={(event) => {
              event.preventDefault();
              setHot(false);
              onFile(event.dataTransfer.files?.[0]).catch((error) => setToast(error.message));
            }}
          >
            <div>
              <strong>{file ? file.filename : "Attach your resume"}</strong>
              <p>{fileLabel}. The same file goes to every company. Attach it again after a refresh.</p>
            </div>
            <input
              type="file"
              accept=".pdf,.doc,.docx,.rtf,.txt,application/pdf"
              aria-label="Resume file"
              onChange={(event) => onFile(event.target.files?.[0]).catch((error) => setToast(error.message))}
            />
            {file && <button className="text" type="button" onClick={() => setFile(null)}>Remove file</button>}
          </div>

          <details className="fold">
            <summary>Outgoing mailbox</summary>
            {serverMail?.configured && <p className="banner">A mailbox is already configured on the server ({serverMail.host}). Leave this form empty to use it.</p>}
            {serverMail?.needsCode && <p className="hint">This deployment needs an ACCESS_CODE in Vercel before it will send.</p>}
            {serverMail?.lock && (
              <label>
                Access code
                <input value={accessCode} onChange={(event) => setAccessCode(event.target.value)} type="password" autoComplete="off" />
              </label>
            )}
            <div className="mail-grid">
              <label>Server<input value={smtp.host} onChange={(event) => setSmtp({ ...smtp, host: event.target.value })} placeholder="smtp.gmail.com" spellCheck="false" /></label>
              <label>Port<input value={smtp.port} onChange={(event) => setSmtp({ ...smtp, port: event.target.value })} type="number" min="1" max="65535" /></label>
              <label className="span-2">
                Encryption
                <select value={smtp.security} onChange={(event) => setSmtp({ ...smtp, security: event.target.value })}>
                  <option value="starttls">STARTTLS, usually port 587</option>
                  <option value="ssl">SSL, usually port 465</option>
                  <option value="none">None, local practice only</option>
                </select>
              </label>
              <label>Username<input value={smtp.user} onChange={(event) => setSmtp({ ...smtp, user: event.target.value })} autoComplete="off" spellCheck="false" /></label>
              <label>Password<input value={smtp.password} onChange={(event) => setSmtp({ ...smtp, password: event.target.value })} type="password" autoComplete="new-password" placeholder="Kept for this visit only" /></label>
              <label>From name<input value={smtp.fromName} onChange={(event) => setSmtp({ ...smtp, fromName: event.target.value })} placeholder="Your name" maxLength={100} /></label>
              <label>From email<input value={smtp.fromEmail} onChange={(event) => setSmtp({ ...smtp, fromEmail: event.target.value })} type="email" placeholder="you@example.com" spellCheck="false" /></label>
            </div>
            <p className="hint">Gmail: smtp.gmail.com, port 587, STARTTLS, and an app password if the account asks for one. The password is not saved in this browser.</p>
          </details>

          {previewOn && preview && (
            <article className="preview">
              <div className="panel-head">
                <h3>One copy</h3>
                <button className="text" type="button" onClick={() => setPreviewOn(false)}>Close</button>
              </div>
              <dl>
                <div><dt>To</dt><dd>{preview.to}</dd></div>
                <div><dt>Cc</dt><dd>None</dd></div>
                <div><dt>Bcc</dt><dd>None</dd></div>
                <div><dt>Subject</dt><dd>{preview.subject}</dd></div>
                <div><dt>File</dt><dd>{file ? file.filename : "None"}</dd></div>
              </dl>
              <pre>{preview.text}</pre>
            </article>
          )}

          <div className="sendbar">
            <label className="grow">
              Preview as
              <select value={selected?.id || ""} onChange={(event) => setSelectedId(event.target.value)}>
                {companies.length === 0 && <option value="">Add a company first</option>}
                {companies.map((company) => (
                  <option key={company.id} value={company.id}>{company.name ? `${company.name} · ${company.email}` : company.email}</option>
                ))}
              </select>
            </label>
            <button className="ghost" type="button" onClick={() => companies.length ? setPreviewOn(true) : setToast("Add a company before previewing a copy.")}>Preview one copy</button>
            <button className="primary" type="button" onClick={askSend} disabled={sending}>
              {companies.length ? `Send to ${companies.length} ${companies.length === 1 ? "company" : "companies"}` : "Send resumes"}
            </button>
          </div>
          <p className="promise">Each company is the only address in To. Cc and Bcc stay empty, so the companies do not see each other.</p>
        </section>
      </main>
      <p className="foot">React interface. Node.js sends each resume as its own email.</p>

      {toast && <div className="toast" role="status">{toast}</div>}

      {modal && (
        <div className="modal-back" role="presentation">
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
            {modal === "clear" && (
              <>
                <h3 id="modal-title">Remove every company?</h3>
                <p>This clears the list on this browser. Mail that already went out is unchanged.</p>
                <div className="modal-actions">
                  <button className="danger" type="button" onClick={() => { setCompanies([]); setModal(null); }}>Remove them</button>
                  <button className="ghost" type="button" onClick={() => setModal(null)}>Keep the list</button>
                </div>
              </>
            )}
            {modal === "confirm" && (
              <>
                <h3 id="modal-title">Send {companies.length} separate {companies.length === 1 ? "email" : "emails"}?</h3>
                <p>
                  {selected?.name || selected?.email} will receive one message addressed only to {selected?.email}.
                  {" "}
                  {companies.length > 1 ? "Every other company gets the same resume in its own email." : "This is the only company."}
                  {" "}
                  {file ? `${file.filename} is attached to every copy.` : "No resume is attached."}
                  {" "}
                  No company is copied on another company’s message.
                </p>
                <div className="modal-actions">
                  <button className="primary" type="button" onClick={sendAll}>Send resumes</button>
                  <button className="ghost" type="button" onClick={() => setModal(null)}>Back</button>
                </div>
              </>
            )}
            {(modal === "sending" || modal === "done") && (
              <>
                <h3 id="modal-title">{modal === "sending" ? "Sending private copies…" : `${sentCount} sent, ${failedCount} failed`}</h3>
                <ol className="progress">
                  {progress.map((item) => (
                    <li key={item.email}>
                      <span>{item.email}</span>
                      <span className={item.ok ? "ok" : "bad"}>{item.ok ? "Sent" : item.error || "Not sent"}</span>
                    </li>
                  ))}
                </ol>
                {modal === "done" && (
                  <div className="modal-actions">
                    <button className="primary" type="button" onClick={() => setModal(null)}>Close</button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
