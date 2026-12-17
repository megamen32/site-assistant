server {
    listen 80;
    listen [::]:80;
    server_name site-assistant.bezrabotnyi.com;
    location ^~ /.well-known/acme-challenge/ { root /var/www/letsencrypt; try_files $uri =404; }
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 127.0.0.1:8444 ssl;
    server_name site-assistant.bezrabotnyi.com;
    ssl_certificate /etc/letsencrypt/live/site-assistant.bezrabotnyi.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/site-assistant.bezrabotnyi.com/privkey.pem;
    client_max_body_size 64k;
    location ~ ^/admin/ {
        proxy_pass http://127.0.0.1:37878;
        proxy_set_header Host $host;
        proxy_set_header Cookie "sa_session=$cookie_sa_session";
    }
    location ~ ^/v1/[a-zA-Z0-9_-]+/voice$ {
        client_max_body_size 1m;
        proxy_pass http://127.0.0.1:37878;
        proxy_set_header Host $host;
        proxy_set_header Cookie "";
        proxy_read_timeout 80s;
    }
    location ~ ^/v1/[a-zA-Z0-9_-]+/chat/completions$ {
        client_max_body_size 4m;
        proxy_pass http://127.0.0.1:37878;
        proxy_set_header Host $host;
        proxy_set_header Cookie "";
        proxy_read_timeout 120s;
    }
    location / {
        proxy_pass http://127.0.0.1:37878;
        proxy_set_header Host $host;
        proxy_set_header Cookie "";
        proxy_read_timeout 120s;
    }
}
