FROM node:22-alpine

WORKDIR /app
COPY package.json server.js index.html ./
RUN mkdir -p /app/data /app/uploads && chown -R node:node /app
USER node
ENV PORT=3000
EXPOSE 3000
CMD ["npm", "start"]
