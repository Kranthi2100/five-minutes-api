FROM node:26-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY migrations ./migrations
COPY public ./public
COPY supabase-ca.crt ./
# The app never runs as root and cannot change its own files.
USER node
EXPOSE 8080
# Updates the tables, then starts. The database accepts only this machine's address, so both run here.
CMD ["sh", "-c", "node src/migrate.ts && exec node src/index.ts"]
