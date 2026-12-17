#!/usr/bin/env bash
# 在服务器上运行：配置 dynv6 免费子域名 + Let's Encrypt 受信任证书（DNS-01 验证）+ nginx 域名 HTTPS
#
# 推荐用法（token 走环境变量或交互输入，避免出现在 shell 历史与 ps 命令行中）：
#   DYNV6_TOKEN=... PUBLIC_IP=203.0.113.10 bash setup-dynv6-https.sh <zone>
# 兼容旧用法：bash setup-dynv6-https.sh <zone> <token> <public-ip>
#   zone      : dynv6 子域名（完整写法），如 lhmine.dynv6.net
#   token     : dynv6 的 HTTP Token（zone 页面 / 账号里可见；API v2 用 Bearer 鉴权）
#   public-ip : 域名 A 记录指向的公网入口 IP（如 203.0.113.10；不是服务器出口 IP）
#
# 说明：公网只映射了一个端口到内网 80（无法映射 443），Let's Encrypt 的 HTTP-01/ALPN-01 均不可用，
#       因此用 DNS-01 验证（dynv6 API v2 写/删 TXT 记录），证书与端口映射无关；
#       访问地址为 https://<zone>:<公网端口>/（本机 10028 → 80，nginx 在 80 直接终止 TLS）。
set -euo pipefail
umask 077

usage() {
  cat >&2 <<'EOF'
usage: setup-dynv6-https.sh <zone> [token] <public-ip>
  token 可通过环境变量 DYNV6_TOKEN 或交互输入提供（推荐，避免落入 shell 历史/进程列表）
  public-ip 可通过环境变量 PUBLIC_IP 提供
EOF
}

ZONE="${1:-${DYNV6_ZONE:-}}"
TOKEN="${2:-${DYNV6_TOKEN:-}}"
PUBIP="${3:-${PUBLIC_IP:-}}"
if [ -z "$ZONE" ] || [ -z "$PUBIP" ]; then
  usage
  exit 1
fi
if [ -z "$TOKEN" ]; then
  if [ -t 0 ]; then
    read -rsp "dynv6 token: " TOKEN
    echo
  else
    echo "缺少 token：请设置 DYNV6_TOKEN 或使用交互终端" >&2
    exit 1
  fi
fi

[[ "$ZONE" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ && "$ZONE" == *.* ]] || { echo "invalid dynv6 zone: $ZONE" >&2; exit 1; }
[[ "$TOKEN" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "invalid dynv6 token" >&2; exit 1; }
[[ "$PUBIP" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || { echo "invalid IPv4 public-ip: $PUBIP" >&2; exit 1; }
IFS=. read -r o1 o2 o3 o4 <<< "$PUBIP"
for o in "$o1" "$o2" "$o3" "$o4"; do
  ((10#$o <= 255)) || { echo "invalid IPv4 public-ip: $PUBIP" >&2; exit 1; }
done

for cmd in curl dig openssl certbot nginx systemctl python3; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "缺少依赖命令: $cmd" >&2; exit 1; }
done

DIR=/etc/letsencrypt/dynv6
API="https://dynv6.com/api/v2"
mkdir -p "$DIR"
chmod 700 "$DIR"
printf '%s' "$TOKEN" > "$DIR/token"
chmod 600 "$DIR/token"

echo "== 1) dynv6 A 记录 → ${PUBIP}"
RESP=$(curl -fsS --max-time 15 -K - <<CURL
url = "https://dynv6.com/api/update?zone=${ZONE}&token=${TOKEN}&ipv4=${PUBIP}"
CURL
)
echo "$RESP"
echo "$RESP" | grep -qiE '^(addresses updated|addresses unchanged|no change)' || { echo "dynv6 A 记录更新失败"; exit 1; }

echo "== 2) 查询 zone id"
ZONE_ID=$(python3 - "$API" "$ZONE" "$DIR/token" <<'PY'
import json, sys, urllib.parse, urllib.request
api, zone, token_file = sys.argv[1], sys.argv[2], sys.argv[3]
token = open(token_file, encoding="utf-8").read().strip()
url = f"{api}/zones?{urllib.parse.urlencode({'name': zone})}"
req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
with urllib.request.urlopen(req, timeout=15) as r:
    data = json.load(r)
print(data[0]["id"] if isinstance(data, list) and data else "")
PY
)
[ -n "$ZONE_ID" ] || { echo "无法获取 zone id（检查 token / zone）"; exit 1; }
echo "zone id = ${ZONE_ID}"

# 写入 hooks 读取的非敏感配置（token 单独放 600 权限文件）
python3 - "$DIR/config.json" "$API" "$ZONE" "$ZONE_ID" <<'PY'
import json, sys
path, api, zone, zone_id = sys.argv[1:5]
with open(path, "w", encoding="utf-8") as f:
    json.dump({"api": api, "zone": zone, "zone_id": zone_id}, f)
PY
chmod 600 "$DIR/config.json"

echo "== 3) 写 certbot DNS-01 hooks"
cat > "$DIR/auth.sh" <<'EOF'
#!/bin/bash
# certbot manual auth hook：用 dynv6 API v2 写 _acme-challenge TXT 记录，并轮询等待传播
set -euo pipefail
DIR=/etc/letsencrypt/dynv6
TOKEN="$(cat "$DIR/token")"
export DIR TOKEN
export CERTBOT_VALIDATION
python3 - <<'PY'
import json, os, pathlib, urllib.request
d = pathlib.Path(os.environ["DIR"])
val = os.environ["CERTBOT_VALIDATION"]
cfg = json.loads((d / "config.json").read_text(encoding="utf-8"))
token = (d / "token").read_text(encoding="utf-8").strip()
body = json.dumps({"name": "_acme-challenge", "type": "TXT", "data": val, "ttl": 60}).encode()
req = urllib.request.Request(
    f"{cfg['api']}/zones/{cfg['zone_id']}/records",
    data=body,
    headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    method="POST",
)
with urllib.request.urlopen(req, timeout=15) as r:
    rec = json.load(r)
rid = rec.get("id")
if not rid:
    raise SystemExit("dynv6 TXT 创建失败")
# 每次挑战独立记录文件，避免并发续期互相覆盖
(d / f"last_record_id.{val}").write_text(str(rid), encoding="utf-8")
PY
NAME="_acme-challenge"
ZONE="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["zone"])' "$DIR/config.json")"
for i in $(seq 1 20); do
  for ns in "" "@223.5.5.5" "@1.1.1.1"; do
    v=$(dig +short +time=3 +tries=1 TXT "${NAME}.${ZONE}" $ns 2>/dev/null | tr -d '"' | grep -F "${CERTBOT_VALIDATION}" || true)
    if [ -n "$v" ]; then sleep 2; exit 0; fi
  done
  sleep 3
done
echo "dynv6 TXT 传播超时: ${NAME}.${ZONE}" >&2
exit 1
EOF
chmod 700 "$DIR/auth.sh"
cat > "$DIR/cleanup.sh" <<'EOF'
#!/bin/bash
# 删除本次创建的 TXT 记录（每个挑战独立记录 id 文件，兼容并发续期）
set -euo pipefail
DIR=/etc/letsencrypt/dynv6
export DIR
export CERTBOT_VALIDATION
python3 - <<'PY'
import json, os, pathlib, sys, urllib.request
d = pathlib.Path(os.environ["DIR"])
val = os.environ.get("CERTBOT_VALIDATION", "")
idfile = d / f"last_record_id.{val}"
if not val or not idfile.exists():
    raise SystemExit(0)
cfg = json.loads((d / "config.json").read_text(encoding="utf-8"))
token = (d / "token").read_text(encoding="utf-8").strip()
rid = idfile.read_text(encoding="utf-8").strip()
if rid:
    req = urllib.request.Request(
        f"{cfg['api']}/zones/{cfg['zone_id']}/records/{rid}",
        headers={"Authorization": f"Bearer {token}"},
        method="DELETE",
    )
    try:
        with urllib.request.urlopen(req, timeout=15):
            pass
    except Exception as e:
        print(f"dynv6 cleanup warn: {e}", file=sys.stderr)
idfile.unlink(missing_ok=True)
PY
exit 0
EOF
chmod 700 "$DIR/cleanup.sh"

echo "== 4) 签发 Let's Encrypt 证书（DNS-01）"
if [ -s "/etc/letsencrypt/live/${ZONE}/fullchain.pem" ]; then
  echo "证书已存在，跳过签发（续期由 certbot.timer 自动完成）"
else
  certbot certonly --manual --preferred-challenges dns \
    --manual-auth-hook "$DIR/auth.sh" --manual-cleanup-hook "$DIR/cleanup.sh" \
    --cert-name "$ZONE" -d "$ZONE" \
    --non-interactive --agree-tos --register-unsafely-without-email \
    --keep-until-expiring
fi

echo "== 5) nginx 域名 server block（SNI 命中域名用 LE 证书；IP 直连仍用默认自签名证书）"
cat > /etc/nginx/conf.d/mine-twin-domain.conf <<EOF
# 由 deploy/setup-dynv6-https.sh 生成：dynv6 域名 + Let's Encrypt 证书
server {
    listen 80 ssl;
    listen [::]:80 ssl;
    listen 443 ssl;
    listen [::]:443 ssl;
    listen 8443 ssl;
    http2 on;
    server_name ${ZONE};

    add_header Strict-Transport-Security "max-age=31536000" always;
    ssl_certificate     /etc/letsencrypt/live/${ZONE}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${ZONE}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:mine_tls:10m;
    ssl_session_timeout 1d;
    ssl_session_tickets off;

    include /etc/nginx/mine-twin-locations.inc;
}
EOF
nginx -t
systemctl reload nginx
sleep 1

echo "== 6) 续期后自动 reload nginx"
mkdir -p /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh <<'EOF'
#!/bin/bash
systemctl reload nginx
EOF
chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh

echo "== 7) 本机验证（SNI + 证书链）"
echo | openssl s_client -connect 127.0.0.1:80 -servername "${ZONE}" 2>/dev/null | openssl x509 -noout -subject -issuer -ext subjectAltName -dates || true
curl -sS -o /dev/null -w "local https(:80) http=%{http_code} verify=%{ssl_verify_result}\n" --resolve "${ZONE}:80:127.0.0.1" "https://${ZONE}:80/" || true
curl -sS -o /dev/null -w "local https(:8443) http=%{http_code} verify=%{ssl_verify_result}\n" --resolve "${ZONE}:8443:127.0.0.1" "https://${ZONE}:8443/" || true
echo "DONE https://${ZONE}:<公网端口>/"
