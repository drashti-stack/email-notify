# Resume Send

A React and Node.js desk that sends one resume to many companies. Each company gets its own email, with only that company’s address in To. Cc and Bcc stay empty.

`{{company}}` and `{{email}}` are filled in on the server for that company only. The company list stays in the browser. The resume file stays in the tab until you refresh it.

## Technology

- React and Vite for the interface
- Node.js serverless functions in `api/` for sending
- Nodemailer for the mailbox connection
- Vercel hosts both the page and the functions

## Run locally

```bash
npm install
npm run dev
```

Open http://127.0.0.1:5180

To send from this computer, copy `.env.example` to `.env` and fill in the mailbox. Restart `npm run dev` after changing `.env`. You can also type the mailbox into the page for that visit. The password is not stored in the browser.

Gmail: `smtp.gmail.com`, port `587`, STARTTLS, and an app password when the account asks for one.

## Deploy on Vercel

1. Push this project to Git, or run `npx vercel` in this folder.
2. In the Vercel project settings, add:

| Name | Purpose |
| --- | --- |
| `SMTP_HOST` | `smtp.gmail.com` or `smtp.office365.com` |
| `SMTP_PORT` | `587` |
| `SMTP_SECURITY` | `starttls` |
| `SMTP_USER` | Mailbox username |
| `SMTP_PASSWORD` | Mailbox or app password |
| `SMTP_FROM` | Address companies should see |
| `SMTP_FROM_NAME` | Your name |
| `ACCESS_CODE` | A private code you type in the page before sending |

`ACCESS_CODE` is required on Vercel. Without it, the site refuses to send, so a stranger who opens the URL cannot use your mailbox.

3. Deploy. Vercel builds the React app with `npm run build` and serves `api/send.js` and `api/status.js` as Node functions.

The resume file must be 3 MB or smaller because Vercel limits the size of a function request. The page sends companies in small batches so a single function call stays short.

## Tests

```bash
npm test
```
# email-notify
