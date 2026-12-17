#!/usr/bin/env bash
# 在服务器上运行：配置 DuckDNS 免费子域名 + Let's Encrypt 受信任证书（DNS-01 验证）+ nginx 域名 HTTPS
#
# 用法：bash setup-duckdns-https.sh <subdomain> <token> <public-ip>
#   subdomain : DuckDNS 子域名（不含 .duckdns.org），如 minetwin → minetwin.duckdns.org
#   token     : DuckDNS 账号 token（https://www.duckdns.org 登录后页面顶部可见）
#   public-ip : 域名 A 记录指向的公网入口 IP（如 218.11.5.248；不是服务器出口 IP）
#
# 说明：公网只映射了一个端口到内网 80 时（无法映射 443），Let's Encrypt 的 HTTP-01/ALPN-01 均不可用，
#       因此用 DNS-01 验证（DuckDNS 的 TXT 接口），证书与端口映射无关；
#       访问地址为 https://<subdomain>.duckdns.org:<公网端口>/（本机 10028 → 80 → stream 分流 → 8443）。
set -euo pipefail

SUB="${1:?usage: setup-duckdns-https.sh <subdomain> <token> <public-ip>}"
TOKEN="${2:?usage: setup-duckdns-https.sh <subdomain> <token> <public-ip>}"
PUBIP="${3:?usage: setup-duckdns-https.sh <subdomain> <token> <public-ip>}"
DOMAIN="${SUB}.duckdns.org"
DIR=/etc/letsencrypt/duckdns
mkdir -p "$DIR"

echo "== 1) DuckDNS A 记录 → ${PUBIP}"
RESP=$(curl -fsS --max-time 15 "https://www.duckdns.org/update?domains=${SUB}&token=${TOKEN}&ip=${PUBIP}&verbose=true")
echo "$RESP"
echo "$RESP" | grep -q '^OK' || { echo "DuckDNS A 记录更新失败"; exit 1; }

echo "== 2) 写 certbot DNS-01 hooks"
cat > "$DIR/auth.sh" <<EOF
#!/bin/bash
# certbot manual auth hook：写 TXT 记录（DuckDNS 对所有子子域名共享同一 TXT，_acme-challenge.${DOMAIN} 可查到）
curl -fsS --max-time 15 "https://www.duckdns.org/update?domains=${SUB}&token=${TOKEN}&txt=\${CERTBOT_VALIDATION}&verbose=true" >/dev/null
# 轮询等待 DNS 传播（系统解析器 / AliDNS / Cloudflare 任一可见即通过）
for i in \$(seq 1 15); do
  for ns in "" "@223.5.5.5" "@1.1.1.1"; do
    v=\$(dig +short +time=3 +tries=1 TXT "_acme-challenge.${DOMAIN}" \$ns 2>/dev/null | tr -d '"' | grep -F "\${CERTBOT_VALIDATION}" || true)
    if [ -n "\$v" ]; then sleep 3; exit 0; fi
  done
  sleep 3
done
sleep 8
EOF
chmod 700 "$DIR/auth.sh"
cat > "$DIR/cleanup.sh" <<'EOF'
#!/bin/bash
# 不清 TXT：DuckDNS 的 clear=true 会连 A 记录一起清掉，会导致域名解析失效；残留 TXT 不影响使用
exit 0
EOF
chmod 700 "$DIR/cleanup.sh"

echo "== 3) 签发 Let's Encrypt 证书（DNS-01）"
if [ -s "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" ]; then
  echo "证书已存在，跳过签发（续期由 certbot.timer 自动完成）"
else
  certbot certonly --manual --preferred-challenges dns \
    --manual-auth-hook "$DIR/auth.sh" --manual-cleanup-hook "$DIR/cleanup.sh" \
    --cert-name "$DOMAIN" -d "$DOMAIN" \
    --non-interactive --agree-tos --register-unsafely-without-email \
    --keep-until-expiring
fi

echo "== 4) nginx 域名 server block（SNI 命中域名用 LE 证书；IP 直连仍用默认自签名证书）"
cat > /etc/nginx/conf.d/mine-twin-domain.conf <<EOF
# 由 deploy/setup-duckdns-https.sh 生成：DuckDNS 域名 + Let's Encrypt 证书
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    listen 8443 ssl;
    http2 on;
    server_name ${DOMAIN};

    ssl_certificate     /etc/letsencrypt/live/${DOMAIN}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${DOMAIN}/privkey.pem;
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

echo "== 5) 续期后自动 reload nginx"
mkdir -p /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh <<'EOF'
#!/bin/bash
systemctl reload nginx
sleep 1
EOF
chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh

echo "== 6) 本机验证（SNI + 证书链）"
echo | openssl s_client -connect 127.0.0.1:8443 -servername "${DOMAIN}" 2>/dev/null | openssl x509 -noout -subject -issuer -ext subjectAltName -dates || true
curl -sS -o /dev/null -w "local https(8443) http=%{http_code} verify=%{ssl_verify_result}\n" --resolve "${DOMAIN}:8443:127.0.0.1" "https://${DOMAIN}:8443/" || true
curl -sS -o /dev/null -w "public https(:10028) http=%{http_code}\n" --max-time 20 "https://${DOMAIN}:10028/" || true
echo "DONE https://${DOMAIN}:10028/"
