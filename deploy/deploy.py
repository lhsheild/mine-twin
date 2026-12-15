"""部署 MineTwin 到服务器（paramiko）：上传 dist + 本地 DEM 瓦片 + nginx 配置并重载

用法（先本地构建与打包）：
  VITE_DEM_BATCH=0 npx vite build
  tar -czf deploy/dist.tar.gz -C dist .
  tar -czf deploy/dem.tar.gz -C deploy/dem .
  MINE_SSH_PASS=... python deploy/deploy.py
"""
import os
import posixpath
import sys
import time
import paramiko

HOST = os.environ["MINE_SSH_HOST"]
PORT = int(os.environ.get("MINE_SSH_PORT", "22"))
USER = os.environ.get("MINE_SSH_USER", "root")
PASS = os.environ["MINE_SSH_PASS"]
WEB_ROOT = os.environ.get("MINE_WEB_ROOT", "/var/www/mine-twin")
HERE = os.path.dirname(os.path.abspath(__file__))


def exec_cmd(cli, cmd, timeout=180, check=True):
    stdin, stdout, stderr = cli.exec_command(cmd, timeout=timeout)
    out = stdout.read().decode("utf-8", "replace")
    err = stderr.read().decode("utf-8", "replace")
    code = stdout.channel.recv_exit_status()
    if out.strip():
        print(out.rstrip())
    if err.strip():
        print("[stderr]", err.rstrip())
    if check and code != 0:
        raise SystemExit(f"remote command failed ({code}): {cmd}")
    return code, out


def sftp_put(sftp, local, remote):
    sftp.put(local, remote, callback=None, confirm=True)


def main():
    cli = paramiko.SSHClient()
    cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    cli.connect(HOST, port=PORT, username=USER, password=PASS, timeout=20, banner_timeout=30, auth_timeout=30)
    print("connected", HOST, PORT)

    # 1) 目录
    exec_cmd(cli, f"mkdir -p {WEB_ROOT}/dem /var/cache/nginx/mine_dem /tmp/minetwin-deploy")

    # 2) 上传并解包
    sftp = cli.open_sftp()
    for name in ("dist.tar.gz", "dem.tar.gz"):
        local = os.path.join(HERE, name)
        if not os.path.exists(local):
            raise SystemExit(f"missing {local}")
        remote = f"/tmp/minetwin-deploy/{name}"
        print("upload", name, f"{os.path.getsize(local)/1024/1024:.1f} MB")
        sftp_put(sftp, local, remote)
    conf_local = os.path.join(HERE, "nginx-mine-twin.conf")
    sftp_put(sftp, conf_local, "/tmp/minetwin-deploy/nginx-mine-twin.conf")
    sftp.close()

    # 3) 清空旧静态文件（保留 dem 目录，避免重复上传瓦片）+ 解包
    exec_cmd(cli, f"find {WEB_ROOT} -mindepth 1 -maxdepth 1 ! -name dem -exec rm -rf {{}} +; tar -xzf /tmp/minetwin-deploy/dist.tar.gz -C {WEB_ROOT} && tar -xzf /tmp/minetwin-deploy/dem.tar.gz -C {WEB_ROOT}/dem && ls {WEB_ROOT} && find {WEB_ROOT}/dem -name '*.png' | wc -l")

    # 4) nginx 配置：禁用 Ubuntu 默认站点（同样监听 80 default_server）
    exec_cmd(cli, "if [ -e /etc/nginx/sites-enabled/default ]; then rm -f /etc/nginx/sites-enabled/default; fi; cp /tmp/minetwin-deploy/nginx-mine-twin.conf /etc/nginx/conf.d/mine-twin.conf")
    code, out = exec_cmd(cli, "nginx -t 2>&1", check=False)
    if code != 0:
        raise SystemExit("nginx -t failed")
    exec_cmd(cli, "systemctl enable nginx >/dev/null 2>&1; (systemctl reload nginx || systemctl restart nginx) && sleep 1 && systemctl is-active nginx")

    # 5) 本机自检
    exec_cmd(
        cli,
        "echo '--- / :'; curl -s -o /dev/null -w '%{http_code} %{content_type} %{size_download}B\\n' http://127.0.0.1/; "
        "echo '--- index title:'; curl -s http://127.0.0.1/ | grep -o '<title>[^<]*</title>'; "
        "echo '--- asset:'; A=$(curl -s http://127.0.0.1/ | grep -o '/assets/index-[^\"]*\\.js' | head -1); curl -s -o /dev/null -w \"$A %{http_code} %{size_download}B\\n\" http://127.0.0.1$A; "
        "echo '--- dem local:'; curl -s -o /dev/null -w '%{http_code} %{content_type} %{size_download}B\\n' http://127.0.0.1/dem/9/409/221.png; "
        "echo '--- dem fallback(s3):'; curl -s -o /dev/null -w '%{http_code} %{content_type} %{size_download}B %{time_total}s\\n' --max-time 30 http://127.0.0.1/dem/9/400/220.png; "
        "echo '--- dem-batch:'; curl -s -o /dev/null -w '%{http_code}\\n' http://127.0.0.1/dem-batch",
        timeout=120,
        check=False,
    )
    cli.close()


if __name__ == "__main__":
    main()
