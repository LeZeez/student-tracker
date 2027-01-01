import smtplib
import ssl
from email.message import EmailMessage


def connect(config):
    """Log in to the mail server. Port 465 is encrypted from the start, others use STARTTLS."""
    host, port = config["Host"], config["Port"]
    context = ssl.create_default_context()

    if port == 465:
        server = smtplib.SMTP_SSL(host, port, timeout=30, context=context)
    else:
        server = smtplib.SMTP(host, port, timeout=30)

    try:
        if port != 465:
            server.starttls(context=context)
        server.login(config["Email"], config["Password"])
    except BaseException:
        server.close()
        raise

    return server


def send_emails(config, addresses, subject, body):
    """Send a separate email to each address. Returns {address: error}, None means sent."""
    results = {}
    server = connect(config)
    try:
        for address in addresses:
            try:
                msg = EmailMessage()
                msg["From"] = config["Email"]
                msg["To"] = address
                msg["Subject"] = subject
                msg.set_content(body)
                server.send_message(msg)
                results[address] = None
            except (OSError, ValueError) as e:  # SMTPException is an OSError
                results[address] = str(e) or type(e).__name__
    finally:
        server.close()
    return results
