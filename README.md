# Sale Notify

Send one sale notice to many people so each person only sees their own address.

Write the subject, the message, and one attachment. Add each email yourself. Sale Notify then sends a **separate email per person**:

- To contains only that person
- Cc and Bcc are left empty
- the same words and the same file go on every copy
- `{{name}}` and `{{email}}` are filled in for that person only

The recipient list, the attachment, and the mailbox password stay in the `data/` folder on this computer. That folder is not part of the git history.

## Run

```bash
python3 app.py
```

Open http://127.0.0.1:8787

The page only listens on this computer.

## Try it without emailing anyone

In a second terminal:

```bash
python3 practice_inbox.py
```

On the page, open **Outgoing mailbox** and choose **Use practice inbox**, then send. The terminal prints each private copy, and the files are saved in `data/practice-inbox/`.

## Use a real mailbox

Save the outgoing mailbox first. Common settings:

- Gmail: server `smtp.gmail.com`, port `587`, STARTTLS. Use an app password when the account asks for one.
- Outlook / Microsoft 365: server `smtp.office365.com`, port `587`, STARTTLS.

Providers limit how many messages one account can send. A notice to the people who should receive it is the intended use.

Copy `.env.example` to `.env` if you would rather keep the password out of the page. Values in the environment override the mailbox saved in the app.

## Tests

```bash
python3 -m unittest discover -s tests
```
