FROM nginx:alpine
ENV USER_API_UPSTREAM=http://user-api:8081 ADMIN_API_UPSTREAM=http://admin-api:8082 FAI_HTTPS_ONLY_PROXY=0 FAI_WORKBENCH_ORIGIN=http://localhost
COPY nginx.conf /etc/nginx/templates/default.conf.template
COPY index.html /usr/share/nginx/html/index.html
COPY merchant.html /usr/share/nginx/html/merchant.html
COPY platform.html /usr/share/nginx/html/platform.html
COPY studio /usr/share/nginx/html/studio
EXPOSE 8080
