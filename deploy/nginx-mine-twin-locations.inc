# MineTwin 站点公共路由（HTTP / HTTPS server 共用）
# 安装位置：/etc/nginx/mine-twin-locations.inc（由 mine-twin.conf 的 server 块 include）

root /var/www/mine-twin;
index index.html;

gzip on;
gzip_comp_level 5;
gzip_min_length 1024;
gzip_types text/plain text/css application/javascript application/json image/svg+xml application/wasm;

# 带 hash 的静态资源：长缓存
location /assets/ {
    try_files $uri =404;
    expires 30d;
    add_header Cache-Control "public, immutable";
}

# 本地影像 / 注记瓦片（天地图 img_w / cia_w，离线部署用）：/dom/{layer}/{z}/{x}/{y}.png
location /dom/ {
    root /var/www/mine-twin;
    try_files $uri =404;
    expires 30d;
    add_header Cache-Control "public";
}

# DEM 高程瓦片（Terrarium PNG）：优先本地瓦片，缺失时回源 S3 并缓存
location /dem/ {
    root /var/www/mine-twin;
    try_files $uri @dem_s3;
    expires 30d;
    add_header Cache-Control "public";
}

location @dem_s3 {
    rewrite ^/dem/(.*)$ /terrarium/$1 break;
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
location = /dem-batch {
    return 404;
}

# 前端路由回退
location / {
    try_files $uri $uri/ /index.html;
}

location = /index.html {
    add_header Cache-Control "no-cache";
}
