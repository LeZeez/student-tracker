# Student Tracker
[عربي](README-ar.md)

A tracker for managing students progress with global and per-student notes, email sending, and an AI assistant that can do most of the work for you.


https://github.com/user-attachments/assets/70037980-e0c7-4c80-b9a0-7acfda9e0252

## Features
- **The assistant asks first.** It can look things up freely, but it can't add, change, delete or email anything until you approve that exact action. Approve actions one by one or all together.
- **Students:** add, edit, search and delete. Select several to email them, add notes to them or delete them together.
- **Notes:** about one student, or global. Write the same note for several students in one go.
- **Email:** write to one student or many, or let the assistant write it. Everything sent is kept, by time or by student, and can be sent again.
- **Your choice of model:** Google, OpenAI, Anthropic, or anything OpenAI-compatible. Save several and switch between them.
- **Chats you can fix:** edit a message, send it again, or go back to an old chat.
- **Your own prompt:** change the assistant's instructions in settings, and go back to the default any time.
- **English and Arabic:** pick the language in the side panel, or in settings on a phone. In Arabic the whole page turns around, and names, notes and emails in English still read left to right.
- **Privacy mode:** privacy mode covers names, contacts, notes, emails and chats on every screen, for when you show the app to someone.
- **Runs on your computer.** Records are kept in a local file. The assistant sends what it needs to answer you to the model you picked.

## Run it
You need Python 3.11 or newer. Download this project, open a terminal in its folder, then:

**Linux and macOS**
```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python app.py

# if you wanna change the port
# .venv/bin/python app.py --port 5000
```

**Windows**
```powershell
py -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python app.py

# if you wanna change the port
# .venv\Scripts\python app.py --port 5000
```

Open http://127.0.0.1:8000 and create a password. Then, in settings:
1. Add a model and its API key, to use the assistant.
2. Add an email address and its [app password](https://myaccount.google.com/apppasswords), if you want to send email. It's set up for Gmail.

Everything else works without either one.

**Forgot the password?** Run `app.py --reset-password` the same way. Your records are kept.

## Limits
- It has one password, for one teacher. There are no separate accounts.
- It only opens on the computer it runs on, unless you start it with `--lan-listen`. Then phones and other devices on your network can open it at `http://<this computer's IP address>:8000`. Create your password first, and only do this on a network you trust: it uses plain http, so others on the network could read what you send.

## License
[MIT](LICENSE)
