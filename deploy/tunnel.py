"""SSH 本地端口转发：把 127.0.0.1:<local> 转发到服务器 127.0.0.1:<remote>（用于在公网端口未映射时验证站点）

用法：MINE_SSH_PASS=... python deploy/tunnel.py [local_port] [remote_port]
"""
import os
import select
import socket
import sys
import threading
import paramiko

HOST = os.environ["MINE_SSH_HOST"]
PORT = int(os.environ.get("MINE_SSH_PORT", "22"))
USER = os.environ.get("MINE_SSH_USER", "root")
PASS = os.environ["MINE_SSH_PASS"]
LOCAL = int(sys.argv[1]) if len(sys.argv) > 1 else 14173
REMOTE = int(sys.argv[2]) if len(sys.argv) > 2 else 80


def pipe(a, b):
    try:
        while True:
            r, _, _ = select.select([a, b], [], [], 60)
            if not r:
                continue
            for s in r:
                data = s.recv(65536)
                if not data:
                    return
                (b if s is a else a).sendall(data)
    except Exception:
        pass
    finally:
        try:
            a.close()
        except Exception:
            pass
        try:
            b.close()
        except Exception:
            pass


def handle(conn, transport):
    try:
        chan = transport.open_channel("direct-tcpip", ("127.0.0.1", REMOTE), conn.getpeername())
    except Exception as e:
        print("channel open failed", e, flush=True)
        conn.close()
        return
    threading.Thread(target=pipe, args=(conn, chan), daemon=True).start()


def main():
    cli = paramiko.SSHClient()
    cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    cli.connect(HOST, port=PORT, username=USER, password=PASS, timeout=20, banner_timeout=30, auth_timeout=30)
    transport = cli.get_transport()
    srv = socket.socket()
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", LOCAL))
    srv.listen(64)
    print(f"tunnel 127.0.0.1:{LOCAL} -> {HOST} 127.0.0.1:{REMOTE}", flush=True)
    while True:
        conn, _ = srv.accept()
        threading.Thread(target=handle, args=(conn, transport), daemon=True).start()


if __name__ == "__main__":
    main()
