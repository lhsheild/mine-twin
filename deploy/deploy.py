"""部署 MineTwin 到服务器（paramiko）：上传 dist + 本地 DEM / DOM 瓦片 + nginx 配置并重载

用法（先本地构建与打包；DOM 瓦片可选，有 deploy/dom.tar.gz 就会一起上传）：
  VITE_DEM_BATCH=0 VITE_DOM_BASE=/dom npx vite build   # 离线影像模式（DOM 走本地 /dom/）
  tar -czf deploy/dist.tar.gz -C dist .
  tar -czf deploy/dem.tar.gz -C deploy/dem .
  tar -czf deploy/dom.tar.gz -C deploy/dom .           # 可选：本地影像/注记瓦片
  MINE_SSH_HOST=... MINE_SSH_PORT=... MINE_SSH_PASS=... python deploy/deploy.py
"""
import os
import paramiko

HOST = os.environ["MINE_SSH_HOST"]
PORT = int(os.environ.get("MINE_SSH_PORT", "22"))
USER = os.environ.get("MINE_SSH_USER", "root")
PASS = os.environ["MINE_SSH_PASS"]
WEB_ROOT = os.environ.get("MINE_WEB_ROOT", "/var/www/mine-twin")
HERE = os.path.dirname(os.path.abspath(__file__))


def exec_cmd(cli, cmd, timeout=300, check=True):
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


def main():
    cli = paramiko.SSHClient()
    cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    cli.connect(HOST, port=PORT, username=USER, password=PASS, timeout=20, banner_timeout=30, auth_timeout=30)
    print("connected", HOST, PORT)

    # 1) 目录
    exec_cmd(cli, f"mkdir -p {WEB_ROOT}/dem {WEB_ROOT}/dom /var/cache/nginx/mine_dem /tmp/minetwin-deploy")

    # 2) 上传（dist 必需；dem / dom 瓦片包可选，存在才上传并解包，否则保留服务器上已有的）
    sftp = cli.open_sftp()
    dist_tar = os.path.join(HERE, "dist.tar.gz")
    if not os.path.exists(dist_tar):
        raise SystemExit(f"missing {dist_tar}")
    print("upload dist.tar.gz", f"{os.path.getsize(dist_tar)/1024/1024:.1f} MB")
    sftp.put(dist_tar, "/tmp/minetwin-deploy/dist.tar.gz", confirm=True)
    has_dem = os.path.exists(os.path.join(HERE, "dem.tar.gz"))
    if has_dem:
        print("upload dem.tar.gz", f"{os.path.getsize(os.path.join(HERE, 'dem.tar.gz'))/1024/1024:.1f} MB")
        sftp.put(os.path.join(HERE, "dem.tar.gz"), "/tmp/minetwin-deploy/dem.tar.gz", confirm=True)
    dom_tar = os.path.join(HERE, "dom.tar.gz")
    has_dom = os.path.exists(dom_tar)
    if has_dom:
        print("upload dom.tar.gz", f"{os.path.getsize(dom_tar)/1024/1024:.1f} MB")
        sftp.put(dom_tar, "/tmp/minetwin-deploy/dom.tar.gz", confirm=True)
    sftp.put(os.path.join(HERE, "nginx-mine-twin.conf"), "/tmp/minetwin-deploy/nginx-mine-twin.conf", confirm=True)
    sftp.close()

    # 3) 清空旧静态文件（保留 dem / dom 目录）+ 解包
    cmd = (
        f"find {WEB_ROOT} -mindepth 1 -maxdepth 1 ! -name dem ! -name dom -exec rm -rf {{}} +; "
        f"tar -xzf /tmp/minetwin-deploy/dist.tar.gz -C {WEB_ROOT}"
    )
    if has_dem:
        cmd += f" && tar -xzf /tmp/minetwin-deploy/dem.tar.gz -C {WEB_ROOT}/dem"
    if has_dom:
        cmd += f" && tar -xzf /tmp/minetwin-deploy/dom.tar.gz -C {WEB_ROOT}/dom"
    cmd += (
        f" && ls {WEB_ROOT} && echo -n 'dem png: ' && find {WEB_ROOT}/dem -name '*.png' | wc -l"
        f" && echo -n 'dom png: ' && find {WEB_ROOT}/dom -name '*.png' | wc -l"
    )
    exec_cmd(cli, cmd)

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
        "echo '--- dom local img:'; curl -s -o /dev/null -w '%{http_code} %{content_type} %{size_download}B\\n' http://127.0.0.1/dom/img_w/15/26179/14196.png; "
        "echo '--- dom local label:'; curl -s -o /dev/null -w '%{http_code} %{content_type} %{size_download}B\\n' http://127.0.0.1/dom/cia_w/15/26179/14196.png; "
        "echo '--- dem-batch:'; curl -s -o /dev/null -w '%{http_code}\\n' http://127.0.0.1/dem-batch",
        timeout=120,
        check=False,
    )
    cli.close()


if __name__ == "__main__":
    main()
