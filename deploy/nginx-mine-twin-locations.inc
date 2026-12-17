# MineTwin 站点公共路由（HTTP / HTTPS server 共用）
# 安装位置：/etc/nginx/mine-twin-locations.inc（由 mine-twin.conf 的 server 块 include）

root /var/www/mine-twin;
index index.html;

# 基础安全响应头（server 级；下方带 add_header 的 location 必须重复，否则 nginx 不继承）
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "SAMEORIGIN" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;

gzip on;
gzip_comp_level 5;
gzip_min_length 1024;
gzip_types text/plain text/css application/javascript application/json image/svg+xml application/wasm;

# 带 hash 的静态资源：一年长缓存；add_header 会覆盖 server 级头，需重复安全头/HSTS
location /assets/ {
    try_files $uri =404;
    add_header Cache-Control "public, max-age=31536000, immutable" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
    add_header Strict-Transport-Security "max-age=31536000" always;
}

# 本地影像 / 注记瓦片（天地图 img_w / cia_w，离线部署用）：/dom/{layer}/{z}/{x}/{y}.png
location /dom/ {
    root /var/www/mine-twin;
    try_files $uri =404;
    expires 30d;
}

# 本地 DEM 高程瓦片（Terrarium PNG）：严格校验路径，缺失时回源 S3 并缓存
# 注意：正则里有 {} 必须加引号，否则 nginx 把 { 当块开始，报 unknown directive
location ~ "^/dem/\d{1,2}/\d{1,7}/\d{1,7}\.png$" {
    root /var/www/mine-twin;
    try_files $uri @dem_s3;
    expires 30d;
}

# 其余 /dem/ 路径直接 404，避免任意路径触发 S3 回源/缓存
location /dem/ {
    return 404;
}

location @dem_s3 {
    limit_req zone=mine_dem_req burst=30 nodelay;
    rewrite ^/dem/([^/]+/[^/]+/[^/]+\.png)$ /terrarium/$1 break;
    proxy_pass https://elevation-tiles-prod.s3.amazonaws.com;
    proxy_ssl_server_name on;
    proxy_set_header Host elevation-tiles-prod.s3.amazonaws.com;
    proxy_connect_timeout 8s;
    proxy_read_timeout 25s;
    proxy_cache mine_dem;
    proxy_cache_valid 200 60d;
    proxy_cache_valid 404 1m;
    proxy_cache_lock on;
    proxy_cache_use_stale error timeout updating;
}

# 静态部署没有批量接口（前端已按 VITE_DEM_BATCH=0 构建，不会请求它）
location ^~ /dem-batch {
    return 404;
}

# 前端路由回退
location / {
    try_files $uri $uri/ /index.html;
}

location = /index.html {
    expires -1;
}
