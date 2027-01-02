"""Asks one of Frametop's programs something: frametop-ask.py <socket> <text>. Prints the reply.

Node has no datagram Unix sockets, and Frametop (a desktop for the Steam Frame) listens on those.
"""

import socket
import sys

with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as s:
    s.bind("")  # an address of our own, for the reply
    s.settimeout(5)
    try:
        s.sendto(sys.argv[2].encode(), "\0" + sys.argv[1])
        print(s.recv(1 << 20).decode())
    except OSError as err:
        sys.exit(f"no answer from {sys.argv[1]}: {err}")
