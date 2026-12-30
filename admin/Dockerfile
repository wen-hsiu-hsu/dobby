# 開發用的執行環境：程式由 docker-compose.dev.yml 掛進 /app。正式環境的 image 在部署 PR 補。
FROM dunglas/frankenphp:1-php8.3
RUN install-php-extensions pdo_pgsql intl zip opcache
COPY --from=composer:2 /usr/bin/composer /usr/bin/composer
WORKDIR /app
CMD ["frankenphp", "php-server", "--root", "/app/public", "--listen", ":80"]
