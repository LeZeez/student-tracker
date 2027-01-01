import os
import sys

import uvicorn
import argparse

from internal.db_manager import create_db, get_db_ctxt
from internal.security import DEV


def reset_password():
    create_db()
    with get_db_ctxt() as db:
        db.execute("DELETE FROM login")
        db.execute("DELETE FROM sessions")
    print("Password removed. Open the app to create a new one.")


if __name__ == "__main__":

    if "--reset-password" in sys.argv:
        reset_password()
        exit()

    parser = argparse.ArgumentParser()
    parser.add_argument("--port", default=8000, help="server port")
    parser.add_argument("--lan-listen", action="store_true", help="enable listening and LAN devices access")
    args = parser.parse_args()
    host = "0.0.0.0" if args.lan_listen else "127.0.0.1"
    # protect() in security.py reads this, also in the second process that auto-reload starts
    os.environ["TRACKER_LAN"] = "1" if args.lan_listen else "0"
    uvicorn.run("internal.api:app", host=host, port=int(args.port), reload=DEV)
