# Used by hosts that run containers, such as Northflank. Render uses render.yaml instead.
FROM node:24-alpine
WORKDIR /app
COPY package.json index.html style.css engine.js ui.js room.js serve.js ./
ENV PORT=8080
EXPOSE 8080
USER node
CMD ["node", "serve.js", "--lan"]
