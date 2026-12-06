FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html /usr/share/nginx/html/index.html
COPY merchant.html /usr/share/nginx/html/merchant.html
COPY platform.html /usr/share/nginx/html/platform.html
COPY studio /usr/share/nginx/html/studio
EXPOSE 8080
