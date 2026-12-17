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
  - 80 端口由 stream ssl_preread 分流（TLS → 8443 HTTPS，明文 → 8080 HTTP），
    所以只映射了一个公网端口到内网 80 也能同时用 http:// 与 https://；
    若另外映射了 443，也可直接访问 https://<host>:443。
"""
import os
import paramiko

HOST = os.environ["MINE_SSH_HOST"]
PORT = int(os.environ.get("MINE_SSH_PORT", "22"))
USER = os.environ.get("MINE_SSH_USER", "root")
PASS = os.environ["MINE_SSH_PASS"]
WEB_ROOT = os.environ.get("MINE_WEB_ROOT", "/var/www/mine-twin")
TLS_SAN = os.environ.get("MINE_TLS_SAN", f"IP:{HOST}")
HERE = os.path.dirname(os.path.abspath(__file__))


def exec_cmd(cli, cmd, timeout=300, check=True):
    stdin, stdout, stderr = cli.exec_command(cmd, timeout=300 if timeout is None else timeout)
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
    exec_cmd(cli, f"mkdir -p {WEB_ROOT}/dem {WEB_ROOT}/dom /var/cache/nginx/mine_dem /tmp/minetwin-deploy /etc/nginx/ssl")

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
    sftp.put(os.path.join(HERE, "nginx-mine-twin-stream.conf"), "/tmp/minetwin-deploy/nginx-mine-twin-stream.conf", confirm=True)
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

    # 4) stream 模块（80 端口 HTTP/HTTPS 分流所需）：缺失则安装
    code, out = exec_cmd(
        cli,
        "if [ -f /etc/nginx/modules-enabled/50-mod-stream.conf ] && [ -f /usr/lib/nginx/modules/ngx_stream_module.so ]; then echo 'stream module: present'; "
        "else DEBIAN_FRONTEND=noninteractive apt-get install -y libnginx-mod-stream >/dev/null 2>&1 && echo 'stream module: installed'; fi",
        timeout=240,
        check=False,
    )
    if code != 0:
        print("[warn] libnginx-mod-stream 安装失败，请手动安装后再部署（80 端口分流依赖它）")

    # 5) 自签名证书（仅在不存在时生成；已有证书保留，避免浏览器重复信任）
    cn = TLS_SAN.split(":")[-1]
    tls_cmd = (
        "if [ ! -s /etc/nginx/ssl/mine-twin.crt ] || [ ! -s /etc/nginx/ssl/mine-twin.key ]; then "
        "openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 3650 "
        "-keyout /etc/nginx/ssl/mine-twin.key -out /etc/nginx/ssl/mine-twin.crt "
        f"-subj '/CN={cn}' "
        f"-addext 'subjectAltName={TLS_SAN}' "
        "-addext 'basicConstraints=critical,CA:TRUE' "
        "-addext 'keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign' "
        "-addext 'extendedKeyUsage=serverAuth' >/dev/null 2>&1 && chmod 600 /etc/nginx/ssl/mine-twin.key && echo 'tls cert: generated'; "
        "else echo 'tls cert: exists'; fi"
    )
    exec_cmd(cli, tls_cmd)

    # 6) nginx 配置：主站配置、公共路由、stream 分流；确保 nginx.conf 顶层 include 了 stream 配置
    exec_cmd(
        cli,
        "cp /tmp/minetwin-deploy/nginx-mine-twin.conf /etc/nginx/conf.d/mine-twin.conf"
        " && cp /tmp/minetwin-deploy/nginx-mine-twin-locations.inc /etc/nginx/mine-twin-locations.inc"
        " && cp /tmp/minetwin-deploy/nginx-mine-twin-stream.conf /etc/nginx/mine-twin-stream.conf"
        " && (grep -q 'mine-twin-stream.conf' /etc/nginx/nginx.conf || echo 'include /etc/nginx/mine-twin-stream.conf;' >> /etc/nginx/nginx.conf)"
        " && grep -n 'mine-twin-stream' /etc/nginx/nginx.conf"
        " && (if [ -e /etc/nginx/sites-enabled/default ]; then rm -f /etc/nginx/sites-enabled/default; fi)"
    )

    code, out = exec_cmd(cli, "nginx -t 2>&1", check=False)
    if code != 0:
        raise SystemExit("nginx -t failed")
    exec_cmd(cli, "systemctl enable nginx >/dev/null 2>&1; (systemctl reload nginx || systemctl restart nginx) && sleep 1 && systemctl is-active nginx")

    # 7) 本机自检（HTTP 经 80 端口 stream 分流 → 8080；HTTPS 经 443 与 8443）
    exec_cmd(
        cli,
        "echo '--- http / (via :80 demux):'; curl -s -o /dev/null -w '%{http_code} %{content_type} %{size_download}B\\n' http://127.0.0.1/; "
        "echo '--- http 8080:'; curl -s -o /dev/null -w '%{http_code}\\n' http://127.0.0.1:8080/; "
        "echo '--- https 443:'; curl -sk -o /dev/null -w '%{http_code} %{content_type} %{size_download}B\\n' https://127.0.0.1/; "
        "echo '--- https 8443 (demux target):'; curl -sk -o /dev/null -w '%{http_code}\\n' https://127.0.0.1:8443/; "
        "echo '--- index title:'; curl -s http://127.0.0.1/ | grep -o '<title>[^<]*</title>'; "
        "echo '--- asset (https):'; A=$(curl -sk https://127.0.0.1/ | grep -o '/assets/index-[^\"]*\\.js' | head -1); curl -sk -o /dev/null -w \"$A %{http_code} %{size_download}B\\n\" https://127.0.0.1$A; "
        "echo '--- dem local (https):'; curl -sk -o /dev/null -w '%{http_code} %{content_type} %{size_download}B\\n' https://127.0.0.1/dem/9/409/221.png; "
        "echo '--- dem fallback(s3):'; curl -sk -o /dev/null -w '%{http_code} %{content_type} %{size_download}B %{time_total}s\\n' --max-time 30 https://127.0.0.1/dem/9/400/220.png; "
        "echo '--- dom local img:'; curl -sk -o /dev/null -w '%{http_code} %{content_type} %{size_download}B\\n' https://127.0.0.1/dom/img_w/15/26179/14196.png; "
        "echo '--- dom local label:'; curl -sk -o /dev/null -w '%{http_code} %{content_type} %{size_download}B\\n' https://127.0.0.1/dom/cia_w/15/26179/14196.png; "
        "echo '--- dem-batch:'; curl -s -o /dev/null -w '%{http_code}\\n' http://127.0.0.1/dem-batch; "
        "echo '--- cert:'; openssl x509 -in /etc/nginx/ssl/mine-twin.crt -noout -subject -ext subjectAltName -enddate | tr '\\n' ' '; echo",
        timeout=120,
        check=False,
    )
    cli.close()


if __name__ == "__main__":
    main()
