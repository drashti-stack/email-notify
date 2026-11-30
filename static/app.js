const SAMPLE = {
  subject: "Resume for {{company}}",
  body: "Hello,\n\nI am applying to {{company}}. My resume is attached.\n\nThank you for taking a look. Please reply to this email if you would like to talk.\n",
};

const els = {
  status: document.querySelector("#status"),
  addForm: document.querySelector("#add-form"),
  personName: document.querySelector("#person-name"),
  personEmail: document.querySelector("#person-email"),
  bulk: document.querySelector("#bulk"),
  bulkAdd: document.querySelector("#bulk-add"),
  filter: document.querySelector("#filter"),
  filterNote: document.querySelector("#filter-note"),
  people: document.querySelector("#people"),
  peopleCount: document.querySelector("#people-count"),
  clearList: document.querySelector("#clear-list"),
  clearCheck: document.querySelector("#clear-check"),
  clearCopy: document.querySelector("#clear-copy"),
  clearGo: document.querySelector("#clear-go"),
  clearCancel: document.querySelector("#clear-cancel"),
  subject: document.querySelector("#subject"),
  body: document.querySelector("#body"),
  sample: document.querySelector("#sample"),
  file: document.querySelector("#file"),
  filebox: document.querySelector("#filebox"),
  fileLabel: document.querySelector("#file-label"),
  fileMeta: document.querySelector("#file-meta"),
  fileRemove: document.querySelector("#file-remove"),
  mailbox: document.querySelector("#mailbox"),
  envNote: document.querySelector("#env-note"),
  host: document.querySelector("#smtp-host"),
  port: document.querySelector("#smtp-port"),
  security: document.querySelector("#smtp-security"),
  user: document.querySelector("#smtp-user"),
  password: document.querySelector("#smtp-password"),
  fromName: document.querySelector("#smtp-from-name"),
  fromEmail: document.querySelector("#smtp-from"),
  saveMail: document.querySelector("#save-mail"),
  testMail: document.querySelector("#test-mail"),
  practice: document.querySelector("#practice"),
  preview: document.querySelector("#preview"),
  previewClose: document.querySelector("#preview-close"),
  previewFrom: document.querySelector("#preview-from"),
  previewTo: document.querySelector("#preview-to"),
  previewSubject: document.querySelector("#preview-subject"),
  previewFile: document.querySelector("#preview-file"),
  previewBody: document.querySelector("#preview-body"),
  previewAs: document.querySelector("#preview-as"),
  previewOpen: document.querySelector("#preview-open"),
  sendOpen: document.querySelector("#send-open"),
  sendCheck: document.querySelector("#send-check"),
  sendCopy: document.querySelector("#send-copy"),
  sendGo: document.querySelector("#send-go"),
  sendCancel: document.querySelector("#send-cancel"),
  progressWrap: document.querySelector("#progress-wrap"),
  progressSummary: document.querySelector("#progress-summary"),
  progress: document.querySelector("#progress"),
  toast: document.querySelector("#toast"),
};

let recipients = [];
let attachment = null;
let savedSettings = null;
let mailboxReady = false;
let sending = false;
let toastTimer = 0;
let draftTimer = 0;

function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("show"), 4200);
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const text = await response.text();
  let payload = {};
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch (_error) {
      throw new Error("The desk sent a response this page could not read.");
    }
  }
  if (!response.ok) {
    throw new Error(payload.error || "That did not work.");
  }
  return payload;
}

function mailboxFromForm() {
  return {
    host: els.host.value.trim(),
    port: Number(els.port.value || 587),
    security: els.security.value,
    user: els.user.value.trim(),
    password: els.password.value,
    from_email: els.fromEmail.value.trim(),
    from_name: els.fromName.value.trim(),
  };
}

function fillMailbox(settings) {
  savedSettings = settings;
  els.host.value = settings.host || "";
  els.port.value = settings.port || 587;
  els.security.value = settings.security || "starttls";
  els.user.value = settings.user || "";
  els.password.value = "";
  els.fromName.value = settings.from_name || "";
  els.fromEmail.value = settings.from_email || "";
  els.password.placeholder = settings.passwordSet
    ? "Saved — leave blank to keep it"
    : "Mailbox password or app password";
  if (settings.fromEnv && settings.fromEnv.length) {
    els.envNote.hidden = false;
    els.envNote.textContent = "Some mailbox values are coming from the environment file. Those override what is typed here when you send.";
  } else {
    els.envNote.hidden = true;
  }
  mailboxReady = Boolean(settings.host && settings.from_email);
}

function mailboxDirty() {
  if (!savedSettings) return true;
  const form = mailboxFromForm();
  return form.host !== (savedSettings.host || "")
    || Number(form.port) !== Number(savedSettings.port || 587)
    || form.security !== (savedSettings.security || "starttls")
    || form.user !== (savedSettings.user || "")
    || form.password !== ""
    || form.from_email !== (savedSettings.from_email || "")
    || form.from_name !== (savedSettings.from_name || "");
}

function personLabel(person) {
  return person.name ? `${person.name} · ${person.email}` : person.email;
}

function renderPeople() {
  const query = els.filter.value.trim().toLowerCase();
  const visible = recipients.filter((person) => {
    if (!query) return true;
    return `${person.name} ${person.email}`.toLowerCase().includes(query);
  });
  els.peopleCount.textContent = recipients.length === 1
    ? "1 company"
    : `${recipients.length} companies`;
  els.clearList.hidden = recipients.length === 0;
  els.filterNote.hidden = !query;
  els.filterNote.textContent = query ? `Showing ${visible.length} of ${recipients.length}` : "";
  const selected = els.previewAs.value;
  els.previewAs.replaceChildren();
  if (!recipients.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "Add a company first";
    els.previewAs.append(option);
  }
  recipients.forEach((person) => {
    const option = document.createElement("option");
    option.value = person.id;
    option.textContent = personLabel(person);
    els.previewAs.append(option);
  });
  if (selected && recipients.some((person) => person.id === selected)) {
    els.previewAs.value = selected;
  }
  els.people.replaceChildren();
  if (!visible.length) {
    const item = document.createElement("li");
    item.className = "empty";
    item.textContent = recipients.length
      ? "No company matches that search."
      : "No companies yet. Add the first address — each company stays separate from the others.";
    els.people.append(item);
    return;
  }
  visible.forEach((person) => {
    const item = document.createElement("li");
    const who = document.createElement("div");
    who.className = "who";
    const title = document.createElement("strong");
    title.textContent = person.name || person.email;
    const sub = document.createElement("span");
    sub.textContent = person.name ? person.email : "Added on its own";
    who.append(title, sub);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "textish";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => removePerson(person.id));
    item.append(who, remove);
    els.people.append(item);
  });
}

function renderAttachment() {
  if (!attachment) {
    els.fileLabel.textContent = "Attach your resume";
    els.fileMeta.textContent = "PDF or Word. Up to 10 MB. The same resume goes to every company.";
    els.fileRemove.hidden = true;
    return;
  }
  const size = attachment.size > 1024 * 1024
    ? `${(attachment.size / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(attachment.size / 1024))} KB`;
  els.fileLabel.textContent = attachment.filename;
  els.fileMeta.textContent = `${size} · attached to every application`;
  els.fileRemove.hidden = false;
}

function renderStatus() {
  const bits = [];
  bits.push(recipients.length === 1 ? "1 company" : `${recipients.length} companies`);
  bits.push(attachment ? attachment.filename : "no file attached");
  bits.push(mailboxReady ? `mailbox ${savedSettings.host}` : "mailbox not saved");
  els.status.textContent = bits.join(" · ");
  els.sendOpen.disabled = sending;
  els.sendOpen.textContent = recipients.length
    ? `Send to ${recipients.length} ${recipients.length === 1 ? "company" : "companies"}`
    : "Send resumes";
}

function render() {
  renderPeople();
  renderAttachment();
  renderStatus();
}

function skippedMessage(added, skipped) {
  if (!skipped.length) {
    return added.length === 1 ? `Added ${added[0].email}.` : `Added ${added.length} companies.`;
  }
  const reason = skipped[0].reason || "Skipped.";
  if (!added.length) return reason;
  return `Added ${added.length}. Skipped ${skipped.length}: ${reason}`;
}

async function addPeople(body) {
  const payload = await request("/api/recipients", {
    method: "POST",
    body: JSON.stringify(body),
  });
  recipients = payload.recipients;
  render();
  toast(skippedMessage(payload.added, payload.skipped));
}

async function removePerson(id) {
  const payload = await request(`/api/recipients/${id}`, { method: "DELETE" });
  recipients = payload.recipients;
  render();
}

function scheduleDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    request("/api/draft", {
      method: "PUT",
      body: JSON.stringify({ subject: els.subject.value, body: els.body.value }),
    }).catch(() => {});
  }, 400);
}

async function saveMailbox({ extra = {}, announce = true } = {}) {
  const payload = await request("/api/settings", {
    method: "PUT",
    body: JSON.stringify({ ...mailboxFromForm(), ...extra }),
  });
  fillMailbox(payload.settings);
  renderStatus();
  if (announce) {
    toast(mailboxReady ? "Mailbox saved." : "Mailbox saved. Add the server and From address before sending.");
  }
  return payload;
}

async function uploadFile(file) {
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    toast("Attachments need to be 10 MB or smaller.");
    els.file.value = "";
    return;
  }
  const dataBase64 = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const payload = await request("/api/attachment", {
    method: "POST",
    body: JSON.stringify({
      filename: file.name,
      contentType: file.type || "application/octet-stream",
      dataBase64,
    }),
  });
  attachment = payload.attachment;
  els.file.value = "";
  render();
  toast(`Attached ${attachment.filename}.`);
}

function firstPerson() {
  const id = els.previewAs.value;
  return recipients.find((person) => person.id === id) || recipients[0];
}

async function openPreview() {
  if (!recipients.length) {
    toast("Add a company before previewing a copy.");
    return;
  }
  const payload = await request("/api/preview", {
    method: "POST",
    body: JSON.stringify({
      subject: els.subject.value,
      body: els.body.value,
      recipientId: els.previewAs.value,
    }),
  });
  els.previewFrom.textContent = payload.from || "Not set yet — add a From address";
  els.previewTo.textContent = payload.to || "";
  els.previewSubject.textContent = payload.subject || "(no subject)";
  els.previewFile.textContent = payload.attachment || "None";
  els.previewBody.textContent = payload.text || "";
  els.preview.hidden = false;
  if (payload.cc || payload.bcc) {
    toast("This copy unexpectedly lists more than one company. It was not sent.");
  }
}

function openSendCheck() {
  if (sending) return;
  if (!recipients.length) {
    toast("Add at least one company.");
    return;
  }
  if (!els.subject.value.trim() || !els.body.value.trim()) {
    toast("Add a subject and a message before sending.");
    return;
  }
  if (mailboxDirty()) {
    toast("Save the mailbox first so the send uses the account you just edited.");
    els.mailbox.open = true;
    return;
  }
  if (!mailboxReady) {
    toast("Save the outgoing mailbox, including the From address.");
    els.mailbox.open = true;
    return;
  }
  const person = firstPerson();
  const others = recipients.length - 1;
  const fileLine = attachment
    ? `The file ${attachment.filename} is attached to every copy.`
    : "No file is attached.";
  const crowd = others === 0
    ? "This is the only company."
    : others === 1
      ? "The other company gets the same resume in its own email."
      : `The other ${others} companies get the same resume in their own emails.`;
  els.sendCopy.textContent = `Send ${recipients.length} separate ${recipients.length === 1 ? "email" : "emails"}? ${person.name || person.email} will receive one message addressed only to ${person.email}. ${crowd} ${fileLine} No company is copied on another company’s message.`;
  els.sendCheck.hidden = false;
}

function addProgress(email, ok, error) {
  const item = document.createElement("li");
  item.className = ok ? "sent" : "failed";
  const who = document.createElement("span");
  who.textContent = email;
  const mark = document.createElement("span");
  mark.className = ok ? "ok" : "bad";
  mark.textContent = ok ? "Sent" : (error || "Not sent");
  item.append(who, mark);
  els.progress.append(item);
  item.scrollIntoView({ block: "nearest" });
}

async function sendAll() {
  if (sending) return;
  sending = true;
  els.sendGo.disabled = true;
  els.sendCheck.hidden = true;
  els.progress.replaceChildren();
  els.progressWrap.hidden = false;
  els.progressSummary.textContent = "Connecting to the mailbox…";
  renderStatus();
  try {
    const response = await fetch("/api/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject: els.subject.value, body: els.body.value }),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || "The send did not start.");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const step = await reader.read();
      buffer += decoder.decode(step.value || new Uint8Array(), { stream: !step.done });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.type === "start") {
          els.progressSummary.textContent = `Sending 0 of ${event.total}…`;
        } else if (event.type === "result") {
          addProgress(event.email, event.ok, event.error);
          const done = els.progress.children.length;
          els.progressSummary.textContent = `Sending ${done} of ${recipients.length}…`;
        } else if (event.type === "connect_error") {
          els.progressSummary.textContent = event.error || "Could not connect to the mailbox.";
          toast(els.progressSummary.textContent);
        } else if (event.type === "done") {
          if (event.connectError && !els.progress.children.length) {
            els.progressSummary.textContent = event.connectError;
          } else {
            els.progressSummary.textContent = `${event.sent} sent, ${event.failed} failed.`;
          }
        }
      }
      if (step.done) break;
    }
  } catch (error) {
    els.progressSummary.textContent = error.message;
    toast(error.message);
  } finally {
    sending = false;
    els.sendGo.disabled = false;
    renderStatus();
  }
}

els.addForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await addPeople({ name: els.personName.value, email: els.personEmail.value });
    els.personName.value = "";
    els.personEmail.value = "";
    els.personEmail.focus();
  } catch (error) {
    toast(error.message);
  }
});

els.bulkAdd.addEventListener("click", async () => {
  try {
    await addPeople({ lines: els.bulk.value });
    els.bulk.value = "";
  } catch (error) {
    toast(error.message);
  }
});

els.filter.addEventListener("input", renderPeople);
els.subject.addEventListener("input", scheduleDraft);
els.body.addEventListener("input", scheduleDraft);

els.sample.addEventListener("click", () => {
  if (els.subject.value.trim() || els.body.value.trim()) {
    toast("Clear the subject and message first if you want the sample.");
    return;
  }
  els.subject.value = SAMPLE.subject;
  els.body.value = SAMPLE.body;
  scheduleDraft();
});

els.file.addEventListener("change", () => {
  uploadFile(els.file.files && els.file.files[0]).catch((error) => toast(error.message));
});

["dragover", "dragenter"].forEach((name) => {
  els.filebox.addEventListener(name, (event) => {
    event.preventDefault();
    els.filebox.classList.add("hot");
  });
});
els.filebox.addEventListener("dragleave", () => els.filebox.classList.remove("hot"));
els.filebox.addEventListener("drop", (event) => {
  event.preventDefault();
  els.filebox.classList.remove("hot");
  const file = event.dataTransfer.files && event.dataTransfer.files[0];
  uploadFile(file).catch((error) => toast(error.message));
});

els.fileRemove.addEventListener("click", async () => {
  try {
    await request("/api/attachment", { method: "DELETE" });
    attachment = null;
    render();
  } catch (error) {
    toast(error.message);
  }
});

els.clearList.addEventListener("click", () => {
  els.clearCopy.textContent = `Remove all ${recipients.length} companies from this list? Already-sent mail is not affected.`;
  els.clearCheck.hidden = false;
});
els.clearCancel.addEventListener("click", () => {
  els.clearCheck.hidden = true;
});
els.clearGo.addEventListener("click", async () => {
  try {
    const payload = await request("/api/recipients", { method: "DELETE" });
    recipients = payload.recipients;
    els.clearCheck.hidden = true;
    render();
    toast("The list is clear.");
  } catch (error) {
    toast(error.message);
  }
});

els.saveMail.addEventListener("click", () => {
  saveMailbox().catch((error) => toast(error.message));
});

els.testMail.addEventListener("click", async () => {
  try {
    if (mailboxDirty()) await saveMailbox({ announce: false });
    const payload = await request("/api/test-smtp", {
      method: "POST",
      body: JSON.stringify(mailboxFromForm()),
    });
    toast(payload.message || "Connected.");
  } catch (error) {
    toast(error.message);
  }
});

els.practice.addEventListener("click", async () => {
  els.host.value = "127.0.0.1";
  els.port.value = "1025";
  els.security.value = "none";
  els.user.value = "";
  els.password.value = "";
  if (!els.fromEmail.value.trim()) els.fromEmail.value = "you@example.com";
  if (!els.fromName.value.trim()) els.fromName.value = "Your Name";
  try {
    await saveMailbox({ extra: { clear_password: true }, announce: false });
    toast("Practice inbox selected. In a terminal, run python3 practice_inbox.py, then send.");
  } catch (error) {
    toast(error.message);
  }
});

els.previewOpen.addEventListener("click", () => {
  openPreview().catch((error) => toast(error.message));
});
els.previewClose.addEventListener("click", () => {
  els.preview.hidden = true;
});
els.sendOpen.addEventListener("click", openSendCheck);
els.sendCancel.addEventListener("click", () => {
  els.sendCheck.hidden = true;
});
els.sendGo.addEventListener("click", () => {
  sendAll();
});

request("/api/state")
  .then((state) => {
    recipients = state.recipients || [];
    attachment = state.attachment;
    els.subject.value = (state.draft && state.draft.subject) || "";
    els.body.value = (state.draft && state.draft.body) || "";
    fillMailbox(state.settings || {});
    if (!mailboxReady) els.mailbox.open = true;
    render();
  })
  .catch((error) => {
    els.status.textContent = error.message;
  });
