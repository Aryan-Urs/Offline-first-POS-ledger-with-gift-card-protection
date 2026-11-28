FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY shared ./shared
COPY src ./src
COPY public ./public
COPY db ./db
EXPOSE 3000
CMD ["npm", "start"]
