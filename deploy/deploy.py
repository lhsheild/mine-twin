"""部署 MineTwin 到服务器（paramiko）：上传 dist + 本地 DEM / DOM 瓦片 + nginx 配置（含 HTTPS）并重载

用法（先本地构建与打包；DOM 瓦片可选，有 deploy/dom.tar.gz 就会一起上传）：
  VITE_DEM_BATCH=0 VITE_DOM_BASE=/dom npx vite build   # 离线影像模式（DOM 走本地 /dom/）
  tar -czf deploy/dist.tar.gz -C dist .
  tar -czf deploy/dem.tar.gz -C deploy/dem .
  tar -czf deploy/dom.tar.gz -C deploy/dom .           # 可选：本地影像/注记瓦片
  MINE_SSH_HOST=... MINE_SSH_PORT=... MINE_SSH_PASS=... python deploy/deploy.py

HTTPS：
  - 首次部署时在服务器上自动生成自签名证书 /etc/nginx/ssl/mine-twin.{crt,key}
    （SAN = IP:<MINE_SSH_HOST>，可用 MINE_TLS_SAN 覆盖，如 "DNS:mine.example.com,IP:1.2.3.4"）；
    已有证书不覆盖；换成受信任证书时把文件放到这两个路径后 reload 即可。
  - nginx 直接在 80 端口终止 TLS（公网端口映射到内网 80 时，https://<host>:<公网端口>/ 即可访问）；
    若另外映射了 443，也可直接访问 https://<host>:443。明文 HTTP 仅保留本机 8080。
"""
import os
import posixpath
import re
import shlex
import paramiko

HOST = os.environ["MINE_SSH_HOST"]
PORT = int(os.environ.get("MINE_SSH_PORT", "22"))
USER = os.environ.get("MINE_SSH_USER", "root")
PASS = os.environ["MINE_SSH_PASS"]
TLS_SAN = os.environ.get("MINE_TLS_SAN", f"IP:{HOST}")
HERE = os.path.dirname(os.path.abspath(__file__))


def _validate_web_root(raw: str) -> str:
    """站点根目录只允许绝对 POSIX 路径，且限制字符集，避免 shell 注入/误删根目录。"""
    p = posixpath.normpath(raw.strip())
    parts = [x for x in p.split("/") if x]
    if not p.startswith("/") or p == "/" or not parts:
        raise SystemExit(f"invalid MINE_WEB_ROOT: {raw!r}")
    if any(x in (".", "..") for x in parts) or not re.fullmatch(r"/[A-Za-z0-9._/-]+", p):
        raise SystemExit(f"invalid MINE_WEB_ROOT: {raw!r}")
    return p


def _validate_tls_san(raw: str) -> str:
    """TLS SAN 仅允许 DNS:/IP: 列表及常见字符，避免注入 openssl 配置/命令行。"""
    s = raw.strip()
    if not s or not re.fullmatch(r"[A-Za-z0-9:.,*\- ]+", s):
        raise SystemExit(f"invalid MINE_TLS_SAN: {raw!r}")
    return s


WEB_ROOT = _validate_web_root(os.environ.get("MINE_WEB_ROOT", "/var/www/mine-twin"))
TLS_SAN = _validate_tls_san(TLS_SAN)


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

    q_root = shlex.quote(WEB_ROOT)
    q_dem = shlex.quote(f"{WEB_ROOT}/dem")
    q_dom = shlex.quote(f"{WEB_ROOT}/dom")

    # 1) 目录
    exec_cmd(
        cli,
        f"mkdir -p {q_dem} {q_dom} /var/cache/nginx/mine_dem /tmp/minetwin-deploy /etc/nginx/ssl",
    )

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
    sftp.put(os.path.join(HERE, "nginx-mine-twin-locations.inc"), "/tmp/minetwin-deploy/nginx-mine-twin-locations.inc", confirm=True)
    sftp.close()

    # 3) 清空旧静态文件（保留 dem / dom 目录）+ 解包
    cmd = (
        f"find {q_root} -mindepth 1 -maxdepth 1 ! -name dem ! -name dom -exec rm -rf {{}} +; "
        f"tar -xzf /tmp/minetwin-deploy/dist.tar.gz -C {q_root}"
    )
    if has_dem:
        cmd += f" && tar -xzf /tmp/minetwin-deploy/dem.tar.gz -C {q_dem}"
    if has_dom:
        cmd += f" && tar -xzf /tmp/minetwin-deploy/dom.tar.gz -C {q_dom}"
    cmd += (
        f" && ls {q_root} && echo -n 'dem png: ' && find {q_dem} -name '*.png' | wc -l"
        f" && echo -n 'dom png: ' && find {q_dom} -name '*.png' | wc -l"
    )
    exec_cmd(cli, cmd)

    # 4) 自签名证书（仅在不存在时生成；已有证书保留，避免浏览器重复信任）
    cn = TLS_SAN.split(":")[-1]
    q_cn = shlex.quote(f"/CN={cn}")
    q_san = shlex.quote(f"subjectAltName={TLS_SAN}")
    tls_cmd = (
        "if [ ! -s /etc/nginx/ssl/mine-twin.crt ] || [ ! -s /etc/nginx/ssl/mine-twin.key ]; then "
        "umask 077 && openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 3650 "
        "-keyout /etc/nginx/ssl/mine-twin.key -out /etc/nginx/ssl/mine-twin.crt "
        f"-subj {q_cn} "
        f"-addext {q_san} "
        "-addext 'basicConstraints=critical,CA:TRUE' "
        "-addext 'keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign' "
        "-addext 'extendedKeyUsage=serverAuth' >/dev/null 2>&1 && chmod 600 /etc/nginx/ssl/mine-twin.key && echo 'tls cert: generated'; "
        "else echo 'tls cert: exists'; fi"
    )
    exec_cmd(cli, tls_cmd)

    # 5) nginx 配置：主站配置、公共路由；移除旧的 80 端口 stream 分流 include（如存在）
    exec_cmd(
        cli,
        "cp /tmp/minetwin-deploy/nginx-mine-twin.conf /etc/nginx/conf.d/mine-twin.conf"
        " && cp /tmp/minetwin-deploy/nginx-mine-twin-locations.inc /etc/nginx/mine-twin-locations.inc"
        " && (sed -i '/mine-twin-stream.conf/d' /etc/nginx/nginx.conf; rm -f /etc/nginx/mine-twin-stream.conf)"
        " && (if [ -e /etc/nginx/sites-enabled/default ]; then rm -f /etc/nginx/sites-enabled/default; fi)"
    )

    code, out = exec_cmd(cli, "nginx -t 2>&1", check=False)
    if code != 0:
        raise SystemExit("nginx -t failed")
    exec_cmd(cli, "systemctl enable nginx >/dev/null 2>&1; (systemctl reload nginx || systemctl restart nginx) && sleep 1 && systemctl is-active nginx")

    # 7) 本机自检（80 端口直接 HTTPS；8080 明文仅本机；443 备用）
    exec_cmd(
        cli,
        "echo '--- https :80 (public mapping target):'; curl -sk -o /dev/null -w '%{http_code} %{content_type} %{size_download}B\\n' https://127.0.0.1/; "
        "echo '--- https :443:'; curl -sk -o /dev/null -w '%{http_code} %{content_type} %{size_download}B\\n' https://127.0.0.1:443/; "
        "echo '--- http :8080 (local only):'; curl -s -o /dev/null -w '%{http_code}\\n' http://127.0.0.1:8080/; "
        "echo '--- index title:'; curl -sk https://127.0.0.1/ | grep -o '<title>[^<]*</title>'; "
        "echo '--- asset (https):'; A=$(curl -sk https://127.0.0.1/ | grep -o '/assets/index-[^\"]*\\.js' | head -1); curl -sk -o /dev/null -w \"$A %{http_code} %{size_download}B\\n\" https://127.0.0.1$A; "
        "echo '--- dem local (https):'; curl -sk -o /dev/null -w '%{http_code} %{content_type} %{size_download}B\\n' https://127.0.0.1/dem/9/409/221.png; "
        "echo '--- dem fallback(s3):'; curl -sk -o /dev/null -w '%{http_code} %{content_type} %{size_download}B %{time_total}s\\n' --max-time 30 https://127.0.0.1/dem/9/400/220.png; "
        "echo '--- dom local img:'; curl -sk -o /dev/null -w '%{http_code} %{content_type} %{size_download}B\\n' https://127.0.0.1/dom/img_w/15/26179/14196.png; "
        "echo '--- dom local label:'; curl -sk -o /dev/null -w '%{http_code} %{content_type} %{size_download}B\\n' https://127.0.0.1/dom/cia_w/15/26179/14196.png; "
        "echo '--- dem-batch:'; curl -sk -o /dev/null -w '%{http_code}\\n' https://127.0.0.1/dem-batch; "
        "echo '--- cert:'; openssl x509 -in /etc/nginx/ssl/mine-twin.crt -noout -subject -ext subjectAltName -enddate | tr '\\n' ' '; echo",
        timeout=120,
        check=False,
    )
    cli.close()


if __name__ == "__main__":
    main()
