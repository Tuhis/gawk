# gawk-app frontend image: Vite build served by unprivileged nginx.
# Build context is gawk-app/:
#
#   docker build -f deploy/Dockerfile -t gawk-app:dev .

# What CI's runners already have of this build's downloads, from
# .github/actions/docker-downloads, which replaces the stages with contexts of the
# same name. Everywhere else, releases included, the stages are empty and the
# build downloads. Nothing in them is trusted: the build checks every file.
# ci-downloads: gawk-app/package-lock.json
FROM scratch AS ci-npm

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /app
COPY package.json package-lock.json ./
# npm's own default.
ARG NPM_CACHE=/root/.npm
RUN --mount=type=bind,from=ci-npm,target=/ci-npm,rw npm ci --cache "$NPM_CACHE"
COPY . .
RUN npm run build

# nginx-unprivileged listens on 8080 and runs as a non-root user out of the
# box — no securityContext fights in k8s.
FROM nginxinc/nginx-unprivileged:1.31-alpine@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
# Attribution for the bundled JS ships with the image that distributes it.
# .dockerignore excludes *.md and carries an explicit exception for this file.
COPY THIRD-PARTY-NOTICES.md /THIRD-PARTY-NOTICES.md
EXPOSE 8080
