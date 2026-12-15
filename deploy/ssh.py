"""极简 SSH 执行助手（paramiko）：python deploy/ssh.py "<command>"；密码从环境变量 MINE_SSH_PASS 读取"""
import os
import sys
import paramiko

HOST = os.environ["MINE_SSH_HOST"]
PORT = int(os.environ.get("MINE_SSH_PORT", "22"))
USER = os.environ.get("MINE_SSH_USER", "root")
PASS = os.environ["MINE_SSH_PASS"]


def run(cmd: str, timeout: int = 120):
    cli = paramiko.SSHClient()
    cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    cli.connect(HOST, port=PORT, username=USER, password=PASS, timeout=15, banner_timeout=20, auth_timeout=20)
    stdin, stdout, stderr = cli.exec_command(cmd, timeout=timeout)
    out = stdout.read().decode("utf-8", "replace")
    err = stderr.read().decode("utf-8", "replace")
    code = stdout.channel.recv_exit_status()
    cli.close()
    return code, out, err


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "echo hi"
    code, out, err = run(cmd)
    if out:
        print(out, end="")
    if err:
        print("[stderr]", err, end="")
    print(f"\n[exit {code}]")
